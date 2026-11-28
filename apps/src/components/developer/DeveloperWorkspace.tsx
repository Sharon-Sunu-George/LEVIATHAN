import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  ArrowRight,
  Bug,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  FolderOpen,
  Layers,
  Plus,
  Terminal,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/chat/MarkdownRenderer";
import {
  AIInputSelector,
  type AttachedContextItem,
  type SlashCommandOption,
} from "@/components/kokonutui/ai-input-selector";
import type {
  ModelOption as KokonutModelOption,
  ModelSelection,
} from "@/components/kokonutui/ai-model-selector";
import type { ContextSegment } from "@/components/kokonutui/ai-context-meter";
import {
  AIStateLoading,
  type AgentStep,
} from "@/components/kokonutui/ai-state-loading";
import AIToolCalls, {
  type ToolCallItem,
  type ToolCallState,
} from "@/components/kokonutui/ai-tool-calls";
import AICodeRun from "@/components/kokonutui/ai-code-run";
import AIDiffReview, {
  type FileChange,
} from "@/components/kokonutui/ai-diff-review";
import AIToolApproval, {
  type ToolCall as ApprovalToolCall,
} from "@/components/kokonutui/ai-tool-approval";
import HoldButton from "@/components/kokonutui/hold-button";
import {
  OpenCodeHealthStatus,
  OpenCodeSession,
  OpenCodeMessage,
  OpenCodeTextPart,
  OpenCodeToolPart,
  PermissionRequest,
  DeveloperStreamEvent,
  checkOpenCodeHealth,
  ensureOpenCodeStarted,
  stopOpenCode,
  selectProjectDirectory,
  listOpenCodeModels,
  listOllamaInstalledModels,
  getOpenCodeRecentLogs,
  listDeveloperSessions,
  createDeveloperSession,
  getDeveloperSessionMessages,
  streamDeveloperPrompt,
  cancelDeveloperPrompt,
  respondDeveloperPermission,
} from "@/lib/chatApi";

export interface DevModelConfig {
  id: string;
  providerId: string;
  modelId: string;
  name: string;
}

