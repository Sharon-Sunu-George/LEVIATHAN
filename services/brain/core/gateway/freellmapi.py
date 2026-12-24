"""FreeLLMAPI OpenAI-compatible provider adapter.

Reads the existing Windows DPAPI-protected unified API key from the user's
Claude Code secrets store (`%USERPROFILE%\\.claude\\secrets\\freellmapi.clixml`)
strictly in memory. Never duplicates, persists, logs, or returns the key.
"""

from __future__ import annotations

import json
import os
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, AsyncIterator

import httpx
from pydantic import BaseModel, Field

from core.gateway.base import BaseProvider, ChatRequest, StreamChunk

DEFAULT_FREELLMAPI_BASE_URL = "http://127.0.0.1:3001/v1"
FREELLMAPI_MODEL_PREFIX = "freellmapi:"


def default_dpapi_key_path() -> Path:
    """Resolve the existing DPAPI-protected FreeLLMAPI key path."""
    override = os.environ.get("FREELLMAPI_DPAPI_PATH")
    if override:
        return Path(override).expanduser()
    userprofile = os.environ.get("USERPROFILE") or str(Path.home())
    return Path(userprofile) / ".claude" / "secrets" / "freellmapi.clixml"


def _decrypt_dpapi_clixml(path: Path) -> str:
    """Decrypt a PowerShell Export-Clixml SecureString blob using Windows DPAPI."""
    if sys.platform != "win32":
        raise RuntimeError("Windows DPAPI decryption is only supported on Windows.")

    import ctypes
    import ctypes.wintypes as wt

    tree = ET.parse(path)
    root = tree.getroot()
    ss_hex = next(
        (el.text.strip() for el in root.iter() if el.tag.endswith("SS") and el.text and el.text.strip()),
        None,
    )
    if not ss_hex:
        raise RuntimeError("DPAPI credential file does not contain a SecureString element.")

    blob = bytes.fromhex(ss_hex)

    class DATA_BLOB(ctypes.Structure):
        _fields_ = [
            ("cbData", wt.DWORD),
            ("pbData", ctypes.POINTER(ctypes.c_char)),
        ]

    in_buf = ctypes.create_string_buffer(blob, len(blob))
    in_blob = DATA_BLOB(len(blob), in_buf)
    out_blob = DATA_BLOB()

    ok = ctypes.windll.crypt32.CryptUnprotectData(
        ctypes.byref(in_blob),
        None,
        None,
        None,
        None,
        0,
        ctypes.byref(out_blob),
    )
    if not ok:
        err_code = ctypes.GetLastError()
        raise RuntimeError(f"DPAPI decryption failed (Win32 error {err_code}).")

    try:
        raw = ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out_blob.pbData)

    key = raw.decode("utf-16le").strip()
    if not key:
        raise RuntimeError("Decrypted FreeLLMAPI key is empty.")
    return key


def load_freellmapi_key(dpapi_path: Path | None = None) -> str:
    """Load the FreeLLMAPI unified API key strictly in memory.

    Prefers `FREELLMAPI_API_KEY` env var when explicitly provided (e.g. tests),
    otherwise decrypts the existing Windows DPAPI clixml file in memory.
    """
    env_key = os.environ.get("FREELLMAPI_API_KEY")
    if env_key and env_key.strip():
        return env_key.strip()

    target = dpapi_path or default_dpapi_key_path()
    if not target.exists():
        raise FileNotFoundError(
            "FreeLLMAPI DPAPI credential file was not found."
        )
    return _decrypt_dpapi_clixml(target)


def _redact_secret(text: str, secret: str | None) -> str:
    if not secret or not text:
        return text
    return text.replace(secret, "[REDACTED]")


class FreeLLMAPIModelInfo(BaseModel):
    id: str
    name: str
    context_window: int | None = None
    available: bool = True
    unavailable_reason: str | None = None
    execution_status: str | None = None
    supports_tools: bool = False
    supports_stream: bool = False
    supports_reasoning: bool = False
    supported_parameters: list[str] = Field(default_factory=list)


class FreeLLMAPIModelsResponse(BaseModel):
    available: bool
    configured: bool
    base_url: str
    models: list[FreeLLMAPIModelInfo] = Field(default_factory=list)
    error: str | None = None


