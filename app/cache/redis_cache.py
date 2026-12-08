"""Production-grade Redis caching layer with bounded LRU in-memory fallback.

Design goals (Principal Engineering standard):
- Zero-downtime resilience: when `REDIS_URL` is unset, the `redis` package is
  not installed, or the Redis server is temporarily unreachable, all reads and
  writes transparently fall back to a thread-safe bounded LRU in-memory TTL
  cache — never raising 500s or stalling request latency.
- Fast failure + circuit breaker: strict connect/socket timeouts (1.5s) and a
  30s reconnect cooldown prevent cascading latency spikes if Redis goes down.
- Strict key namespacing (`nv:<namespace>:<key>`) with prefix invalidation so
  profile updates, meal logs, RAG document ingests, and live price refreshes
  invalidate only their own slice.
- Observability: tracks hits, misses, errors, hit rate, and active backend for
  `/api/health`.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from typing import Any

log = logging.getLogger(__name__)

DEFAULT_TTL_S = 300
DEFAULT_MAX_MEMORY_ITEMS = 2048
REDIS_RETRY_COOLDOWN_S = 30.0
KEY_PREFIX = "nv"


class _MemoryLRUTTLCache:
    """Thread-safe bounded LRU cache with per-entry TTL."""

    def __init__(self, max_items: int = DEFAULT_MAX_MEMORY_ITEMS) -> None:
        self._max_items = max(64, max_items)
        self._lock = threading.RLock()
        # key -> (expires_at_monotonic_or_0, serialized_json)
        self._store: OrderedDict[str, tuple[float, str]] = OrderedDict()

    def get(self, key: str) -> str | None:
        now = time.monotonic()
        with self._lock:
            entry = self._store.get(key)
            if entry is None:
                return None
            expires_at, payload = entry
            if expires_at > 0 and now >= expires_at:
                self._store.pop(key, None)
                return None
            self._store.move_to_end(key)
            return payload

    def set(self, key: str, payload: str, ttl_s: int) -> None:
        expires_at = (time.monotonic() + ttl_s) if ttl_s > 0 else 0.0
        with self._lock:
            self._store[key] = (expires_at, payload)
            self._store.move_to_end(key)
            while len(self._store) > self._max_items:
                self._store.popitem(last=False)

    def delete(self, key: str) -> None:
        with self._lock:
            self._store.pop(key, None)

    def delete_prefix(self, prefix: str) -> int:
        with self._lock:
            keys = [k for k in self._store if k.startswith(prefix)]
            for k in keys:
                self._store.pop(k, None)
            return len(keys)

    def clear(self) -> None:
        with self._lock:
            self._store.clear()

    def size(self) -> int:
        with self._lock:
            return len(self._store)


class RedisCache:
    """Redis-backed TTL cache with automatic in-memory LRU fallback."""

    def __init__(
        self,
        redis_url: str | None = None,
        *,
        key_prefix: str = KEY_PREFIX,
        socket_timeout: float = 1.5,
        max_memory_items: int = DEFAULT_MAX_MEMORY_ITEMS,
        client: Any | None = None,
    ) -> None:
        self._redis_url = (
            redis_url if redis_url is not None else os.environ.get("REDIS_URL", "")
        ).strip()
        self._key_prefix = key_prefix.strip(":") or KEY_PREFIX
        self._socket_timeout = socket_timeout
        self._memory = _MemoryLRUTTLCache(max_items=max_memory_items)
        self._lock = threading.RLock()
        self._client: Any | None = client
        self._redis_disabled_until: float = 0.0
        self._redis_pkg_missing: bool = False

        # Telemetry counters
        self._hits = 0
        self._misses = 0
        self._errors = 0

    def _format_key(self, namespace: str, key: str) -> str:
        ns = namespace.strip().lower().replace(":", "_")
        raw = key.strip()
        if len(raw) > 160 or any(c.isspace() for c in raw):
            digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]
            raw = f"h_{digest}"
        return f"{self._key_prefix}:{ns}:{raw}"

    def _get_redis(self) -> Any | None:
        if self._client is not None:
            return self._client
        if not self._redis_url or self._redis_pkg_missing:
            return None
        now = time.monotonic()
        if now < self._redis_disabled_until:
            return None

        with self._lock:
            if self._client is not None:
                return self._client
            if now < self._redis_disabled_until:
                return None
            try:
                import redis  # type: ignore[import-not-found]
            except ImportError:
                self._redis_pkg_missing = True
                log.info("redis package not installed; using in-memory LRU fallback cache.")
                return None

            try:
                client = redis.Redis.from_url(
                    self._redis_url,
                    decode_responses=True,
                    socket_timeout=self._socket_timeout,
                    socket_connect_timeout=self._socket_timeout,
                    retry_on_timeout=False,
                    health_check_interval=30,
                )
                client.ping()
                self._client = client
                log.info("Redis cache connected successfully.")
                return self._client
            except Exception as exc:  # noqa: BLE001
                self._errors += 1
                self._redis_disabled_until = time.monotonic() + REDIS_RETRY_COOLDOWN_S
                log.warning(
                    "Redis unavailable (%s); falling back to in-memory LRU cache for %.0fs.",
                    exc,
                    REDIS_RETRY_COOLDOWN_S,
                )
                return None

    def _trip_circuit(self, exc: Exception) -> None:
        self._errors += 1
        with self._lock:
            self._client = None
            self._redis_disabled_until = time.monotonic() + REDIS_RETRY_COOLDOWN_S
        log.warning("Redis operation error (%s); degraded to in-memory cache.", exc)

    def get(self, namespace: str, key: str) -> Any | None:
        """Retrieve a JSON-decoded value from Redis (or L1 memory fallback)."""
        full_key = self._format_key(namespace, key)
        raw: str | None = None

        r = self._get_redis()
        if r is not None:
            try:
                raw = r.get(full_key)
                if raw is not None:
                    # Keep L1 warm for ultra-fast local hits
                    self._memory.set(full_key, raw, ttl_s=60)
            except Exception as exc:  # noqa: BLE001
                self._trip_circuit(exc)
                raw = None

        if raw is None:
            raw = self._memory.get(full_key)

        if raw is None:
            self._misses += 1
            return None

        try:
            self._hits += 1
            return json.loads(raw)
        except json.JSONDecodeError:
            self._misses += 1
            return None

    def set(
        self,
        namespace: str,
        key: str,
        value: Any,
        ttl_s: int = DEFAULT_TTL_S,
    ) -> None:
        """Store a JSON-serializable value in both Redis and L1 memory."""
        full_key = self._format_key(namespace, key)
        try:
            payload = json.dumps(value, ensure_ascii=False, default=str)
        except (TypeError, ValueError) as exc:
            log.warning("RedisCache.set serialization error for %s: %s", full_key, exc)
            return

        self._memory.set(full_key, payload, ttl_s=ttl_s)

        r = self._get_redis()
        if r is not None:
            try:
                if ttl_s > 0:
                    r.setex(full_key, int(ttl_s), payload)
                else:
                    r.set(full_key, payload)
            except Exception as exc:  # noqa: BLE001
                self._trip_circuit(exc)

    def delete(self, namespace: str, key: str) -> None:
        """Delete a single cached key from Redis and L1 memory."""
        full_key = self._format_key(namespace, key)
        self._memory.delete(full_key)

        r = self._get_redis()
        if r is not None:
            try:
                r.delete(full_key)
            except Exception as exc:  # noqa: BLE001
                self._trip_circuit(exc)

    def invalidate_namespace(self, namespace: str) -> int:
        """Invalidate all keys belonging to a namespace."""
        ns = namespace.strip().lower().replace(":", "_")
        prefix = f"{self._key_prefix}:{ns}:"
        removed = self._memory.delete_prefix(prefix)

        r = self._get_redis()
        if r is not None:
            try:
                cursor = 0
                pattern = f"{prefix}*"
                while True:
                    cursor, keys = r.scan(cursor=cursor, match=pattern, count=200)
                    if keys:
                        r.delete(*keys)
                        removed += len(keys)
                    if cursor == 0:
                        break
            except Exception as exc:  # noqa: BLE001
                self._trip_circuit(exc)

        return removed

    def get_or_set(
        self,
        namespace: str,
        key: str,
        loader: Callable[[], Any],
        ttl_s: int = DEFAULT_TTL_S,
    ) -> Any:
        """Read-through helper: returns cached value or computes & stores it."""
        cached = self.get(namespace, key)
        if cached is not None:
            return cached
        value = loader()
        if value is not None:
            self.set(namespace, key, value, ttl_s=ttl_s)
        return value

    def clear_local(self) -> None:
        """Clear the in-memory fallback layer (useful for tests)."""
        self._memory.clear()

    def stats(self) -> dict[str, Any]:
        """Return cache health and telemetry for `/api/health`."""
        r = self._get_redis()
        connected = False
        if r is not None:
            try:
                connected = bool(r.ping())
            except Exception as exc:  # noqa: BLE001
                self._trip_circuit(exc)
                connected = False

        total = self._hits + self._misses
        hit_rate = round((self._hits / total) * 100.0, 1) if total > 0 else 0.0
        return {
            "backend": "redis" if connected else "memory_lru",
            "redis_configured": bool(self._redis_url),
            "redis_connected": connected,
            "hits": self._hits,
            "misses": self._misses,
            "errors": self._errors,
            "hit_rate_pct": hit_rate,
            "memory_entries": self._memory.size(),
        }


# Process-wide singleton
_cache_singleton: RedisCache | None = None
_cache_lock = threading.Lock()


def get_redis_cache() -> RedisCache:
    """Return the process-wide `RedisCache` singleton."""
    global _cache_singleton
    with _cache_lock:
        if _cache_singleton is None:
            _cache_singleton = RedisCache()
        return _cache_singleton


def reset_redis_cache_for_tests(cache: RedisCache | None = None) -> None:
    """Swap or reset the process-wide cache singleton (test helper)."""
    global _cache_singleton
    with _cache_lock:
        _cache_singleton = cache
