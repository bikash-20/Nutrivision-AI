"""Grocery list CRUD + Smart Profile-Driven Weekly Planner.

Preserves 100% backwards-compatibility with existing endpoints while adding:
  - `POST /api/grocery/smart-plan` — dynamically plans a week of groceries from UserProfile
  - `GET /api/grocery/catalog` — fast English/Bengali market catalog search for quick-add
  - `POST /api/grocery/refresh-prices` — single-request concurrent live price refresh (Redis-cached)
  - `POST /api/grocery/clear-checked` — removes bought/checked items after a shopping trip
"""

from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from app.api.auth import require_current_user
from app.models.schemas import AuthSession, GroceryGroup, GroceryItem, GroceryList, UserProfile
from app.seed.fixtures import DEFAULT_GROCERY_GROUPS
from app.services.grocery_planner import (
    SmartGroceryPlanResponse,
    generate_smart_grocery_plan,
    infer_grocery_category,
)
from app.services.price_scraper import get_price_scraper
from app.services.state import State, get_state

router = APIRouter(prefix="/api/grocery", tags=["grocery"])


# ── Helpers ──────────────────────────────────────────────────────────────

_SEEDED_ID_TO_CATEGORY: dict[str, str] = {
    item.id: group.category
    for group in DEFAULT_GROCERY_GROUPS
    for item in group.items
}
_EMPTY_BUCKETS: list[GroceryGroup] = [
    GroceryGroup(category=g.category, items=[]) for g in DEFAULT_GROCERY_GROUPS
]


def _bucket_grocery_by_category(items: list[GroceryItem]) -> list[GroceryGroup]:
    """Mirror of the frontend's `bucketGroceryByCategory`."""
    category_norm: dict[str, str] = {g.category.lower(): g.category for g in DEFAULT_GROCERY_GROUPS}
    by_cat: dict[str, list[GroceryItem]] = {g.category: [] for g in DEFAULT_GROCERY_GROUPS}
    other: list[GroceryItem] = []
    for item in items:
        cat_key = item.category or _SEEDED_ID_TO_CATEGORY.get(item.id) or infer_grocery_category(item.name, "Other")
        canonical = category_norm.get(cat_key.lower()) if cat_key else None
        bucket = by_cat.get(canonical) if canonical else None
        (bucket if bucket is not None else other).append(item)
    out = [GroceryGroup(category=g.category, items=by_cat[g.category]) for g in DEFAULT_GROCERY_GROUPS]
    if other:
        out.append(GroceryGroup(category="Other", items=other))
    return out


# ── Request/response bodies ──────────────────────────────────────────────


class AddGroceryRequest(BaseModel):
    name: str
    price: float = Field(ge=0)
    category: str = ""


class UpdatePriceRequest(BaseModel):
    price: float = Field(ge=0, le=99999)


class SmartPlanRequest(BaseModel):
    profile: UserProfile | None = None
    apply: bool = True
    replace_existing: bool = False
    use_live_prices: bool = False


class CatalogItemOut(BaseModel):
    name: str
    name_bn: str
    category: str
    unit: str
    price_bdt: float


class RefreshPricesResponse(BaseModel):
    updated_count: int
    live_count: int
    live_item_ids: list[str] = Field(default_factory=list)
    price_sources: dict[str, str] = Field(default_factory=dict)
    items: list[GroceryItem]


# ── Endpoints ────────────────────────────────────────────────────────────


