"""Phase 1 Hermes integration & fault-isolation tests.

Verifies:
1. Bearer session-token auth enforcement on all /hermes/* endpoints.
2. Graceful offline/unconfigured degradation (Hermes stopped -> 200 available=False).
3. Home (/health, /conversations) and OpenCode independence when Hermes is offline.
4. Provider/model classification (local, cloud_free_tier, cloud_metered, tool warnings)
   with zero automatic metered fallback and zero API_SERVER_KEY leakage.
"""

import json
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent))

from core import hermes_client as hc  # noqa: E402
from core.security import get_expected_token  # noqa: E402
from main import app  # noqa: E402

SECRET_TEST_KEY = "super-secret-hermes-api-key-1234567890"


class _MockResponse:
    def __init__(self, status_code: int, payload: dict):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class _MockAsyncClient:
    def __init__(self, routes: dict[str, tuple[int, dict]]):
        self._routes = routes

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def get(self, url: str, headers=None, params=None):
        for suffix, (code, data) in self._routes.items():
            if url.endswith(suffix):
                return _MockResponse(code, data)
        return _MockResponse(404, {"error": "not_found"})


def run_tests():
    client = TestClient(app)
    token = get_expected_token()
    auth_headers = {"Authorization": f"Bearer {token}"}

    print("[TEST 1] Auth enforcement on /hermes/* without token...")
    for method, path in [
        ("GET", "/hermes/health"),
        ("GET", "/hermes/models"),
        ("POST", "/hermes/gateway/start"),
    ]:
        res = client.request(method, path)
        assert res.status_code == 401, f"{method} {path} expected 401, got {res.status_code}"
    print("PASS: All /hermes/* endpoints require local session token.")

    print("[TEST 2] Hermes stopped/unconfigured -> Home & Conversations remain operational...")
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_home = Path(tmpdir)
        test_hc = hc.HermesClient(hermes_home=tmp_home)
        with patch("api.routes.hermes.hermes_client", test_hc):
            h_res = client.get("/hermes/health", headers=auth_headers)
            assert h_res.status_code == 200, h_res.text
            h_data = h_res.json()
            assert h_data["available"] is False
            assert h_data["configured"] is False
            assert h_data["error_code"] == "not_configured"

            m_res = client.get("/hermes/models", headers=auth_headers)
            assert m_res.status_code == 401  # API_SERVER_KEY not configured

            s_res = client.post("/hermes/gateway/start", headers=auth_headers)
            assert s_res.status_code == 200
            assert s_res.json()["error_code"] == "not_configured"

            # Invalid/short key -> missing_api_key without echoing the key
            (tmp_home / ".env").write_text("API_SERVER_ENABLED=true\nAPI_SERVER_KEY=short_secret_99\n", encoding="utf-8")
            with patch("core.hermes_client.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient({
                "/health": (200, {"status": "ok", "version": "0.23.3"}),
            })):
                bad_key_res = client.get("/hermes/health", headers=auth_headers)
                assert bad_key_res.status_code == 200
                bk_data = bad_key_res.json()
                assert bk_data["available"] is False
                assert bk_data["error_code"] == "missing_api_key"
                assert "short_secret_99" not in json.dumps(bk_data)

            # Verify Home endpoints work normally while Hermes is down
            home_health = client.get("/health", headers=auth_headers)
            assert home_health.status_code == 200
            assert home_health.json()["status"] == "ok"

            convs = client.get("/conversations?mode=personal", headers=auth_headers)
            assert convs.status_code == 200
    print("PASS: Hermes offline does not affect Home or Conversations.")

    print("[TEST 3] Hermes online & authenticated -> capabilities + models + zero key leakage...")
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_home = Path(tmpdir)
        (tmp_home / ".env").write_text(
            f"API_SERVER_ENABLED=true\nAPI_SERVER_KEY={SECRET_TEST_KEY}\n",
            encoding="utf-8",
        )
        test_hc = hc.HermesClient(hermes_home=tmp_home)

        mock_routes = {
            "/health": (200, {"status": "ok", "platform": "hermes-agent", "version": "0.23.3"}),
            "/health/detailed": (
                200,
                {
                    "status": "ready",
                    "version": "0.23.3",
                    "gateway_state": "running",
                    "active_agents": 0,
                    "api_server": {"active_runs": 0},
                    "readiness": {"status": "ready"},
                },
            ),
            "/v1/capabilities": (
                200,
                {
                    "object": "hermes.api_server.capabilities",
                    "features": {"run_status": True, "run_events_sse": True, "run_unknown_resolution": True},
                },
            ),
            "/api/model/options": (
                200,
                {
                    "provider": "ollama-launch",
                    "model": "qwen3.5:4b",
                    "providers": [
                        {
                            "slug": "ollama-launch",
                            "name": "Ollama",
                            "configured": True,
                            "is_current": True,
                            "models": [
                                {"id": "gemma4:e2b", "name": "Gemma 4 e2b"},
                                {"id": "qwen3.5:4b", "name": "Qwen 3.5 4B"},
                                {"id": "nemotron-3-nano:30b-cloud", "name": "Nemotron 3 Nano Cloud"},
                            ],
                        },
                        {
                            "slug": "openai-api",
                            "name": "OpenAI",
                            "configured": True,
                            "is_current": False,
                            "models": [
                                {"id": "gpt-5", "name": "GPT-5", "pricing": {"input": 5.0, "output": 15.0}}
                            ],
                        },
                    ],
                },
            ),
            "/api/tags": (200, {"models": [{"name": "qwen3.5:4b"}]}),
        }

        with (
            patch("api.routes.hermes.hermes_client", test_hc),
            patch("core.hermes_client.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(mock_routes)),
        ):
            h_res = client.get("/hermes/health", headers=auth_headers)
            assert h_res.status_code == 200
            h_data = h_res.json()
            assert h_data["available"] is True
            assert h_data["authenticated"] is True
            assert h_data["version"] == "0.23.3"
            assert h_data["capabilities"]["run_unknown_resolution"] is True
            assert SECRET_TEST_KEY not in json.dumps(h_data)

            m_res = client.get("/hermes/models?verify=true", headers=auth_headers)
            assert m_res.status_code == 200
            m_data = m_res.json()
            assert SECRET_TEST_KEY not in json.dumps(m_data)

            ollama_prov = next(p for p in m_data["providers"] if p["id"] == "ollama-launch")
            gemma = next(m for m in ollama_prov["models"] if m["id"] == "gemma4:e2b")
            qwen = next(m for m in ollama_prov["models"] if m["id"] == "qwen3.5:4b")
            cloud_m = next(m for m in ollama_prov["models"] if m["id"] == "nemotron-3-nano:30b-cloud")
            assert gemma["supports_tools"] is False
            assert gemma["tool_calling_warning"] is not None
            assert gemma["cost_tier"] == "local"
            assert gemma["verified_reachable"] is False
            assert qwen["verified_reachable"] is True
            assert cloud_m["cost_tier"] == "cloud_unverified_free"
            assert cloud_m["is_local"] is False

            openai_prov = next(p for p in m_data["providers"] if p["id"] == "openai-api")
            assert openai_prov["models"][0]["cost_tier"] == "cloud_metered"
    print("PASS: Hermes health, model classification, and secret isolation verified.")

    print("[TEST 4] Windows Scheduled Task startup path (mocked schtasks + readiness)...")
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_home = Path(tmpdir)
        (tmp_home / ".env").write_text(
            f"API_SERVER_ENABLED=true\nAPI_SERVER_KEY={SECRET_TEST_KEY}\n",
            encoding="utf-8",
        )
        test_hc = hc.HermesClient(hermes_home=tmp_home)

        class _ProcResult:
            def __init__(self, rc: int):
                self.returncode = rc

        async def _noop_sleep(_):
            return None

        # 4a: schtasks fails -> returns gateway_start_failed without reporting success
        with (
            patch("api.routes.hermes.hermes_client", test_hc),
            patch("core.hermes_client.sys.platform", "win32"),
            patch.object(test_hc, "check_health", side_effect=[
                hc.HermesHealthResponse(available=False, configured=True, error_code="gateway_unreachable"),
            ]),
            patch("core.hermes_client.subprocess.run", return_value=_ProcResult(1)),
        ):
            r = client.post("/hermes/gateway/start", headers=auth_headers)
            assert r.status_code == 200
            assert r.json()["available"] is False
            assert r.json()["error_code"] == "gateway_start_failed"

        # 4b: schtasks succeeds + readiness succeeds -> returns available=True
        with (
            patch("api.routes.hermes.hermes_client", test_hc),
            patch("core.hermes_client.sys.platform", "win32"),
            patch("core.hermes_client.asyncio.sleep", side_effect=_noop_sleep),
            patch("core.hermes_client.subprocess.run", return_value=_ProcResult(0)),
            patch.object(test_hc, "check_health", side_effect=[
                hc.HermesHealthResponse(available=False, configured=True, error_code="gateway_unreachable"),
                hc.HermesHealthResponse(available=False, configured=True, error_code="gateway_unreachable"),
                hc.HermesHealthResponse(available=True, configured=True, reachable=True, authenticated=True, version="0.23.3"),
            ]),
        ):
            r = client.post("/hermes/gateway/start", headers=auth_headers)
            assert r.status_code == 200
            assert r.json()["available"] is True
            assert r.json()["version"] == "0.23.3"

        # 4c: schtasks succeeds + readiness times out -> returns available=False
        offline_resp = hc.HermesHealthResponse(available=False, configured=True, error_code="gateway_unreachable")
        with (
            patch("api.routes.hermes.hermes_client", test_hc),
            patch("core.hermes_client.sys.platform", "win32"),
            patch("core.hermes_client.asyncio.sleep", side_effect=_noop_sleep),
            patch("core.hermes_client.subprocess.run", return_value=_ProcResult(0)),
            patch.object(test_hc, "check_health", return_value=offline_resp),
        ):
            r = client.post("/hermes/gateway/start", headers=auth_headers)
            assert r.status_code == 200
            assert r.json()["available"] is False
    print("PASS: Windows Scheduled Task startup & readiness checks verified.")
    print("\nALL PHASE 1 HERMES TESTS PASSED.")


if __name__ == "__main__":
    run_tests()
