import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  AlertCircle,
  Bug,
  FolderGit2,
  FolderOpen,
  Layers,
  Plus,
  Terminal,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/chat/MarkdownRenderer";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
  selectProjectDirectory,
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
    id: "ollama/qwen3.5:4b",
    providerId: "ollama",
    modelId: "qwen3.5:4b",
    name: "Qwen 3.5 (4B)",
  },
  {
    id: "ollama/gemma4:e2b",
    providerId: "ollama",
    modelId: "gemma4:e2b",
    name: "Gemma 4 (e2b)",
  },
];

export const DEVELOPER_MODELS: KokonutModelOption[] = [
  {
    id: "ollama/qwen3.5:4b",
    name: "Qwen 3.5 (4B)",
    description: "OpenCode • Local Ollama (Default)",
    efforts: [
      { id: "low", label: "Fast", hint: "Direct tool calls." },
      { id: "medium", label: "Balanced", hint: "Default coding agent." },
      { id: "high", label: "Deep", hint: "Thorough multi-step planning." },
    ],
    defaultEffort: "medium",
  },
  {
    id: "ollama/gemma4:e2b",
    name: "Gemma 4 (e2b)",
    description: "OpenCode • Lightweight Ollama",
    efforts: [
      { id: "low", label: "Fast", hint: "Low-latency local edits." },
      { id: "medium", label: "Balanced", hint: "Default coding agent." },
    ],
    defaultEffort: "medium",
  },
];

const LOCAL_STORAGE_PROJECT_KEY = "leviathan_developer_project_dir";