export const DEV_MODEL_CONFIGS: DevModelConfig[] = [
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

const DEV_QUICK_ACTIONS = [
  {
    title: "Inspect repository structure",
    subtitle: "Map entrypoints, packages, and key modules",
    prompt: "Inspect repository structure and summarize key modules",
    icon: FolderGit2,
  },
  {
    title: "Audit recent changes for bugs",
    subtitle: "Check git status, diffs, and potential regressions",
    prompt: "Check git status and recent changes for potential bugs",
    icon: Bug,
  },
  {
    title: "Explain architecture & data flow",
    subtitle: "Trace how frontend, native bridge, and services connect",
    prompt: "Explain the architecture and data flow in this project",
    icon: Layers,
  },
];

function mapToolState(raw?: string): ToolCallState {
  switch (raw) {
    case "completed":
    case "done":
    case "output-available":
      return "output-available";
    case "error":
    case "failed":
    case "output-error":
      return "output-error";
    case "denied":
    case "rejected":
    case "output-denied":
      return "output-denied";
    case "pending":
    case "input-streaming":
      return "input-streaming";
    default:
      return "input-available";
  }
}

function isBashTool(name: string): boolean {
  return /bash|shell|terminal|exec|run_command|cmd/i.test(name);
}

function isEditTool(name: string): boolean {
  return /edit|write|patch|replace|create_file/i.test(name);
}

function isDestructivePermission(perm: PermissionRequest): boolean {
  return /bash|shell|rm|delete|write|edit|exec|patch/i.test(
    `${perm.type} ${perm.title}`
  );
}

function buildDiffFileFromTool(part: OpenCodeToolPart): FileChange | null {
  const input = part.state?.input as Record<string, unknown> | undefined;
  if (!input || typeof input !== "object") return null;

  const filePath =
    (typeof input.filePath === "string" && input.filePath) ||
    (typeof input.path === "string" && input.path) ||
    (typeof input.file === "string" && input.file);
  if (!filePath) return null;

  const oldStr =
    typeof input.oldString === "string"
      ? input.oldString
      : typeof input.old_str === "string"
        ? input.old_str
        : "";
  const newStr =
    typeof input.newString === "string"
      ? input.newString
      : typeof input.new_str === "string"
        ? input.new_str
        : typeof input.content === "string"
          ? input.content
          : "";

  if (!oldStr && !newStr) return null;

  const lines = [
    ...(oldStr
      ? oldStr
          .split("\n")
          .slice(0, 12)
          .map((t) => ({ type: "remove" as const, text: t }))
      : []),
    ...(newStr
      ? newStr
          .split("\n")
          .slice(0, 16)
          .map((t) => ({ type: "add" as const, text: t }))
      : []),
  ];

  return {
    path: filePath,
    created: !oldStr && Boolean(newStr),
    hunks: [{ start: 1, lines }],
  };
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
  registerActions?: (actions: {
    newSession: () => void;
    selectWorkspace: () => void;
    clearView: () => void;
  }) => void;
}

export function DeveloperWorkspace({
  isActive = true,
  sidebarOpen = true,
  selectedModelKey: controlledModelKey,
  onSelectModelKey,
  onStreamingChange,
  onHealthChange,
  onInspectorStateChange,
  registerActions,
}: DeveloperWorkspaceProps) {
  const hasBeenActivatedRef = useRef(false);

  const [projectDir, setProjectDir] = useState<string | null>(() => {
    return localStorage.getItem(LOCAL_STORAGE_PROJECT_KEY) || null;
  });

  const [health, setHealth] = useState<OpenCodeHealthStatus | null>(null);
  const [isStartingServer, setIsStartingServer] = useState(false);

  const [filesExpanded, setFilesExpanded] = useState(true);
  const [sessionsExpanded, setSessionsExpanded] = useState(true);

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

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const skipNextSessionLoadRef = useRef(false);
  const lastEventAtRef = useRef<number>(0);
  const streamStartAtRef = useRef<number>(0);
  const hasReceivedContentRef = useRef<boolean>(false);

  useEffect(() => {
    onStreamingChange?.(isStreaming);
  }, [isStreaming, onStreamingChange]);

  // Inactivity Watchdog (90s cold-start before any token/tool arrives, 45s once streaming begins)
  useEffect(() => {
    if (!isStreaming) return;
    const id = setInterval(() => {
      const timeoutMs = hasReceivedContentRef.current ? 45000 : 90000;
      if (
        lastEventAtRef.current > 0 &&
        Date.now() - lastEventAtRef.current >= timeoutMs
      ) {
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
  }, [isStreaming]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync models from OpenCode CLI / server / ~/.config/opencode
  const syncOpenCodeModels = useCallback(async () => {
    setIsRefreshingModels(true);
    try {
      const discovered = await listOpenCodeModels();
      if (!discovered || discovered.length === 0) return;
      const merged: KokonutModelOption[] = [...DEVELOPER_MODELS];
      for (const m of discovered) {
        if (!merged.some((e) => e.id === m.id)) {
          const badge = m.is_local
            ? "Ollama · Local"
            : m.provider_name.toLowerCase() === "opencode"
              ? "OpenCode · Cloud"
              : `OpenCode · Cloud (${m.provider_name})`;
          merged.push({
            id: m.id,
            name: m.name,
            description: badge,
            group: m.is_local ? "Local Ollama Models" : "OpenCode Models",
            providerID: m.provider_id,
            modelID: m.model_id,
            efforts: [
              { id: "low", label: "Fast", hint: "Direct tool calls." },
              { id: "medium", label: "Balanced", hint: "Default coding agent." },
              { id: "high", label: "Deep", hint: "Thorough multi-step planning." },
            ],
            defaultEffort: "medium",
          });
        }
      }
      // Group cleanly: Local Ollama Models first (keeping default gemma4:e2b at top), then OpenCode Models
      const localModels = merged.filter((m) => m.group === "Local Ollama Models");
      const openCodeModels = merged.filter((m) => m.group !== "Local Ollama Models");
      setAvailableModels([...localModels, ...openCodeModels]);
    } catch {
      // Keep default local models if discovery fails
    } finally {
      setIsRefreshingModels(false);
    }
  }, []);

  useEffect(() => {
    syncOpenCodeModels();
  }, [syncOpenCodeModels]);

  const scrollToBottom = useCallback((smooth = true) => {
    messagesEndRef.current?.scrollIntoView({
      behavior: smooth ? "smooth" : "auto",
    });
  }, []);

  const handleSelectProject = useCallback(async () => {
    try {
      const selected = await selectProjectDirectory();
      if (selected) {
        setProjectDir(selected);
        localStorage.setItem(LOCAL_STORAGE_PROJECT_KEY, selected);
      }
    } catch (err) {
      console.error("Failed to select project directory:", err);
    }
  }, []);

  const handleClearProject = () => {
    setProjectDir(null);
    localStorage.removeItem(LOCAL_STORAGE_PROJECT_KEY);
    setActiveSessionId(null);
    setSessions([]);
    setMessages([]);
  };

  const refreshHealth = useCallback(async () => {
    try {
      const status = await checkOpenCodeHealth();
      setHealth(status);
      onHealthChange?.(status);
      return status;
    } catch {
      const fallback: OpenCodeHealthStatus = {
        healthy: false,
        hostname: "127.0.0.1",
        port: 4096,
        managed: false,
        error: "Failed to connect to OpenCode service",
      };
      setHealth(fallback);
      onHealthChange?.(fallback);
      return null;
    }
  }, [onHealthChange]);

  const handleStartServer = async () => {
    setIsStartingServer(true);
    try {
      const status = await ensureOpenCodeStarted();
      setHealth(status);
      onHealthChange?.(status);
    } catch (err) {
      const fallback: OpenCodeHealthStatus = {
        healthy: false,
        hostname: "127.0.0.1",
        port: 4096,
        managed: false,
        error: err instanceof Error ? err.message : String(err),
      };
      setHealth(fallback);
      onHealthChange?.(fallback);
    } finally {
      setIsStartingServer(false);
    }
  };

  const handleStopServer = async () => {
    setIsStartingServer(true);
    try {
      await stopOpenCode();
      await refreshHealth();
    } finally {
      setIsStartingServer(false);
    }
  };

  // Lazy start: only triggered once Developer Assistant is opened
  useEffect(() => {
    if (!isActive && !hasBeenActivatedRef.current) {
      return;
    }
    hasBeenActivatedRef.current = true;

    let mounted = true;
    async function initialStart() {
      setIsStartingServer(true);
      try {
        const status = await ensureOpenCodeStarted();
        if (mounted) {
          setHealth(status);
          onHealthChange?.(status);
        }
      } catch {
        if (mounted) {
          await refreshHealth();
        }
      } finally {
        if (mounted) setIsStartingServer(false);
      }
    }

    initialStart();
    const interval = setInterval(refreshHealth, 5000);
    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, [isActive, refreshHealth, onHealthChange]);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const list = await listDeveloperSessions(projectDir || undefined);
      const sorted = [...list].sort(
        (a, b) => (b.time?.updated || 0) - (a.time?.updated || 0)
      );
      setSessions(sorted);
      return sorted;
    } catch (err) {
      console.error("Failed to list sessions:", err);
      return [];
    } finally {
      setLoadingSessions(false);
    }
  }, [projectDir]);

  useEffect(() => {
    if (!isActive && !hasBeenActivatedRef.current) {
      return;
    }
    loadSessions().then((list) => {
      if (list.length > 0 && !activeSessionId) {
        setActiveSessionId(list[0].id);
      } else if (list.length === 0) {
        setActiveSessionId(null);
        setMessages([]);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, projectDir, loadSessions]);

  useEffect(() => {
    if (!activeSessionId) {
      setMessages([]);
      return;
    }
    // Prevent overwriting optimistic messages when a new session is created mid-submit
    if (skipNextSessionLoadRef.current) {
      skipNextSessionLoadRef.current = false;
      return;
    }

    let isMounted = true;
    setLoadingMessages(true);

    getDeveloperSessionMessages(activeSessionId)
      .then((msgs) => {
        if (isMounted) {
          setMessages(msgs);
          setTimeout(() => scrollToBottom(false), 50);
        }
      })
      .catch((err) => {
        console.error("Failed to load session messages:", err);
        if (isMounted) setMessages([]);
      })
      .finally(() => {
        if (isMounted) setLoadingMessages(false);
      });

    return () => {
      isMounted = false;
    };
  }, [activeSessionId, scrollToBottom]);

  const handleNewSession = useCallback(async () => {
    if (isStreaming) return;
    try {
      const title = `Session ${sessions.length + 1} (${new Date().toLocaleTimeString(
        [],
        { hour: "2-digit", minute: "2-digit" }
      )})`;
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
      console.error("Failed to create session:", err);
      setStreamError(`Could not create session: ${err}`);
    }
  }, [isStreaming, sessions.length, projectDir]);

  useEffect(() => {
    registerActions?.({
      newSession: handleNewSession,
      selectWorkspace: handleSelectProject,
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
          setStreamingStatus(null);
          setIsStreaming(false);
          break;

        case "done":
          setIsStreaming(false);
          setStreamingStatus(null);
          if (streamStartAtRef.current > 0) {
            setLastCompletedDurationSec(
              Math.max(1, Math.round((Date.now() - streamStartAtRef.current) / 1000))
            );
          }
          loadSessions();
          break;
      }
    },
    [scrollToBottom, loadSessions]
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
                ? `[Attached: ${a.name}]\n\`\`\`\n${a.content}\n\`\`\``
                : `[Attached: ${a.name}]`
            )
            .join("\n\n")
        : "";
    const text = rawText + attachmentContext;

    // 1. Immediately clear input & show optimistic user + assistant turn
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

    // 2. Ensure OpenCode is booted if user submitted while starting/offline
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

    // 3. Create OpenCode session if needed without wiping optimistic messages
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

    // Validate local Ollama model availability before dispatching to OpenCode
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
        // Ignore if Ollama tag check fails and let OpenCode handle it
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
      console.error("Failed to cancel prompt:", err);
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
        decision === "reject" ? "Permission rejected" : "Permission granted"
      );
    } catch (err) {
      setStreamError(`Permission response failed: ${err}`);
    } finally {
      setIsRespondingPermission(false);
    }
  };

  const folderBasename = projectDir
    ? projectDir.split(/[\\/]/).filter(Boolean).pop() || projectDir
    : null;

  const liveAgentSteps: AgentStep[] = useMemo(() => {
    if (!isStreaming) return [];
    const lastMsg = messages[messages.length - 1];
    const toolParts = (lastMsg?.parts || []).filter(
      (p): p is OpenCodeToolPart => p.type === "tool"
    );
    const hasText = (lastMsg?.parts || []).some(
      (p) => p.type === "text" && (p as { text?: string }).text
    );

    const steps: AgentStep[] = [
      {
        id: "plan",
        label: streamingStatus || `Waiting for ${activeDevModelLabel}...`,
        status: toolParts.length > 0 || hasText ? "done" : "running",
        detail: projectDir ? [`workspace: ${folderBasename}`] : undefined,
      },
    ];

    if (toolParts.length > 0) {
      const anyRunning = toolParts.some(
        (t) =>
          t.state?.status !== "completed" &&
          t.state?.status !== "done" &&
          t.state?.status !== "error"
      );
      steps.push({
        id: "tools",
        label: `Executing ${toolParts.length} tool call${
          toolParts.length > 1 ? "s" : ""
        }`,
        status: anyRunning ? "running" : "done",
        detail: toolParts.map(
          (t) => `${t.tool}: ${t.state?.status || "running"}`
        ),
      });
    }

    if (hasText) {
      steps.push({
        id: "respond",
        label: "Synthesizing response",
        status: "running",
      });
    }

    return steps;
  }, [isStreaming, messages, streamingStatus, projectDir, folderBasename]);

  const contextSegments: ContextSegment[] = useMemo(() => {
    const historyChars = messages.reduce(
      (acc, m) =>
        acc +
        m.parts.reduce(
          (pAcc, p) =>
            pAcc +
            (p.type === "text" ? ((p as { text?: string }).text || "").length : 120),
          0
        ),
      0
    );
    return [
      { id: "sys", label: "Agent Prompt", tokens: 640, color: "bg-zinc-500" },
      {
        id: "hist",
        label: "Session Context",
        tokens: Math.round(historyChars / 4),
        color: "bg-emerald-500",
      },
      {
        id: "draft",
        label: "Draft & Files",
        tokens: Math.round(
          (inputPrompt.length +
            attachments.reduce((a, b) => a + (b.content?.length || 0), 0)) /
            4
        ),
        color: "bg-zinc-300",
      },
    ];
  }, [messages, inputPrompt, attachments]);

  const slashCommands: SlashCommandOption[] = useMemo(
    () => [
      {
        command: "/review",
        label: "Code Review",
        description: "Review git diff or workspace files",
        insertText:
          "Review the recent changes in this workspace for bugs and edge cases.",
      },
      {
        command: "/test",
        label: "Run Tests",
        description: "Detect and run test suite",
        insertText: "Run the project test suite and report any failures.",
      },
      {
        command: "/explain",
        label: "Explain Repo",
        description: "Summarize architecture & entrypoints",
        insertText:
          "Explain the folder structure and core entrypoints of this repository.",
      },
      {
        command: "/new",
        label: "New Session",
        description: "Create a fresh OpenCode session",
        onTrigger: handleNewSession,
      },
    ],
    [handleNewSession]
  );

  const approvalCalls: ApprovalToolCall[] = useMemo(() => {
    if (!pendingPermission) return [];
    return [
      {
        id: pendingPermission.id,
        tool: pendingPermission.type || "tool",
        title: pendingPermission.title,
        input:
          typeof pendingPermission.pattern === "string"
            ? pendingPermission.pattern
            : JSON.stringify(
                pendingPermission.metadata ?? pendingPermission.pattern ?? {},
                null,
                2
              ),
        destructive: isDestructivePermission(pendingPermission),
        state: "approval-requested",
      },
    ];
  }, [pendingPermission]);

  const serverReady = health?.healthy === true;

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
    onInspectorStateChange,
    projectDir,
    activeDevModelLabel,
    activeModelKey,
    pendingPermission,
    sessions.length,
  ]);

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#0F1013] text-[#E4E4E7]">
      {/* Left Explorer Sidebar (260px, #0A0A0C) */}
      {sidebarOpen && (
        <aside className="flex w-[260px] shrink-0 flex-col border-r border-white/[0.08] bg-[#0A0A0C]">
          {/* Consolidated Workspace & OpenCode Runtime Header */}
          <div className="space-y-2.5 border-b border-white/[0.08] p-3">
            <div className="rounded-xl border border-white/[0.08] bg-[#16181D] p-2.5">
              {projectDir ? (
                <div
                  className="flex items-center justify-between gap-2"
                  title={projectDir}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <span className="truncate font-mono text-[12px] font-medium text-zinc-100">
                      {folderBasename}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={handleSelectProject}
                      className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                    >
                      Switch
                    </button>
                    <button
                      type="button"
                      onClick={handleClearProject}
                      className="rounded p-0.5 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
                      title="Unmount workspace"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleSelectProject}
                  className="flex w-full items-center gap-2 text-left text-[12px] text-zinc-300 transition-colors hover:text-white cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span>Select Project Folder...</span>
                </button>
              )}

              {/* Inline OpenCode Engine Row */}
              <div className="mt-2 flex items-center justify-between border-t border-white/[0.06] pt-2 text-[11px]">
                <span className="flex items-center gap-1.5 font-mono text-zinc-400">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      serverReady
                        ? "bg-[#10B981]"
                        : isStartingServer
                          ? "bg-zinc-400 animate-pulse"
                          : "bg-zinc-600"
                    )}
                  />
                  <span>127.0.0.1:4096</span>
                </span>
                {serverReady ? (
                  <button
                    type="button"
                    onClick={handleStopServer}
                    disabled={isStartingServer}
                    className="rounded px-1.5 py-0.5 text-[10.5px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStartServer}
                    disabled={isStartingServer}
                    className="rounded px-1.5 py-0.5 text-[10.5px] text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-white cursor-pointer"
                  >
                    {isStartingServer ? "Starting..." : "Start"}
                  </button>
                )}
              </div>
              {!serverReady && health?.error && (
                <p
                  className="mt-1.5 break-words font-mono text-[10.5px] leading-snug text-red-400/90"
                  title={health.error}
                >
                  {health.error}
                </p>
              )}
            </div>

            {/* Clean Monochrome New Coding Session Button */}
            <button
              type="button"
              onClick={handleNewSession}
              disabled={isStreaming || !serverReady}
              className="flex h-9 w-full items-center justify-between rounded-lg border border-white/[0.08] bg-white/[0.05] px-3 text-[13px] font-medium text-zinc-100 transition-colors duration-150 hover:bg-white/[0.09] disabled:opacity-45 cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Plus className="h-3.5 w-3.5 text-zinc-400" />
                <span>New Coding Session</span>
              </span>
              <kbd className="font-mono text-[11px] text-zinc-500">Ctrl N</kbd>
            </button>
          </div>

          {/* Collapsible FILES & SESSIONS */}
          <div className="flex-1 space-y-3 overflow-y-auto px-2.5 py-3">
            {/* FILES Section */}
            <div>
              <button
                type="button"
                onClick={() => setFilesExpanded((v) => !v)}
                className="flex w-full items-center gap-1 px-1.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-zinc-500 hover:text-zinc-300 cursor-pointer"
              >
                {filesExpanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
                <span>Files</span>
              </button>
              {filesExpanded && (
                <div className="mt-1 space-y-0.5 px-1.5">
                  {projectDir ? (
                    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-2 text-[12px] text-zinc-400">
                      <div className="flex items-center gap-2 font-mono text-zinc-200">
                        <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        <span className="truncate">{folderBasename}/</span>
                      </div>
                      <p className="mt-1 truncate font-mono text-[10.5px] text-zinc-500">
                        {projectDir}
                      </p>
                    </div>
                  ) : (
                    <p className="px-1.5 py-1.5 text-[12px] text-zinc-500">
                      No folder mounted.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* SESSIONS Section */}
            <div>
              <button
                type="button"
                onClick={() => setSessionsExpanded((v) => !v)}
                className="flex w-full items-center gap-1 px-1.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-zinc-500 hover:text-zinc-300 cursor-pointer"
              >
                {sessionsExpanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
                <span>Sessions</span>
              </button>
              {sessionsExpanded && (
                <div className="mt-1 space-y-0.5">
                  {loadingSessions ? (
                    <div className="px-2.5 py-2 text-[12.5px] text-zinc-500">
                      Loading sessions...
                    </div>
                  ) : sessions.length === 0 ? (
                    <div className="px-2.5 py-2 text-[12.5px] text-zinc-500">
                      No sessions yet.
                    </div>
                  ) : (
                    sessions.map((sess) => {
                      const selected = sess.id === activeSessionId;
                      return (
                        <button
                          key={sess.id}
                          type="button"
                          onClick={() => !isStreaming && setActiveSessionId(sess.id)}
                          className={cn(
                            "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors cursor-pointer",
                            selected
                              ? "bg-white/[0.08] font-medium text-white"
                              : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <Terminal className="h-3.5 w-3.5 shrink-0 opacity-60" />
                            <span className="truncate">
                              {sess.title || "Untitled Session"}
                            </span>
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </div>
        </aside>
      )}

      {/* Main Workbench Canvas (#0F1013) */}
      <section className="relative flex min-w-0 flex-1 flex-col bg-[#0F1013]">
        <div className="flex-1 overflow-y-auto pt-6 pb-4">
          <div className="mx-auto w-full max-w-[780px] px-6">
            {loadingMessages ? (
              <div className="py-12 text-center text-xs text-zinc-500">
                Loading session history...
              </div>
            ) : messages.length === 0 && !isStreaming ? (
              <div className="mx-auto flex min-h-[56vh] max-w-[680px] flex-col justify-center">
                <div className="mb-4 inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04]">
                  <Terminal className="h-4 w-4 text-zinc-200" />
                </div>
                <h1 className="text-[18px] font-medium tracking-tight text-zinc-100">
                  LEVIATHAN Developer
                </h1>
                <p className="mt-1 font-mono text-[12px] text-zinc-500">
                  {projectDir || "Select a project folder in the explorer to begin."}
                </p>

                {/* 3 Structured Horizontal Action Rows */}
                <div className="mt-6 divide-y divide-white/[0.07] overflow-hidden rounded-xl border border-white/[0.08] bg-[#16181D]">
                  {DEV_QUICK_ACTIONS.map((action) => {
                    const Icon = action.icon;
                    return (
                      <button
                        key={action.title}
                        type="button"
                        onClick={() => handleSendPrompt(action.prompt)}
                        disabled={isStreaming}
                        className="group flex w-full items-center justify-between px-4 py-3 text-left transition-colors duration-150 hover:bg-white/[0.04] disabled:opacity-40 cursor-pointer"
                      >
                        <div className="flex items-center gap-3">
                          <Icon className="h-4 w-4 shrink-0 text-zinc-400 group-hover:text-zinc-200" />
                          <div>
                            <div className="text-[13px] font-medium text-zinc-200 group-hover:text-white">
                              {action.title}
                            </div>
                            <div className="text-[11.5px] text-zinc-500">
                              {action.subtitle}
                            </div>
                          </div>
                        </div>
                        <ArrowRight className="h-3.5 w-3.5 text-zinc-600 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-zinc-300" />
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-6 pb-4">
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
                        className="rounded-lg border border-white/[0.08] bg-[#16181D] px-4 py-3"
                      >
                        <div className="min-w-0 whitespace-pre-wrap text-[13.5px] leading-relaxed text-zinc-100">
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

                  const diffFiles: FileChange[] = editTools
                    .map(buildDiffFileFromTool)
                    .filter((f): f is FileChange => f !== null);

                  return (
                    <div key={msg.id} className="flex flex-col items-start">
                      <div className="mb-2 flex items-center gap-2 text-xs text-zinc-400">
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-white/[0.08] bg-[#16181D] text-zinc-300">
                          <Terminal className="h-3 w-3" />
                        </span>
                        <span className="font-medium text-zinc-200">
                          OpenCode
                        </span>
                        <span className="text-zinc-600">·</span>
                        <span className="font-mono text-[11px] text-zinc-500">
                          {activeDevModelLabel}
                        </span>
                      </div>

                      <div className="w-full space-y-3 text-left items-start pl-7">
                        {isLastAssistant &&
                          isStreaming &&
                          liveAgentSteps.length === 0 && (
                            <div className="flex items-center gap-2 text-[13px] text-zinc-400">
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
                            <div className="text-[11px] font-mono text-zinc-500">
                              Completed in {lastCompletedDurationSec}s
                            </div>
                          )}

                        {isLastAssistant &&
                          isStreaming &&
                          liveAgentSteps.length > 0 && (
                            <div className="w-full text-left">
                              <AIStateLoading
                                steps={liveAgentSteps}
                                collapseWhenDone
                                className="mx-0 max-w-none justify-start"
                              />
                            </div>
                          )}

                        {mappedToolCalls.length > 0 && (
                          <AIToolCalls calls={mappedToolCalls} />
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
                              key={
                                bt.callID || bt.id || `${msg.id}-bash-${bIdx}`
                              }
                              filename="terminal"
                              code={cmd}
                              stdout={out}
                              status={st}
                            />
                          );
                        })}

                        {diffFiles.length > 0 && (
                          <AIDiffReview files={diffFiles} />
                        )}

                        {textParts.length > 0 && (
                          <MarkdownRenderer
                            content={textParts.map((p) => p.text).join("")}
                            className="text-[14px] leading-relaxed text-[#E4E4E7]"
                          />
                        )}
                      </div>
                    </div>
                  );
                })}

                {pendingPermission && (
                  <div className="space-y-2 rounded-xl border border-white/[0.1] bg-[#16181D] p-3">
                    <AIToolApproval
                      calls={approvalCalls}
                      onRespond={(_id, approved, always) => {
                        if (!isRespondingPermission) {
                          handlePermissionDecision(
                            approved ? (always ? "always" : "once") : "reject"
                          );
                        }
                      }}
                    />
                    {isDestructivePermission(pendingPermission) && (
                      <div className="flex items-center justify-between border-t border-white/[0.06] pt-2">
                        <span className="text-[11px] text-zinc-400">
                          Destructive action: press and hold to confirm once
                        </span>
                        <HoldButton
                          variant="orange"
                          holdDuration={900}
                          onHoldComplete={() => handlePermissionDecision("once")}
                          disabled={isRespondingPermission}
                          className="h-8 min-w-36 text-xs"
                        >
                          Hold to Approve
                        </HoldButton>
                      </div>
                    )}
                  </div>
                )}

                {stalledReason && (
                  <div className="flex flex-col items-start gap-2.5 rounded-xl border border-amber-500/25 bg-[#16181D] px-4 py-3 text-left text-xs text-zinc-300">
                    <span>{stalledReason}</span>
                    <div className="flex items-center gap-2">
                      {lastSubmittedPrompt && (
                        <button
                          type="button"
                          onClick={() => handleSendPrompt(lastSubmittedPrompt)}
                          className="rounded-lg border border-white/[0.1] bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-zinc-100 hover:bg-white/[0.1] cursor-pointer"
                        >
                          Retry Prompt
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleStartServer}
                        className="rounded-lg border border-white/[0.1] px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
                      >
                        Restart OpenCode
                      </button>
                    </div>
                  </div>
                )}

                {streamError && (
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    <span>{streamError}</span>
                    {lastSubmittedPrompt && !isStreaming && (
                      <button
                        type="button"
                        onClick={() => handleSendPrompt(lastSubmittedPrompt)}
                        className="shrink-0 rounded border border-destructive/40 px-2 py-0.5 text-[11px] font-medium hover:bg-destructive/20 cursor-pointer"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>
            )}
          </div>
        </div>

        {/* Sleek Floating Composer & Subtle Status Pill (No Loud Yellow Banner) */}
        <div className="shrink-0 bg-gradient-to-t from-[#0F1013] via-[#0F1013]/95 to-transparent px-6 pt-2 pb-5">
          <div className="mx-auto flex w-full max-w-[760px] flex-col items-center gap-2">
            {!serverReady && (
              <button
                type="button"
                onClick={handleStartServer}
                disabled={isStartingServer}
                className="inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-[#16181D] px-3 py-1 font-mono text-[11px] text-zinc-400 transition-colors hover:border-white/[0.16] hover:text-zinc-200 cursor-pointer"
              >
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    isStartingServer
                      ? "bg-[#10B981] animate-pulse"
                      : "bg-zinc-500"
                  )}
                />
                <span>
                  {isStartingServer
                    ? "Starting :4096..."
                    : "Offline — Click to Start :4096"}
                </span>
              </button>
            )}

            <AIInputSelector
              value={inputPrompt}
              onChange={setInputPrompt}
              onSubmit={() => handleSendPrompt()}
              onStop={handleCancel}
              isStreaming={isStreaming}
              disabled={false}
              placeholder="Ask OpenCode to inspect, edit, or debug..."
              accent="developer"
              obsidianSurface
              models={availableModels}
              onRefreshModels={syncOpenCodeModels}
              isRefreshingModels={isRefreshingModels}
              selectedModel={modelSelection}
              onModelChange={(sel) => {
                setInternalModel(sel);
                onSelectModelKey?.(sel.model);
              }}
              contextSegments={contextSegments}
              contextLimit={16384}
              slashCommands={slashCommands}
              attachments={attachments}
              onAttachFile={(att) => setAttachments((prev) => [...prev, att])}
              onRemoveAttachment={(id) =>
                setAttachments((prev) => prev.filter((a) => a.id !== id))
              }
            />
          </div>
        </div>
      </section>
    </div>
  );
}
