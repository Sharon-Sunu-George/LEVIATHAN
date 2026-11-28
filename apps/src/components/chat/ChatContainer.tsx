import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { motion } from "motion/react";
import {
  AlertCircle,
  Check,
  Copy,
  FileCode2,
  History,
  ListTodo,
  MessageSquare,
  Pencil,
  Plus,
  RotateCcw,
  Scale,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/chat/MarkdownRenderer";
import {
  LeviCompanion,
  type LeviState,
} from "@/components/personal/LeviCompanion";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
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
  ChatMessage,
  HealthStatus,
  ConversationSummary,
  checkBrainHealth,
  streamChatMessage,
  cancelChatMessage,
  listConversations,
  createConversation,
  getConversationMessages,
  renameConversation,
  deleteConversation,
  listOllamaInstalledModels,
} from "@/lib/chatApi";

export const PERSONAL_MODELS: KokonutModelOption[] = [
  {
    id: "hermes3:3b",
    name: "Hermes 3 (3B)",
    description: "Local Ollama • Default",
    group: "Local · Ollama",
    efforts: [
      { id: "low", label: "Fast", hint: "Low-latency local inference." },
      { id: "medium", label: "Balanced", hint: "Default reasoning depth." },
    ],
    defaultEffort: "medium",
  },
  {
    id: "gemma4:e2b",
    name: "Gemma 4 (e2b)",
    description: "Local Ollama",
    group: "Local · Ollama",
    efforts: [
      { id: "low", label: "Fast", hint: "Low-latency local inference." },
      { id: "medium", label: "Balanced", hint: "Default reasoning depth." },
    ],
    defaultEffort: "medium",
  },
  {
    id: "qwen3.5:4b",
    name: "Qwen 3.5 (4B)",
    description: "Local Ollama • 4GB VRAM hybrid",
    group: "Local · Ollama",
    efforts: [
      { id: "low", label: "Fast", hint: "Concise direct answers." },
      { id: "medium", label: "Balanced", hint: "Default reasoning depth." },
      { id: "high", label: "Deep", hint: "Extended chain-of-thought." },
    ],
    defaultEffort: "medium",
  },
];

const PERSONAS = [
  {
    id: "core",
    label: "LEVIATHAN",
    caption: "Balanced reasoning · Local-first context",
  },
  {
    id: "concise",
    label: "Concise",
    caption: "Direct, low-token answers · Minimal preamble",
  },
  {
    id: "analyst",
    label: "Deep",
    caption: "Structured breakdown · Deep trade-off analysis",
  },
] as const;

const QUICK_PROMPTS = [
  {
    label: "Summarize my key priorities for today",
    icon: ListTodo,
  },
  {
    label: "Draft a clear technical architecture memo",
    icon: FileCode2,
  },
  {
    label: "Compare local vs cloud trade-offs for a task",
    icon: Scale,
  },
];

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning, Sharon";
  if (hour < 17) return "Good afternoon, Sharon";
  return "Good evening, Sharon";
}

const LAUGH_REGEX = /\b(haha|hehe|lol|lmao|funny|joke|hilarious)\b|[😂🤣😄😆]/i;
const HAPPY_REGEX = /\b(good morning|thank you|thanks)\b/i;

function groupConversationsByDate(list: ConversationSummary[]) {
  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  const sevenDaysAgo = startOfToday - 7 * 24 * 60 * 60 * 1000;

  const today: ConversationSummary[] = [];
  const prev7Days: ConversationSummary[] = [];
  const older: ConversationSummary[] = [];

  for (const conv of list) {
    const ts = (conv.updated_at || conv.created_at) * 1000;
    if (ts >= startOfToday) {
      today.push(conv);
    } else if (ts >= sevenDaysAgo) {
      prev7Days.push(conv);
    } else {
      older.push(conv);
    }
  }
  return { today, prev7Days, older };
}

interface ChatContainerProps {
  mode?: "personal" | "developer";
  sidebarOpen?: boolean;
  selectedModel?: string;
  onSelectModel?: (modelId: string) => void;
  onStreamingChange?: (streaming: boolean) => void;
  onHealthChange?: (health: HealthStatus) => void;
  onInspectorStateChange?: (state: {
    modelLabel: string;
    modelId: string;
    personaLabel: string;
    personaCaption: string;
    contextSegments: ContextSegment[];
    contextLimit: number;
    messageCount: number;
  }) => void;
  registerActions?: (actions: {
    newChat: () => void;
    clearView: () => void;
  }) => void;
}

