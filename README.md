# LEVIATHAN

A local-first desktop AI workbench built with **Tauri 2**, **React 19**, **FastAPI**, and **SQLite** — unifying personal chat, an integrated coding IDE, and supervised autonomous agents under one roof.

> **Design Principles:** Local-first · Fault-isolated runtimes · Backend-only credentials · Explicit cost tiers · No silent fallbacks to metered APIs.

---

## Three-Mode Workbench

| Mode | Runtime | Purpose |
| :--- | :--- | :--- |
| **Personal** | FastAPI Brain (`:8000`) | Natural conversation, persistent SQLite history, configurable LEVIATHAN persona, mood-reactive companion orb (`LeviCompanion`). |
| **Developer** | OpenCode (`:4096`) | Full IDE workspace with Monaco editor, diff viewer, integrated PTY terminal, repository explorer, and coding agent with tool approvals. |
| **Agent** | Hermes Gateway (`:8642`) via FastAPI broker | Supervised autonomous task runs, live SSE event timeline, independent permission audit log, and explicit `Once` / `Deny` approval controls. |

Switching tabs preserves active sessions and streams. If **OpenCode** or **Hermes** is offline, **Personal** mode continues working normally.

---

## Architecture

```mermaid
flowchart LR
    UI["React 19 + TypeScript UI<br/>(Personal · Developer · Agent)"]
    Tauri["Tauri 2 Rust Shell<br/>(IPC, PTY, FS, DPAPI loader)"]
    Brain["FastAPI Brain<br/>127.0.0.1:8000"]
    DB[("SQLite<br/>data/leviathan.db")]
    Ollama["Ollama<br/>127.0.0.1:11434"]
    FreeLLM["FreeLLMAPI<br/>127.0.0.1:3001/v1"]
    OpenCode["OpenCode Server<br/>127.0.0.1:4096"]
    Hermes["Hermes Gateway v0.23.3<br/>127.0.0.1:8642"]

    UI <--> Tauri
    Tauri <--> Brain
    Tauri <--> OpenCode
    Brain <--> DB
    Brain <--> Ollama
    Brain <--> FreeLLM
    Brain <--> Hermes
    OpenCode -.-> Ollama
    OpenCode -.-> FreeLLM
```

- **Single Broker for Hermes:** FastAPI is the sole HTTP/SSE broker between LEVIATHAN and Hermes. `API_SERVER_KEY` never enters the React WebView, Tauri logs, or client storage.
- **In-Memory DPAPI Reuse:** FreeLLMAPI's unified API key is decrypted strictly in memory via Win32 `CryptUnprotectData` (`LocalFree` called immediately after decoding). It is never duplicated, written to config files, or logged.
- **Zero-Touch OpenCode Config:** LEVIATHAN injects `FREELLMAPI_API_KEY` and merged `OPENCODE_CONFIG_CONTENT` into the spawned OpenCode process at runtime without modifying `~/.config/opencode/opencode.jsonc`.

---

## Key Features

### Multi-Provider Model Gateway
- **Ollama (Local):** Low-latency local models (`qwen3.5:4b`, `gemma4:e2b`, `hermes3:3b`, and any installed model discovered dynamically).
- **FreeLLMAPI (OpenAI-compatible):** Dynamic discovery from `/v1/models` with real capability flags (`tools`, `reasoning`, `stream`, context window, and `execution_status`). Available in both **Personal** (`freellmapi:<id>`) and **Developer** (`freellmapi/<id>`) modes independently.
- **OpenCode Models:** Full access to configured OpenCode cloud/local models with tool-calling support.
- **Hermes Models:** Discovered via `/hermes/models` with explicit cost tiers (`local`, `cloud_unverified_free`, `cloud_metered`, `unknown`).

### Upgraded Model Selector (`AIModelSelector`)
- Compact searchable popover (by friendly name, model ID, or provider).
- Dynamic provider tabs: **All**, **FreeLLMAPI**, **Ollama**, **OpenCode** (plus any future provider).
- Metadata-driven categories: **All**, **Recommended**, **Fast**, **Coding**, **Reasoning**, **Long Context**.
- **Pinned (favourites)** persisted across restarts via `localStorage`.
- **Recent models** tracked independently per mode (`personal`, `developer`, `agent`).
- Unavailable models hidden by default with an on-demand toggle to inspect them.
- Built-in **Sync** action and per-model effort track.

