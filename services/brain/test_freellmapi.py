"""Unit and live verification tests for FreeLLMAPI integration."""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from core.gateway import (
    ChatMessage,
    ChatRequest,
    FreeLLMAPIProvider,
    OllamaProvider,
    gateway,
)
from core.gateway.freellmapi import _redact_secret, load_freellmapi_key


def test_router_and_redaction():
    p_free = gateway.get_provider_for_model("freellmapi:gemini-3.5-flash-lite")
    assert isinstance(p_free, FreeLLMAPIProvider), "Expected FreeLLMAPIProvider for freellmapi: prefix"

    p_local = gateway.get_provider_for_model("qwen3.5:4b")
    assert isinstance(p_local, OllamaProvider), "Expected OllamaProvider for local model"

    assert _redact_secret("bad key=secret123 here", "secret123") == "bad key=[REDACTED] here"
    print("[PASS] router_and_redaction")


async def test_live_models_and_personal_generation():
    key = load_freellmapi_key()
    assert len(key) > 10, "DPAPI key should be non-empty"
    print(f"[PASS] dpapi_key_loaded (len={len(key)}, value not printed)")

    provider = gateway.get_provider("freellmapi")
    assert isinstance(provider, FreeLLMAPIProvider)

    resp = await provider.list_models(available_only=True)
    assert resp.available, f"FreeLLMAPI /models unavailable: {resp.error}"
    assert len(resp.models) > 0, "Expected at least one available FreeLLMAPI model"
    print(f"[PASS] live_models_discovered count={len(resp.models)}")

    # Pick a ready, streaming-capable model (prefer gemini-3.5-flash-lite for fast test)
    preferred = [
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
        "gemini-flash-lite",
        "gemini-3.5-flash",
    ]
    model_ids = {m.id: m for m in resp.models}
    chosen_id = next(
        (pid for pid in preferred if pid in model_ids and model_ids[pid].execution_status == "ready"),
        next((m.id for m in resp.models if m.execution_status == "ready" and m.supports_stream), resp.models[0].id),
    )

    req = ChatRequest(
        model=f"freellmapi:{chosen_id}",
        messages=[ChatMessage(role="user", content="Reply with exactly: OK")],
        temperature=0.0,
    )

    chunks: list[str] = []
    saw_done = False
    async for ch in provider.stream_chat(req):
        if ch.delta:
            chunks.append(ch.delta)
        if ch.done:
            saw_done = True

    full_text = "".join(chunks).strip()
    assert saw_done, "Expected stream done=True"
    assert len(full_text) > 0, "Expected non-empty response from FreeLLMAPI"
    print(f"[PASS] personal_mode_live_generation model=freellmapi:{chosen_id} reply={full_text!r}")


if __name__ == "__main__":
    test_router_and_redaction()
    asyncio.run(test_live_models_and_personal_generation())
    print("ALL FREELLMAPI TESTS PASSED.")