class FreeLLMAPIProvider(BaseProvider):
    """Adapter for local FreeLLMAPI OpenAI-compatible backend (default: http://127.0.0.1:3001/v1)."""

    def __init__(
        self,
        base_url: str | None = None,
        timeout: float = 120.0,
        dpapi_path: Path | None = None,
    ):
        resolved_url = base_url or os.environ.get("FREELLMAPI_BASE_URL") or DEFAULT_FREELLMAPI_BASE_URL
        self.base_url = resolved_url.rstrip("/")
        self.dpapi_path = dpapi_path
        self.timeout = httpx.Timeout(timeout, connect=5.0, read=timeout)

    def _get_auth_headers(self) -> tuple[dict[str, str], str]:
        key = load_freellmapi_key(self.dpapi_path)
        return {"Authorization": f"Bearer {key}"}, key

    def is_configured(self) -> bool:
        if os.environ.get("FREELLMAPI_API_KEY", "").strip():
            return True
        target = self.dpapi_path or default_dpapi_key_path()
        return target.exists()

    async def list_models(self, available_only: bool = True) -> FreeLLMAPIModelsResponse:
        """Query GET /models on FreeLLMAPI and return structured capability metadata."""
        try:
            headers, key = self._get_auth_headers()
        except Exception as exc:
            return FreeLLMAPIModelsResponse(
                available=False,
                configured=False,
                base_url=self.base_url,
                models=[],
                error=str(exc),
            )

        url = f"{self.base_url}/models"
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=3.0)) as client:
                response = await client.get(url, headers=headers)
        except Exception as exc:
            return FreeLLMAPIModelsResponse(
                available=False,
                configured=True,
                base_url=self.base_url,
                models=[],
                error=f"FreeLLMAPI unreachable: {_redact_secret(str(exc), key)}",
            )

        if response.status_code != 200:
            err_detail = _redact_secret(response.text[:300], key)
            return FreeLLMAPIModelsResponse(
                available=False,
                configured=True,
                base_url=self.base_url,
                models=[],
                error=f"FreeLLMAPI /models returned HTTP {response.status_code}: {err_detail}",
            )

        try:
            payload = response.json()
        except Exception as exc:
            return FreeLLMAPIModelsResponse(
                available=False,
                configured=True,
                base_url=self.base_url,
                models=[],
                error=f"Invalid JSON from FreeLLMAPI /models: {exc}",
            )

        raw_items = payload.get("data", []) if isinstance(payload, dict) else []
        models: list[FreeLLMAPIModelInfo] = []
        for item in raw_items:
            if not isinstance(item, dict):
                continue
            model_id = str(item.get("id") or "").strip()
            if not model_id:
                continue
            is_avail = bool(item.get("available", True))
            if available_only and not is_avail:
                continue

            params_raw = item.get("supported_parameters") or []
            params = [str(p) for p in params_raw if isinstance(p, str)]
            ctx = item.get("context_window") or item.get("context_length")
            ctx_int = int(ctx) if isinstance(ctx, (int, float)) else None

            models.append(
                FreeLLMAPIModelInfo(
                    id=model_id,
                    name=str(item.get("name") or model_id),
                    context_window=ctx_int,
                    available=is_avail,
                    unavailable_reason=item.get("unavailable_reason"),
                    execution_status=item.get("execution_status"),
                    supports_tools="tools" in params,
                    supports_stream="stream" in params,
                    supports_reasoning="reasoning_effort" in params,
                    supported_parameters=params,
                )
            )

        return FreeLLMAPIModelsResponse(
            available=True,
            configured=True,
            base_url=self.base_url,
            models=models,
            error=None,
        )

    async def stream_chat(self, request: ChatRequest) -> AsyncIterator[StreamChunk]:
        """Stream OpenAI-compatible chat completions from FreeLLMAPI."""
        headers, key = self._get_auth_headers()
        headers["Content-Type"] = "application/json"

        model_id = request.model
        if model_id.startswith(FREELLMAPI_MODEL_PREFIX):
            model_id = model_id[len(FREELLMAPI_MODEL_PREFIX):]

        payload: dict[str, Any] = {
            "model": model_id,
            "messages": [{"role": m.role, "content": m.content} for m in request.messages],
            "stream": True,
        }
        if request.temperature is not None:
            payload["temperature"] = request.temperature

        url = f"{self.base_url}/chat/completions"
        emitted_done = False

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                async with client.stream("POST", url, headers=headers, json=payload) as response:
                    if response.status_code != 200:
                        error_bytes = await response.aread()
                        err_text = _redact_secret(
                            error_bytes.decode("utf-8", errors="replace")[:500],
                            key,
                        )
                        raise RuntimeError(
                            f"FreeLLMAPI error (HTTP {response.status_code}): {err_text}"
                        )

                    content_type = response.headers.get("content-type", "").lower()
                    if "text/event-stream" not in content_type and "application/json" in content_type:
                        raw_body = await response.aread()
                        data = json.loads(raw_body.decode("utf-8", errors="replace"))
                        choices = data.get("choices") or []
                        content = ""
                        if choices and isinstance(choices[0], dict):
                            msg = choices[0].get("message") or {}
                            content = msg.get("content") or ""
                        if content:
                            yield StreamChunk(delta=content, done=False)
                        yield StreamChunk(delta="", done=True)
                        emitted_done = True
                        return

                    async for line in response.aiter_lines():
                        if not line:
                            continue
                        stripped = line.strip()
                        if not stripped.startswith("data:"):
                            continue
                        data_str = stripped[len("data:"):].strip()
                        if data_str == "[DONE]":
                            yield StreamChunk(delta="", done=True)
                            emitted_done = True
                            break
                        try:
                            event = json.loads(data_str)
                        except json.JSONDecodeError:
                            continue

                        if isinstance(event, dict) and event.get("error"):
                            err_obj = event["error"]
                            msg = err_obj.get("message") if isinstance(err_obj, dict) else str(err_obj)
                            raise RuntimeError(f"FreeLLMAPI stream error: {_redact_secret(str(msg), key)}")

                        choices = event.get("choices") if isinstance(event, dict) else None
                        if not choices or not isinstance(choices[0], dict):
                            continue
                        choice = choices[0]
                        delta_obj = choice.get("delta") or {}
                        text_delta = delta_obj.get("content") or ""
                        finish_reason = choice.get("finish_reason")
                        is_done = finish_reason is not None and finish_reason != ""

                        if text_delta:
                            yield StreamChunk(delta=text_delta, done=False)
                        if is_done:
                            yield StreamChunk(delta="", done=True)
                            emitted_done = True
                            break

            if not emitted_done:
                yield StreamChunk(delta="", done=True)
        except RuntimeError:
            raise
        except Exception as exc:
            raise RuntimeError(
                f"FreeLLMAPI request failed: {_redact_secret(str(exc), key)}"
            ) from None