### Hermes Agent Integration (Phased & Supervised)
- **Phase 1 — Gateway Connectivity:** Health probe, capability discovery, model discovery with cost tiers, Settings/StatusBar health indicators, and Windows Scheduled Task startup (`schtasks /Run /TN Hermes_Gateway`).
- **Phase 2A — Dedicated Agent Screen:** Independent **Agent** tab in the top `SplitNav` (equal-width 3-column pill) with gateway status, model selector, and capabilities view.
- **Phase 2B — Supervised Runs & Approvals:** FastAPI broker endpoints for `/hermes/sessions`, `/hermes/runs`, `/hermes/runs/{id}/events` (SSE), `/hermes/runs/{id}/stop`, `/hermes/runs/{id}/approval` (**`Once` / `Deny` only**), and `/hermes/audit`. Independent `hermes_audit_log` SQLite table with no cascading foreign keys so session deletion never erases audit records.
- **Phase 2C — Windows OS Isolation *(in progress)*:** Dedicated non-admin `HermesAgent` local account, locked-down `C:\HermesWorkspace` (`Modify` only for `HermesAgent`), explicit NTFS Deny rules on sensitive user directories (`Levi_AI`, `.claude`, `Documents`, `Desktop`, `Downloads`), and isolated runtime/credentials under `C:\HermesWorkspace\.hermes`.

---

## Roadmap

### Completed
- [x] **Core Scaffolding & Auth:** FastAPI Brain bound to `127.0.0.1:8000` with ACL-restricted local session token authentication.
- [x] **Model Gateway:** `BaseProvider` router with `OllamaProvider` and `FreeLLMAPIProvider` (SSE streaming + DPAPI auth + secret redaction).
- [x] **SQLite Persistence:** Conversations, messages, deterministic sequencing, WAL mode, and idempotency in `data/leviathan.db`.
- [x] **Configurable Persona & Companion:** Dedicated `core/persona.py` identity and animated `LeviCompanion` orb.
- [x] **Developer IDE Mode:** Managed OpenCode server lifecycle, Monaco editor & diff review, file explorer, PTY terminal, and tool approvals.
- [x] **Searchable Model Selector:** Provider tabs, real-metadata categories, favourites, per-mode recents, and availability filtering.
- [x] **Hermes Phase 1 & 2A/2B:** Gateway connectivity, Scheduled Task startup fix, dedicated Agent workspace, supervised runs, SSE timeline, `Once`/`Deny` approvals, and independent audit log.

### In Progress / Planned
- [ ] **Hermes Phase 2C Finalization:** Complete cold-start verification of `Hermes_Gateway` running under the isolated `HermesAgent` account from `C:\HermesWorkspace\.hermes`.
- [ ] **Recovery & Resilience Testing:** Acceptance tests for app close during a run, FastAPI restart mid-run, SSE reconnect, and Hermes restart with a pending approval.
- [ ] **Read-Only Memory & Skills Viewer:** Browse Hermes memory and installed skills directly from the Agent workspace sidebar.
- [ ] **Expanded Approval Policies:** Evaluate `Session` / `Always` approval options only after `Once` / `Deny` and OS isolation pass all security checks.
- [ ] **Voice & Desktop Automation:** Optional voice capture/TTS pipeline and supervised desktop actions.

---

## Repository Structure

