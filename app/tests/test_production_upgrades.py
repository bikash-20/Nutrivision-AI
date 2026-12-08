"""Comprehensive tests for production upgrades:
- RedisCache (with fake Redis backend + automatic LRU fallback + namespace invalidation)
- Hybrid RAG (BM25 + RRF + bilingual expansion + semantic chunking + multi-collection + ingestion)
- Profile-driven dynamic targets (BMI, hydration, cholesterol, kidney) & dynamic pivots
- Smart Grocery Planner (allergen safety, vegan/vegetarian/halal, budget capping, serving scaling)
- Health endpoint telemetry reporting cache status
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.cache.redis_cache import RedisCache, reset_redis_cache_for_tests
from app.main import create_app
from app.models.schemas import DetectedItem, HealthGoals, UserProfile
from app.services.grocery_planner import generate_smart_grocery_plan, infer_grocery_category
from app.services.pivot_engine import evaluate_dietary_pivots
from app.services.rag_service import (
    RAGService,
    chunk_text_semantically,
    expand_bilingual_query,
)
from app.services.targets import calculate_bmi, calculate_hydration_ml, calculate_targets


class _FakeRedisClient:
    """In-memory mock matching redis-py's sync interface for deterministic testing."""

    def __init__(self) -> None:
        self.store: dict[str, str] = {}
        self.fail_next = False

    def ping(self) -> bool:
        if self.fail_next:
            raise ConnectionError("redis down")
        return True

    def get(self, key: str) -> str | None:
        if self.fail_next:
            raise ConnectionError("redis down")
        return self.store.get(key)

    def setex(self, key: str, _ttl: int, value: str) -> None:
        if self.fail_next:
            raise ConnectionError("redis down")
        self.store[key] = value

    def set(self, key: str, value: str) -> None:
        self.store[key] = value

    def delete(self, *keys: str) -> int:
        count = 0
        for k in keys:
            if k in self.store:
                del self.store[k]
                count += 1
        return count

    def scan(self, cursor: int = 0, match: str = "*", count: int = 200) -> tuple[int, list[str]]:
        prefix = match.rstrip("*")
        matched = [k for k in list(self.store.keys()) if k.startswith(prefix)]
        return 0, matched


# ── Redis Cache Tests ────────────────────────────────────────────────────


def test_redis_cache_roundtrip_and_namespace_invalidation() -> None:
    fake = _FakeRedisClient()
    cache = RedisCache(redis_url="redis://localhost:6379/0", client=fake)

    cache.set("profile", "alice@example.com", {"kcal": 2100}, ttl_s=60)
    cache.set("market_price", "rice", {"price_bdt": 72}, ttl_s=60)

    assert cache.get("profile", "alice@example.com") == {"kcal": 2100}
    assert cache.stats()["backend"] == "redis"
    assert cache.stats()["hits"] >= 1

    removed = cache.invalidate_namespace("profile")
    assert removed >= 1
    assert cache.get("profile", "alice@example.com") is None
    assert cache.get("market_price", "rice") == {"price_bdt": 72}


def test_redis_cache_degrades_gracefully_to_memory_lru_on_error() -> None:
    fake = _FakeRedisClient()
    cache = RedisCache(redis_url="redis://localhost:6379/0", client=fake)
    cache.set("rag_query", "q1", [{"id": "doc1"}], ttl_s=120)

    # Simulate sudden Redis outage
    fake.fail_next = True
    # L1 memory still serves the cached item without raising!
    assert cache.get("rag_query", "q1") == [{"id": "doc1"}]
    assert cache.stats()["backend"] == "memory_lru"
    assert cache.stats()["errors"] >= 1


def test_api_health_reports_cache_telemetry() -> None:
    reset_redis_cache_for_tests(RedisCache(redis_url=""))
    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        body = resp.json()
        assert "cache" in body
        assert body["cache"]["backend"] in ("redis", "memory_lru")
        assert "hit_rate_pct" in body["cache"]
    reset_redis_cache_for_tests(None)


# ── Hybrid RAG Pipeline Tests ────────────────────────────────────────────


def test_bilingual_query_expansion_and_semantic_chunker() -> None:
    expanded = expand_bilingual_query("ডায়াবেটিস রোগীর ভাত খাওয়ার নিয়ম")
    assert "diabetes" in expanded.lower()
    assert "rice" in expanded.lower()
    assert "birdem" in expanded.lower()

    long_text = " ".join(
        [f"Sentence {i} explains Bangladeshi clinical glycemic nutrition guidelines in detail." for i in range(25)]
    )
    chunks = chunk_text_semantically(long_text, chunk_size=300, overlap=50)
    assert len(chunks) >= 3
    assert all(len(c) <= 360 for c in chunks)