export function ChatContainer({
  mode = "personal",
  sidebarOpen = true,
  selectedModel: controlledModel,
  onSelectModel,
  onStreamingChange,
  onHealthChange,
  onInspectorStateChange,
  registerActions,
}: ChatContainerProps) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(
    null
  );
  const [loadingConversations, setLoadingConversations] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editTitleInput, setEditTitleInput] = useState("");
  const [deletingConvId, setDeletingConvId] = useState<string | null>(null);

  const [persona, setPersona] = useState<(typeof PERSONAS)[number]["id"]>("core");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<AttachedContextItem[]>([]);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [msgMetrics, setMsgMetrics] = useState<Record<string, string>>({});
  const [threadModalOpen, setThreadModalOpen] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);

  const [internalModel, setInternalModel] = useState<ModelSelection>({
    model: "hermes3:3b",
    effort: "medium",
  });

  const [availableModels, setAvailableModels] =
    useState<KokonutModelOption[]>(PERSONAL_MODELS);
  const [isRefreshingModels, setIsRefreshingModels] = useState(false);

  const syncOllamaModels = useCallback(async () => {
    setIsRefreshingModels(true);
    try {
      const installed = await listOllamaInstalledModels();
      if (!installed || installed.length === 0) return;
      const merged: KokonutModelOption[] = [...PERSONAL_MODELS];
      for (const modelId of installed) {
        if (!merged.some((m) => m.id === modelId)) {
          merged.push({
            id: modelId,
            name: modelId,
            description: modelId.includes("cloud")
              ? "Ollama · Cloud"
              : "Local Ollama",
            group: "Local · Ollama",
            efforts: [
              { id: "low", label: "Fast", hint: "Concise direct answers." },
              { id: "medium", label: "Balanced", hint: "Default reasoning depth." },
              { id: "high", label: "Deep", hint: "Extended chain-of-thought." },
            ],
            defaultEffort: "medium",
          });
        }
      }
      setAvailableModels(merged);
    } catch {
      // Keep default PERSONAL_MODELS if Ollama is unreachable
    } finally {
      setIsRefreshingModels(false);
    }
  }, []);

  useEffect(() => {
    syncOllamaModels();
  }, [syncOllamaModels]);

  const selectedModelId = controlledModel ?? internalModel.model;
  const modelSelection: ModelSelection = {
    model: selectedModelId,
    effort: internalModel.effort,
  };
  const selectedModelLabel =
    availableModels.find((m) => m.id === selectedModelId)?.name ??
    selectedModelId;

  const [isStreaming, setIsStreaming] = useState(false);
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const [isHappyPulse, setIsHappyPulse] = useState(true);
  const [isLaughPulse, setIsLaughPulse] = useState(false);
  const [health, setHealth] = useState<HealthStatus | null>(null);

  const activeRequestIdRef = useRef<string | null>(null);
  const sendingGuardRef = useRef(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const responseEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onStreamingChange?.(isStreaming);
  }, [isStreaming, onStreamingChange]);

  // Brief happy greeting pulse on initial mount
  useEffect(() => {
    const t = setTimeout(() => setIsHappyPulse(false), 1800);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    let mounted = true;
    async function checkStatus() {
      try {
        const res = await checkBrainHealth();
        if (mounted) {
          setHealth(res);
          onHealthChange?.(res);
        }
      } catch (err) {
        const fallback: HealthStatus = {
          healthy: false,
          error: err instanceof Error ? err.message : String(err),
        };
        if (mounted) {
          setHealth(fallback);
          onHealthChange?.(fallback);
        }
      }
    }

    checkStatus();
    const timer = setInterval(checkStatus, 10000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [onHealthChange]);

  const fetchConversationsList = useCallback(async () => {
    try {
      setLoadingConversations(true);
      const list = await listConversations(mode);
      setConversations(list);
      return list;
    } catch (err) {
      console.error("Failed to load conversations:", err);
      return [];
    } finally {
      setLoadingConversations(false);
    }
  }, [mode]);

  const selectConversation = useCallback(
    async (convId: string) => {
      if (isStreaming || sendingGuardRef.current) return;
      setActiveConversationId(convId);
      setLoadingMessages(true);
      try {
        const dbMsgs = await getConversationMessages(convId, mode);
        const chatMsgs: ChatMessage[] = dbMsgs.map((m) => ({
          id: m.id,
          role: m.role as "user" | "assistant" | "system",
          content: m.content,
          timestamp: m.created_at * 1000,
          sequence: m.sequence,
        }));
        setMessages(chatMsgs);
      } catch (err) {
        console.error("Failed to load messages for conversation:", err);
      } finally {
        setLoadingMessages(false);
      }
    },
    [isStreaming, mode]
  );

  useEffect(() => {
    fetchConversationsList().then((list) => {
      if (list && list.length > 0 && !activeConversationId) {
        selectConversation(list[0].id);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchConversationsList]);

  const handleNewChat = useCallback(() => {
    if (isStreaming || sendingGuardRef.current) return;
    setActiveConversationId(null);
    setMessages([]);
    setInput("");
    setAttachments([]);
    setIsHappyPulse(true);
    setTimeout(() => setIsHappyPulse(false), 1500);
    setFocusSignal((s) => s + 1);
  }, [isStreaming]);

  useEffect(() => {
    registerActions?.({
      newChat: handleNewChat,
      clearView: handleNewChat,
    });
  }, [registerActions, handleNewChat]);

  useEffect(() => {
    responseEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    if (editingConvId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingConvId]);

  const streamAssistantForMessages = async (
    baseHistory: ChatMessage[],
    targetConvId: string | undefined,
    userMessageId?: string
  ) => {
    const assistantPlaceholderId = `assistant-${Date.now()}-${Math.random()
      .toString(36)
      .substring(2, 6)}`;
    const assistantMessage: ChatMessage = {
      id: assistantPlaceholderId,
      role: "assistant",
      content: "",
      timestamp: Date.now(),
    };

    setMessages([...baseHistory, assistantMessage]);

    const requestId = `req-${Date.now()}-${Math.random()
      .toString(36)
      .substring(2, 7)}`;
    activeRequestIdRef.current = requestId;
    setIsStreaming(true);

    const startedAt = performance.now();
    let chunkCount = 0;

    const apiMessages = baseHistory.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    try {
      await streamChatMessage(
        selectedModelId,
        apiMessages,
        requestId,
        (chunk) => {
          if (chunk.error) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantPlaceholderId
                  ? {
                      ...m,
                      content:
                        m.content +
                        (m.content ? "\n\n" : "") +
                        `[Error: ${chunk.error}]`,
                    }
                  : m
              )
            );
          } else if (chunk.delta) {
            chunkCount += 1;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantPlaceholderId
                  ? { ...m, content: m.content + chunk.delta }
                  : m
              )
            );
          }

          if (chunk.done) {
            const elapsedSec = Math.max(
              0.1,
              (performance.now() - startedAt) / 1000
            );
            if (chunkCount > 0) {
              const tokPerSec = (chunkCount / elapsedSec).toFixed(1);
              setMsgMetrics((prev) => ({
                ...prev,
                [assistantPlaceholderId]: `${tokPerSec} tok/s · ${elapsedSec.toFixed(1)}s`,
              }));
            }
            setIsStreaming(false);
            activeRequestIdRef.current = null;
            setMessages((curr) => {
              const last = curr[curr.length - 1];
              if (last?.role === "assistant" && LAUGH_REGEX.test(last.content)) {
                setIsLaughPulse(true);
                setTimeout(() => setIsLaughPulse(false), 1500);
              } else {
                setIsHappyPulse(true);
                setTimeout(() => setIsHappyPulse(false), 1500);
              }
              return curr;
            });
            fetchConversationsList();
          }
        },
        targetConvId,
        userMessageId
      );
    } catch (err) {
      const errText = err instanceof Error ? err.message : String(err);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantPlaceholderId
            ? {
                ...m,
                content:
                  m.content +
                  (m.content ? "\n\n" : "") +
                  `[Request failed: ${errText}]`,
              }
            : m
        )
      );
    } finally {
      setIsStreaming(false);
      activeRequestIdRef.current = null;
      sendingGuardRef.current = false;
    }
  };

  const handleSend = async (overrideText?: string) => {
    const rawText = (overrideText ?? input).trim();
    if (!rawText || isStreaming || sendingGuardRef.current) return;

    // Synchronous lock prevents duplicate user messages before async state settles
    sendingGuardRef.current = true;
    setIsStreaming(true);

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

    const fullUserPrompt = rawText + attachmentContext;

    let targetConvId = activeConversationId ?? undefined;
    if (!targetConvId) {
      try {
        const titleSnippet =
          rawText.length > 32 ? rawText.slice(0, 32).trim() + "..." : rawText;
        const newConv = await createConversation(
          titleSnippet,
          selectedModelId,
          mode
        );
        targetConvId = newConv.id;
        setActiveConversationId(newConv.id);
        setConversations((prev) => [newConv, ...prev]);
      } catch (err) {
        console.error("Failed to auto-create conversation:", err);
        setIsStreaming(false);
        sendingGuardRef.current = false;
        return;
      }
    }

    const userMessageId = `user-${Date.now()}-${Math.random()
      .toString(36)
      .substring(2, 6)}`;
    const userMessage: ChatMessage = {
      id: userMessageId,
      role: "user",
      content: fullUserPrompt,
      timestamp: Date.now(),
    };

    const updatedMessages = [...messages, userMessage];
    if (!overrideText) setInput("");
    setAttachments([]);

    if (LAUGH_REGEX.test(rawText)) {
      setIsLaughPulse(true);
      setTimeout(() => setIsLaughPulse(false), 1500);
    } else if (overrideText || HAPPY_REGEX.test(rawText)) {
      setIsHappyPulse(true);
      setTimeout(() => setIsHappyPulse(false), 1500);
    }

    await streamAssistantForMessages(
      updatedMessages,
      targetConvId,
      userMessageId
    );
  };

  const handleRegenerate = async () => {
    if (isStreaming || sendingGuardRef.current || messages.length === 0) return;
    sendingGuardRef.current = true;
    const last = messages[messages.length - 1];
    const baseHistory =
      last.role === "assistant" ? messages.slice(0, -1) : messages;
    if (baseHistory.length === 0) {
      sendingGuardRef.current = false;
      return;
    }
    await streamAssistantForMessages(
      baseHistory,
      activeConversationId ?? undefined
    );
  };

  const handleCopyMessage = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedMsgId(id);
    setTimeout(() => setCopiedMsgId(null), 1600);
  };

  const handleStop = async () => {
    if (activeRequestIdRef.current) {
      await cancelChatMessage(activeRequestIdRef.current);
      activeRequestIdRef.current = null;
      setIsStreaming(false);
      sendingGuardRef.current = false;
    }
  };

  const startRename = (conv: ConversationSummary, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingConvId(conv.id);
    setEditTitleInput(conv.title);
  };

  const saveRename = async (convId: string) => {
    const trimmed = editTitleInput.trim();
    if (trimmed) {
      try {
        const updated = await renameConversation(convId, trimmed);
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? updated : c))
        );
      } catch (err) {
        console.error("Failed to rename conversation:", err);
      }
    }
    setEditingConvId(null);
  };

  const confirmDelete = async (convId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const ok = await deleteConversation(convId);
      if (ok) {
        setConversations((prev) => prev.filter((c) => c.id !== convId));
        if (activeConversationId === convId) {
          setActiveConversationId(null);
          setMessages([]);
        }
      }
    } catch (err) {
      console.error("Failed to delete conversation:", err);
    } finally {
      setDeletingConvId(null);
    }
  };

  const grouped = useMemo(
    () => groupConversationsByDate(conversations),
    [conversations]
  );

  const activePersonaObj =
    PERSONAS.find((p) => p.id === persona) ?? PERSONAS[0];
  const activePersonaCaption = activePersonaObj.caption;

  const contextSegments: ContextSegment[] = useMemo(() => {
    const historyTokens = Math.round(
      messages.reduce((acc, m) => acc + m.content.length, 0) / 4
    );
    const draftTokens = Math.round(input.length / 4);
    const attachmentTokens = Math.round(
      attachments.reduce((acc, a) => acc + (a.content?.length || 0), 0) / 4
    );
    return [
      { id: "system", label: "System & Persona", tokens: 320, color: "bg-zinc-500" },
      {
        id: "history",
        label: "Conversation",
        tokens: historyTokens,
        color: "bg-sky-400",
      },
      {
        id: "draft",
        label: "Draft & Files",
        tokens: draftTokens + attachmentTokens,
        color: "bg-indigo-400",
      },
    ];
  }, [messages, input, attachments]);

  useEffect(() => {
    onInspectorStateChange?.({
      modelLabel: selectedModelLabel,
      modelId: selectedModelId,
      personaLabel: activePersonaObj.label,
      personaCaption: activePersonaObj.caption,
      contextSegments,
      contextLimit: 16384,
      messageCount: messages.length,
    });
  }, [
    onInspectorStateChange,
    selectedModelLabel,
    selectedModelId,
    activePersonaObj.label,
    activePersonaObj.caption,
    contextSegments,
    messages.length,
  ]);

  const slashCommands: SlashCommandOption[] = useMemo(
    () => [
      {
        command: "/new",
        label: "New Session",
        description: "Start a fresh conversation",
        onTrigger: handleNewChat,
      },
      {
        command: "/summarize",
        label: "Summarize",
        description: "Summarize the current thread",
        insertText:
          "Summarize our conversation so far in 5 concise bullet points.",
      },
      {
        command: "/clear",
        label: "Clear View",
        description: "Reset active stage",
        onTrigger: handleNewChat,
      },
    ],
    [handleNewChat]
  );

  const renderGroup = (title: string, items: ConversationSummary[]) => {
    if (items.length === 0) return null;
    return (
      <div className="mb-4">
        <div className="mb-1.5 px-2.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-zinc-500">
          {title}
        </div>
        <div className="space-y-0.5">
          {items.map((conv) => {
            const isSelected = conv.id === activeConversationId;
            return (
              <div
                key={conv.id}
                onClick={() => selectConversation(conv.id)}
                className={cn(
                  "group relative flex items-center justify-between rounded-lg px-2.5 py-2 text-[13.5px] leading-snug transition-colors duration-100 cursor-pointer",
                  isSelected
                    ? "bg-white/[0.08] font-medium text-white"
                    : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"
                )}
              >
                {editingConvId === conv.id ? (
                  <input
                    ref={renameInputRef}
                    value={editTitleInput}
                    onChange={(e) => setEditTitleInput(e.target.value)}
                    onBlur={() => saveRename(conv.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveRename(conv.id);
                      if (e.key === "Escape") setEditingConvId(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className="w-full rounded border border-white/[0.15] bg-black px-2 py-0.5 text-[13.5px] text-zinc-100 outline-none"
                  />
                ) : (
                  <>
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-60" />
                      <span className="truncate">{conv.title}</span>
                    </div>

                    {deletingConvId === conv.id ? (
                      <div
                        className="flex items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={(e) => confirmDelete(conv.id, e)}
                          className="rounded p-1 text-red-400 hover:bg-red-500/15 cursor-pointer"
                          title="Confirm delete"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingConvId(null)}
                          className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] cursor-pointer"
                          title="Cancel"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="hidden items-center gap-0.5 group-hover:flex">
                        <button
                          type="button"
                          onClick={(e) => startRename(conv, e)}
                          className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100 cursor-pointer"
                          title="Rename"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeletingConvId(conv.id);
                          }}
                          className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-red-400 cursor-pointer"
                          title="Delete"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // Derive latest user prompt & latest assistant response for the Living Stage
  const latestUserMsg = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") return messages[i];
    }
    return null;
  }, [messages]);

  const latestAssistantMsg = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "assistant") return messages[i];
    }
    return null;
  }, [messages]);

  const lastMsg = messages[messages.length - 1];
  const isWaitingFirstToken =
    isStreaming &&
    lastMsg?.role === "assistant" &&
    lastMsg.content.length === 0;
  const isActivelySpeaking =
    isStreaming &&
    lastMsg?.role === "assistant" &&
    lastMsg.content.length > 0;

  const leviState: LeviState =
    health?.healthy === false
      ? "offline"
      : isWaitingFirstToken
        ? "thinking"
        : isActivelySpeaking
          ? "speaking"
          : isComposerFocused || input.trim().length > 0
            ? "listening"
            : "idle";

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#000000] text-zinc-100">
      {/* Collapsible Left Navigator Sidebar (268px, pure neutral #0A0A0B) */}
      {sidebarOpen && (
        <aside className="flex w-[268px] shrink-0 flex-col border-r border-white/[0.07] bg-[#0A0A0B]">
          <div className="space-y-3 border-b border-white/[0.07] p-3.5">
            <button
              type="button"
              onClick={handleNewChat}
              disabled={isStreaming}
              className="flex h-9 w-full items-center justify-between rounded-lg border border-white/[0.08] bg-white/[0.04] px-3.5 text-[13.5px] font-medium text-zinc-100 transition-colors duration-150 hover:bg-white/[0.08] disabled:opacity-45 cursor-pointer"
            >
              <span className="flex items-center gap-2.5">
                <Plus className="h-4 w-4 text-zinc-400" />
                <span>New Session</span>
              </span>
              <kbd className="font-mono text-[11.5px] text-zinc-500">
                Ctrl N
              </kbd>
            </button>

            <div className="space-y-2">
              <div className="relative flex items-center rounded-lg border border-white/[0.07] bg-black/40 p-1">
                {PERSONAS.map((p) => {
                  const active = persona === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPersona(p.id)}
                      className={cn(
                        "relative z-10 flex-1 rounded-md px-2 py-1 text-[13px] font-medium transition-colors duration-150 cursor-pointer",
                        active
                          ? "text-white"
                          : "text-zinc-400 hover:text-zinc-200"
                      )}
                    >
                      {active && (
                        <motion.span
                          layoutId="leviathan-persona-pill"
                          transition={{
                            duration: 0.14,
                            ease: [0.23, 1, 0.32, 1],
                          }}
                          className="absolute inset-0 -z-10 rounded-md bg-white/[0.10]"
                        />
                      )}
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <p className="px-1 text-[12px] text-zinc-400">
                {activePersonaCaption}
              </p>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-3 py-3">
            {loadingConversations ? (
              <div className="px-2.5 py-6 text-[13px] text-zinc-500">
                Loading history...
              </div>
            ) : conversations.length === 0 ? (
              <div className="px-3 py-10 text-center text-[13px] text-zinc-500">
                No personal chats yet.
              </div>
            ) : (
              <>
                {renderGroup("Today", grouped.today)}
                {renderGroup("Previous 7 Days", grouped.prev7Days)}
                {renderGroup("Older", grouped.older)}
              </>
            )}
          </div>
        </aside>
      )}

      {/* Living Stage Canvas (Pure Pitch Black #000000) */}
      <section className="relative flex min-w-0 flex-1 flex-col justify-between bg-[#000000] px-5 pt-4 pb-5">
        {/* Top-Right Thread History Toggle */}
        <div className="flex h-7 items-center justify-between">
          <div className="font-mono text-[11px] text-zinc-600">
            {selectedModelLabel} · {activePersonaObj.label}
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setThreadModalOpen(true)}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-3 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.16] hover:bg-white/[0.07] hover:text-white cursor-pointer"
            >
              <History className="h-3 w-3 text-sky-400" />
              <span>View Full Thread ({messages.length})</span>
            </button>
          )}
        </div>

        {/* Permanent Center Stage */}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 py-2">
          {loadingMessages ? (
            <div className="text-xs text-zinc-500">Loading session...</div>
          ) : (
            <>
              {/* Above the Orb: Greeting OR Subtle User Prompt Pill */}
              {messages.length === 0 ? (
                <div className="text-center">
                  <h1 className="text-lg font-semibold tracking-tight text-zinc-100">
                    {getGreeting()}
                  </h1>
                </div>
              ) : (
                latestUserMsg && (
                  <div
                    className="max-w-[560px] truncate rounded-full border border-white/[0.08] bg-[#0B0D12] px-4 py-1.5 text-xs text-zinc-300"
                    title={latestUserMsg.content}
                  >
                    {latestUserMsg.content}
                  </div>
                )
              )}

              {/* Permanent Centerpiece ~200px Interactive Levi Orb */}
              <LeviCompanion
                variant="hero"
                state={leviState}
                happy={isHappyPulse}
                laugh={isLaughPulse}
                inputLength={input.length}
                onClick={() => setFocusSignal((s) => s + 1)}
              />

              {/* Directly Below the Orb: Quick Prompts OR Live Editorial Subtitle Output */}
              {messages.length === 0 ? (
                <div className="mx-auto mt-1 flex max-w-[640px] flex-wrap items-center justify-center gap-2.5">
                  {QUICK_PROMPTS.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => handleSend(item.label)}
                        disabled={health?.healthy === false}
                        className="inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.03] px-3.5 py-2 text-[11px] font-medium text-zinc-300 transition-all duration-150 hover:border-white/[0.16] hover:bg-white/[0.07] hover:text-white cursor-pointer disabled:opacity-40"
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0 text-sky-400/80" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="group/live w-full max-w-[640px]">
                  <div className="max-h-[28vh] overflow-y-auto px-2 text-left">
                    {isWaitingFirstToken ? (
                      <div className="flex justify-center">
                        <div className="inline-flex items-center gap-2 text-xs text-zinc-400">
                          <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse" />
                          <span>Thinking...</span>
                        </div>
                      </div>
                    ) : latestAssistantMsg?.content ? (
                      <div className="mx-auto max-w-[640px] text-left">
                        <MarkdownRenderer
                          content={latestAssistantMsg.content}
                          className="text-[15px] leading-[1.65] text-[#F4F4F5]"
                        />
                        <div ref={responseEndRef} />
                      </div>
                    ) : null}
                  </div>

                  {latestAssistantMsg?.content && !isStreaming && (
                    <div className="mt-2 flex items-center justify-center gap-2 opacity-0 transition-opacity duration-150 group-hover/live:opacity-100">
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyMessage(
                            latestAssistantMsg.id,
                            latestAssistantMsg.content
                          )
                        }
                        className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                      >
                        {copiedMsgId === latestAssistantMsg.id ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-400" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={handleRegenerate}
                        className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Regenerate</span>
                      </button>

                      {msgMetrics[latestAssistantMsg.id] && (
                        <span className="font-mono text-[10px] text-zinc-500">
                          {msgMetrics[latestAssistantMsg.id]}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Bottom Floating Obsidian Command Capsule (max-w-[680px]) */}
        <div className="mx-auto w-full max-w-[680px] shrink-0 space-y-2">
          {health?.healthy === false && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-400">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>
                Python Brain (:8000) is unreachable. Start the Brain service or check Settings.
              </span>
            </div>
          )}

          <AIInputSelector
            value={input}
            onChange={setInput}
            onSubmit={() => handleSend()}
            onStop={handleStop}
            isStreaming={isStreaming}
            disabled={health?.healthy === false}
            placeholder={
              health?.healthy === false
                ? "Python Brain offline..."
                : "Message LEVIATHAN..."
            }
            accent="personal"
            obsidianSurface
            showMicPlaceholder
            focusSignal={focusSignal}
            onFocusChange={setIsComposerFocused}
            models={availableModels}
            onRefreshModels={syncOllamaModels}
            isRefreshingModels={isRefreshingModels}
            selectedModel={modelSelection}
            onModelChange={(sel) => {
              setInternalModel(sel);
              onSelectModel?.(sel.model);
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
      </section>

      {/* Full Thread History Overlay / Drawer */}
      <Dialog open={threadModalOpen} onOpenChange={setThreadModalOpen}>
        <DialogContent className="flex max-h-[80vh] max-w-2xl flex-col border-white/[0.1] bg-[#08090D] p-5 text-zinc-100">
          <DialogTitle className="text-sm font-semibold">
            Full Conversation Thread
          </DialogTitle>
          <DialogDescription className="text-[11px] text-zinc-400">
            {messages.length} turns persisted in local SQLite
          </DialogDescription>

          <div className="mt-3 flex-1 space-y-4 overflow-y-auto pr-1">
            {messages.map((m) => (
              <div
                key={m.id}
                className={cn(
                  "rounded-xl border p-3.5",
                  m.role === "user"
                    ? "border-white/[0.08] bg-[#0E1117]"
                    : "border-white/[0.05] bg-black/50"
                )}
              >
                <div className="mb-1.5 flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                  <span>{m.role === "user" ? "You" : "LEVIATHAN"}</span>
                  {m.content && (
                    <button
                      type="button"
                      onClick={() => handleCopyMessage(m.id, m.content)}
                      className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      <Copy className="h-2.5 w-2.5" />
                      <span>{copiedMsgId === m.id ? "Copied" : "Copy"}</span>
                    </button>
                  )}
                </div>
                {m.role === "user" ? (
                  <div className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-zinc-200">
                    {m.content}
                  </div>
                ) : (
                  <MarkdownRenderer
                    content={m.content || "..."}
                    className="text-[13.5px] leading-relaxed text-zinc-100"
                  />
                )}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
