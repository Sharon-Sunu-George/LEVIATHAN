from fastapi import APIRouter, Depends, Query

from api.dependencies.auth import require_local_auth
from core.gateway.freellmapi import FreeLLMAPIModelsResponse, FreeLLMAPIProvider
from core.gateway.router import gateway

router = APIRouter(prefix="/freellmapi", tags=["FreeLLMAPI"])


@router.get("/models", response_model=FreeLLMAPIModelsResponse)
async def list_freellmapi_models(
    available_only: bool = Query(default=True, description="Only return currently available models"),
    authenticated: bool = Depends(require_local_auth),
) -> FreeLLMAPIModelsResponse:
    """Return available FreeLLMAPI models and capability flags without exposing credentials."""
    provider = gateway.get_provider("freellmapi")
    if not isinstance(provider, FreeLLMAPIProvider):
        provider = FreeLLMAPIProvider()
    return await provider.list_models(available_only=available_only)
