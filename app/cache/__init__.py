"""Cache modules — multi-tier caching for NutriVision AI.

Three flavors:
  - `redis_cache.RedisCache` — distributed Redis cache with bounded LRU in-memory fallback.
  - `sqlite_cache.TTLCache` — exact-match key → JSON, with per-entry TTL.
  - `vector_cache.VectorCache` — ChromaDB-backed exact-ID detection cache.

All degrade gracefully when their backing store is unavailable.
"""

from app.cache.redis_cache import RedisCache, get_redis_cache

__all__ = ["RedisCache", "get_redis_cache"]
