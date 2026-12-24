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
  type LeviExpression,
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
  listOpenCodeModels,
  listFreeLLMAPIModels,
  createDeveloperSession,
  streamDeveloperPrompt,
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

const LAUGH_REGEX = /\b(haha|hehe|lol|lmao|funny|joke|hilarious|tell me a joke)\b|[😂🤣😄😆]/i;
const HAPPY_REGEX = /\b(good morning|thank you|thanks)\b/i;
const SURPRISED_REGEX = /\b(whoa|what\?!|no way|omg)\b|!!/i;
const ANGRY_REGEX = /\b(stop it|useless|stupid|hate|angry)\b/i;
const SAD_REGEX = /\b(sorry|sad|i'm tired|bad day)\b|😢/i;
const MOOD_TAG_REGEX = /^\[mood:(happy|laugh|surprised|angry|sad|neutral)\]\s*/i;

function detectRequestedMood(text: string): LeviExpression | null {
  if (/\b(be|act|look|get|show)\s+(angry|mad|furious)\b/i.test(text)) return "angry";
  if (/\b(be|act|look|get|show)\s+(sad|upset|cry)\b/i.test(text)) return "sad";
  if (/\b(be|act|look|get|show)\s+(surprised|shocked)\b/i.test(text)) return "surprised";
  if (/\b(be|act|look|smile|happy)\b/i.test(text)) return "happy";
  if (/\b(laugh|lol|joke)\b/i.test(text)) return "laugh";
  return null;
}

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
  const hasLoadedFreeLlmRef = useRef(false);

  const syncOllamaModels = useCallback(async () => {
    setIsRefreshingModels(true);
    try {
      const [ollamaRes, ocRes, freeRes] = await Promise.allSettled([
        listOllamaInstalledModels(),
        listOpenCodeModels(),
        listFreeLLMAPIModels(false),
      ]);
      const merged: KokonutModelOption[] = [...PERSONAL_MODELS];

      if (ollamaRes.status === "fulfilled" && ollamaRes.value?.length) {
        for (const modelId of ollamaRes.value) {
          if (!merged.some((m) => m.id === modelId)) {
            merged.push({
              id: modelId,
              name: modelId,
              description: modelId.includes("cloud")
                ? "Ollama · Cloud"
                : "Local Ollama",
              group: "Local · Ollama",
              providerLabel: "Ollama",
              modelID: modelId,
              available: true,
              efforts: [
                { id: "low", label: "Fast", hint: "Concise direct answers." },
                { id: "medium", label: "Balanced", hint: "Default reasoning depth." },
                { id: "high", label: "Deep", hint: "Extended chain-of-thought." },
              ],
              defaultEffort: "medium",
            });
          }
        }
      }

      if (
        freeRes.status === "fulfilled" &&
        freeRes.value?.available &&
        freeRes.value.models?.length
      ) {
        hasLoadedFreeLlmRef.current = true;
        console.info(
          "[LEVIATHAN][Personal] FreeLLMAPI loaded:",
          freeRes.value.models.length,
          "models (",
          freeRes.value.models.filter((m) => m.available).length,
          "available)"
        );
        for (const m of freeRes.value.models) {
          const freeId = `freellmapi:${m.id}`;
          if (!merged.some((x) => x.id === freeId)) {
            merged.push({
              id: freeId,
              name: m.name,
              description: "FreeLLMAPI",
              group: "FreeLLMAPI",
              providerID: "freellmapi",
              providerLabel: "FreeLLMAPI",
              modelID: m.id,
              contextWindow: m.context_window,
              available: m.available,
              unavailableReason: m.unavailable_reason,
              executionStatus: m.execution_status,
              supportsTools: m.supports_tools,
              supportsReasoning: m.supports_reasoning,
              supportsStream: m.supports_stream,
              efforts: [
                { id: "low", label: "Fast", hint: "Concise direct answers." },
                { id: "medium", label: "Balanced", hint: "Default reasoning depth." },
                { id: "high", label: "Deep", hint: "Extended chain-of-thought." },
              ],
              defaultEffort: "medium",
            });
          }
        }
      }

      if (ocRes.status === "fulfilled" && ocRes.value?.length) {
        for (const m of ocRes.value) {
          if (m.is_local || m.provider_id.toLowerCase() === "freellmapi") continue;
          const ocId = `opencode:${m.provider_id}/${m.model_id}`;
          if (!merged.some((x) => x.id === ocId)) {
            merged.push({
              id: ocId,
              name: m.name,
              description: `OpenCode · ${m.provider_name}`,
              group: "OpenCode Models",
              providerID: m.provider_id,
              modelID: m.model_id,
              efforts: [
                { id: "low", label: "Fast", hint: "Concise direct answers." },
                { id: "medium", label: "Balanced", hint: "Default reasoning depth." },
                { id: "high", label: "Deep", hint: "Extended chain-of-thought." },
              ],
              defaultEffort: "medium",
            });
          }
        }
      }

      setAvailableModels(merged);
    } catch {
      // Keep default PERSONAL_MODELS if discovery fails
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
  const [isRecording, setIsRecording] = useState(false);
  const [micVolume, setMicVolume] = useState<number | undefined>(undefined);
  const [reaction, setReaction] = useState<{
    expr: LeviExpression;
    sticky?: boolean;
  } | null>({ expr: "happy" });
  const reactionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);

  // Re-sync once Brain finishes booting so FreeLLMAPI models appear without manual refresh
  useEffect(() => {
    if (health?.healthy && !hasLoadedFreeLlmRef.current) {
      syncOllamaModels();
    }
  }, [health?.healthy, syncOllamaModels]);

  const triggerReaction = useCallback(
    (expr: LeviExpression, sticky = false) => {
      if (reactionTimerRef.current) {
        clearTimeout(reactionTimerRef.current);
        reactionTimerRef.current = null;
      }
      setReaction({ expr, sticky });
      if (!sticky) {
        reactionTimerRef.current = setTimeout(() => {
          setReaction(null);
        }, 1500);
      }
    },
    []
  );

  const clearStickyReaction = useCallback(() => {
    setReaction((prev) => (prev?.sticky ? null : prev));
  }, []);

  const activeRequestIdRef = useRef<string | null>(null);
  const aiMoodRef = useRef<LeviExpression | "neutral" | null>(null);
  const requestedMoodRef = useRef<LeviExpression | null>(null);
  const sendingGuardRef = useRef(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const responseEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onStreamingChange?.(isStreaming);
  }, [isStreaming, onStreamingChange]);

  // Brief happy greeting pulse on initial mount
  useEffect(() => {
    const t = setTimeout(() => setReaction(null), 1800);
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
    triggerReaction("happy");
    setFocusSignal((s) => s + 1);
  }, [isStreaming, triggerReaction]);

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
    let rawBuffer = "";
    let moodParsed = false;
    aiMoodRef.current = null;

    const apiMessages = baseHistory.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    const handleIncomingDelta = (delta: string) => {
      chunkCount += 1;
      rawBuffer += delta;

      if (!moodParsed) {
        const match = rawBuffer.match(MOOD_TAG_REGEX);
        if (match) {
          const rawMood = match[1].toLowerCase();
          aiMoodRef.current =
            rawMood === "neutral" ? "neutral" : (rawMood as LeviExpression);
          rawBuffer = rawBuffer.slice(match[0].length);
          moodParsed = true;
        } else if (
          rawBuffer.startsWith("[") &&
          rawBuffer.length < 20 &&
          !rawBuffer.includes("]")
        ) {
          return;
        } else {
          moodParsed = true;
        }
      }

      const visibleContent = rawBuffer;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantPlaceholderId
            ? { ...m, content: visibleContent }
            : m
        )
      );
    };

    const handleStreamDone = () => {
      if (!moodParsed && rawBuffer.length > 0) {
        const match = rawBuffer.match(MOOD_TAG_REGEX);
        if (match) {
          const rawMood = match[1].toLowerCase();
          aiMoodRef.current =
            rawMood === "neutral" ? "neutral" : (rawMood as LeviExpression);
          rawBuffer = rawBuffer.slice(match[0].length);
        }
        moodParsed = true;
        const finalVisible = rawBuffer;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantPlaceholderId
              ? { ...m, content: finalVisible }
              : m
          )
        );
      }

      const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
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
        const resolvedMood =
          aiMoodRef.current && aiMoodRef.current !== "neutral"
            ? aiMoodRef.current
            : requestedMoodRef.current
              ? requestedMoodRef.current
              : aiMoodRef.current === "neutral"
                ? "happy"
                : null;

        if (resolvedMood) {
          triggerReaction(resolvedMood, resolvedMood === "sad");
        } else if (
          last?.role === "assistant" &&
          LAUGH_REGEX.test(last.content)
        ) {
          triggerReaction("laugh");
        } else if (
          last?.role === "assistant" &&
          !last.content.startsWith("[Error:") &&
          !last.content.startsWith("[Request failed:")
        ) {
          triggerReaction("happy");
        }
        return curr;
      });
      fetchConversationsList();
    };

    try {
      if (selectedModelId.startsWith("opencode:")) {
        const ocSpec = selectedModelId.slice("opencode:".length);
        const [providerID, ...rest] = ocSpec.split("/");
        const modelID = rest.join("/");
        const session = await createDeveloperSession("Personal Chat");
        const lastUser = baseHistory[baseHistory.length - 1]?.content || "";
        const personalPrompt =
          `[System: You are LEVIATHAN, a concise personal AI assistant. Do NOT edit files or run coding tools. Begin your reply with one tag: [mood:happy], [mood:laugh], [mood:surprised], [mood:sad], [mood:angry], or [mood:neutral].]\n\n` +
          lastUser;

        await streamDeveloperPrompt(
          session.id,
          personalPrompt,
          (ev) => {
            if (ev.type === "text_delta") {
              handleIncomingDelta(ev.delta);
            } else if (ev.type === "error") {
              const isSoft = /timeout|not installed|cancel|abort/i.test(
                ev.message
              );
              triggerReaction(isSoft ? "sad" : "angry", isSoft);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantPlaceholderId
                    ? {
                        ...m,
                        content:
                          m.content +
                          (m.content ? "\n\n" : "") +
                          `[Error: ${ev.message}]`,
                      }
                    : m
                )
              );
            } else if (ev.type === "done") {
              handleStreamDone();
            }
          },
          { providerID, modelID }
        );
      } else {
        await streamChatMessage(
          selectedModelId,
          apiMessages,
          requestId,
          (chunk) => {
            if (chunk.error) {
              const isSoft = /timeout|not installed|cancel|abort/i.test(
                chunk.error
              );
              triggerReaction(isSoft ? "sad" : "angry", isSoft);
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
              handleIncomingDelta(chunk.delta);
            }

            if (chunk.done) {
              handleStreamDone();
            }
          },
          targetConvId,
          userMessageId
        );
      }
    } catch (err) {
      const errText = err instanceof Error ? err.message : String(err);
      const isSoft = /timeout|not installed|cancel|abort/i.test(errText);
      triggerReaction(isSoft ? "sad" : "angry", isSoft);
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
    clearStickyReaction();
    requestedMoodRef.current = detectRequestedMood(rawText);
    if (isRecording) {
      setIsRecording(false);
      setMicVolume(undefined);
    }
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

    if (ANGRY_REGEX.test(rawText)) {
      triggerReaction("angry");
    } else if (SAD_REGEX.test(rawText)) {
      triggerReaction("sad", true);
    } else if (LAUGH_REGEX.test(rawText)) {
      triggerReaction("laugh");
    } else if (overrideText || SURPRISED_REGEX.test(rawText)) {
      triggerReaction("surprised");
    } else if (HAPPY_REGEX.test(rawText)) {
      triggerReaction("happy");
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
    triggerReaction("happy");
    setTimeout(() => setCopiedMsgId(null), 1600);
  };

  const handleStop = async () => {
    if (activeRequestIdRef.current) {
      await cancelChatMessage(activeRequestIdRef.current);
      activeRequestIdRef.current = null;
      setIsStreaming(false);
      sendingGuardRef.current = false;
      triggerReaction("sad", true);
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
    (!lastMsg || lastMsg.role !== "assistant" || lastMsg.content.length === 0);
  const isActivelySpeaking =
    isStreaming &&
    lastMsg?.role === "assistant" &&
    lastMsg.content.length > 0;

  const isUserTyping =
    !isStreaming && (isComposerFocused || input.trim().length > 0);

  const leviState: LeviExpression =
    health?.healthy === false
      ? "angry"
      : isWaitingFirstToken
        ? "typing"
        : isActivelySpeaking
          ? "talking"
          : reaction
            ? reaction.expr
            : isRecording || isUserTyping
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

        {/* Permanent Center Stage: Fixed Orb at ~36% + Scrollable Chat Underneath */}
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {loadingMessages ? (
            <div className="m-auto text-xs text-zinc-500">Loading session...</div>
          ) : (
            <>
              {/* Fixed Orb Stage anchored at top-[36%] (never moves vertically) */}
              <div className="pointer-events-none absolute top-[36%] left-1/2 z-20 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-4">
                {/* Above the Orb: Greeting OR Subtle User Prompt Pill */}
                {messages.length === 0 ? (
                  <div className="pointer-events-auto text-center">
                    <h1 className="text-lg font-semibold tracking-tight text-zinc-100">
                      {getGreeting()}
                    </h1>
                  </div>
                ) : (
                  latestUserMsg && (
                    <div
                      className="pointer-events-auto max-w-[560px] truncate rounded-full border border-white/[0.08] bg-[#0B0D12] px-4 py-1.5 text-xs text-zinc-300"
                      title={latestUserMsg.content}
                    >
                      {latestUserMsg.content}
                    </div>
                  )
                )}

                {/* Permanent Centerpiece ~200px Interactive Levi Orb */}
                <div className="pointer-events-auto">
                  <LeviCompanion
                    variant="hero"
                    state={leviState}
                    isMicActive={isRecording}
                    isComposerActive={isUserTyping}
                    isComposerFocused={isUserTyping}
                    inputLength={input.length}
                    composerLength={input.length}
                    audioVolume={micVolume}
                    speakingText={latestAssistantMsg?.content ?? ""}
                    onOrbInteract={clearStickyReaction}
                  />
                </div>
              </div>

              {/* Scrollable Chat Layer underneath with top fade & pt-[52vh] */}
              <div className="relative z-10 flex-1 overflow-y-auto px-2 pt-[52vh] pb-6 [mask-image:linear-gradient(to_bottom,transparent_0%,transparent_44%,black_52%,black_100%)]">
                <div className="mx-auto w-full max-w-[640px]">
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
                </div>
              </div>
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
            isRecording={isRecording}
            onMicClick={() => {
              clearStickyReaction();
              setIsRecording((prev) => {
                const next = !prev;
                setMicVolume(next ? 0.25 : undefined);
                return next;
              });
            }}
            focusSignal={focusSignal}
            onFocusChange={(focused) => {
              setIsComposerFocused(focused);
              if (focused) clearStickyReaction();
            }}
            models={availableModels}
            onRefreshModels={syncOllamaModels}
            isRefreshingModels={isRefreshingModels}
            selectedModel={modelSelection}
            onModelChange={(sel) => {
              if (sel.model !== selectedModelId) {
                triggerReaction("surprised");
              }
              setInternalModel(sel);
              onSelectModel?.(sel.model);
            }}
            contextSegments={contextSegments}
            contextLimit={16384}
            slashCommands={slashCommands}
            attachments={attachments}
            onAttachFile={(att) => {
              triggerReaction("surprised");
              setAttachments((prev) => [...prev, att]);
            }}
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
