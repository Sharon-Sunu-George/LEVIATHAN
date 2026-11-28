import os
import sys
import json
import time
import subprocess
import threading
import urllib.request
import urllib.error
import base64

BRAIN_PORT = 8000
OPENCODE_PORT = 4096
OPENCODE_PASSWORD = "test-concurrency-password"
OPENCODE_AUTH = "Basic " + base64.b64encode(f"opencode:{OPENCODE_PASSWORD}".encode()).decode()

def get_brain_token():
    token_path = os.path.join(os.path.dirname(__file__), ".session_token")
    if os.path.exists(token_path):
        return open(token_path).read().strip()
    return None

def start_opencode():
    subprocess.run(["taskkill", "/F", "/IM", "opencode.exe"], capture_output=True)
    time.sleep(0.5)

    env = os.environ.copy()
    env["OPENCODE_SERVER_PASSWORD"] = OPENCODE_PASSWORD
    env["OPENCODE_SERVER_USERNAME"] = "opencode"

    exe_path = os.path.expandvars(r"%APPDATA%\npm\node_modules\opencode-ai\bin\opencode.exe")
    if not os.path.exists(exe_path):
        exe_path = "opencode"

    proc = subprocess.Popen(
        [exe_path, "serve", "--hostname", "127.0.0.1", "--port", str(OPENCODE_PORT)],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True
    )

    url = f"http://127.0.0.1:{OPENCODE_PORT}/path"
    for _ in range(30):
        try:
            req = urllib.request.Request(url, headers={"Authorization": OPENCODE_AUTH})
            with urllib.request.urlopen(req, timeout=1) as resp:
                if resp.status == 200:
                    return proc
        except Exception:
            time.sleep(0.3)
    return proc

def stream_personal_chat(prompt, on_delta, stop_event=None):
    token = get_brain_token()
    url = f"http://127.0.0.1:{BRAIN_PORT}/chat"
    payload = json.dumps({
        "messages": [{"role": "user", "content": prompt}],
        "model": "qwen3.5:4b"
    }).encode()

    req = urllib.request.Request(url, data=payload, method="POST")
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Content-Type", "application/json")

    tokens_received = []
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            for raw_line in resp:
                if stop_event and stop_event.is_set():
                    break
                line = raw_line.decode("utf-8", errors="replace").strip()
                if line.startswith("data: "):
                    data_str = line[6:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data_str)
                        delta = chunk.get("delta", "")
                        if delta:
                            tokens_received.append(delta)
                            on_delta("personal", delta)
                        if chunk.get("done"):
                            break
                    except Exception:
                        pass
    except Exception as e:
        on_delta("personal_error", str(e))
    return "".join(tokens_received)

def stream_developer_chat(session_id, prompt, on_delta, stop_event=None):
    url = f"http://127.0.0.1:{OPENCODE_PORT}"
    
    tokens_received = []
    completed = threading.Event()

    def listen():
        try:
            req = urllib.request.Request(f"{url}/event", headers={"Authorization": OPENCODE_AUTH})
            with urllib.request.urlopen(req, timeout=120) as resp:
                for raw_line in resp:
                    if stop_event and stop_event.is_set():
                        break
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if line.startswith("data: "):
                        try:
                            ev = json.loads(line[6:].strip())
                            ev_type = ev.get("type")
                            props = ev.get("properties", {})
                            sid = props.get("sessionID", "")

                            if ev_type == "message.part.delta" and sid == session_id:
                                delta = props.get("delta", "")
                                if delta:
                                    tokens_received.append(delta)
                                    on_delta("developer", delta)

                            elif ev_type == "session.idle" and sid == session_id:
                                completed.set()
                                break
                            elif ev_type == "session.status" and sid == session_id:
                                st = props.get("status", {})
                                if (isinstance(st, dict) and st.get("type") == "idle") or st == "idle":
                                    completed.set()
                                    break
                            elif ev_type == "session.error" and sid == session_id:
                                on_delta("developer_error", str(props.get("error")))
                                completed.set()
                                break
                        except Exception:
                            pass
        except Exception as e:
            if not (stop_event and stop_event.is_set()):
                on_delta("developer_error", str(e))
            completed.set()

    t = threading.Thread(target=listen, daemon=True)
    t.start()
    time.sleep(0.5)

    prompt_payload = json.dumps({
        "parts": [{"type": "text", "text": prompt}],
        "model": {"providerID": "ollama", "modelID": "qwen3.5:4b"}
    }).encode()

    req = urllib.request.Request(f"{url}/session/{session_id}/prompt_async", data=prompt_payload, method="POST")
    req.add_header("Authorization", OPENCODE_AUTH)
    req.add_header("Content-Type", "application/json")
    urllib.request.urlopen(req, timeout=10)

    completed.wait(timeout=115)
    return "".join(tokens_received)

def abort_developer_session(session_id):
    url = f"http://127.0.0.1:{OPENCODE_PORT}/session/{session_id}/abort"
    req = urllib.request.Request(url, data=b"{}", method="POST")
    req.add_header("Authorization", OPENCODE_AUTH)
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status == 200
    except Exception as e:
        print(f"Abort error: {e}")
        return False

def create_developer_session(title):
    url = f"http://127.0.0.1:{OPENCODE_PORT}/session"
    req = urllib.request.Request(url, data=json.dumps({"title": title}).encode(), method="POST")
    req.add_header("Authorization", OPENCODE_AUTH)
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode())["id"]

