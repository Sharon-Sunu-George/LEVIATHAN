import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  AlertCircle,
  ArrowUp,
  AtSign,
  Bug,
  ChevronDown,
  Files,
  FolderGit2,
  GitBranch,
  Layers,
  MessageSquare,
  PanelRight,
  Paperclip,
  Plus,
  Power,
  RefreshCw,
  Search,
  Square,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/chat/MarkdownRenderer";
import {
  type AttachedContextItem,
} from "@/components/kokonutui/ai-input-selector";
import AIModelSelector, {
  type ModelOption as KokonutModelOption,
  type ModelSelection,
} from "@/components/kokonutui/ai-model-selector";
import AIContextMeter, { type ContextSegment } from "@/components/kokonutui/ai-context-meter";
import type { IdeTelemetry } from "@/components/layout/StatusBar";
import {
  AIStateLoading,
  type AgentStep,
} from "@/components/kokonutui/ai-state-loading";
import AIToolCalls, { type ToolCallItem, type ToolCallState } from "@/components/kokonutui/ai-tool-calls";
import AICodeRun from "@/components/kokonutui/ai-code-run";
import AIDiffReview, { type FileChange } from "@/components/kokonutui/ai-diff-review";
import AIToolApproval from "@/components/kokonutui/ai-tool-approval";
import { LeviCompanion } from "@/components/personal/LeviCompanion";
import type { LeviState } from "@/components/personal/LeviCompanion";
import {
  type OpenCodeHealthStatus,
  type OpenCodeSession,
  type OpenCodeMessage,
  type OpenCodeTextPart,
  type OpenCodeToolPart,
  type PermissionRequest,
  type DeveloperStreamEvent,
  checkOpenCodeHealth,
  ensureOpenCodeStarted,
  stopOpenCode,
  selectProjectDirectory,
  listOpenCodeModels,
  listOllamaInstalledModels,
  listFreeLLMAPIModels,
  getOpenCodeRecentLogs,
  listDeveloperSessions,
  createDeveloperSession,
  getDeveloperSessionMessages,
  streamDeveloperPrompt,
  cancelDeveloperPrompt,
  respondDeveloperPermission,
  readFileContent,
  writeFileContent,
} from "@/lib/chatApi";
import {
  IdeExplorerSidebar,
  type ActivityView,
} from "./IdeExplorerSidebar";
import { IdeEditorPane, type OpenEditorTab } from "./IdeEditorPane";
import { detectMonacoLanguage } from "./languageUtils";

export const DEV_MODEL_CONFIGS: Array<{
  id: string;
  providerId: string;
  modelId: string;
  name: string;
}> = [
  {
    id: "ollama/gemma4:e2b",
    providerId: "ollama",
    modelId: "gemma4:e2b",
    name: "Gemma 4 (e2b)",
  },
  {
    id: "ollama/qwen3.5:4b",
    providerId: "ollama",
    modelId: "qwen3.5:4b",
    name: "Qwen 3.5 (4B)",
  },
];

export const DEVELOPER_MODELS: KokonutModelOption[] = [
  {
    id: "ollama/gemma4:e2b",
    name: "Gemma 4 (e2b)",
    description: "Ollama · Local (Default)",
    group: "Local Ollama Models",
    providerID: "ollama",
    modelID: "gemma4:e2b",
    efforts: [
      { id: "low", label: "Fast", hint: "Low-latency local edits." },
      { id: "medium", label: "Balanced", hint: "Default coding agent." },
    ],
    defaultEffort: "medium",
  },
  {
    id: "ollama/qwen3.5:4b",
    name: "Qwen 3.5 (4B)",
    description: "Ollama · Local",
    group: "Local Ollama Models",
    providerID: "ollama",
    modelID: "qwen3.5:4b",
    efforts: [
      { id: "low", label: "Fast", hint: "Direct tool calls." },
      { id: "medium", label: "Balanced", hint: "Default coding agent." },
      { id: "high", label: "Deep", hint: "Thorough multi-step planning." },
    ],
    defaultEffort: "medium",
  },
];

const LOCAL_STORAGE_PROJECT_KEY = "leviathan_developer_project_dir";
const LOCAL_STORAGE_RECENT_KEY = "leviathan_developer_recent_dirs";

function mapToolState(status?: string): ToolCallState {
  switch (status?.toLowerCase()) {
    case "completed":
    case "done":
    case "success":
      return "output-available";
    case "error":
    case "failed":
    case "output-error":
      return "output-error";
    case "pending":
      return "input-streaming";
    default:
      return "input-available";
  }
}

function isBashTool(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes("bash") || n.includes("shell") || n.includes("exec") || n.includes("terminal");
}

function isEditTool(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes("edit") || n.includes("write") || n.includes("patch") || n.includes("replace");
}

function extractFilePathFromTool(tool: OpenCodeToolPart): string | null {
  const inp = tool.state?.input as Record<string, unknown> | undefined;
  const p =
    (inp?.filePath as string) ||
    (inp?.path as string) ||
    (inp?.file as string) ||
    "";
  return p ? p : null;
}

function buildDiffFileFromTool(tool: OpenCodeToolPart): FileChange | null {
  const inp = tool.state?.input as Record<string, unknown> | undefined;
  if (!inp) return null;
  const filePath = extractFilePathFromTool(tool);
  if (!filePath) return null;
  const oldStr = (inp.oldString as string) || (inp.old_str as string) || "";
  const newStr =
    (inp.newString as string) ||
    (inp.new_str as string) ||
    (inp.content as string) ||
    "";
  if (!oldStr && !newStr) return null;

  const lines: FileChange["hunks"][number]["lines"] = [
    ...oldStr
      .split("\n")
      .slice(0, 40)
      .map((c) => ({ type: "remove" as const, text: c })),
    ...newStr
      .split("\n")
      .slice(0, 60)
      .map((c) => ({ type: "add" as const, text: c })),
  ];

  return {
    path: filePath,
    created: !oldStr && Boolean(newStr),
    hunks: [{ start: 1, lines }],
  };
}

interface OpenCodeLogEvent {
  stream: string;
  line: string;
  ts: number;
}

interface DeveloperWorkspaceProps {
  isActive?: boolean;
  sidebarOpen?: boolean;
  selectedModelKey?: string;
  onSelectModelKey?: (key: string) => void;
  onStreamingChange?: (streaming: boolean) => void;
  onHealthChange?: (health: OpenCodeHealthStatus) => void;
  onInspectorStateChange?: (state: {
    projectDir: string | null;
    modelLabel: string;
    modelId: string;
    pendingPermission: PermissionRequest | null;
    sessionCount: number;
  }) => void;
  onTelemetryChange?: (telemetry: IdeTelemetry) => void;
  registerActions?: (actions: {
    newSession: () => void;
    selectWorkspace: () => void;
    clearView: () => void;
  }) => void;
}

