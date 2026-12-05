"""Phase 1 Hermes Gateway routes (Health, Provider/Model Discovery, Optional Gateway Start).

All routes are protected by LEVIATHAN's local session token and never return
Hermes API_SERVER_KEY or provider secrets.
"""

from fastapi import APIRouter, Depends, HTTPException, Query, status
import httpx

from api.dependencies.auth import require_local_auth
from core.hermes_client import (
    HermesHealthResponse,
    HermesModelsResponse,
    hermes_client,
)

router = APIRouter(prefix="/hermes", tags=["Hermes"])


@router.get("/health", response_model=HermesHealthResponse)
async def hermes_health(
    authenticated: bool = Depends(require_local_auth),
) -> HermesHealthResponse:
    """Non-failing Hermes Gateway health & capability probe."""
    return await hermes_client.check_health()


@router.get("/models", response_model=HermesModelsResponse)
async def hermes_models(
    refresh: bool = Query(default=False),
    verify: bool = Query(default=False),
    authenticated: bool = Depends(require_local_auth),
) -> HermesModelsResponse:
    """List configured Hermes providers and models without auto-selecting metered fallbacks."""
    try:
        return await hermes_client.list_models(refresh=refresh, verify=verify)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc))
    except httpx.ConnectError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Hermes Gateway is unreachable.",
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to query Hermes models ({type(exc).__name__}).",
        )


@router.post("/gateway/start", response_model=HermesHealthResponse)
async def hermes_gateway_start(
    authenticated: bool = Depends(require_local_auth),
) -> HermesHealthResponse:
    """Optionally start the existing Hermes Gateway service if already configured."""
    return await hermes_client.start_gateway()