@router.get("", response_model=GroceryList)
def get_grocery_list(
    budget: float = Query(..., ge=0),
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> GroceryList:
    """Return the grocery list bucketed by category for the authenticated user."""
    items = state.list_user_grocery(current_user.email)
    return GroceryList(budget=budget, groups=_bucket_grocery_by_category(items))


@router.get("/catalog", response_model=list[CatalogItemOut])
def search_grocery_catalog(
    q: str = Query(default="", description="Search query in English or Bengali"),
    limit: int = Query(default=20, ge=1, le=50),
) -> list[CatalogItemOut]:
    """Search Bangladeshi market catalog for instant autocomplete quick-add."""
    rows = get_price_scraper().get_catalog_items(query=q, limit=limit)
    return [
        CatalogItemOut(
            name=str(r.get("name", "")),
            name_bn=str(r.get("name_bn", "")),
            category=str(r.get("category", "Produce")),
            unit=str(r.get("unit", "kg")),
            price_bdt=float(r.get("price_bdt", 60.0)),
        )
        for r in rows
    ]


@router.post("/smart-plan", response_model=SmartGroceryPlanResponse)
def build_smart_grocery_plan(
    body: SmartPlanRequest,
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> SmartGroceryPlanResponse:
    """Generate a personalized weekly grocery plan from the user's profile and optionally apply it."""
    effective_profile = body.profile or state.get_user_profile(current_user.email)
    plan = generate_smart_grocery_plan(effective_profile, use_live_prices=body.use_live_prices)

    if body.apply and plan.items:
        if body.replace_existing:
            state.clear_user_grocery(current_user.email)
        existing_names = {
            re.sub(r"\s*\([^)]*\)\s*$", "", it.name).strip().lower()
            for it in state.list_user_grocery(current_user.email)
        }
        to_add: list[tuple[str, float, str]] = []
        for planned in plan.items:
            base = re.sub(r"\s*\([^)]*\)\s*$", "", planned.name).strip().lower()
            if base in existing_names:
                continue
            to_add.append((planned.name, planned.total_price_bdt, planned.category))
            existing_names.add(base)
        if to_add:
            state.add_user_grocery_bulk(current_user.email, to_add)
        plan.applied_to_list = True

    return plan


@router.post("/refresh-prices", response_model=RefreshPricesResponse)
def refresh_grocery_prices(
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> RefreshPricesResponse:
    """Refresh all grocery item prices concurrently via Redis-cached scraper and persist updates."""
    items = state.list_user_grocery(current_user.email)
    if not items:
        return RefreshPricesResponse(updated_count=0, live_count=0, items=[])

    scraper = get_price_scraper()
    queries = [
        (re.sub(r"\s*\([^)]*\)\s*$", "", it.name).strip() or it.name, "")
        for it in items
    ]
    price_map = scraper.fetch_batch_prices(queries)

    updated_count = 0
    live_count = 0
    live_item_ids: list[str] = []
    price_sources: dict[str, str] = {}
    for it, (base_q, _) in zip(items, queries, strict=True):
        res = price_map.get(base_q.lower())
        if not res or res.price_bdt <= 0:
            continue
        price_sources[it.id] = res.source
        if res.is_live_price:
            live_count += 1
            live_item_ids.append(it.id)
        # Preserve pack multiplier if item name encodes e.g. "(2 × kg)"
        pack_match = re.search(r"\((\d+)\s*[×x]", it.name)
        packs = int(pack_match.group(1)) if pack_match else 1
        new_price = round(res.price_bdt * packs, 0)
        if res.is_live_price and abs(new_price - it.price) >= 1.0:
            state.update_user_grocery_price(current_user.email, it.id, new_price)
            updated_count += 1

    fresh_items = state.list_user_grocery(current_user.email)
    return RefreshPricesResponse(
        updated_count=updated_count,
        live_count=live_count,
        live_item_ids=live_item_ids,
        price_sources=price_sources,
        items=fresh_items,
    )


@router.post("/clear-checked", status_code=status.HTTP_200_OK)
def clear_checked_grocery_items(
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> dict[str, int]:
    """Remove only checked (already bought) items for the authenticated user."""
    items = state.list_user_grocery(current_user.email)
    removed = 0
    for it in items:
        if it.checked:
            state.remove_user_grocery(current_user.email, it.id)
            removed += 1
    return {"removed": removed}


@router.post(
    "/items",
    response_model=GroceryItem,
    status_code=status.HTTP_201_CREATED,
)
def add_grocery_item(
    body: AddGroceryRequest,
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> GroceryItem:
    """Add a new custom item with smart auto-categorization if category is omitted."""
    category = body.category.strip() if body.category else infer_grocery_category(body.name)
    return state.add_user_grocery(current_user.email, body.name, body.price, category)


@router.post(
    "/batch",
    response_model=list[GroceryItem],
    status_code=status.HTTP_201_CREATED,
)
def add_grocery_items_batch(
    items: list[AddGroceryRequest],
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> list[GroceryItem]:
    """Add multiple grocery items in a single atomic transaction for the authenticated user."""
    items_to_add = [
        (i.name, i.price, i.category.strip() if i.category else infer_grocery_category(i.name))
        for i in items
    ]
    return state.add_user_grocery_bulk(current_user.email, items_to_add)


@router.delete("/items/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_grocery_item(
    item_id: str,
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> None:
    try:
        state.remove_user_grocery(current_user.email, item_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put(
    "/items/{item_id}/price",
    status_code=status.HTTP_204_NO_CONTENT,
)
def update_grocery_price(
    item_id: str,
    body: UpdatePriceRequest,
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> None:
    try:
        state.update_user_grocery_price(current_user.email, item_id, body.price)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/items/{item_id}/toggle", response_model=GroceryItem)
def toggle_grocery_item(
    item_id: str,
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> GroceryItem:
    """Flip the `checked` flag for an item."""
    try:
        return state.toggle_user_grocery(current_user.email, item_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
def clear_grocery_list(
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> None:
    """Empty the grocery list for the authenticated user."""
    state.clear_user_grocery(current_user.email)
