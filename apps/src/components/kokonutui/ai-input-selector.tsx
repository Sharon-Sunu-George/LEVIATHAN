import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUp, Mic, Paperclip, Slash, Square, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAutoResizeTextarea } from "@/hooks/use-auto-resize-textarea";
import AIModelSelector, {
  type ModelOption as KokonutModelOption,
  type ModelSelection,
} from "./ai-model-selector";
import AIContextMeter, { type ContextSegment } from "./ai-context-meter";

export interface SlashCommandOption {
  command: string;
  label: string;
  description: string;
  insertText?: string;
  onTrigger?: () => void;
}

export interface AttachedContextItem {
  id: string;
  name: string;
  content?: string;
}

interface AIInputSelectorProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  isStreaming: boolean;
  disabled?: boolean;
  placeholder?: string;
  accent?: "personal" | "developer";
  models: KokonutModelOption[];
  selectedModel: ModelSelection;
  onModelChange: (selection: ModelSelection) => void;
  contextSegments: ContextSegment[];
  contextLimit?: number;
  slashCommands?: SlashCommandOption[];
  attachments?: AttachedContextItem[];
  onAttachFile?: (item: AttachedContextItem) => void;
  onRemoveAttachment?: (id: string) => void;
  onFocusChange?: (focused: boolean) => void;
  focusSignal?: number;
  showMicPlaceholder?: boolean;
  isRecording?: boolean;
  onMicClick?: () => void;
  obsidianSurface?: boolean;
  developerPill?: boolean;
  onRefreshModels?: () => void;
  isRefreshingModels?: boolean;
  className?: string;
}