def test_hybrid_rag_multi_collection_and_runtime_ingest(tmp_path: Path) -> None:
    reset_redis_cache_for_tests(RedisCache(redis_url=""))
    service = RAGService(path=tmp_path / "hybrid_rag")

    # Query across multiple collections with profile tags
    hits = service.query_multi(
        query_text="high cholesterol oats fiber and instant noodles sodium",
        top_k=4,
        profile_tags=["high_cholesterol", "hypertension"],
    )
    assert len(hits) > 0
    assert all(h.score is not None and h.score > 0 for h in hits)
    assert any("cholesterol" in h.document.lower() or "noodles" in h.document.lower() for h in hits)

    # Runtime ingestion + cache invalidation
    chunk_ids = service.ingest_document(
        collection_name="clinical_nutrition_guidelines",
        doc_id="custom-iron-protocol",
        text=(
            "Bangladesh Iron-Deficiency Anemia Protocol: Pair leafy greens like Kochu Shak and Palong Shak "
            "with vitamin C from Kagoji Lebu (lemon) to double non-heme iron absorption. Avoid drinking tea "
            "within 45 minutes of an iron-rich meal because tannins inhibit iron uptake."
        ),
        metadata={"citation": "INFS Anemia Protocol 2026", "clinical_tag": "anemia"},
    )
    assert len(chunk_ids) == 1

    retrieved = service.query(
        collection_name="clinical_nutrition_guidelines",
        query_text="Kochu Shak lemon non-heme iron tannins tea",
        top_k=3,
    )
    assert any("Kochu Shak" in c.document for c in retrieved)
    reset_redis_cache_for_tests(None)


# ── Dynamic Calculations & Pivot Tests ───────────────────────────────────


def test_dynamic_bmi_hydration_and_cholesterol_targets() -> None:
    bmi, cat = calculate_bmi(70.0, 172.0)
    assert 23.0 <= bmi <= 24.0
    assert cat == "overweight_risk"

    water_sed = calculate_hydration_ml(70.0, "sedentary", 30)
    water_act = calculate_hydration_ml(70.0, "active", 30)
    assert water_act > water_sed >= 2400

    chol_profile = UserProfile(
        name="Cholesterol User",
        age=48,
        sex="male",
        height_cm=172.0,
        weight_kg=78.0,
        activity_level="light",
        goal="lose",
        target_rate_kg_per_week=0.5,
        medical_conditions=["high_cholesterol"],
        meals_per_day=3,
        goals=HealthGoals(),
    )
    t = calculate_targets(chol_profile)
    assert t["bmi"] > 25.0
    assert t["hydration_ml"] >= 2700
    assert t["daily"].fiber >= 30.0
    assert round(t["per_meal"].kcal * 3) == pytest.approx(t["daily"].kcal, abs=3)


def test_dynamic_pivot_scales_with_grams_and_respects_vegan() -> None:
    vegan_profile = UserProfile(
        name="Vegan User",
        age=26,
        sex="female",
        height_cm=162.0,
        weight_kg=56.0,
        activity_level="moderate",
        goal="maintain",
        diet_type="vegan",
        preferences=["Vegan"],
        allergens=["Eggs"],
        goals=HealthGoals(protein=True),
    )
    small_rice = evaluate_dietary_pivots([DetectedItem(name="White Rice", confidence=95, grams=200)], vegan_profile)
    large_rice = evaluate_dietary_pivots([DetectedItem(name="White Rice", confidence=95, grams=400)], vegan_profile)

    small_delta = next(p for p in small_rice if p["id"] == "pivot-rice-glycemic-optimization")["delta"]
    large_delta = next(p for p in large_rice if p["id"] == "pivot-rice-glycemic-optimization")["delta"]
    # Larger rice portion MUST produce proportionally larger calorie & carb reduction (not hardcoded -120!)
    assert abs(large_delta["kcal"]) > abs(small_delta["kcal"])
    assert abs(large_delta["carbs_g"]) > abs(small_delta["carbs_g"])

    # Vegan/egg-allergic user must NEVER be suggested Eggs in protein pivot
    protein_pivot = next(p for p in small_rice if p["id"] == "pivot-protein-density-boost")
    assert all("egg" not in item["name"].lower() for item in protein_pivot["grocery_items_to_add"])


# ── Smart Grocery Planner Tests ──────────────────────────────────────────


def test_smart_grocery_planner_respects_allergens_diet_servings_and_budget() -> None:
    profile = UserProfile(
        name="Family Diabetic Vegan",
        age=42,
        sex="male",
        height_cm=174.0,
        weight_kg=80.0,
        activity_level="moderate",
        goal="lose",
        diet_type="vegan",
        preferences=["Vegan", "Gluten-free"],
        allergens=["Dairy", "Eggs", "Gluten"],
        medical_conditions=["diabetes_t2", "hypertension"],
        goals=HealthGoals(diabetic=True, budget=True),
        budget=400.0,
        serving=2,
    )
    plan = generate_smart_grocery_plan(profile, use_live_prices=False)

    assert plan.weekly_budget_bdt == 2800.0
    assert plan.servings == 2
    assert len(plan.items) >= 5
    # Must include diabetic-friendly low-GI brown rice and NO animal/gluten/dairy/egg products
    names_lower = [it.name.lower() for it in plan.items]
    assert any("brown rice" in n for n in names_lower)
    assert not any(bad in n for n in names_lower for bad in ("chicken", "fish", "egg", "milk", "atta", "wheat"))
    # Must stay reasonably within weekly budget cap
    assert plan.planned_total_bdt <= plan.weekly_budget_bdt * 1.06


def test_infer_grocery_category_accuracy() -> None:
    assert infer_grocery_category("Broiler chicken") == "Protein"
    assert infer_grocery_category("Brown rice (Lal chal)") == "Grains & staples"
    assert infer_grocery_category("Palong shak (Spinach)") == "Produce"
    assert infer_grocery_category("ডিম") == "Protein"
