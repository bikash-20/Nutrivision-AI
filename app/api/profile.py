"""Profile GET/PUT — mirrors `src/lib/api.ts#getProfile` / `updateProfile`.

The frontend's mock client persists to localStorage; the backend
skeleton persists to `state.json` via `app.services.state.State`.
Auth (login/logout/getSession) is **not** implemented here — that's
still mock-grade in the frontend for cut (a).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends

from app.api.auth import require_current_user
from app.cache.redis_cache import get_redis_cache
from app.config.settings import settings
from app.models.schemas import AuthSession, UserProfile
from app.services.state import State, get_state

router = APIRouter(prefix="/api/profile", tags=["profile"])


def _profile_cache_key(state: State, email: str) -> str:
    return f"{id(state)}:{email.lower().strip()}"


@router.get("", response_model=UserProfile)
def get_profile(
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> UserProfile:
    """Return the profile for the authenticated user (Redis-cached)."""
    cache = get_redis_cache()
    key = _profile_cache_key(state, current_user.email)
    cached = cache.get("profile", key)
    if cached is not None:
        try:
            return UserProfile.model_validate(cached)
        except Exception:
            cache.delete("profile", key)
    profile = state.get_user_profile(current_user.email)
    cache.set("profile", key, profile.model_dump(mode="json"), ttl_s=settings.profile_cache_ttl_s)
    return profile


@router.put("", response_model=UserProfile)
def update_profile(
    profile: UserProfile,
    current_user: AuthSession = Depends(require_current_user),
    state: State = Depends(get_state),
) -> UserProfile:
    """Replace the profile for the authenticated user and refresh cache."""
    saved = state.set_user_profile(current_user.email, profile)
    cache = get_redis_cache()
    key = _profile_cache_key(state, current_user.email)
    cache.set("profile", key, saved.model_dump(mode="json"), ttl_s=settings.profile_cache_ttl_s)
    cache.delete("today_summary", key)
    return saved
