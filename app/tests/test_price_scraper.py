"""Tests for Resilient Price Scraper and `/api/market/*` endpoints."""

from __future__ import annotations

import time
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.cache.redis_cache import RedisCache, reset_redis_cache_for_tests
from app.main import create_app
from app.services.price_scraper import PriceScraper, estimate_price_per_kg


@pytest.fixture(autouse=True)
def fresh_cache():
    reset_redis_cache_for_tests(RedisCache(redis_url=""))
    yield
    reset_redis_cache_for_tests(None)


@pytest.fixture
def client() -> TestClient:
    app = create_app()
    return TestClient(app)


def test_scraper_fallback_to_local_json() -> None:
    scraper = PriceScraper()
    res = scraper.get_fallback_price("Brown rice (Lal chal)", "লাল চাল")
    assert res.price_bdt > 0
    assert "লাল চাল" in (res.item_name_bn or "")
    assert res.is_live_price is False
    assert "TCB/DAM" in res.source


def test_scraper_strict_timeout_and_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    scraper = PriceScraper()
    monkeypatch.setattr("app.services.price_scraper.CHALDAL_SEARCH_URL", "http://127.0.0.1:59999/search")
    start = time.time()
    res = scraper.fetch_live_price("White rice (Miniket)")
    duration = time.time() - start
    assert duration < 3.5
    assert res.price_bdt > 0
    assert res.is_live_price is False
    assert "TCB/DAM" in res.source


def test_scraper_demo_live_mode() -> None:
    scraper = PriceScraper()
    res = scraper.fetch_live_price("Palong shak (Spinach)", "পালং শাক", force_mock_live=True)
    assert res.is_live_price is True
    assert res.price_bdt > 0
    assert "Chaldal Live" in res.source


def test_api_market_price_endpoint(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.services.price_scraper.CHALDAL_SEARCH_URL", "http://127.0.0.1:59999/search")
    res = client.get("/api/market/price?q=Rice")
    assert res.status_code == 200
    data = res.json()
    assert "price_bdt" in data
    assert "unit" in data
    assert "is_live_price" in data
    assert data["price_bdt"] > 0


def test_scraper_catalog_json_extraction_and_non_grocery_filter() -> None:
    """Validates catalog API parsing, food scoring, Bengali name extraction & non-grocery rejection."""
    def handler(request: httpx.Request) -> httpx.Response:
        body = request.read().decode("utf-8")
        if "Cucumber" in body or "Shosha" in body:
            return httpx.Response(
                200,
                json={
                    "hits": [
                        {
                            "name": "Cucumber Face Wash 100ml",
                            "price": 290,
                            "categories": [99],
                        },
                        {
                            "name": "Deshi Shosha (Cucumber) 500 gm",
                            "nameWithoutSubText": "Deshi Shosha (Cucumber)",
                            "bengaliName": "দেশি শসা",
                            "subText": "500 gm Next Day",
                            "price": 39,
                            "categories": [12, 238],
                        },
                    ]
                },
            )
        if "Tomato" in body:
            return httpx.Response(
                200,
                json={
                    "hits": [
                        {
                            "name": "Tomato Ketchup Sauce",
                            "price": 180,
                            "categories": [7],
                        },
                        {
                            "name": "Fresh Red Tomatoes 500 gm",
                            "nameWithoutSubText": "Fresh Red Tomatoes",
                            "bengaliName": "টমেটো",
                            "subText": "500 gm",
                            "price": 99,
                            "categories": [12, 238],
                        },
                    ]
                },
            )
        return httpx.Response(200, json={"hits": []})

    scraper = PriceScraper()
    scraper._client = httpx.Client(transport=httpx.MockTransport(handler))

    res_cuc = scraper.fetch_live_price("Cucumber")
    assert res_cuc.price_bdt == 39.0
    assert res_cuc.unit == "500 gm"
    assert res_cuc.normalized_price_per_kg == 78.0
    assert res_cuc.is_live_price is True
    assert "Chaldal" in res_cuc.source

    # Second call should serve from Redis/LRU cache
    res_cuc_cached = scraper.fetch_live_price("Cucumber")
    assert res_cuc_cached.cached is True
    assert res_cuc_cached.price_bdt == 39.0

    # Bengali query normalizes to English candidate via fallback DB and matches catalog
    res_bn = scraper.fetch_live_price("টমেটো")
    assert res_bn.price_bdt == 99.0
    assert res_bn.is_live_price is True


def test_scraper_html_jsonld_and_next_data_parsers() -> None:
    scraper = PriceScraper()
    jsonld_html = """
    <html><head>
    <script type="application/ld+json">
      {"@type": "Product", "name": "Brown Rice 1kg", "offers": {"price": "95.0"}}
    </script>
    </head><body></body></html>
    """
    parsed = scraper._parse_market_html(jsonld_html, "Brown rice", "লাল চাল")
    assert parsed is not None
    assert parsed.price_bdt == 95.0
    assert parsed.is_live_price is True
    assert "JSON-LD" in parsed.source

    next_html = """
    <html><body>
    <script id="__NEXT_DATA__" type="application/json">{"props":{"price":145}}</script>
    </body></html>
    """
    parsed_next = scraper._parse_market_html(next_html, "Masoor Dal", "মসুর ডাল")
    assert parsed_next is not None
    assert parsed_next.price_bdt == 145.0
    assert "SSR JSON" in parsed_next.source


def test_scraper_circuit_breaker_opens_after_failures(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = {"count": 0}

    def failing_handler(_request: httpx.Request) -> httpx.Response:
        calls["count"] += 1
        return httpx.Response(503)

    scraper = PriceScraper()
    scraper._client = httpx.Client(transport=httpx.MockTransport(failing_handler))
    monkeypatch.setattr("app.services.price_scraper.CHALDAL_SEARCH_URL", "http://127.0.0.1:59999/search")

    scraper.fetch_live_price("Rice", bypass_cache=True)
    scraper.fetch_live_price("Dal", bypass_cache=True)
    snap: dict[str, Any] = scraper.status()["circuit_breakers"]
    assert any(info["open"] for info in snap.values())


def test_batch_market_prices_endpoint(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.services.price_scraper.CHALDAL_SEARCH_URL", "http://127.0.0.1:59999/search")
    resp = client.post(
        "/api/market/prices/batch",
        json={"items": [{"q": "Brown rice (Lal chal)"}, {"q": "Palong shak (Spinach)"}, {"q": "Brown rice (Lal chal)"}]},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["total_count"] == 2
    assert "brown rice (lal chal)" in data["results"]
    assert data["results"]["brown rice (lal chal)"]["price_bdt"] > 0


def test_estimate_price_per_kg_normalization() -> None:
    assert estimate_price_per_kg(39.0, "500 gm") == 78.0
    assert estimate_price_per_kg(140.0, "1 kg") == 140.0
    assert estimate_price_per_kg(25.0, "250g") == 100.0