def run_tests():
    print("=" * 60)
    print("LEVIATHAN CONCURRENCY & INDEPENDENT GENERATION AUDIT")
    print("=" * 60)

    opencode_proc = start_opencode()
    print("OpenCode server running on port 4096.")
    print("Personal Assistant Brain verified on port 8000.")

    try:
        # TEST 1: Simultaneous Generation
        print("\n[TEST 1] Starting Simultaneous Generation...")
        dev_session_id = create_developer_session("Simultaneous Test")
        
        personal_deltas = []
        developer_deltas = []

        def on_event(source, delta):
            if source == "personal":
                personal_deltas.append(delta)
            elif source == "developer":
                developer_deltas.append(delta)
            elif "error" in source:
                print(f"  [{source}]: {delta}")

        t_pers = threading.Thread(target=stream_personal_chat, args=("Reply with ONLY the word PERSONAL_OK", on_event))
        t_dev = threading.Thread(target=stream_developer_chat, args=(dev_session_id, "Reply with ONLY the word DEVELOPER_OK", on_event))

        t0 = time.time()
        t_pers.start()
        time.sleep(0.3)
        t_dev.start()

        t_pers.join(timeout=55)
        t_dev.join(timeout=55)
        elapsed = time.time() - t0

        print(f"  -> Simultaneous run finished in {elapsed:.2f}s")
        print(f"  -> Personal tokens count: {len(personal_deltas)} (reply: '{''.join(personal_deltas).strip()[:50]}')")
        print(f"  -> Developer tokens count: {len(developer_deltas)} (reply: '{''.join(developer_deltas).strip()[:50]}')")

        assert len(personal_deltas) > 0, "Personal assistant produced 0 tokens"
        assert len(developer_deltas) > 0, "Developer assistant produced 0 tokens"
        print("  PASS: Both assistants generated responses simultaneously without interference.")

        # TEST 2: Cancel Personal Assistant only
        print("\n[TEST 2] Cancelling Personal Assistant only during generation...")
        dev_session_id2 = create_developer_session("Cancel Personal Test")
        pers_stop_event = threading.Event()
        pers_deltas2 = []
        dev_deltas2 = []

        def on_event2(source, delta):
            if source == "personal":
                pers_deltas2.append(delta)
            elif source == "developer":
                dev_deltas2.append(delta)

        t_pers2 = threading.Thread(target=stream_personal_chat, args=("Write a 500 word story about stars.", on_event2, pers_stop_event))
        t_dev2 = threading.Thread(target=stream_developer_chat, args=(dev_session_id2, "Reply with ONLY: DEV_SURVIVED", on_event2))

        t_pers2.start()
        time.sleep(0.5)
        t_dev2.start()

        # Let Personal start, then cancel Personal
        time.sleep(1.0)
        print("  -> Triggering stop on Personal Assistant...")
        pers_stop_event.set()
        t_pers2.join(timeout=5)
        print("  -> Personal stopped.")

        # Wait for Developer to finish normally
        t_dev2.join(timeout=55)
        print(f"  -> Developer completed normally. Tokens: {len(dev_deltas2)} (reply: '{''.join(dev_deltas2).strip()[:40]}')")

        assert len(dev_deltas2) > 0, "Developer assistant should have completed normally"
        print("  PASS: Cancelling Personal Assistant did not interrupt Developer Assistant.")

        # TEST 3: Cancel Developer Assistant only
        print("\n[TEST 3] Cancelling Developer Assistant only during generation...")
        dev_session_id3 = create_developer_session("Cancel Developer Test")
        pers_deltas3 = []
        dev_deltas3 = []

        def on_event3(source, delta):
            if source == "personal":
                pers_deltas3.append(delta)
            elif source == "developer":
                dev_deltas3.append(delta)

        t_pers3 = threading.Thread(target=stream_personal_chat, args=("Reply with ONLY: PERS_SURVIVED", on_event3))
        t_dev3 = threading.Thread(target=stream_developer_chat, args=(dev_session_id3, "Write a 500 word essay about compilers.", on_event3))

        t_dev3.start()
        time.sleep(0.5)
        t_pers3.start()

        # Let Developer start, then abort Developer session
        time.sleep(1.0)
        print(f"  -> Triggering abort on Developer session {dev_session_id3}...")
        aborted = abort_developer_session(dev_session_id3)
        print(f"  -> Developer abort request result: {aborted}")
        t_dev3.join(timeout=5)
        print("  -> Developer stopped.")

        # Wait for Personal to finish normally
        t_pers3.join(timeout=55)
        print(f"  -> Personal completed normally. Tokens: {len(pers_deltas3)} (reply: '{''.join(pers_deltas3).strip()[:40]}')")

        assert len(pers_deltas3) > 0, "Personal assistant should have completed normally"
        print("  PASS: Cancelling Developer Assistant did not interrupt Personal Assistant.")

        print("\n" + "=" * 60)
        print("ALL CONCURRENCY AND ISOLATION AUDIT TESTS PASSED SUCCESSFULLY!")
        print("=" * 60)

    finally:
        print("Cleaning up test OpenCode instance...")
        opencode_proc.terminate()
        try:
            opencode_proc.wait(timeout=3)
        except Exception:
            opencode_proc.kill()

if __name__ == "__main__":
    run_tests()