```text
Levi_AI/
├── apps/                                # Tauri 2 + React 19 + TypeScript desktop app
│   ├── src/
│   │   ├── components/
│   │   │   ├── agent/
│   │   │   │   └── AgentWorkspace.tsx   # Dedicated Hermes Agent workspace (Phase 2B)
│   │   │   ├── chat/
│   │   │   │   ├── ChatContainer.tsx    # Personal AI chat & history sidebar
│   │   │   │   └── MarkdownRenderer.tsx # Rich markdown rendering
│   │   │   ├── developer/
│   │   │   │   ├── DeveloperWorkspace.tsx # OpenCode IDE agent & sessions
│   │   │   │   ├── IdeEditorPane.tsx    # Monaco editor & diff tabs
│   │   │   │   ├── IdeExplorerSidebar.tsx # Workspace file tree
│   │   │   │   └── IdeTerminalView.tsx  # Interactive PTY terminal
│   │   │   ├── kokonutui/
│   │   │   │   ├── ai-model-selector.tsx # Searchable multi-provider model picker
│   │   │   │   ├── ai-input-selector.tsx # Chat composer & attachments
│   │   │   │   └── split-nav.tsx        # Equal-width 3-mode switcher
│   │   │   ├── layout/                  # Titlebar, StatusBar, SettingsDrawer, RightInspector
│   │   │   └── personal/
│   │   │       └── LeviCompanion.tsx    # Animated mood-reactive orb
│   │   ├── lib/
│   │   │   └── chatApi.ts               # Typed Tauri invoke & Channel wrappers
│   │   └── App.tsx                      # Root workbench shell (Personal · Developer · Agent)
│   └── src-tauri/
│       └── src/
│           ├── backend.rs               # Python Brain child process manager
│           ├── commands.rs              # Native Tauri IPC & SSE bridges
│           ├── freellmapi.rs            # Win32 DPAPI loader & OpenCode config injector
│           ├── fs_commands.rs           # Sandboxed workspace filesystem commands
│           ├── opencode.rs              # OpenCode server lifecycle manager
│           ├── opencode_client.rs       # OpenCode HTTP/SSE client
│           ├── pty_commands.rs          # Interactive PTY terminal bridge
│           ├── token.rs                 # Local session token resolver
│           └── lib.rs                   # App initialization & shutdown hooks
├── services/
│   └── brain/                           # Python FastAPI backend (127.0.0.1:8000)
│       ├── api/
│       │   ├── dependencies/auth.py     # Bearer token verification
│       │   └── routes/
│       │       ├── health.py            # /health
│       │       ├── chat.py              # /chat (SSE streaming)
│       │       ├── conversations.py     # /conversations CRUD
│       │       ├── freellmapi.py        # /freellmapi/models
│       │       └── hermes.py            # /hermes/* broker (health, models, runs, approvals, audit)
│       ├── core/
│       │   ├── gateway/
│       │   │   ├── base.py              # BaseProvider interface
│       │   │   ├── ollama.py            # OllamaProvider adapter
│       │   │   ├── freellmapi.py        # FreeLLMAPIProvider (DPAPI + OpenAI SSE)
│       │   │   └── router.py            # Provider registry & model routing
│       │   ├── hermes_client.py         # Hermes Gateway client & Scheduled Task starter
│       │   ├── hermes_audit.py          # Independent SQLite audit log
│       │   ├── memory.py                # SQLite conversation persistence
│       │   ├── persona.py               # Configurable LEVIATHAN identity
│       │   ├── security.py              # Session token generation & validation
│       │   └── config.py                # Persistent data path resolution
│       ├── main.py                      # Uvicorn entrypoint
│       ├── requirements.txt
│       └── test_*.py                    # Unit & live integration test suites
├── data/                                # Local SQLite DB & runtime data (git-ignored)
└── README.md
```

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Desktop Shell** | Tauri 2 (Rust), React 19, TypeScript, Vite, Tailwind CSS, Motion |
| **Editor & Terminal** | Monaco Editor, `portable-pty`, xterm |
| **Backend** | Python 3.13, FastAPI, Uvicorn, `httpx`, Pydantic |
| **Storage** | SQLite (stdlib `sqlite3`, WAL mode, zero ORMs) |
| **Runtimes & Providers** | Ollama, FreeLLMAPI (DPAPI), OpenCode (`opencode-ai`), Hermes Agent v0.23.3 |

---

## Prerequisites

- **Node.js** v18+ and `npm`
- **Rust & Cargo** 1.80+ (MSVC toolchain on Windows)
- **Python** 3.11+ (3.13 recommended)
- **Ollama** running locally on `127.0.0.1:11434` (e.g., `ollama pull qwen3.5:4b`)
- **Optional:**
  - **OpenCode** CLI (`opencode-ai`) for **Developer** mode
  - **FreeLLMAPI** on `127.0.0.1:3001/v1` with Windows DPAPI key at `%USERPROFILE%\.claude\secrets\freellmapi.clixml`
  - **Hermes Agent** v0.23.3 Gateway on `127.0.0.1:8642` for **Agent** mode

---

## Getting Started

### 1. Set up the Python Brain

```powershell
cd services/brain
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

### 2. Run Automated Tests

```powershell
cd services/brain
.\.venv\Scripts\python.exe test_service.py         # Auth & /health
.\.venv\Scripts\python.exe test_memory.py          # SQLite persistence
.\.venv\Scripts\python.exe test_freellmapi.py      # DPAPI + FreeLLMAPI live generation
.\.venv\Scripts\python.exe test_hermes_phase1.py   # Hermes connectivity & secret isolation
.\.venv\Scripts\python.exe test_hermes_phase2b.py  # Broker auth, Once/Deny policy & audit log
```

### 3. Build & Launch the Desktop App

```powershell
cd apps
npm install

# Development mode (auto-launches Python Brain & OpenCode)
npm run tauri dev

# Verify frontend production build
npm run build
```

---

## Security Summary

- **No Secrets in Frontend or Git:** `.env`, `.session_token`, `*.db`, `*.key`, `*.pem`, and `data/*` are git-ignored; credentials stay exclusively in backend memory or Windows DPAPI storage.
- **Explicit Approvals:** Hermes runs support only **`Once`** and **`Deny`** in Phase 2B — `session` and `always` decisions are rejected with HTTP `422`.
- **Independent Audit Trail:** `hermes_audit_log` has no cascading foreign key to sessions, preserving decision history even when sessions are removed.
- **No Silent Metering:** Cost tiers are surfaced explicitly for Hermes models, and FreeLLMAPI capabilities (`tools`, `reasoning`, `exhausted`, unavailable) are displayed from live `/v1/models` metadata.

---

## License

Copyright (c) 2026 Sharon Sunu George — see [LICENSE](LICENSE) for details.