export function AIInputSelector({
  value,
  onChange,
  onSubmit,
  onStop,
  isStreaming,
  disabled = false,
  placeholder = "Ask anything...",
  accent = "personal",
  models,
  selectedModel,
  onModelChange,
  contextSegments,
  contextLimit = 16384,
  slashCommands = [],
  attachments = [],
  onAttachFile,
  onRemoveAttachment,
  onFocusChange,
  focusSignal,
  showMicPlaceholder = false,
  isRecording = false,
  onMicClick,
  obsidianSurface = false,
  developerPill = false,
  onRefreshModels,
  isRefreshingModels = false,
  className,
}: AIInputSelectorProps) {
  const { textareaRef, adjustHeight } = useAutoResizeTextarea({
    minHeight: 44,
    maxHeight: 180,
  });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const submitLockRef = useRef(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [isFocused, setIsFocused] = useState(false);

  const isMultiline = value.includes("\n") || value.length > 52;
  const isRimActive = isFocused || value.trim().length > 0;

  useEffect(() => {
    if (focusSignal && focusSignal > 0) {
      textareaRef.current?.focus();
    }
  }, [focusSignal, textareaRef]);

  const triggerSubmitOnce = () => {
    if (disabled || isStreaming || submitLockRef.current || !value.trim()) {
      return;
    }
    submitLockRef.current = true;
    onSubmit();
    adjustHeight(true);
    setTimeout(() => {
      submitLockRef.current = false;
    }, 150);
  };

  const showSlashMenu =
    slashCommands.length > 0 &&
    value.startsWith("/") &&
    !value.includes(" ") &&
    !value.includes("\n");

  const filteredCommands = showSlashMenu
    ? slashCommands.filter((c) =>
      c.command.toLowerCase().includes(value.toLowerCase())
    )
    : [];

  const applySlashCommand = (cmd: SlashCommandOption) => {
    if (cmd.onTrigger) {
      onChange("");
      adjustHeight(true);
      cmd.onTrigger();
      return;
    }
    onChange(cmd.insertText ?? `${cmd.command} `);
    setTimeout(() => adjustHeight(), 0);
    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (showSlashMenu && filteredCommands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % filteredCommands.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex(
          (i) => (i - 1 + filteredCommands.length) % filteredCommands.length
        );
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        const chosen = filteredCommands[slashIndex] ?? filteredCommands[0];
        if (chosen) applySlashCommand(chosen);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      triggerSubmitOnce();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !onAttachFile) return;
    try {
      const text = await file.text();
      onAttachFile({
        id: `att-${Date.now()}-${file.name}`,
        name: file.name,
        content: text.slice(0, 12000),
      });
    } catch {
      onAttachFile({
        id: `att-${Date.now()}-${file.name}`,
        name: file.name,
      });
    }
    e.target.value = "";
  };

  const canSend = !disabled && !isStreaming && value.trim().length > 0;

  return (
    <div className={cn("relative w-full", className)}>
      {showSlashMenu && filteredCommands.length > 0 && (
        <div className="absolute bottom-full left-0 z-30 mb-1.5 w-72 overflow-hidden rounded-lg border border-border bg-popover p-1 shadow-lg">
          <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            Slash Commands
          </div>
          {filteredCommands.map((cmd, idx) => (
            <button
              key={cmd.command}
              type="button"
              onClick={() => applySlashCommand(cmd)}
              className={cn(
                "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors cursor-pointer",
                idx === slashIndex
                  ? "bg-accent text-accent-foreground"
                  : "hover:bg-accent/60"
              )}
            >
              <span className="font-mono text-[11px] font-medium">
                {cmd.command}
              </span>
              <span className="truncate pl-2 text-[11px] text-muted-foreground">
                {cmd.description}
              </span>
            </button>
          ))}
        </div>
      )}

      {obsidianSurface ? (
        <div className="flex flex-col gap-1.5">
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 px-1">
              {attachments.map((att) => (
                <span
                  key={att.id}
                  className="inline-flex items-center gap-1 rounded-full border border-white/[0.1] bg-[#0D1017] px-2.5 py-0.5 font-mono text-[11px] text-zinc-200"
                >
                  <span className="max-w-[160px] truncate">{att.name}</span>
                  {onRemoveAttachment && (
                    <button
                      type="button"
                      onClick={() => onRemoveAttachment(att.id)}
                      className="rounded p-0.5 text-zinc-400 hover:text-white cursor-pointer"
                      aria-label={`Remove ${att.name}`}
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          <div className="relative mx-auto w-full max-w-[660px]">
            <AnimatePresence>
              {isRimActive && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 0.35 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.15, ease: "easeOut" }}
                  style={{
                    background:
                      "linear-gradient(90deg, #00F0FF, #3B82F6, #8B5CF6, #EC4899, #06B6D4)",
                  }}
                  className={cn(
                    "pointer-events-none absolute -inset-1 blur-md",
                    isMultiline ? "rounded-2xl" : "rounded-full"
                  )}
                />
              )}
            </AnimatePresence>

            <div
              className={cn(
                "relative p-[1.5px] transition-all duration-150",
                isMultiline ? "rounded-2xl" : "rounded-full",
                isRimActive ? "bg-transparent" : "bg-white/[0.09]"
              )}
            >
              {/* Dedicated clipped border layer so popovers can overflow freely */}
              <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
                {isRimActive && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1, rotate: 360 }}
                    transition={{
                      opacity: { duration: 0.15, ease: "easeOut" },
                      rotate: { duration: 4, ease: "linear", repeat: Infinity },
                    }}
                    style={{
                      background:
                        "conic-gradient(from 0deg, #00F0FF, #3B82F6, #8B5CF6, #EC4899, #06B6D4, #00F0FF)",
                    }}
                    className="pointer-events-none absolute left-1/2 top-1/2 aspect-square w-[150%] -translate-x-1/2 -translate-y-1/2"
                  />
                )}
              </div>

              <div
                className={cn(
                  "relative z-10 flex min-h-[46px] w-full items-center gap-2 bg-[#0A0C10]/95 px-4 py-2 backdrop-blur-xl",
                  isMultiline ? "rounded-[14.5px]" : "rounded-full"
                )}
              >
              {onAttachFile && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    className="hidden"
                    onChange={handleFileChange}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={disabled || isStreaming}
                    title="Attach file context"
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zinc-400 transition-colors hover:text-white disabled:opacity-40 cursor-pointer"
                  >
                    <Paperclip className="h-4 w-4" />
                  </button>
                </>
              )}

              <textarea
                ref={textareaRef}
                value={value}
                onChange={(e) => {
                  onChange(e.target.value);
                  adjustHeight();
                  setSlashIndex(0);
                }}
                onFocus={() => {
                  setIsFocused(true);
                  onFocusChange?.(true);
                }}
                onBlur={() => {
                  setIsFocused(false);
                  onFocusChange?.(false);
                }}
                onKeyDown={handleKeyDown}
                disabled={disabled}
                rows={1}
                placeholder={placeholder}
                className="max-h-[140px] flex-1 resize-none border-0 bg-transparent py-1 text-[14px] leading-snug text-white placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
              />

              <div className="flex shrink-0 items-center gap-1.5">
                <AIModelSelector
                  models={models}
                  value={selectedModel}
                  onChange={onModelChange}
                  compact
                />

                <AIContextMeter
                  segments={contextSegments}
                  limit={contextLimit}
                />

                {showMicPlaceholder && (
                  <button
                    type="button"
                    disabled={!onMicClick}
                    onClick={onMicClick}
                    title={
                      onMicClick
                        ? isRecording
                          ? "Stop voice listening"
                          : "Start voice listening"
                        : "Voice interaction — Phase 3"
                    }
                    className={cn(
                      "inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors",
                      onMicClick
                        ? isRecording
                          ? "bg-sky-500/20 text-sky-400 hover:bg-sky-500/30 cursor-pointer"
                          : "text-zinc-400 hover:bg-white/[0.06] hover:text-white cursor-pointer"
                        : "text-zinc-400/70 hover:text-white cursor-not-allowed"
                    )}
                  >
                    <Mic className="h-4 w-4" />
                  </button>
                )}

                {isStreaming && onStop ? (
                  <button
                    type="button"
                    onClick={onStop}
                    title="Stop generation"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-destructive/40 bg-destructive/20 text-destructive transition-colors hover:bg-destructive/30 cursor-pointer"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={triggerSubmitOnce}
                    disabled={!canSend}
                    title="Send (Enter)"
                    className={cn(
                      "inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors duration-150 cursor-pointer disabled:cursor-default",
                      canSend
                        ? "bg-white text-black hover:bg-zinc-200"
                        : "bg-white/[0.08] text-zinc-500"
                    )}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
          </div>
        </div>
      ) : developerPill ? (
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-1.5">
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 px-1">
              {attachments.map((att) => (
                <span
                  key={att.id}
                  className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-[#16181D] px-2.5 py-0.5 font-mono text-[11px] text-zinc-200"
                >
                  <span className="max-w-[160px] truncate">{att.name}</span>
                  {onRemoveAttachment && (
                    <button
                      type="button"
                      onClick={() => onRemoveAttachment(att.id)}
                      className="rounded p-0.5 text-zinc-400 hover:text-white cursor-pointer"
                      aria-label={`Remove ${att.name}`}
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          <div
            className={cn(
              "flex min-h-[48px] items-center gap-2 border border-white/[0.1] bg-[#12141A]/95 px-3.5 py-2 backdrop-blur-xl transition-colors duration-150 focus-within:border-emerald-400/40",
              isMultiline ? "rounded-2xl" : "rounded-full"
            )}
          >
            {onAttachFile && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={handleFileChange}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={disabled || isStreaming}
                  title="Attach file context"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zinc-400 transition-colors hover:text-white disabled:opacity-40 cursor-pointer"
                >
                  <Paperclip className="h-4 w-4" />
                </button>
              </>
            )}

            <textarea
              ref={textareaRef}
              value={value}
              onChange={(e) => {
                onChange(e.target.value);
                adjustHeight();
                setSlashIndex(0);
              }}
              onFocus={() => {
                setIsFocused(true);
                onFocusChange?.(true);
              }}
              onBlur={() => {
                setIsFocused(false);
                onFocusChange?.(false);
              }}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              rows={1}
              placeholder={placeholder}
              className="max-h-[140px] flex-1 resize-none border-0 bg-transparent py-1 text-[13.5px] leading-snug text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
            />

            <div className="flex shrink-0 items-center gap-1.5">
              <AIModelSelector
                models={models}
                value={selectedModel}
                onChange={onModelChange}
                compact
                onRefresh={onRefreshModels}
                isRefreshing={isRefreshingModels}
              />

              <AIContextMeter
                segments={contextSegments}
                limit={contextLimit}
              />

              {isStreaming && onStop ? (
                <button
                  type="button"
                  onClick={onStop}
                  title="Stop generation"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-destructive/40 bg-destructive/20 text-destructive transition-colors hover:bg-destructive/30 cursor-pointer"
                >
                  <Square className="h-3 w-3 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={triggerSubmitOnce}
                  disabled={!canSend}
                  title="Send (Enter)"
                  className={cn(
                    "inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors duration-150 cursor-pointer disabled:cursor-default",
                    canSend
                      ? "bg-white text-black hover:bg-zinc-200"
                      : "bg-white/[0.08] text-zinc-500"
                  )}
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
      <div
        className={cn(
          "group/composer flex flex-col border transition-colors duration-150 shadow-sm",
          cn(
            "rounded-xl bg-card dark:border-white/[0.08] dark:border-t-white/[0.12]",
            accent === "developer"
              ? "focus-within:border-emerald-500/50"
              : "focus-within:border-sky-500/45"
          )
        )}
      >
        {attachments.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-3.5 py-2">
            {attachments.map((att) => (
              <span
                key={att.id}
                className="inline-flex items-center gap-1 rounded border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground"
              >
                <span className="max-w-[160px] truncate">{att.name}</span>
                {onRemoveAttachment && (
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att.id)}
                    className="rounded p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                    aria-label={`Remove ${att.name}`}
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            adjustHeight();
            setSlashIndex(0);
          }}
          onFocus={() => onFocusChange?.(true)}
          onBlur={() => onFocusChange?.(false)}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          rows={1}
          placeholder={placeholder}
          className="min-h-[56px] max-h-[180px] w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[13px] leading-relaxed text-foreground placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
        />

        <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
          <div className="flex items-center gap-1">
            <AIModelSelector
              models={models}
              value={selectedModel}
              onChange={onModelChange}
            />

            {onAttachFile && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={handleFileChange}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={disabled || isStreaming}
                  title="Attach file context"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 cursor-pointer"
                >
                  <Paperclip className="h-3.5 w-3.5" />
                </button>
              </>
            )}

            {slashCommands.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onChange("/");
                  textareaRef.current?.focus();
                }}
                disabled={disabled || isStreaming}
                title="Slash commands (/)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 cursor-pointer"
              >
                <Slash className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden text-[10px] text-muted-foreground/0 transition-opacity duration-150 group-focus-within/composer:text-muted-foreground/75 group-hover/composer:text-muted-foreground/75 sm:inline-block">
              <kbd className="font-mono">Enter</kbd> send ·{" "}
              <kbd className="font-mono">Shift+Enter</kbd> newline
            </span>

            <AIContextMeter
              segments={contextSegments}
              limit={contextLimit}
            />

            {showMicPlaceholder && (
              <button
                type="button"
                disabled
                title="Voice interaction — Phase 3"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-zinc-500/60 cursor-not-allowed"
              >
                <Mic className="h-3.5 w-3.5" />
              </button>
            )}

            {isStreaming && onStop ? (
              <button
                type="button"
                onClick={onStop}
                title="Stop generation"
                className="inline-flex h-7 items-center gap-1 rounded-full border border-destructive/30 bg-destructive/15 px-2.5 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/25 cursor-pointer"
              >
                <Square className="h-2.5 w-2.5 fill-current" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={triggerSubmitOnce}
                disabled={!canSend}
                title="Send (Enter)"
                className={cn(
                  "inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors duration-150 cursor-pointer disabled:pointer-events-none disabled:opacity-35",
                  accent === "developer"
                    ? "bg-emerald-600 text-white hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                    : "bg-[#2563EB] text-white hover:bg-blue-500"
                )}
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
      )}
    </div>
  );
}
