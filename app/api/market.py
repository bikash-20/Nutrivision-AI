"""Market & Grocery Pricing API router.

Exposes:
  - `GET /api/market/price` — single item live price with strict deadline + Redis cache + fallback
  - `POST /api/market/prices/batch` — concurrent deduplicated batch price lookup
  - `GET /api/market/status` — scraper circuit breaker & catalog telemetry
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from app.services.price_scraper import LivePriceResult, get_price_scraper

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/market", tags=["market"])


class BatchPriceItem(BaseModel):
    q: str = Field(min_length=1, max_length=200)
    name_bn: str | None = None


class BatchPriceRequest(BaseModel):
    items: list[BatchPriceItem] = Field(default_factory=list, max_length=50)


class BatchPriceResponse(BaseModel):
    results: dict[str, LivePriceResult]
    live_count: int
    total_count: int


@router.get("/price", response_model=LivePriceResult)
def get_market_price(
    q: str = Query(..., description="Item name in English or Bengali"),
    name_bn: str | None = Query(default=None, description="Bengali name hint"),
    live_demo: bool = Query(default=False, description="Simulate live demo update if blocked"),
) -> LivePriceResult:
    """Fetch live market price with strict deadline, Redis caching, and TCB/DAM fallback."""
    scraper = get_price_scraper()
    return scraper.fetch_live_price(
        item_name_en=q,
        item_name_bn=name_bn or "",
        force_mock_live=live_demo,
    )


@router.post("/prices/batch", response_model=BatchPriceResponse)
def get_market_prices_batch(body: BatchPriceRequest) -> BatchPriceResponse:
    """Resolve up to 50 grocery item prices concurrently with Redis caching."""
    scraper = get_price_scraper()
    pairs = [(it.q, it.name_bn or "") for it in body.items]
    results = scraper.fetch_batch_prices(pairs)
    live_count = sum(1 for r in results.values() if r.is_live_price)
    return BatchPriceResponse(
        results=results,
        live_count=live_count,
        total_count=len(results),
    )


@router.get("/status")
def get_market_status() -> dict[str, object]:
    """Expose scraper circuit breaker and catalog status."""
    return get_price_scraper().status()