const DEV_QUICK_PROMPTS = [
  {
    label: "Inspect repository structure and summarize key modules",
    icon: FolderGit2,
  },
  {
    label: "Check git status and recent changes for potential bugs",
    icon: Bug,
  },
  {
    label: "Explain the architecture and data flow in this project",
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

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onStreamingChange?.(isStreaming);
  }, [isStreaming, onStreamingChange]);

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
    const interval = setInterval(refreshHealth, 8000);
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
      switch (event.type) {
        case "text_delta":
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
          setStreamingStatus(event.status);
          break;

        case "error":
          setStreamError(event.message);
          setStreamingStatus(null);
          setIsStreaming(false);
          break;

        case "done":
          setIsStreaming(false);
          setStreamingStatus(null);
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

    let targetSessionId = activeSessionId;
    if (!targetSessionId) {
      try {
        const title = rawText.slice(0, 32);
        const session = await createDeveloperSession(
          title,
          projectDir || undefined
        );
        setSessions((prev) => [session, ...prev]);
        setActiveSessionId(session.id);
        targetSessionId = session.id;
      } catch (err) {
        setStreamError(`Failed to create session: ${err}`);
        return;
      }
    }

    const userMessage: OpenCodeMessage = {
      id: `user_${Date.now()}`,
      sessionID: targetSessionId,
      role: "user",
      parts: [{ type: "text", text }],
      time: Date.now(),
    };

    const assistantMsgId = `asst_${Date.now()}`;
    const assistantMessage: OpenCodeMessage = {
      id: assistantMsgId,
      sessionID: targetSessionId,
      role: "assistant",
      parts: [],
      time: Date.now(),
    };

    setMessages((prev) => [...prev, userMessage, assistantMessage]);
    if (!overrideText) setInputPrompt("");
    setAttachments([]);

    setIsStreaming(true);
    setStreamingStatus("Analyzing workspace...");
    setStreamError(null);
    setPendingPermission(null);

    const chosenModel =
      DEV_MODEL_CONFIGS.find((m) => m.id === activeModelKey) ||
      DEV_MODEL_CONFIGS[0];

    try {
      await streamDeveloperPrompt(
        targetSessionId,
        text,
        (event: DeveloperStreamEvent) => {
          handleStreamEvent(assistantMsgId, event);
        },
        {
          providerID: chosenModel.providerId,
          modelID: chosenModel.modelId,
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

  // Build AIStateLoading steps from live streaming state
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
        label: streamingStatus || "Reasoning",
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
        detail: toolParts.map((t) => `${t.tool}: ${t.state?.status || "running"}`),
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
            pAcc + (p.type === "text" ? ((p as { text?: string }).text || "").length : 120),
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
        color: "bg-cyan-500",
      },
    ];
  }, [messages, inputPrompt, attachments]);

  const slashCommands: SlashCommandOption[] = useMemo(
    () => [
      {
        command: "/review",
        label: "Code Review",
        description: "Review git diff or workspace files",
        insertText: "Review the recent changes in this workspace for bugs and edge cases.",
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
        insertText: "Explain the folder structure and core entrypoints of this repository.",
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

  // Convert PermissionRequest to AIToolApproval ToolCall shape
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
            : JSON.stringify(pendingPermission.metadata ?? pendingPermission.pattern ?? {}, null, 2),
        destructive: isDestructivePermission(pendingPermission),
        state: "approval-requested",
      },
    ];
  }, [pendingPermission]);

  const serverReady = health?.healthy === true;

  const activeDevModelLabel =
    DEVELOPER_MODELS.find((m) => m.id === activeModelKey)?.name ?? activeModelKey;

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
    <div className="flex h-full w-full overflow-hidden bg-background">
      {/* Collapsible Left Navigator Sidebar (250px) */}
      {sidebarOpen && (
        <aside className="flex w-[250px] shrink-0 flex-col border-r border-border bg-sidebar">
          {/* Active Workspace Picker */}
          <div className="space-y-2.5 border-b border-border p-3">
            <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              <span>Workspace</span>
              {projectDir && (
                <Badge variant="emerald" className="h-4 px-1 text-[9px]">
                  Mounted
                </Badge>
              )}
            </div>

            {projectDir ? (
              <div
                className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-2.5 py-1.5 dark:border-white/[0.08]"
                title={projectDir}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  <span className="truncate font-mono text-[11px] font-medium text-foreground">
                    {folderBasename}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={handleSelectProject}
                    className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
                    title="Change folder"
                  >
                    Switch
                  </button>
                  <button
                    type="button"
                    onClick={handleClearProject}
                    className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
                    title="Unmount workspace"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={handleSelectProject}
                className="w-full justify-start gap-2 border-dashed"
              >
                <FolderOpen className="h-3.5 w-3.5 text-emerald-500" />
                <span>Select Project Folder...</span>
              </Button>
            )}

            <button
              type="button"
              onClick={handleNewSession}
              disabled={isStreaming || !serverReady}
              className="flex h-8 w-full items-center justify-between rounded-lg border border-emerald-500/25 bg-emerald-500/12 px-2.5 text-xs font-medium text-emerald-700 transition-colors duration-150 hover:bg-emerald-500/20 disabled:opacity-45 dark:text-emerald-300 dark:shadow-[inset_0_1px_0_0_rgba(16,185,129,0.15)] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Plus className="h-3.5 w-3.5" />
                <span>New Coding Session</span>
              </span>
              <kbd className="font-mono text-[10px] opacity-75">Ctrl N</kbd>
            </button>
          </div>

          {/* OpenCode Session History */}
          <div className="flex-1 overflow-y-auto p-2">
            <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              Sessions
            </div>
            {loadingSessions ? (
              <div className="px-2.5 py-3 text-xs text-muted-foreground">
                Loading sessions...
              </div>
            ) : sessions.length === 0 ? (
              <div className="px-2.5 py-4 text-xs text-muted-foreground">
                No sessions in this workspace yet.
              </div>
            ) : (
              <div className="space-y-0.5">
                {sessions.map((sess) => {
                  const selected = sess.id === activeSessionId;
                  return (
                    <button
                      key={sess.id}
                      type="button"
                      onClick={() => !isStreaming && setActiveSessionId(sess.id)}
                      className={cn(
                        "flex w-full items-center justify-between rounded-md border-l-2 px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer",
                        selected
                          ? "border-l-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-medium"
                          : "border-l-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Terminal className="h-3 w-3 shrink-0 opacity-70" />
                        <span className="truncate">
                          {sess.title || "Untitled Session"}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Main Workspace Canvas */}
      <section className="canvas-ambient-glow relative flex min-w-0 flex-1 flex-col bg-background">
        <div className="flex-1 overflow-y-auto px-5 pt-6 pb-4">
          <div className="mx-auto w-full max-w-[820px]">
            {loadingMessages ? (
              <div className="py-12 text-center text-xs text-muted-foreground">
                Loading session history...
              </div>
            ) : messages.length === 0 ? (
              <div className="flex min-h-[54vh] flex-col items-center justify-center text-center">
                <div className="mb-3.5 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/25 bg-emerald-500/10 shadow-sm">
                  <Terminal className="h-4 w-4 text-emerald-500" />
                </div>
                <h1 className="text-base font-semibold tracking-tight text-foreground">
                  LEVIATHAN Developer
                </h1>
                <p className="mt-1 max-w-md text-xs text-muted-foreground">
                  {projectDir
                    ? `Active workspace: ${projectDir}`
                    : "Select a repository folder in the sidebar to inspect files, diffs, and run commands."}
                </p>

                <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                  {DEV_QUICK_PROMPTS.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => handleSendPrompt(item.label)}
                        disabled={!serverReady}
                        className="inline-flex items-center gap-2 rounded-lg border border-border bg-black/[0.02] px-3 py-2 text-[11px] font-medium text-muted-foreground transition-all duration-150 hover:border-emerald-500/35 hover:bg-black/[0.05] hover:text-foreground dark:border-white/[0.07] dark:bg-white/[0.025] dark:hover:border-emerald-500/35 dark:hover:bg-white/[0.06] dark:text-zinc-300 dark:hover:text-white cursor-pointer disabled:opacity-40"
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0 text-emerald-500/80" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-5">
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
                        className="flex items-start gap-3 rounded-lg border border-border bg-card px-4 py-3 dark:border-white/[0.07]"
                      >
                        <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-emerald-500/15 font-mono text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                          U
                        </span>
                        <div className="min-w-0 flex-1 whitespace-pre-wrap text-[13.5px] leading-relaxed text-foreground">
                          {textParts.map((p) => p.text).join("\n")}
                        </div>
                      </div>
                    );
                  }

                  // Group tool parts into ToolCallItems, CodeRuns, and DiffReviews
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

                  const activeDevModelName =
                    DEVELOPER_MODELS.find((m) => m.id === activeModelKey)?.name ??
                    activeModelKey;

                  return (
                    <div
                      key={msg.id}
                      className="flex flex-col items-start"
                    >
                      <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                          <Terminal className="h-3 w-3" />
                        </span>
                        <span className="font-medium text-foreground/85">
                          OpenCode
                        </span>
                        <span className="text-muted-foreground/50">·</span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {activeDevModelName}
                        </span>
                      </div>

                      <div className="w-full space-y-3 pl-7">
                          {isLastAssistant &&
                            isStreaming &&
                            liveAgentSteps.length > 0 && (
                              <AIStateLoading
                                steps={liveAgentSteps}
                                collapseWhenDone
                              />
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
                                key={bt.callID || bt.id || `${msg.id}-bash-${bIdx}`}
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
                            />
                          )}
                        </div>
                    </div>
                  );
                })}

                {pendingPermission && (
                  <div className="space-y-2 rounded-lg border border-amber-500/30 bg-card p-3">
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
                      <div className="flex items-center justify-between border-t border-border/60 pt-2">
                        <span className="text-[11px] text-muted-foreground">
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

                {streamError && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {streamError}
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>
            )}
          </div>
        </div>

        {/* Floating Bottom Composer Capsule */}
        <div className="shrink-0 bg-gradient-to-t from-background via-background/95 to-transparent px-5 pt-2 pb-4">
          <div className="mx-auto w-full max-w-[820px] space-y-2">
            {!serverReady && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                <span className="flex items-center gap-2">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {isStartingServer
                      ? "Starting OpenCode engine (:4096)..."
                      : "OpenCode engine (:4096) is offline."}
                  </span>
                </span>
                {!isStartingServer && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleStartServer}
                    className="h-6 px-2 text-[11px]"
                  >
                    Start Server
                  </Button>
                )}
              </div>
            )}

            <AIInputSelector
              value={inputPrompt}
              onChange={setInputPrompt}
              onSubmit={() => handleSendPrompt()}
              onStop={handleCancel}
              isStreaming={isStreaming}
              disabled={!serverReady}
              placeholder={
                serverReady
                  ? "Ask OpenCode to inspect, edit, or run tests... (Type / for commands)"
                  : "Start OpenCode server to begin..."
              }
              accent="developer"
              models={DEVELOPER_MODELS}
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