export function DeveloperWorkspace({
  isActive = true,
  sidebarOpen: externalSidebarOpen = true,
  selectedModelKey: controlledModelKey,
  onSelectModelKey,
  onStreamingChange,
  onHealthChange,
  onInspectorStateChange,
  onTelemetryChange,
  registerActions,
}: DeveloperWorkspaceProps) {
  const hasBeenActivatedRef = useRef(false);

  const [projectDir, setProjectDir] = useState<string | null>(() => {
    return localStorage.getItem(LOCAL_STORAGE_PROJECT_KEY) || null;
  });
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_RECENT_KEY);
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });

  // 4-Zone IDE Layout State
  const [activityView, setActivityView] = useState<ActivityView>("explorer");
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(externalSidebarOpen);
  const [leftSidebarWidth, setLeftSidebarWidth] = useState(230);
  const [agentPanelOpen, setAgentPanelOpen] = useState(true);
  const [agentPanelWidth, setAgentPanelWidth] = useState(360);
  const [bottomPanelOpen, setBottomPanelOpen] = useState(false);
  const [refPickerOpen, setRefPickerOpen] = useState(false);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const agentFileInputRef = useRef<HTMLInputElement | null>(null);

  // Monaco Editor Tabs State
  const [editorTabs, setEditorTabs] = useState<OpenEditorTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [cursorPos, setCursorPos] = useState({ line: 1, col: 1 });
  const [outputLogs, setOutputLogs] = useState<string[]>([]);

  // Local model cold-start warming banner (shown while awaiting first token)
  const [localModelWarming, setLocalModelWarming] = useState(false);

  // Tauri event subscription for OpenCode server logs
  const opencodeLogListenerRef = useRef<UnlistenFn | null>(null);

  // Runtime & Health State
  const [health, setHealth] = useState<OpenCodeHealthStatus | null>(null);
  const [isStartingServer, setIsStartingServer] = useState(false);

  const [internalModel, setInternalModel] = useState<ModelSelection>({
    model: DEV_MODEL_CONFIGS[0].id,
    effort: "medium",
  });
  const activeModelKey = controlledModelKey ?? internalModel.model;
  const modelSelection: ModelSelection = {
    model: activeModelKey,
    effort: internalModel.effort,
  };

  const [sessions, setSessions] = useState<OpenCodeSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [loadingSessions, setLoadingSessions] = useState(false);

  const [messages, setMessages] = useState<OpenCodeMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [inputPrompt, setInputPrompt] = useState("");
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const [attachments, setAttachments] = useState<AttachedContextItem[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);

  const [pendingPermission, setPendingPermission] =
    useState<PermissionRequest | null>(null);
  const [isRespondingPermission, setIsRespondingPermission] = useState(false);
  const [lastCompletedDurationSec, setLastCompletedDurationSec] = useState<
    number | null
  >(null);
  const [lastSubmittedPrompt, setLastSubmittedPrompt] = useState<string | null>(
    null
  );
  const [stalledReason, setStalledReason] = useState<string | null>(null);
  const [availableModels, setAvailableModels] =
    useState<KokonutModelOption[]>(DEVELOPER_MODELS);
  const [isRefreshingModels, setIsRefreshingModels] = useState(false);
  const hasLoadedFreeLlmRef = useRef(false);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const skipNextSessionLoadRef = useRef(false);
  const lastEventAtRef = useRef<number>(0);
  const streamStartAtRef = useRef<number>(0);
  const hasReceivedContentRef = useRef<boolean>(false);

  useEffect(() => {
    setLeftSidebarOpen(externalSidebarOpen);
  }, [externalSidebarOpen]);

  const appendOutputLog = useCallback((line: string) => {
    const stamp = new Date().toLocaleTimeString();
    setOutputLogs((prev) => [...prev.slice(-150), `[${stamp}] ${line}`]);
  }, []);

  useEffect(() => {
    onStreamingChange?.(isStreaming);
  }, [isStreaming, onStreamingChange]);

  // Inactivity Watchdog (240s cold-start before any token/tool arrives, 45s once streaming begins)
  useEffect(() => {
    if (!isStreaming) return;
    const id = setInterval(() => {
      const now = Date.now();
      const silentFor =
        lastEventAtRef.current > 0 ? now - lastEventAtRef.current : 0;

      // Cold-start warming hint for local models (KV-cache prefill on 4GB VRAM GPUs)
      if (!hasReceivedContentRef.current && silentFor >= 10000) {
        setLocalModelWarming(true);
      }

      const timeoutMs = hasReceivedContentRef.current ? 45000 : 240000;
      if (lastEventAtRef.current > 0 && silentFor >= timeoutMs) {
        setLocalModelWarming(false);
        const timeoutSec = Math.round(timeoutMs / 1000);
        setIsStreaming(false);
        setStreamingStatus(null);
        refreshHealth();
        getOpenCodeRecentLogs()
          .then((logs) => {
            const errLine = [...logs]
              .reverse()
              .find((l) => /error|fail|exception|not found|unknown/i.test(l));
            setStalledReason(
              errLine
                ? `OpenCode stalled (${activeDevModelLabel}): ${errLine}`
                : `No response from OpenCode after ${timeoutSec}s (${activeModelKey}). Check OpenCode server logs or retry.`
            );
          })
          .catch(() => {
            setStalledReason(
              `No response from OpenCode after ${timeoutSec}s (${activeModelKey}). Check OpenCode server logs or retry.`
            );
          });
      }
    }, 1000);
    return () => clearInterval(id);
  }, [isStreaming, setLocalModelWarming]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pipe OpenCode server stdout/stderr into the bottom OUTPUT panel
  useEffect(() => {
    (async () => {
      const unlisten = await listen<OpenCodeLogEvent>("opencode-log", (event) => {
        const { stream, line } = event.payload;
        const tag = stream === "stderr" ? "stderr" : "stdout";
        appendOutputLog(`[OpenCode ${tag}] ${line}`);
      });
      opencodeLogListenerRef.current = unlisten;
    })();
    return () => {
      if (opencodeLogListenerRef.current) {
        opencodeLogListenerRef.current();
        opencodeLogListenerRef.current = null;
      }
    };
  }, [appendOutputLog]);

  // Keyboard shortcuts for Developer IDE (Ctrl+`, Ctrl+Shift+E/A/F/G)
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "`") {
        e.preventDefault();
        setBottomPanelOpen((o) => !o);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey) {
        const k = e.key.toLowerCase();
        if (k === "e") {
          e.preventDefault();
          setActivityView("explorer");
          setLeftSidebarOpen(true);
        } else if (k === "a") {
          e.preventDefault();
          setActivityView("sessions");
          setLeftSidebarOpen(true);
        } else if (k === "f") {
          e.preventDefault();
          setActivityView("search");
          setLeftSidebarOpen(true);
        } else if (k === "g") {
          e.preventDefault();
          setActivityView("git");
          setLeftSidebarOpen(true);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isActive]);

  // Sync models from OpenCode CLI / server / ~/.config/opencode
  const syncOpenCodeModels = useCallback(async () => {
    setIsRefreshingModels(true);
    try {
      const [ocRes, freeRes] = await Promise.allSettled([
        listOpenCodeModels(),
        listFreeLLMAPIModels(false),
      ]);
      const discovered = ocRes.status === "fulfilled" ? ocRes.value : [];
      const freeMeta = new Map<
        string,
        {
          context_window?: number | null;
          available: boolean;
          unavailable_reason?: string | null;
          execution_status?: string | null;
          supports_tools: boolean;
          supports_reasoning: boolean;
          supports_stream: boolean;
        }
      >();
      if (freeRes.status === "fulfilled" && freeRes.value?.available) {
        hasLoadedFreeLlmRef.current = true;
        console.info(
          "[LEVIATHAN][IDE] FreeLLMAPI metadata loaded:",
          freeRes.value.models.length,
          "models"
        );
        for (const fm of freeRes.value.models) {
          freeMeta.set(fm.id, {
            context_window: fm.context_window,
            available: fm.available,
            unavailable_reason: fm.unavailable_reason,
            execution_status: fm.execution_status,
            supports_tools: fm.supports_tools,
            supports_reasoning: fm.supports_reasoning,
            supports_stream: fm.supports_stream,
          });
        }
      }

      if (!discovered || discovered.length === 0) return;
      const merged: KokonutModelOption[] = [...DEVELOPER_MODELS];
      for (const m of discovered) {
        if (!merged.some((e) => e.id === m.id)) {
          const isFreeLlm = m.provider_id.toLowerCase() === "freellmapi";
          const fm = isFreeLlm ? freeMeta.get(m.model_id) : undefined;
          let badge: string;
          let group: string;
          let providerLabel: string;
          if (m.is_local) {
            badge = "Ollama · Local";
            group = "Local Ollama Models";
            providerLabel = "Ollama";
          } else if (isFreeLlm) {
            badge = "FreeLLMAPI";
            group = "FreeLLMAPI";
            providerLabel = "FreeLLMAPI";
          } else {
            badge =
              m.provider_name.toLowerCase() === "opencode"
                ? "OpenCode · Cloud"
                : `OpenCode · Cloud (${m.provider_name})`;
            group = "OpenCode Models";
            providerLabel = "OpenCode";
          }
          merged.push({
            id: m.id,
            name: m.name,
            description: badge,
            group,
            providerID: m.provider_id,
            providerLabel,
            modelID: m.model_id,
            contextWindow: fm?.context_window,
            available: fm?.available ?? true,
            unavailableReason: fm?.unavailable_reason,
            executionStatus: fm?.execution_status,
            supportsTools: fm?.supports_tools,
            supportsReasoning: fm?.supports_reasoning,
            supportsStream: fm?.supports_stream,
            efforts: [
              { id: "low", label: "Fast", hint: "Direct tool calls." },
              { id: "medium", label: "Balanced", hint: "Default coding agent." },
              { id: "high", label: "Deep", hint: "Thorough multi-step planning." },
            ],
            defaultEffort: "medium",
          });
        }
      }
      const localModels = merged.filter((m) => m.group === "Local Ollama Models");
      const freeLlmModels = merged.filter((m) => m.group === "FreeLLMAPI");
      const openCodeModels = merged.filter(
        (m) => m.group !== "Local Ollama Models" && m.group !== "FreeLLMAPI"
      );
      setAvailableModels([...localModels, ...freeLlmModels, ...openCodeModels]);
    } catch {
      // Keep default local models if discovery fails
    } finally {
      setIsRefreshingModels(false);
    }
  }, []);

  useEffect(() => {
    syncOpenCodeModels();
  }, [syncOpenCodeModels]);

  // Re-sync once OpenCode finishes booting so FreeLLMAPI models appear without manual refresh
  useEffect(() => {
    if (health?.healthy && !hasLoadedFreeLlmRef.current) {
      syncOpenCodeModels();
    }
  }, [health?.healthy, syncOpenCodeModels]);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = feedRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  // Open a file in the center Monaco Editor
  const openFileInEditor = useCallback(
    async (filePath: string) => {
      if (!projectDir) return;
      const existing = editorTabs.find((t) => t.path === filePath);
      if (existing) {
        setActiveTabPath(filePath);
        return;
      }
      try {
        const content = await readFileContent(projectDir, filePath);
        const name = filePath.split(/[/\\]/).pop() || filePath;
        const lang = detectMonacoLanguage(filePath);
        const newTab: OpenEditorTab = {
          path: filePath,
          name,
          content,
          savedContent: content,
          language: lang.id,
          languageLabel: lang.label,
        };
        setEditorTabs((prev) => [...prev, newTab]);
        setActiveTabPath(filePath);
      } catch (err) {
        appendOutputLog(`[Editor] Could not open ${filePath}: ${err}`);
      }
    },
    [projectDir, editorTabs, appendOutputLog]
  );

  // Open an Agent Manager edit in a center Monaco DiffEditor tab
  const openDiffInEditor = useCallback(
    async (filePath: string, oldStr: string, newStr: string) => {
      if (!projectDir) return;
      const diffPath = `diff:${filePath}`;
      const existing = editorTabs.find((t) => t.path === diffPath);
      if (existing) {
        setActiveTabPath(diffPath);
        return;
      }
      try {
        const original = await readFileContent(projectDir, filePath);
        const modified = oldStr
          ? original.replace(oldStr, newStr)
          : original;
        const name = filePath.split(/[/\\]/).pop() || filePath;
        const lang = detectMonacoLanguage(filePath);
        const diffTab: OpenEditorTab = {
          path: diffPath,
          name,
          content: modified,
          savedContent: modified,
          language: lang.id,
          languageLabel: lang.label,
          isDiff: true,
          originalContent: original,
        };
        setEditorTabs((prev) => [...prev, diffTab]);
        setActiveTabPath(diffPath);
      } catch (err) {
        appendOutputLog(`[Diff] Could not open ${filePath}: ${err}`);
      }
    },
    [projectDir, editorTabs, appendOutputLog]
  );

  const handleSaveTab = useCallback(
    async (filePath: string) => {
      if (!projectDir) return;
      const tab = editorTabs.find((t) => t.path === filePath);
      if (!tab) return;
      try {
        await writeFileContent(projectDir, filePath, tab.content);
        setEditorTabs((prev) =>
          prev.map((t) =>
            t.path === filePath ? { ...t, savedContent: t.content } : t
          )
        );
        appendOutputLog(`[Editor] Saved ${tab.name}`);
      } catch (err) {
        appendOutputLog(`[Editor] Save failed for ${tab.name}: ${err}`);
      }
    },
    [projectDir, editorTabs, appendOutputLog]
  );

  const handleCloseTab = useCallback(
    (filePath: string) => {
      setEditorTabs((prev) => {
        const next = prev.filter((t) => t.path !== filePath);
        if (activeTabPath === filePath) {
          setActiveTabPath(next.length > 0 ? next[next.length - 1].path : null);
        }
        return next;
      });
    },
    [activeTabPath]
  );

  const mountWorkspace = useCallback(
    (dir: string) => {
      setProjectDir(dir);
      localStorage.setItem(LOCAL_STORAGE_PROJECT_KEY, dir);
      setRecentWorkspaces((prev) => {
        const next = [dir, ...prev.filter((d) => d !== dir)].slice(0, 6);
        localStorage.setItem(LOCAL_STORAGE_RECENT_KEY, JSON.stringify(next));
        return next;
      });
      setEditorTabs([]);
      setActiveTabPath(null);
      setActiveSessionId(null);
      setMessages([]);
      appendOutputLog(`[Workspace] Mounted ${dir}`);
    },
    [appendOutputLog]
  );

  const handleSelectProject = useCallback(
    async (explicitDir?: string) => {
      if (explicitDir) {
        mountWorkspace(explicitDir);
        return;
      }
      try {
        const chosen = await selectProjectDirectory();
        if (chosen) {
          mountWorkspace(chosen);
        }
      } catch (err) {
        appendOutputLog(`[Workspace] Failed to select directory: ${err}`);
      }
    },
    [mountWorkspace, appendOutputLog]
  );

  const refreshHealth = useCallback(async () => {
    try {
      const oc = await checkOpenCodeHealth();
      setHealth(oc);
      onHealthChange?.(oc);
    } catch {
      // ignore
    }
  }, [onHealthChange]);

  const handleStartServer = useCallback(async () => {
    setIsStartingServer(true);
    try {
      const status = await ensureOpenCodeStarted();
      setHealth(status);
      onHealthChange?.(status);
      if (status.healthy) {
        appendOutputLog("[OpenCode] Server ready on 127.0.0.1:4096");
      } else if (status.error) {
        appendOutputLog(`[OpenCode] ${status.error}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const fallback: OpenCodeHealthStatus = {
        healthy: false,
        hostname: "127.0.0.1",
        port: 4096,
        managed: false,
        error: msg,
      };
      setHealth(fallback);
      onHealthChange?.(fallback);
      appendOutputLog(`[OpenCode] Start failed: ${msg}`);
    } finally {
      setIsStartingServer(false);
    }
  }, [onHealthChange, appendOutputLog]);

  const handleStopServer = async () => {
    try {
      await stopOpenCode();
      await refreshHealth();
      appendOutputLog("[OpenCode] Server stopped");
    } catch (err) {
      appendOutputLog(`[OpenCode] Failed to stop: ${err}`);
    }
  };

  useEffect(() => {
    if (isActive && !hasBeenActivatedRef.current) {
      hasBeenActivatedRef.current = true;
      (async () => {
        try {
          const status = await checkOpenCodeHealth();
          setHealth(status);
          onHealthChange?.(status);
          if (!status.healthy) {
            await handleStartServer();
          }
        } catch {
          await handleStartServer();
        }
      })();
    }
  }, [isActive, handleStartServer, onHealthChange]);

  useEffect(() => {
    refreshHealth();
    const timer = setInterval(refreshHealth, 5000);
    return () => clearInterval(timer);
  }, [refreshHealth]);

  const fetchSessions = useCallback(async () => {
    if (!health?.healthy) return;
    setLoadingSessions(true);
    try {
      const list = await listDeveloperSessions(projectDir || undefined);
      setSessions(list);
    } catch (err) {
      appendOutputLog(`[OpenCode] Failed to list sessions: ${err}`);
    } finally {
      setLoadingSessions(false);
    }
  }, [health?.healthy, projectDir, appendOutputLog]);

  useEffect(() => {
    if (health?.healthy) {
      fetchSessions();
    }
  }, [health?.healthy, projectDir, fetchSessions]);

  useEffect(() => {
    if (!activeSessionId || !health?.healthy) {
      if (!activeSessionId) setMessages([]);
      return;
    }

    if (skipNextSessionLoadRef.current) {
      skipNextSessionLoadRef.current = false;
      return;
    }

    let cancelled = false;
    setLoadingMessages(true);
    getDeveloperSessionMessages(activeSessionId)
      .then((msgs) => {
        if (!cancelled) {
          setMessages(msgs);
          setTimeout(() => scrollToBottom(false), 50);
        }
      })
      .catch((err) => {
        appendOutputLog(`[OpenCode] Failed to load messages: ${err}`);
      })
      .finally(() => {
        if (!cancelled) setLoadingMessages(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeSessionId, health?.healthy, scrollToBottom, appendOutputLog]);

  const handleNewSession = useCallback(async () => {
    if (isStreaming) return;
    try {
      const title = `Coding Session ${sessions.length + 1}`;
      const session = await createDeveloperSession(
        title,
        projectDir || undefined
      );
      skipNextSessionLoadRef.current = true;
      setSessions((prev) => [session, ...prev]);
      setActiveSessionId(session.id);
      setMessages([]);
      setStreamError(null);
      setPendingPermission(null);
    } catch (err) {
      setStreamError(`Could not create session: ${err}`);
    }
  }, [isStreaming, sessions.length, projectDir]);

  useEffect(() => {
    registerActions?.({
      newSession: handleNewSession,
      selectWorkspace: () => handleSelectProject(),
      clearView: () => {
        if (!isStreaming) {
          setActiveSessionId(null);
          setMessages([]);
        }
      },
    });
  }, [registerActions, handleNewSession, handleSelectProject, isStreaming]);

  const handleStreamEvent = useCallback(
    (assistantMsgId: string, event: DeveloperStreamEvent) => {
      lastEventAtRef.current = Date.now();
      setStalledReason(null);

      switch (event.type) {
        case "text_delta":
          hasReceivedContentRef.current = true;
          setLocalModelWarming(false);
          setStreamingStatus("Writing response...");
          setMessages((prev) =>
            prev.map((msg) => {
              if (msg.id !== assistantMsgId) return msg;
              const parts = [...msg.parts];
              const lastPart = parts[parts.length - 1];
              if (lastPart && lastPart.type === "text") {
                const updatedPart: OpenCodeTextPart = {
                  ...(lastPart as OpenCodeTextPart),
                  type: "text",
                  text: ((lastPart as OpenCodeTextPart).text || "") + event.delta,
                };
                parts[parts.length - 1] = updatedPart;
              } else {
                const newPart: OpenCodeTextPart = {
                  type: "text",
                  text: event.delta,
                };
                parts.push(newPart);
              }
              return { ...msg, parts };
            })
          );
          scrollToBottom();
          break;

        case "tool_activity":
          hasReceivedContentRef.current = true;
          setMessages((prev) =>
            prev.map((msg) => {
              if (msg.id !== assistantMsgId) return msg;
              const parts = [...msg.parts];
              const existingIdx = parts.findIndex(
                (p) =>
                  p.type === "tool" &&
                  (p as OpenCodeToolPart).tool === event.tool_name
              );
              const toolPart: OpenCodeToolPart = {
                type: "tool",
                tool: event.tool_name,
                state: {
                  status: event.status,
                  input:
                    (event.details as { input?: unknown })?.input ??
                    event.details,
                  output: (event.details as { output?: unknown })?.output,
                  error: (event.details as { error?: string })?.error,
                },
              };
              if (existingIdx >= 0) {
                parts[existingIdx] = toolPart;
              } else {
                parts.push(toolPart);
              }
              return { ...msg, parts };
            })
          );
          setStreamingStatus(`Running ${event.tool_name}...`);
          scrollToBottom();
          break;

        case "permission_requested":
          setPendingPermission(event.permission);
          setStreamingStatus("Awaiting permission approval...");
          scrollToBottom();
          break;

        case "status":
          setStreamingStatus(
            event.status === "busy" ? "Analyzing workspace..." : event.status
          );
          break;

        case "error":
          setStreamError(event.message);
          appendOutputLog(`[OpenCode Error] ${event.message}`);
          setStreamingStatus(null);
          setIsStreaming(false);
          break;

        case "done":
          if (streamStartAtRef.current > 0) {
            setLastCompletedDurationSec(
              Math.max(1, Math.round((Date.now() - streamStartAtRef.current) / 1000))
            );
          }
          setIsStreaming(false);
          setStreamingStatus(null);
          setPendingPermission(null);
          fetchSessions();
          break;
      }
    },
    [scrollToBottom, fetchSessions, appendOutputLog]
  );

  const handleSendPrompt = async (overrideText?: string) => {
    const rawText = (overrideText ?? inputPrompt).trim();
    if (!rawText || isStreaming) return;

    const attachmentContext =
      attachments.length > 0
        ? "\n\n" +
          attachments
            .map((a) =>
              a.content
                ? `[Attached File: ${a.name}]\n\`\`\`\n${a.content}\n\`\`\``
                : `[Attached File: ${a.name}]`
            )
            .join("\n\n")
        : "";
    const text = rawText + attachmentContext;
    const serverReady = Boolean(health?.healthy);

    if (!overrideText) setInputPrompt("");
    setAttachments([]);
    setLastSubmittedPrompt(rawText);
    setLastCompletedDurationSec(null);
    setStalledReason(null);
    streamStartAtRef.current = Date.now();
    lastEventAtRef.current = Date.now();
    hasReceivedContentRef.current = false;
    setIsStreaming(true);
    setStreamError(null);
    setPendingPermission(null);
    setStreamingStatus(
      serverReady
        ? `Waiting for ${activeDevModelLabel}...`
        : "Connecting to OpenCode..."
    );

    const optimisticUserId = `user_${Date.now()}`;
    const assistantMsgId = `asst_${Date.now()}`;
    const userMessage: OpenCodeMessage = {
      id: optimisticUserId,
      sessionID: activeSessionId || "pending",
      role: "user",
      parts: [{ type: "text", text }],
      time: Date.now(),
    };
    const assistantMessage: OpenCodeMessage = {
      id: assistantMsgId,
      sessionID: activeSessionId || "pending",
      role: "assistant",
      parts: [],
      time: Date.now(),
    };
    setMessages((prev) => [...prev, userMessage, assistantMessage]);

    if (!serverReady) {
      try {
        setIsStartingServer(true);
        const booted = await ensureOpenCodeStarted();
        setHealth(booted);
        onHealthChange?.(booted);
        if (!booted.healthy) {
          throw new Error(booted.error || "OpenCode failed to start");
        }
        setStreamingStatus("Thinking / Analyzing workspace...");
      } catch (err) {
        const errStr = err instanceof Error ? err.message : String(err);
        setStreamError(errStr);
        setStreamingStatus(null);
        setIsStreaming(false);
        return;
      } finally {
        setIsStartingServer(false);
      }
    }

    let targetSessionId = activeSessionId;
    if (!targetSessionId) {
      try {
        const title = rawText.slice(0, 32);
        const session = await createDeveloperSession(
          title,
          projectDir || undefined
        );
        skipNextSessionLoadRef.current = true;
        setSessions((prev) => [session, ...prev]);
        setActiveSessionId(session.id);
        targetSessionId = session.id;
      } catch (err) {
        const errStr = err instanceof Error ? err.message : String(err);
        setStreamError(`Failed to create session: ${errStr}`);
        setStreamingStatus(null);
        setIsStreaming(false);
        return;
      }
    }

    const selectedOption = availableModels.find((m) => m.id === activeModelKey);
    let chosenProviderId = selectedOption?.providerID;
    let chosenModelId = selectedOption?.modelID;
    if (!chosenProviderId || !chosenModelId) {
      if (activeModelKey.includes("/")) {
        const [parsedProviderId, ...restModelParts] = activeModelKey.split("/");
        chosenProviderId = parsedProviderId;
        chosenModelId = restModelParts.join("/");
      } else {
        chosenProviderId = "ollama";
        chosenModelId = "gemma4:e2b";
      }
    }

    if (chosenProviderId === "ollama") {
      try {
        const installed = await listOllamaInstalledModels();
        if (installed.length > 0 && !installed.includes(chosenModelId)) {
          setStreamError(
            `Model ${chosenModelId} is not installed in Ollama — switch to an installed model like gemma4:e2b`
          );
          setStreamingStatus(null);
          setIsStreaming(false);
          return;
        }
      } catch {
        // Ignore if Ollama tag check fails
      }
    }

    try {
      await streamDeveloperPrompt(
        targetSessionId,
        text,
        (event: DeveloperStreamEvent) => {
          handleStreamEvent(assistantMsgId, event);
        },
        {
          providerID: chosenProviderId,
          modelID: chosenModelId,
        },
        projectDir || undefined
      );
    } catch (err) {
      const errStr = err instanceof Error ? err.message : String(err);
      setStreamError(errStr);
      setStreamingStatus(null);
      setIsStreaming(false);
    }
  };

  const handleCancel = async () => {
    if (!activeSessionId) return;
    try {
      await cancelDeveloperPrompt(activeSessionId);
      setIsStreaming(false);
      setStreamingStatus(null);
    } catch (err) {
      appendOutputLog(`[OpenCode] Failed to cancel prompt: ${err}`);
    }
  };

  const handlePermissionDecision = async (
    decision: "once" | "always" | "reject"
  ) => {
    if (!pendingPermission || !activeSessionId) return;
    setIsRespondingPermission(true);
    try {
      await respondDeveloperPermission(
        activeSessionId,
        pendingPermission.id,
        decision,
        projectDir || undefined
      );
      setPendingPermission(null);
      setStreamingStatus(
        decision === "reject" ? "Action rejected." : "Resuming execution..."
      );
    } catch (err) {
      setStreamError(`Permission response failed: ${err}`);
    } finally {
      setIsRespondingPermission(false);
    }
  };

  const liveAgentSteps = useMemo<AgentStep[]>(() => {
    if (!isStreaming) return [];
    const lastAsst = [...messages].reverse().find((m) => m.role === "assistant");
    const tools = (lastAsst?.parts ?? []).filter(
      (p): p is OpenCodeToolPart => p.type === "tool"
    );

    const steps: AgentStep[] = [
      {
        id: "step-context",
        label: projectDir ? `Workspace: ${projectDir.split(/[/\\]/).pop()}` : "Preparing workspace",
        status: "done",
      },
      ...tools.map((t, idx) => ({
        id: t.callID || t.id || `tool-step-${idx}`,
        label: `Running ${t.tool}`,
        status: (
          t.state?.status === "error"
            ? "error"
            : t.state?.status === "completed" || t.state?.status === "done"
              ? "done"
              : "running"
        ) as AgentStep["status"],
      })),
      {
        id: "step-active",
        label: streamingStatus || `Waiting for ${activeDevModelLabel}...`,
        status: "running",
      },
    ];
    return steps;
  }, [isStreaming, messages, streamingStatus, projectDir]); // eslint-disable-line react-hooks/exhaustive-deps

  const contextSegments = useMemo<ContextSegment[]>(() => {
    const promptTokens = Math.ceil(inputPrompt.length / 4);
    const historyTokens = messages.reduce(
      (acc, m) =>
        acc +
        m.parts.reduce(
          (pAcc, p) =>
            pAcc +
            (p.type === "text"
              ? Math.ceil(((p as { text?: string }).text?.length ?? 0) / 4)
              : 80),
          0
        ),
      0
    );
    return [
      { id: "sys", label: "Agent Prompt", tokens: 640, color: "bg-zinc-500" },
      {
        id: "hist",
        label: "Session Timeline",
        tokens: Math.max(0, historyTokens),
        color: "bg-zinc-300",
      },
      {
        id: "draft",
        label: "Current Prompt",
        tokens: promptTokens,
        color: "bg-[#10B981]",
      },
    ];
  }, [inputPrompt, messages]);

  const activeDevModelLabel =
    availableModels.find((m) => m.id === activeModelKey)?.name ?? activeModelKey;

  useEffect(() => {
    onInspectorStateChange?.({
      projectDir,
      modelLabel: activeDevModelLabel,
      modelId: activeModelKey,
      pendingPermission,
      sessionCount: sessions.length,
    });
  }, [
    projectDir,
    activeDevModelLabel,
    activeModelKey,
    pendingPermission,
    sessions.length,
    onInspectorStateChange,
  ]);

  const startResizeLeft = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftSidebarWidth;
    const onMove = (ev: MouseEvent) => {
      setLeftSidebarWidth(Math.min(400, Math.max(180, startW + ev.clientX - startX)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startResizeRight = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = agentPanelWidth;
    const onMove = (ev: MouseEvent) => {
      setAgentPanelWidth(Math.min(560, Math.max(280, startW - (ev.clientX - startX))));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const serverReady = Boolean(health?.healthy);
  const folderBasename = projectDir
    ? projectDir.split(/[/\\]/).filter(Boolean).pop() || projectDir
    : null;
  const activeEditorTab = editorTabs.find((t) => t.path === activeTabPath) ?? null;

  const stageActive = messages.length > 0 || isStreaming;
  const stageState: LeviState = !isStreaming
    ? "idle"
    : pendingPermission
      ? "thinking"
      : streamingStatus?.startsWith("Running")
        ? "executing"
        : streamingStatus?.startsWith("Writing")
          ? "talking"
          : "thinking";
  const stageCaption = !isStreaming
    ? "Ready"
    : stageState === "executing"
      ? "Running tools..."
      : stageState === "talking"
        ? "Streaming reply..."
        : "Thinking...";

  useEffect(() => {
    onTelemetryChange?.({
      activeWorkspaceName: folderBasename,
      cursorPosition: activeEditorTab ? { line: cursorPos.line, column: cursorPos.col } : null,
      language: activeEditorTab?.languageLabel ?? null,
      isPanelOpen: bottomPanelOpen,
      onTogglePanel: () => setBottomPanelOpen((o) => !o),
    });
  }, [
    folderBasename,
    activeEditorTab,
    cursorPos.line,
    cursorPos.col,
    bottomPanelOpen,
    onTelemetryChange,
  ]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#0D0D10] text-zinc-100">
      {/* Main 4-Zone Workbench Row */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Zone 1: Far-Left Activity Bar (42px) */}
        <nav
          aria-label="IDE Activity Bar"
          className="flex w-[44px] shrink-0 flex-col items-center justify-between border-r border-white/[0.06] bg-[#0E0E12] py-2"
        >
          <div className="flex flex-col items-center gap-1">
            {(
              [
                { id: "explorer", label: "Explorer (Ctrl+Shift+E)", icon: Files },
                { id: "sessions", label: "Sessions (Ctrl+Shift+A)", icon: MessageSquare },
                { id: "search", label: "Search (Ctrl+Shift+F)", icon: Search },
                { id: "git", label: "Source Control (Ctrl+Shift+G)", icon: GitBranch },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = leftSidebarOpen && activityView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => {
                    if (leftSidebarOpen && activityView === item.id) {
                      setLeftSidebarOpen(false);
                    } else {
                      setActivityView(item.id);
                      setLeftSidebarOpen(true);
                    }
                  }}
                  className={cn(
                    "relative flex h-9 w-[44px] items-center justify-center transition-colors cursor-pointer",
                    active
                      ? "text-white"
                      : "text-zinc-500 hover:text-zinc-200"
                  )}
                >
                  {active && (
                    <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r bg-[#10B981]" />
                  )}
                  <Icon className="h-4 w-4" />
                </button>
              );
            })}
          </div>

          <div className="flex flex-col items-center gap-1">
            <button
              type="button"
              title="Toggle OpenCode Agent Panel"
              onClick={() => setAgentPanelOpen((o) => !o)}
              className={cn(
                "flex h-9 w-[44px] items-center justify-center transition-colors cursor-pointer",
                agentPanelOpen
                  ? "text-emerald-400"
                  : "text-zinc-500 hover:text-zinc-200"
              )}
            >
              <PanelRight className="h-4 w-4" />
            </button>
          </div>
        </nav>

        {/* Zone 2: Primary Left Sidebar (240px resizable) */}
        {leftSidebarOpen && (
          <>
            <IdeExplorerSidebar
              width={leftSidebarWidth}
              activeView={activityView}
              projectDir={projectDir}
              recentWorkspaces={recentWorkspaces}
              activeFilePath={activeTabPath}
              sessions={sessions}
              activeSessionId={activeSessionId}
              loadingSessions={loadingSessions}
              onSelectProject={handleSelectProject}
              onOpenFile={openFileInEditor}
              onSelectSession={(id) => {
                setActiveSessionId(id);
                setAgentPanelOpen(true);
              }}
              onNewSession={handleNewSession}
              onLogOutput={appendOutputLog}
            />
            <div
              onMouseDown={startResizeLeft}
              className="w-[3px] shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-sky-500/40"
            />
          </>
        )}

        {/* Zone 3: Center Monaco Code Editor & Collapsible Bottom Drawer */}
        <IdeEditorPane
          projectDir={projectDir}
          tabs={editorTabs}
          activeTabPath={activeTabPath}
          bottomOpen={bottomPanelOpen}
          outputLogs={outputLogs}
          onSelectTab={setActiveTabPath}
          onCloseTab={handleCloseTab}
          onChangeTabContent={(path, content) =>
            setEditorTabs((prev) =>
              prev.map((t) => (t.path === path ? { ...t, content } : t))
            )
          }
          onSaveTab={handleSaveTab}
          onCursorChange={setCursorPos}
          onToggleBottom={() => setBottomPanelOpen((o) => !o)}
        />

        {/* Zone 4: Right Docked Antigravity Agent Manager (380px resizable) */}
        {agentPanelOpen && (
          <>
            <div
              onMouseDown={startResizeRight}
              className="w-[4px] shrink-0 cursor-ew-resize bg-transparent transition-colors hover:bg-emerald-500/40"
              title="Drag to resize Agent Manager"
            />
            <section
              style={{ width: agentPanelWidth }}
               className="flex min-h-0 shrink-0 flex-col border-l border-white/[0.06] bg-[#111115]"
            >
              {/* Clean Agent Header (36px) */}
              <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] px-2">
                <div className="relative flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSessionMenuOpen((o) => !o)}
                    className="inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-[12px] font-medium text-zinc-100 hover:bg-white/[0.06] cursor-pointer"
                  >
                    <span className="max-w-[170px] truncate">
                      {sessions.find((s) => s.id === activeSessionId)?.title ||
                        "New Mission"}
                    </span>
                    <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
                  </button>

                  {sessionMenuOpen && (
                    <div className="absolute left-1 top-full z-40 mt-1 w-60 rounded-lg border border-white/[0.08] bg-[#18181F] p-1 shadow-xl">
                      <button
                        type="button"
                        onClick={() => {
                          setSessionMenuOpen(false);
                          handleNewSession();
                        }}
                        disabled={isStreaming}
                        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] text-emerald-400 hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>New Mission</span>
                      </button>
                      {sessions.length > 0 && (
                        <div className="my-1 h-px bg-white/[0.06]" />
                      )}
                      <div className="max-h-64 overflow-y-auto">
                        {sessions.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => {
                              setActiveSessionId(s.id);
                              setAgentPanelOpen(true);
                              setSessionMenuOpen(false);
                            }}
                            className={cn(
                              "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] cursor-pointer",
                              s.id === activeSessionId
                                ? "bg-white/[0.09] text-white"
                                : "text-zinc-300 hover:bg-white/[0.06] hover:text-white"
                            )}
                          >
                            <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-60" />
                            <span className="truncate">
                              {s.title || "Untitled Mission"}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={serverReady ? handleStopServer : handleStartServer}
                    disabled={isStartingServer}
                    title={serverReady ? "Stop OpenCode :4096" : "Start OpenCode :4096"}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-[#18181F] px-2 py-0.5 font-mono text-[10.5px] text-zinc-300 hover:border-white/[0.16] hover:text-white cursor-pointer"
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        serverReady
                          ? "bg-[#10B981]"
                          : isStartingServer
                            ? "bg-amber-400 animate-pulse"
                            : "bg-zinc-600"
                      )}
                    />
                    <span>:4096</span>
                    <Power className="h-2.5 w-2.5 text-zinc-400" />
                  </button>
                  <button
                    type="button"
                    onClick={fetchSessions}
                    title="Refresh Sessions"
                    className="rounded p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" />
                  </button>
                </div>
              </div>

              {!serverReady && health?.error && (
                <div className="border-b border-red-500/20 bg-red-500/10 px-3 py-1.5 font-mono text-[10.5px] text-red-300">
                  {health.error}
                </div>
              )}

              {/* Pinned Levi Stage — fixed height, never scrolls with the feed */}
              <div
                className="flex shrink-0 flex-col items-center justify-start border-b border-white/[0.06] px-3 pt-2"
                style={{ height: 118 }}
              >
                <LeviCompanion
                  variant="hero"
                  size={84}
                  mode="developer"
                  layoutId="dev-levi-orb"
                  state={stageState}
                />
                {stageActive ? (
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-zinc-500">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        isStreaming ? "animate-pulse bg-[#10B981]" : "bg-zinc-600"
                      )}
                    />
                    <span>{stageCaption}</span>
                  </div>
                ) : (
                  <>
                    <div className="mt-1.5 text-[14px] font-semibold tracking-tight text-zinc-100">
                      What are we working on?
                    </div>
                    <span className="mt-1.5 inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#18181F] px-2 py-0.5 font-mono text-[10.5px] text-zinc-300">
                      <FolderGit2 className="h-3 w-3 text-zinc-500" />
                      <span>{folderBasename || "Cyber-Quant"}</span>
                    </span>
                  </>
                )}
              </div>

              {/* Antigravity Mission Feed */}
              <div
                ref={feedRef}
                className="flex-1 overflow-y-auto px-3.5 py-4"
                style={{ overflowAnchor: "none" }}
              >
                {loadingMessages ? (
                  <div className="py-12 text-center text-xs text-zinc-500">
                    Loading mission timeline...
                  </div>
                ) : messages.length === 0 ? (
                  <div className="w-full space-y-1.5">
                      {[
                        {
                          title: "Audit architecture & entrypoints",
                          prompt: "Audit repository architecture and summarize key entrypoints",
                          icon: FolderGit2,
                        },
                        {
                          title: "Find & fix recent regressions",
                          prompt: "Inspect recent git changes and find potential regressions or bugs",
                          icon: Bug,
                        },
                        {
                          title: "Explain data flow across modules",
                          prompt: "Explain the data flow across frontend, native bridge, and services",
                          icon: Layers,
                        },
                      ].map((action) => {
                        const Icon = action.icon;
                        return (
                          <button
                            key={action.title}
                            type="button"
                            onClick={() => handleSendPrompt(action.prompt)}
                            disabled={isStreaming}
                            className="flex w-full items-center gap-2.5 rounded-lg border border-white/[0.07] bg-[#111114] px-3 py-2 text-left text-[12px] text-zinc-300 transition-colors hover:border-white/[0.14] hover:bg-white/[0.04] hover:text-white disabled:opacity-40 cursor-pointer"
                          >
                            <Icon className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                            <span className="truncate">{action.title}</span>
                          </button>
                        );
                      })}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {messages.map((msg, msgIdx) => {
                      const isUser = msg.role === "user";
                      const isLastAssistant =
                        !isUser && msgIdx === messages.length - 1;
                      const toolParts = msg.parts.filter(
                        (p): p is OpenCodeToolPart => p.type === "tool"
                      );
                      const textParts = msg.parts.filter(
                        (p): p is { type: "text"; text: string } =>
                          p.type === "text" && Boolean((p as { text?: string }).text)
                      );

                      if (isUser) {
                        return (
                          <div
                            key={msg.id}
                            className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5 text-left"
                          >
                            <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                              YOU
                            </div>
                            <div className="text-[12.5px] leading-relaxed text-zinc-100 whitespace-pre-wrap">
                              {textParts.map((p) => p.text).join("\n")}
                            </div>
                          </div>
                        );
                      }

                      const bashTools = toolParts.filter((t) => isBashTool(t.tool));
                      const editTools = toolParts.filter((t) => isEditTool(t.tool));
                      const generalTools = toolParts.filter(
                        (t) => !isBashTool(t.tool) && !isEditTool(t.tool)
                      );

                      const mappedToolCalls: ToolCallItem[] = generalTools.map(
                        (t, idx) => ({
                          id: t.callID || t.id || `${msg.id}-tool-${idx}`,
                          tool: t.tool,
                          running: `Running ${t.tool}`,
                          done: `Completed ${t.tool}`,
                          detail:
                            typeof t.state?.input === "string"
                              ? t.state.input.slice(0, 60)
                              : undefined,
                          state: mapToolState(t.state?.status),
                          error: t.state?.error,
                        })
                      );

                      const touchedFiles = Array.from(
                        new Set(
                          toolParts
                            .map(extractFilePathFromTool)
                            .filter((p): p is string => Boolean(p))
                        )
                      );

                      const diffEdits = new Map<
                        string,
                        { oldStr: string; newStr: string }
                      >();
                      for (const t of editTools) {
                        const inp = t.state?.input as
                          | Record<string, unknown>
                          | undefined;
                        const oldStr =
                          (inp?.oldString as string) ||
                          (inp?.old_str as string) ||
                          "";
                        const newStr =
                          (inp?.newString as string) ||
                          (inp?.new_str as string) ||
                          (inp?.content as string) ||
                          "";
                        const fp = extractFilePathFromTool(t);
                        if (fp && (oldStr || newStr)) {
                          diffEdits.set(fp, { oldStr, newStr });
                        }
                      }

                      const diffFiles: FileChange[] = editTools
                        .map(buildDiffFileFromTool)
                        .filter((f): f is FileChange => f !== null);

                      return (
                        <div key={msg.id} className="space-y-2">
                          <div className="flex items-center gap-2 text-[11px] text-zinc-400">
                            <LeviCompanion
                              variant="avatar"
                              size={20}
                              mode="developer"
                              state={
                                isLastAssistant && isStreaming
                                  ? "thinking"
                                  : "idle"
                              }
                            />
                            <span className="font-medium text-zinc-200">
                              OpenCode
                            </span>
                            <span className="text-zinc-600">·</span>
                            <span className="truncate font-mono text-[10.5px] text-zinc-500">
                              {activeDevModelLabel}
                            </span>
                          </div>

                          {localModelWarming && (
                            <div className="flex items-center gap-2 mb-2 text-[11px] text-zinc-400">
                              <span
                                className="h-1.5 w-1.5 rounded-full bg-[#10B981] animate-pulse"
                              />
                              <span className="font-medium text-emerald-400">
                                Warming up local model &amp; loading workspace
                                context…
                              </span>
                            </div>
                          )}

                          <div className="ml-1.5 space-y-2.5 border-l border-white/[0.08] pl-3">

                          {isLastAssistant &&
                            isStreaming &&
                            liveAgentSteps.length === 0 && (
                              <div className="flex items-center gap-2 text-[12px] text-zinc-400">
                                <span className="h-1.5 w-1.5 rounded-full bg-[#10B981] animate-pulse" />
                                <span>
                                  {streamingStatus || `Waiting for ${activeDevModelLabel}...`}
                                </span>
                              </div>
                            )}

                          {isLastAssistant &&
                            !isStreaming &&
                            lastCompletedDurationSec !== null &&
                            textParts.length > 0 && (
                              <div className="font-mono text-[10.5px] text-zinc-500">
                                Completed in {lastCompletedDurationSec}s
                              </div>
                            )}

                          {isLastAssistant &&
                            isStreaming &&
                            liveAgentSteps.length > 0 && (
                              <AIStateLoading
                                steps={liveAgentSteps}
                                collapseWhenDone
                                className="mx-0 max-w-none justify-start"
                              />
                            )}

                          {mappedToolCalls.length > 0 && (
                            <AIToolCalls calls={mappedToolCalls} />
                          )}

                          {touchedFiles.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {touchedFiles.map((fp) => (
                                <button
                                  key={fp}
                                  type="button"
                                  onClick={() => openFileInEditor(fp)}
                                  title={`Open ${fp} in Monaco Editor`}
                                  className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#111114] px-2 py-0.5 font-mono text-[10.5px] text-sky-400 hover:border-sky-400/40 hover:bg-sky-500/10 cursor-pointer"
                                >
                                  <span>{fp.split(/[/\\]/).pop()}</span>
                                </button>
                              ))}
                            </div>
                          )}

                          {bashTools.map((bt, bIdx) => {
                            const inp = bt.state?.input as
                              | { command?: string }
                              | string
                              | undefined;
                            const cmd =
                              typeof inp === "string"
                                ? inp
                                : inp?.command || JSON.stringify(inp ?? "");
                            const out =
                              typeof bt.state?.output === "string"
                                ? bt.state.output
                                : bt.state?.error || "";
                            const st =
                              bt.state?.status === "error"
                                ? "error"
                                : bt.state?.status === "completed" ||
                                    bt.state?.status === "done"
                                  ? "done"
                                  : "running";
                            return (
                              <AICodeRun
                                key={bt.callID || bt.id || `${msg.id}-bash-${bIdx}`}
                                filename="terminal"
                                code={cmd}
                                stdout={out}
                                status={st}
                              />
                            );
                          })}

                          {diffFiles.length > 0 && (
                            <>
                              <div className="flex flex-wrap gap-1.5 mb-3">
                                {diffFiles.map((df) => {
                                  const edit = diffEdits.get(df.path);
                                  return (
                                    <button
                                      key={df.path}
                                      type="button"
                                      disabled={!edit}
                                      onClick={() =>
                                        edit &&
                                        openDiffInEditor(
                                          df.path,
                                          edit.oldStr,
                                          edit.newStr
                                        )
                                      }
                                      title={`View diff for ${df.path}`}
                                      className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#111114] px-2 py-0.5 font-mono text-[10.5px] text-sky-400 hover:border-sky-400/40 hover:bg-sky-500/10 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                    >
                                      <span className="text-[10px]">Diff</span>
                                    </button>
                                  );
                                })}
                              </div>
                              <AIDiffReview files={diffFiles} />
                            </>
                          )}

                           {textParts.length > 0 && (
                             <div className="text-[13px] leading-relaxed text-zinc-200">
                               <MarkdownRenderer
                                 content={textParts.map((p) => p.text).join("\n")}
                               />
                             </div>
                           )}
                           {textParts.length > 0 && (
                             <div className="mt-2 flex items-center gap-1">
                               <button
                                 type="button"
                                 onClick={() =>
                                   navigator.clipboard?.writeText(
                                     textParts.map((p) => p.text).join("\n")
                                   )
                                 }
                                 className="rounded p-1 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                                 title="Copy"
                               >
                                 Copy
                               </button>
                               <button
                                 type="button"
                                 className="rounded p-1 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                                 title="Like"
                               >
                                 👍
                               </button>
                               <button
                                 type="button"
                                 className="rounded p-1 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                                 title="Dislike"
                               >
                                 👎
                               </button>
                             </div>
                           )}
                           </div>
                        </div>
                      );
                    })}

                    {pendingPermission && (
                      <AIToolApproval
                        calls={[
                          {
                            id: pendingPermission.id,
                            tool: pendingPermission.type,
                            title:
                              pendingPermission.title ||
                              `Run ${pendingPermission.type}`,
                            input: pendingPermission.metadata
                              ? JSON.stringify(
                                  pendingPermission.metadata,
                                  null,
                                  2
                                )
                              : pendingPermission.type,
                            reason: `OpenCode requests permission to execute ${pendingPermission.type}.`,
                            destructive: pendingPermission.type
                              .toLowerCase()
                              .includes("bash"),
                            state: isRespondingPermission
                              ? "approval-responded"
                              : "approval-requested",
                          },
                        ]}
                        onRespond={(_id, approved, always) => {
                          handlePermissionDecision(
                            !approved ? "reject" : always ? "always" : "once"
                          );
                        }}
                      />
                    )}

                    {stalledReason && (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-300">
                        <div className="flex items-center gap-2">
                          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                          <span>{stalledReason}</span>
                        </div>
                        {lastSubmittedPrompt && (
                          <button
                            type="button"
                            onClick={() => handleSendPrompt(lastSubmittedPrompt)}
                            className="shrink-0 rounded border border-amber-400/30 bg-amber-400/15 px-2 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-400/25 cursor-pointer"
                          >
                            Retry
                          </button>
                        )}
                      </div>
                    )}

                    {streamError && (
                      <div className="flex items-center gap-2 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[11.5px] text-red-400">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>{streamError}</span>
                      </div>
                    )}

                    <div ref={messagesEndRef} />
                  </div>
                )}
              </div>

              {/* Two-Row Uncramped Agent Composer (#18181D) */}
              <div className="relative shrink-0 border-t border-white/[0.06] bg-[#111115] p-2.5">
                {refPickerOpen && editorTabs.length > 0 && (
                  <div className="absolute bottom-full left-2.5 right-2.5 z-30 mb-1.5 rounded-lg border border-white/[0.1] bg-[#18181D] p-1.5 shadow-xl">
                    <div className="mb-1 px-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Reference Open Tab
                    </div>
                    {editorTabs.map((t) => (
                      <button
                        key={t.path}
                        type="button"
                        onClick={() => {
                          if (!attachments.some((a) => a.id === t.path)) {
                            setAttachments((prev) => [
                              ...prev,
                              { id: t.path, name: t.name, content: t.content },
                            ]);
                          }
                          setRefPickerOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded px-2 py-1 text-left font-mono text-[11px] text-zinc-300 hover:bg-white/[0.06] hover:text-white cursor-pointer"
                      >
                        <Paperclip className="h-3 w-3 text-zinc-500" />
                        <span className="truncate">{t.name}</span>
                      </button>
                    ))}
                  </div>
                )}

                <div
                  className="relative rounded-xl transition-all duration-200"
                  style={{
                    padding: 1,
                    background: isComposerFocused || isStreaming
                      ? "linear-gradient(135deg, #19C3B3, #8A5CFF, #3B6BFF)"
                      : "rgba(255,255,255,0.08)",
                    boxShadow:
                      isComposerFocused || isStreaming
                        ? "0 0 18px 0 rgba(138,92,255,0.22)"
                        : "none",
                  }}
                >
                  <div
                    className="rounded-[11px] bg-[#131318] transition-colors duration-200"
                  >
                    {/* Attached @file chips */}
                  {attachments.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 px-3 pt-2">
                      {attachments.map((att) => (
                        <span
                          key={att.id}
                          className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#111114] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300"
                        >
                          <span className="max-w-[140px] truncate">{att.name}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setAttachments((prev) =>
                                prev.filter((a) => a.id !== att.id)
                              )
                            }
                            className="text-zinc-500 hover:text-white cursor-pointer"
                            aria-label={`Remove ${att.name}`}
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Top Row: Full-width auto-growing textarea */}
                  <textarea
                    value={inputPrompt}
                    onChange={(e) => setInputPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSendPrompt();
                      }
                    }}
                    onFocus={() => setIsComposerFocused(true)}
                    onBlur={() => setIsComposerFocused(false)}
                    placeholder="Assign a coding task or type @ to reference files..."
                    rows={2}
                    className="min-h-[44px] max-h-[140px] w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[12.5px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 outline-none"
                  />

                  {/* Bottom Toolbar Row */}
                  <div className="flex items-center justify-between border-t border-white/[0.05] px-2 py-1.5">
                    <div className="flex items-center gap-1">
                      <input
                        ref={agentFileInputRef}
                        type="file"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const reader = new FileReader();
                          reader.onload = () => {
                            setAttachments((prev) => [
                              ...prev,
                              {
                                id: `${file.name}-${Date.now()}`,
                                name: file.name,
                                content:
                                  typeof reader.result === "string"
                                    ? reader.result.slice(0, 12000)
                                    : undefined,
                              },
                            ]);
                          };
                          reader.readAsText(file);
                          e.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => agentFileInputRef.current?.click()}
                        title="Attach file"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                      >
                        <Paperclip className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setRefPickerOpen((o) => !o)}
                        disabled={editorTabs.length === 0}
                        title={
                          editorTabs.length > 0
                            ? "Reference open editor tab"
                            : "Open a file in the editor to reference it"
                        }
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 disabled:opacity-35 cursor-pointer"
                      >
                        <AtSign className="h-3.5 w-3.5" />
                      </button>
                      <AIModelSelector
                        compact
                        storageScope="developer"
                        models={availableModels}
                        onRefresh={syncOpenCodeModels}
                        isRefreshing={isRefreshingModels}
                        value={modelSelection}
                        onChange={(sel) => {
                          setInternalModel(sel);
                          onSelectModelKey?.(sel.model);
                        }}
                      />
                    </div>

                    <div className="flex items-center gap-1.5">
                      <AIContextMeter
                        segments={contextSegments}
                        limit={16384}
                      />
                      {isStreaming ? (
                        <button
                          type="button"
                          onClick={handleCancel}
                          title="Stop agent"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-red-500/40 bg-red-500/20 text-red-400 hover:bg-red-500/30 cursor-pointer"
                        >
                          <Square className="h-3 w-3 fill-current" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleSendPrompt()}
                          disabled={!inputPrompt.trim()}
                          title="Send task"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500 text-zinc-950 transition-colors hover:bg-emerald-400 disabled:bg-white/[0.08] disabled:text-zinc-500 cursor-pointer"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  </div>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
