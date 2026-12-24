"""Read-only HTTP broker for Hermes Agent API Server (Phase 1: Health & Model Discovery).

Reads Hermes host configuration (%LOCALAPPDATA%\\hermes\\.env and config.yaml) strictly
in backend memory. Never exposes API_SERVER_KEY or provider secrets to callers or logs.
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import httpx
from pydantic import BaseModel, Field

DEFAULT_HERMES_HOST = "127.0.0.1"
DEFAULT_HERMES_PORT = 8642
MIN_API_KEY_LENGTH = 16

# Models known to lack reliable tool-calling for Hermes agentic loops
_NON_TOOL_MODELS = frozenset({"gemma4:e2b", "gemma2:9b", "gemma2:27b", "llama3.2:3b"})
_CLOUD_FREE_TIER_PROVIDERS = frozenset({"nous", "ollama-cloud"})
_METERED_DEFAULT_PROVIDERS = frozenset(
    {
        "openai",
        "openai-api",
        "anthropic",
        "xai",
        "deepseek",
        "fireworks",
        "novita",
        "opencode-zen",
        "opencode-go",
        "bedrock",
        "vertex",
        "azure-foundry",
        "minimax",
        "minimax-cn",
        "zai",
        "kimi-coding",
        "kimi-coding-cn",
    }
)


class HermesHealthResponse(BaseModel):
    available: bool = False
    configured: bool = False
    reachable: bool = False
    authenticated: bool = False
    hostname: str = DEFAULT_HERMES_HOST
    port: int = DEFAULT_HERMES_PORT
    version: str | None = None
    gateway_state: str | None = None
    readiness_status: str | None = None
    active_runs: int = 0
    active_agents: int = 0
    capabilities: dict[str, Any] = Field(default_factory=dict)
    error_code: str | None = None
    error: str | None = None


class HermesModelItem(BaseModel):
    id: str
    provider: str
    label: str
    is_local: bool = False
    cost_tier: str = "unknown"  # "local" | "cloud_unverified_free" | "cloud_metered" | "unknown"
    supports_tools: bool | None = None
    tool_calling_warning: str | None = None
    verified_reachable: bool | None = None


class HermesProviderItem(BaseModel):
    id: str
    name: str
    configured: bool = False
    is_current: bool = False
    models: list[HermesModelItem] = Field(default_factory=list)


class HermesModelsResponse(BaseModel):
    default_provider: str | None = None
    default_model: str | None = None
    verified: bool = False
    providers: list[HermesProviderItem] = Field(default_factory=list)


def resolve_hermes_home() -> Path:
    """Resolve the active Hermes home directory without mutating anything."""
    env_home = os.environ.get("HERMES_HOME", "").strip()
    if env_home:
        return Path(env_home).expanduser()
    if sys.platform == "win32":
        local_app_data = os.environ.get("LOCALAPPDATA", "").strip()
        if local_app_data:
            return Path(local_app_data) / "hermes"
        return Path.home() / "AppData" / "Local" / "hermes"
    return Path.home() / ".hermes"


def _parse_dotenv_file(env_path: Path) -> dict[str, str]:
    """Parse key=value pairs from a .env file without modifying process env."""
    if not env_path.is_file():
        return {}
    result: dict[str, str] = {}
    try:
        for raw_line in env_path.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
                val = val[1:-1]
            if key:
                result[key] = val
    except OSError:
        return {}
    return result


def _read_config_api_server(config_path: Path) -> dict[str, Any]:
    """Read gateway.api_server settings from config.yaml if PyYAML is installed."""
    if not config_path.is_file():
        return {}
    try:
        import yaml  # type: ignore[import-untyped]

        data = yaml.safe_load(config_path.read_text(encoding="utf-8", errors="replace")) or {}
        if not isinstance(data, dict):
            return {}
        gw = data.get("gateway")
        if isinstance(gw, dict):
            api_cfg = gw.get("api_server") or (gw.get("platforms") or {}).get("api_server")
            if isinstance(api_cfg, dict):
                return api_cfg
        platforms = data.get("platforms")
        if isinstance(platforms, dict) and isinstance(platforms.get("api_server"), dict):
            return platforms["api_server"]
    except Exception:
        return {}
    return {}


def load_hermes_connection_settings(hermes_home: Path | None = None) -> dict[str, Any]:
    """Load non-secret connection metadata + backend-only API key from Hermes home."""
    home = hermes_home or resolve_hermes_home()
    env_map = _parse_dotenv_file(home / ".env")
    cfg_map = _read_config_api_server(home / "config.yaml")

    host = (
        os.environ.get("API_SERVER_HOST")
        or env_map.get("API_SERVER_HOST")
        or str(cfg_map.get("host") or DEFAULT_HERMES_HOST)
    ).strip() or DEFAULT_HERMES_HOST

    raw_port = (
        os.environ.get("API_SERVER_PORT")
        or env_map.get("API_SERVER_PORT")
        or cfg_map.get("port")
        or DEFAULT_HERMES_PORT
    )
    try:
        port = int(raw_port)
    except (TypeError, ValueError):
        port = DEFAULT_HERMES_PORT

    raw_enabled = (
        os.environ.get("API_SERVER_ENABLED")
        or env_map.get("API_SERVER_ENABLED")
        or cfg_map.get("enabled")
    )
    enabled = str(raw_enabled).strip().lower() in {"1", "true", "yes", "on"}

    api_key = (
        os.environ.get("API_SERVER_KEY")
        or env_map.get("API_SERVER_KEY")
        or str(cfg_map.get("key") or "")
    ).strip()

    key_valid = len(api_key) >= MIN_API_KEY_LENGTH and api_key.lower() not in {
        "change-me",
        "change-me-local-dev",
        "your-secret-key",
        "your-secure-api-key-here",
    }

    return {
        "home": home,
        "host": host,
        "port": port,
        "enabled": enabled,
        "api_key": api_key,
        "key_valid": key_valid,
    }


def _classify_model(
    provider_id: str,
    model_id: str,
    raw_model: dict[str, Any] | str,
    installed_ollama_tags: set[str] | None,
) -> HermesModelItem:
    mid = model_id.strip()
    pid = provider_id.strip().lower()
    lower_mid = mid.lower()

    is_cloud_tag = ":cloud" in lower_mid or lower_mid.endswith("-cloud")
    is_local = (pid in {"ollama", "ollama-launch", "lmstudio", "local"} and not is_cloud_tag)

    # Determine cost tier conservatively without assuming unlimited free cloud access
    pricing = raw_model.get("pricing") if isinstance(raw_model, dict) else None
    cost_tier = "unknown"
    if is_local:
        cost_tier = "local"
    elif isinstance(pricing, dict) and pricing:
        inp = pricing.get("input") or pricing.get("prompt") or 0
        out = pricing.get("output") or pricing.get("completion") or 0
        try:
            if float(inp) == 0.0 and float(out) == 0.0:
                cost_tier = "cloud_unverified_free"
            elif float(inp) > 0.0 or float(out) > 0.0:
                cost_tier = "cloud_metered"
        except (TypeError, ValueError):
            cost_tier = "unknown"
    elif is_cloud_tag or pid in _CLOUD_FREE_TIER_PROVIDERS or ":free" in lower_mid or lower_mid.endswith("-free"):
        cost_tier = "cloud_unverified_free"
    elif pid in _METERED_DEFAULT_PROVIDERS:
        cost_tier = "cloud_metered"

    supports_tools: bool | None = None
    if isinstance(raw_model, dict):
        caps = raw_model.get("capabilities")
        if isinstance(caps, dict) and "tools" in caps:
            supports_tools = bool(caps["tools"])
        elif "supports_tools" in raw_model:
            supports_tools = bool(raw_model["supports_tools"])

    tool_warning: str | None = None
    if lower_mid in _NON_TOOL_MODELS or supports_tools is False:
        supports_tools = False
        tool_warning = "Model lacks reliable tool calling for Hermes agentic tasks."

    verified_reachable: bool | None = None
    if is_local and installed_ollama_tags is not None and pid in {"ollama", "ollama-launch"}:
        verified_reachable = mid in installed_ollama_tags

    label = (
        str(raw_model.get("name") or raw_model.get("label") or mid)
        if isinstance(raw_model, dict)
        else mid
    )

    return HermesModelItem(
        id=mid,
        provider=provider_id,
        label=label,
        is_local=is_local,
        cost_tier=cost_tier,
        supports_tools=supports_tools,
        tool_calling_warning=tool_warning,
        verified_reachable=verified_reachable,
    )


async def _fetch_ollama_tags() -> set[str] | None:
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(2.0, connect=1.0)) as client:
            resp = await client.get("http://127.0.0.1:11434/api/tags")
            if resp.status_code != 200:
                return None
            data = resp.json()
            return {
                str(m.get("name") or m.get("model"))
                for m in data.get("models", [])
                if isinstance(m, dict) and (m.get("name") or m.get("model"))
            }
    except Exception:
        return None


class HermesClient:
    """Read-only Phase 1 broker for Hermes Gateway (:8642)."""

    def __init__(self, hermes_home: Path | None = None):
        self._hermes_home = hermes_home

    def _conn(self) -> dict[str, Any]:
        return load_hermes_connection_settings(self._hermes_home)

    def _base_url(self, conn: dict[str, Any]) -> str:
        return f"http://{conn['host']}:{conn['port']}"

    async def check_health(self) -> HermesHealthResponse:
        conn = self._conn()
        host, port = conn["host"], conn["port"]
        configured = bool(conn["enabled"] and conn["key_valid"])
        if not conn["enabled"]:
            return HermesHealthResponse(
                available=False,
                configured=False,
                reachable=False,
                hostname=host,
                port=port,
                error_code="not_configured",
                error="Hermes API server is not enabled (set API_SERVER_ENABLED=true and API_SERVER_KEY in Hermes .env).",
            )
        base_url = self._base_url(conn)

        timeout = httpx.Timeout(2.5, connect=1.5)
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                live_resp = await client.get(f"{base_url}/health")
                if live_resp.status_code != 200:
                    return HermesHealthResponse(
                        available=False,
                        configured=configured,
                        reachable=False,
                        hostname=host,
                        port=port,
                        error_code="gateway_unhealthy",
                        error=f"Hermes /health returned HTTP {live_resp.status_code}",
                    )
                live_data = live_resp.json()
                version = live_data.get("version")

                if not conn["key_valid"]:
                    return HermesHealthResponse(
                        available=False,
                        configured=False,
                        reachable=True,
                        authenticated=False,
                        hostname=host,
                        port=port,
                        version=version,
                        error_code="missing_api_key",
                        error="API_SERVER_KEY is missing or shorter than 16 characters in Hermes .env.",
                    )

                headers = {"Authorization": f"Bearer {conn['api_key']}"}
                det_resp, cap_resp = await asyncio.gather(
                    client.get(f"{base_url}/health/detailed", headers=headers),
                    client.get(f"{base_url}/v1/capabilities", headers=headers),
                )

                if det_resp.status_code in (401, 403) or cap_resp.status_code in (401, 403):
                    return HermesHealthResponse(
                        available=False,
                        configured=configured,
                        reachable=True,
                        authenticated=False,
                        hostname=host,
                        port=port,
                        version=version,
                        error_code="auth_rejected",
                        error="Hermes API server rejected API_SERVER_KEY.",
                    )

                det_data = det_resp.json() if det_resp.status_code == 200 else {}
                cap_data = cap_resp.json() if cap_resp.status_code == 200 else {}

                api_metrics = det_data.get("api_server") or {}
                readiness = det_data.get("readiness") or {}
                active_runs = int(
                    api_metrics.get("active_runs")
                    or det_data.get("active_runs")
                    or 0
                )

                return HermesHealthResponse(
                    available=True,
                    configured=True,
                    reachable=True,
                    authenticated=True,
                    hostname=host,
                    port=port,
                    version=det_data.get("version") or version,
                    gateway_state=det_data.get("gateway_state"),
                    readiness_status=det_data.get("status") or readiness.get("status"),
                    active_runs=active_runs,
                    active_agents=int(det_data.get("active_agents") or 0),
                    capabilities=cap_data.get("features") or {},
                )
        except (httpx.ConnectError, httpx.TimeoutException):
            err_code = "not_configured" if not configured else "gateway_unreachable"
            err_msg = (
                "Hermes API server is not enabled (set API_SERVER_ENABLED=true and API_SERVER_KEY in Hermes .env)."
                if not configured
                else f"Hermes Gateway not reachable at {host}:{port}."
            )
            return HermesHealthResponse(
                available=False,
                configured=configured,
                reachable=False,
                hostname=host,
                port=port,
                error_code=err_code,
                error=err_msg,
            )
        except Exception as exc:
            return HermesHealthResponse(
                available=False,
                configured=configured,
                reachable=False,
                hostname=host,
                port=port,
                error_code="probe_error",
                error=f"Hermes health check failed: {type(exc).__name__}",
            )

    async def list_models(
        self, *, refresh: bool = False, verify: bool = False
    ) -> HermesModelsResponse:
        conn = self._conn()
        if not conn["key_valid"]:
            raise PermissionError("Hermes API_SERVER_KEY is not configured.")

        base_url = self._base_url(conn)
        headers = {"Authorization": f"Bearer {conn['api_key']}"}
        params = {"refresh": "1" if refresh else "0", "include_unconfigured": "false"}

        async with httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=2.0)) as client:
            resp = await client.get(f"{base_url}/api/model/options", headers=headers, params=params)

        if resp.status_code in (401, 403):
            raise PermissionError("Hermes API server rejected API_SERVER_KEY.")
        if resp.status_code != 200:
            raise RuntimeError(f"Hermes /api/model/options returned HTTP {resp.status_code}")

        payload = resp.json()
        installed_tags = await _fetch_ollama_tags() if verify else None

        providers_out: list[HermesProviderItem] = []
        for row in payload.get("providers") or []:
            if not isinstance(row, dict):
                continue
            pid = str(row.get("slug") or row.get("id") or "unknown")
            pname = str(row.get("name") or pid)
            configured = bool(row.get("configured", True))
            if not configured:
                continue
            raw_models = row.get("models") or []
            models_out: list[HermesModelItem] = []
            for m in raw_models:
                if isinstance(m, str):
                    models_out.append(_classify_model(pid, m, m, installed_tags))
                elif isinstance(m, dict):
                    mid = str(m.get("id") or m.get("name") or "").strip()
                    if mid:
                        models_out.append(_classify_model(pid, mid, m, installed_tags))

            providers_out.append(
                HermesProviderItem(
                    id=pid,
                    name=pname,
                    configured=configured,
                    is_current=bool(row.get("is_current", False)),
                    models=models_out,
                )
            )

        return HermesModelsResponse(
            default_provider=payload.get("provider") or None,
            default_model=payload.get("model") or None,
            verified=verify,
            providers=providers_out,
        )

    def _locate_hermes_exe(self) -> Path | None:
        home = self._conn()["home"]
        candidates = [
            home / "bin" / ("hermes.exe" if sys.platform == "win32" else "hermes"),
        ]
        for cand in candidates:
            if cand.is_file():
                return cand
        return None

    async def start_gateway(self) -> HermesHealthResponse:
        """Start the existing Hermes Gateway service if configured, without altering Hermes configs."""
        current = await self.check_health()
        if current.available:
            return current

        conn = self._conn()
        if not (conn["enabled"] and conn["key_valid"]):
            return HermesHealthResponse(
                available=False,
                configured=False,
                reachable=current.reachable,
                hostname=conn["host"],
                port=conn["port"],
                error_code="not_configured",
                error="Cannot start: enable API_SERVER_ENABLED=true and set a >=16-char API_SERVER_KEY in Hermes .env first.",
            )

        if sys.platform == "win32":
            # On Windows, launch via Task Scheduler so Hermes_Gateway runs outside any Job Object
            try:
                proc = await asyncio.to_thread(
                    subprocess.run,
                    ["schtasks", "/Run", "/TN", "Hermes_Gateway"],
                    capture_output=True,
                    text=True,
                    timeout=10,
                    creationflags=0x08000000,  # CREATE_NO_WINDOW
                )
            except Exception as exc:
                return HermesHealthResponse(
                    available=False,
                    configured=True,
                    reachable=False,
                    hostname=conn["host"],
                    port=conn["port"],
                    error_code="gateway_start_failed",
                    error=f"Failed to invoke Hermes_Gateway Scheduled Task: {type(exc).__name__}",
                )

            if proc.returncode != 0:
                return HermesHealthResponse(
                    available=False,
                    configured=True,
                    reachable=False,
                    hostname=conn["host"],
                    port=conn["port"],
                    error_code="gateway_start_failed",
                    error="Hermes_Gateway Scheduled Task could not be started.",
                )
        else:
            exe = self._locate_hermes_exe()
            if exe is None:
                return HermesHealthResponse(
                    available=False,
                    configured=True,
                    reachable=False,
                    hostname=conn["host"],
                    port=conn["port"],
                    error_code="binary_not_found",
                    error="hermes executable not found in Hermes home.",
                )

            subprocess.Popen(
                [str(exe), "gateway", "start"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                stdin=subprocess.DEVNULL,
            )

        # Never report success merely because schtasks/spawn succeeded: verify actual API listener
        for _ in range(20):
            await asyncio.sleep(0.5)
            status = await self.check_health()
            if status.available:
                return status

        final_status = await self.check_health()
        if not final_status.available and not final_status.error_code:
            final_status.error_code = "gateway_start_timeout"
            final_status.error = "Hermes Gateway did not become reachable within 10 seconds."
        return final_status


hermes_client = HermesClient()
