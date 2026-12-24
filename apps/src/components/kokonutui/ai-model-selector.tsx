"use client";

import { ChevronDown, RefreshCw, Search, Star, X } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export interface EffortLevel {
  id: string;
  label: string;
  /** One line on the trade-off, shown under the track. */
  hint?: string;
}

export interface ModelOption {
  id: string;
  name: string;
  description?: string;
  group?: string;
  /** Exact backend provider & model identifiers for API dispatch */
  providerID?: string;
  modelID?: string;
  /** Provider display label for filtering/badges */
  providerLabel?: string;
  /** Real metadata from backend (never fabricated) */
  contextWindow?: number | null;
  available?: boolean;
  unavailableReason?: string | null;
  executionStatus?: string | null;
  supportsTools?: boolean;
  supportsReasoning?: boolean;
  supportsStream?: boolean;
  /** A mark shown before the name. Claude models get the Claude mark. */
  icon?: ReactNode;
  /** Effort levels the model supports, lowest first. */
  efforts: EffortLevel[];
  /** Effort to land on when the model is picked fresh. */
  defaultEffort?: string;
}

export interface ModelSelection {
  model: string;
  effort: string;
}

type CategoryId =
  | "all"
  | "recommended"
  | "fast"
  | "coding"
  | "reasoning"
  | "long_context";

interface AIModelSelectorProps {
  models?: ModelOption[];
  /** Controlled selection. Pair with `onChange`. */
  value?: ModelSelection;
  defaultValue?: ModelSelection;
  onChange?: (value: ModelSelection) => void;
  defaultOpen?: boolean;
  compact?: boolean;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  /** Scope key for persisting recents independently per mode (defaults to "default") */
  storageScope?: string;
  className?: string;
}

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const FAVORITES_KEY = "leviathan_favorite_models";
const RECENT_KEY_PREFIX = "leviathan_recent_models_";
const MAX_RECENT = 5;

const CATEGORIES: Array<{ id: CategoryId; label: string }> = [
  { id: "all", label: "All" },
  { id: "recommended", label: "Recommended" },
  { id: "fast", label: "Fast" },
  { id: "coding", label: "Coding" },
  { id: "reasoning", label: "Reasoning" },
  { id: "long_context", label: "Long Context" },
];

const LOW: EffortLevel = {
  id: "low",
  label: "Low",
  hint: "Answers right away. Best for quick edits and lookups.",
};
const MEDIUM: EffortLevel = {
  id: "medium",
  label: "Medium",
  hint: "Thinks briefly first. A good default for most work.",
};
const HIGH: EffortLevel = {
  id: "high",
  label: "High",
  hint: "Thinks longer on hard problems. Slower, uses more tokens.",
};

const DEMO_MODELS: ModelOption[] = [
  {
    id: "default",
    name: "Default Model",
    efforts: [LOW, MEDIUM, HIGH],
    defaultEffort: "medium",
  },
];

function readJsonArray(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

function writeJsonArray(key: string, items: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // ignore quota errors
  }
}

function inferProviderLabel(model: ModelOption): string {
  if (model.providerLabel) return model.providerLabel;
  const pid = (model.providerID || "").toLowerCase();
  const grp = (model.group || "").toLowerCase();
  const id = model.id.toLowerCase();
  if (pid === "freellmapi" || grp.includes("freellmapi") || id.startsWith("freellmapi:")) {
    return "FreeLLMAPI";
  }
  if (pid === "ollama" || grp.includes("ollama") || id.startsWith("ollama/")) {
    return "Ollama";
  }
  if (pid === "opencode" || grp.includes("opencode") || id.startsWith("opencode:")) {
    return "OpenCode";
  }
  return model.providerID || model.group || "Other";
}

function formatContext(ctx?: number | null): string | null {
  if (!ctx || ctx <= 0) return null;
  if (ctx >= 1_000_000) return `${Math.round(ctx / 1_000_000)}M`;
  if (ctx >= 1000) return `${Math.round(ctx / 1000)}k`;
  return String(ctx);
}

function matchesCategory(model: ModelOption, category: CategoryId): boolean {
  if (category === "all") return true;
  const hay = `${model.id} ${model.modelID || ""} ${model.name}`.toLowerCase();

  switch (category) {
    case "recommended":
      return (
        Boolean(model.description?.toLowerCase().includes("default")) ||
        model.modelID === "auto" ||
        model.modelID === "fusion" ||
        (model.providerLabel === "FreeLLMAPI" &&
          model.executionStatus === "ready" &&
          Boolean(model.supportsTools))
      );
    case "fast":
      return (
        /\b(lite|mini|fast|e2b|3b|4b|8b|7b|small)\b/.test(hay) ||
        hay.includes("flash-lite")
      );
    case "coding":
      return (
        Boolean(model.supportsTools) ||
        /\b(code|coder|codestral|fim)\b/.test(hay)
      );
    case "reasoning":
      return Boolean(model.supportsReasoning);
    case "long_context":
      return typeof model.contextWindow === "number" && model.contextWindow >= 128_000;
    default:
      return true;
  }
}

function ModelMark({ model }: { model: ModelOption }) {
  if (model.icon) {
    return <>{model.icon}</>;
  }
  const provider = inferProviderLabel(model);
  const bg =
    provider === "FreeLLMAPI"
      ? "bg-emerald-600/90 text-white"
      : provider === "Ollama"
        ? "bg-zinc-800 text-zinc-100 dark:bg-zinc-200 dark:text-zinc-900"
        : "bg-indigo-600/90 text-white";
  return (
    <span
      className={cn(
        "flex size-full items-center justify-center rounded-full font-semibold text-[9px]",
        bg
      )}
    >
      {model.name.charAt(0).toUpperCase()}
    </span>
  );
}

const effortIndex = (model: ModelOption, effort: string) =>
  Math.max(
    0,
    model.efforts.findIndex((level) => level.id === effort)
  );

function carryEffort(from: ModelOption, to: ModelOption, effort: string) {
  if (to.efforts.some((level) => level.id === effort)) {
    return effort;
  }
  const share =
    from.efforts.length > 1
      ? effortIndex(from, effort) / (from.efforts.length - 1)
      : 0;
  const index = Math.round(share * (to.efforts.length - 1));
  return to.efforts[index]?.id ?? to.defaultEffort ?? to.efforts[0].id;
}

function EffortGlyph({ count, level }: { count: number; level: number }) {
  return (
    <span aria-hidden="true" className="flex h-3 items-end gap-[2px]">
      {Array.from({ length: count }, (_, i) => (
        <span
          className={cn(
            "w-[3px] rounded-[1px] transition-colors duration-200",
            i <= level
              ? "bg-orange-500 dark:bg-orange-400"
              : "bg-zinc-300 dark:bg-zinc-600"
          )}
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed bars
          key={i}
          style={{
            height: `${((i + 1) / count) * 100}%`,
            transitionDelay: `${(i <= level ? i : count - 1 - i) * 30}ms`,
          }}
        />
      ))}
    </span>
  );
}

function EffortTrack({
  levels,
  value,
  onChange,
  labelId,
}: {
  levels: EffortLevel[];
  value: number;
  onChange: (index: number) => void;
  labelId: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const count = levels.length;

  const indexAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return value;
    const share = (clientX - rect.left) / rect.width;
    return Math.min(count - 1, Math.max(0, Math.floor(share * count)));
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const moves: Record<string, number> = {
      ArrowLeft: value - 1,
      ArrowDown: value - 1,
      ArrowRight: value + 1,
      ArrowUp: value + 1,
      Home: 0,
      End: count - 1,
    };
    if (event.key in moves) {
      event.preventDefault();
      onChange(Math.min(count - 1, Math.max(0, moves[event.key])));
    }
  };

  return (
    <div
      aria-labelledby={labelId}
      aria-valuemax={count - 1}
      aria-valuemin={0}
      aria-valuenow={value}
      aria-valuetext={levels[value]?.label}
      className="h-7 cursor-pointer touch-none select-none rounded-full bg-zinc-100 p-0.5 outline-hidden focus-visible:ring-2 focus-visible:ring-zinc-400/50 dark:bg-white/5"
      onKeyDown={onKeyDown}
      onLostPointerCapture={() => setDragging(false)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
        onChange(indexAt(event.clientX));
      }}
      onPointerMove={(event) => {
        if (dragging) {
          const next = indexAt(event.clientX);
          if (next !== value) onChange(next);
        }
      }}
      onPointerUp={() => setDragging(false)}
      role="slider"
      tabIndex={0}
    >
      <div className="relative flex h-full" ref={trackRef}>
        <span
          aria-hidden="true"
          className={cn(
            "absolute inset-y-0 left-0 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.08)] ring-1 ring-black/5 transition-[translate,width] duration-250 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none dark:bg-zinc-700 dark:ring-white/10",
            dragging && "duration-150"
          )}
          style={{
            translate: `${value * 100}% 0`,
            width: `${100 / count}%`,
          }}
        />
        {levels.map((level, index) => (
          <span
            aria-hidden="true"
            className={cn(
              "relative flex flex-1 items-center justify-center text-[11px] transition-colors duration-150",
              index === value
                ? "font-medium text-zinc-900 dark:text-white"
                : "text-zinc-500 dark:text-zinc-400"
            )}
            key={level.id}
          >
            {level.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function AIModelSelector({
  models = DEMO_MODELS,
  value: valueProp,
  defaultValue,
  onChange,
  defaultOpen = false,
  compact = false,
  onRefresh,
  isRefreshing = false,
  storageScope = "default",
  className,
}: AIModelSelectorProps) {
  const first = models[0] ?? DEMO_MODELS[0];
  const [inner, setInner] = useState<ModelSelection>(
    defaultValue ?? {
      model: first.id,
      effort: first.defaultEffort ?? first.efforts[0].id,
    }
  );
  const value = valueProp ?? inner;
  const model = models.find((item) => item.id === value.model) ?? first;
  const level = effortIndex(model, value.effort);
  const effort = model.efforts[level];
  const activeProviderLabel = inferProviderLabel(model);

  const [open, setOpen] = useState(defaultOpen);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedProvider, setSelectedProvider] = useState<string>("All");
  const [selectedCategory, setSelectedCategory] = useState<CategoryId>("all");
  const [showUnavailable, setShowUnavailable] = useState(false);

  const [favorites, setFavorites] = useState<string[]>(() =>
    readJsonArray(FAVORITES_KEY)
  );
  const [recents, setRecents] = useState<string[]>(() =>
    readJsonArray(`${RECENT_KEY_PREFIX}${storageScope}`)
  );

  const [menuPos, setMenuPos] = useState<{ bottom: number; left: number }>({
    bottom: 80,
    left: 16,
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const effortLabelId = useId();

  const toggleFavorite = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setFavorites((prev) => {
      const next = prev.includes(id)
        ? prev.filter((x) => x !== id)
        : [id, ...prev];
      writeJsonArray(FAVORITES_KEY, next);
      return next;
    });
  };

  const commit = (next: ModelSelection) => {
    if (valueProp === undefined) {
      setInner(next);
    }
    setRecents((prev) => {
      const updated = [next.model, ...prev.filter((x) => x !== next.model)].slice(
        0,
        MAX_RECENT
      );
      writeJsonArray(`${RECENT_KEY_PREFIX}${storageScope}`, updated);
      return updated;
    });
    onChange?.(next);
  };

  const pickModel = (next: ModelOption) => {
    commit({
      model: next.id,
      effort: carryEffort(model, next, value.effort),
    });
  };

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      if (!triggerRef.current) return;
      const rect = triggerRef.current.getBoundingClientRect();
      const maxLeft = Math.max(16, window.innerWidth - 396);
      setMenuPos({
        bottom: Math.max(12, window.innerHeight - rect.top + 10),
        left: Math.min(rect.left, maxLeft),
      });
    };
    updatePosition();
    const t = setTimeout(() => searchInputRef.current?.focus(), 40);

    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !rootRef.current?.contains(target) &&
        !panelRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (
          rootRef.current?.contains(document.activeElement) ||
          panelRef.current?.contains(document.activeElement)
        ) {
          triggerRef.current?.focus();
        }
        setOpen(false);
      }
    };
    window.addEventListener("resize", updatePosition);
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener("resize", updatePosition);
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const providerList = useMemo(() => {
    const order = ["FreeLLMAPI", "Ollama", "OpenCode"];
    const found = new Set<string>();
    for (const m of models) {
      found.add(inferProviderLabel(m));
    }
    const sorted = Array.from(found).sort((a, b) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
    return ["All", ...sorted];
  }, [models]);

  const unavailableCount = useMemo(
    () => models.filter((m) => m.available === false).length,
    [models]
  );

  const filteredModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return models.filter((m) => {
      if (!showUnavailable && m.available === false) return false;
      if (selectedProvider !== "All" && inferProviderLabel(m) !== selectedProvider) {
        return false;
      }
      if (!matchesCategory(m, selectedCategory)) return false;
      if (q) {
        const hay = `${m.name} ${m.id} ${m.modelID || ""} ${inferProviderLabel(m)} ${m.description || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [models, searchQuery, selectedProvider, selectedCategory, showUnavailable]);

  const { pinnedItems, recentItems, mainItems } = useMemo(() => {
    const hasActiveSearch = Boolean(searchQuery.trim());
    const favSet = new Set(favorites);
    const pinned = filteredModels.filter((m) => favSet.has(m.id));
    const recent = hasActiveSearch
      ? []
      : recents
          .map((id) => filteredModels.find((m) => m.id === id))
          .filter((m): m is ModelOption => Boolean(m) && !favSet.has(m!.id));
    const recentSet = new Set(recent.map((m) => m.id));
    const main = filteredModels.filter(
      (m) => !favSet.has(m.id) && !recentSet.has(m.id)
    );
    return { pinnedItems: pinned, recentItems: recent, mainItems: main };
  }, [filteredModels, favorites, recents, searchQuery]);

  const renderRow = (option: ModelOption) => {
    const selected = option.id === model.id;
    const isFav = favorites.includes(option.id);
    const prov = inferProviderLabel(option);
    const ctx = formatContext(option.contextWindow);
    const isUnavail = option.available === false;
    const rawId = option.modelID || option.id;

    return (
      <div
        key={option.id}
        className={cn(
          "group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors duration-100",
          selected
            ? "bg-zinc-100 dark:bg-white/[0.08]"
            : "hover:bg-zinc-100/80 dark:hover:bg-white/[0.04]",
          isUnavail && "opacity-55"
        )}
      >
        <button
          aria-checked={selected}
          className="flex min-w-0 flex-1 items-start gap-2.5 text-left outline-hidden cursor-pointer"
          onClick={() => pickModel(option)}
          role="radio"
          type="button"
        >
          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center [&>*]:size-3.5">
            <ModelMark model={option} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-[12.5px] font-medium text-zinc-900 dark:text-zinc-100">
                {option.name}
              </span>
              <span className="shrink-0 rounded bg-zinc-200/70 px-1 py-0.2 text-[9.5px] font-medium text-zinc-600 dark:bg-white/[0.08] dark:text-zinc-400">
                {prov}
              </span>
            </span>
            <span className="flex items-center gap-1.5 text-[10.5px] text-zinc-500 dark:text-zinc-400">
              <span className="truncate font-mono">{rawId}</span>
              {ctx && <span className="shrink-0">· {ctx}</span>}
              {option.supportsTools && <span className="shrink-0">· tools</span>}
              {option.supportsReasoning && (
                <span className="shrink-0">· reasoning</span>
              )}
              {option.executionStatus && option.executionStatus !== "ready" && (
                <span className="shrink-0 text-amber-500">
                  · {option.executionStatus}
                </span>
              )}
              {isUnavail && option.unavailableReason && (
                <span className="shrink-0 text-amber-500">
                  · {option.unavailableReason}
                </span>
              )}
            </span>
          </span>
        </button>

        <button
          type="button"
          onClick={(e) => toggleFavorite(option.id, e)}
          title={isFav ? "Unpin model" : "Pin model"}
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer",
            isFav
              ? "text-amber-500 hover:bg-amber-500/10"
              : "text-zinc-400 opacity-0 group-hover:opacity-100 hover:bg-black/5 hover:text-zinc-600 dark:hover:bg-white/10 dark:hover:text-zinc-200"
          )}
        >
          <Star className={cn("size-3", isFav && "fill-current")} />
        </button>

        {selected && (
          <span className="flex size-4 shrink-0 items-center justify-center text-emerald-500">
            <svg aria-hidden="true" className="size-3.5" fill="none" viewBox="0 0 16 16">
              <path
                d="M3.5 8.5 6.5 11.5 12.5 4.5"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.9}
              />
            </svg>
          </span>
        )}
      </div>
    );
  };

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={cn(compact ? "w-auto shrink-0" : "w-full max-w-sm", className)}
        ref={rootRef}
      >
        <div
          className={cn(
            "relative flex items-center",
            compact ? "" : "h-11 rounded-full bg-black/5 px-1.5 dark:bg-white/5"
          )}
        >
          <button
            aria-controls={panelId}
            aria-expanded={open}
            aria-label={`Model: ${model.name} (${activeProviderLabel}), ${effort?.label} effort. Change`}
            className={cn(
              compact
                ? "flex h-7 items-center gap-1.5 rounded-lg bg-transparent px-2 py-1 text-[11.5px] text-zinc-400 outline-hidden transition-colors duration-150 hover:bg-white/[0.06] hover:text-zinc-200 whitespace-nowrap cursor-pointer"
                : "flex h-8 items-center gap-2 rounded-full px-2.5 text-xs text-zinc-700 outline-hidden transition-colors duration-150 hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-zinc-400/50 dark:text-zinc-200 dark:hover:bg-white/10",
              !compact && open && "bg-black/5 dark:bg-white/10",
              compact && open && "bg-white/[0.06] text-zinc-200"
            )}
            onClick={() => setOpen((current) => !current)}
            ref={triggerRef}
            type="button"
          >
            <span className="flex size-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5">
              <ModelMark model={model} />
            </span>
            <span className={cn("max-w-[180px] truncate", compact ? "font-normal" : "font-medium")}>
              {model.name}
            </span>
            <span className="hidden sm:inline text-[10px] text-zinc-500">
              {activeProviderLabel}
            </span>
            {!compact && (
              <span className="flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400">
                <EffortGlyph count={model.efforts.length} level={level} />
                {effort?.label}
              </span>
            )}
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "size-3 text-zinc-400 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]",
                open && "rotate-180"
              )}
            />
          </button>

          {typeof document !== "undefined" &&
            createPortal(
              <AnimatePresence>
                {open && (
                  <motion.div
                    ref={panelRef}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    style={{ bottom: menuPos.bottom, left: menuPos.left }}
                    className="fixed z-[100] w-[380px] max-w-[calc(100vw-2rem)] origin-bottom-left rounded-xl bg-white p-2 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.28)] ring-1 ring-black/10 dark:bg-zinc-900 dark:ring-white/10"
                    exit={{
                      opacity: 0,
                      scale: 0.98,
                      y: 4,
                      transition: { duration: 0.12, ease: EASE_OUT },
                    }}
                    id={panelId}
                    initial={{ opacity: 0, scale: 0.98, y: 4 }}
                    transition={{ duration: 0.15, ease: EASE_OUT }}
                  >
                    {/* Search + Refresh */}
                    <div className="flex items-center gap-1.5 border-b border-zinc-100 pb-2 dark:border-white/10">
                      <div className="relative flex-1">
                        <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-zinc-400" />
                        <input
                          ref={searchInputRef}
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Search model name or ID..."
                          className="h-7 w-full rounded-lg bg-zinc-100 pl-7 pr-6 text-xs text-zinc-900 placeholder:text-zinc-400 outline-hidden focus:ring-1 focus:ring-zinc-400/50 dark:bg-white/[0.06] dark:text-zinc-100"
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            onClick={() => setSearchQuery("")}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                            aria-label="Clear search"
                          >
                            <X className="size-3" />
                          </button>
                        )}
                      </div>
                      {onRefresh && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRefresh();
                          }}
                          disabled={isRefreshing}
                          title="Sync models"
                          className="flex h-7 shrink-0 items-center gap-1 rounded-lg bg-zinc-100 px-2 text-[11px] font-medium text-zinc-600 hover:bg-zinc-200 dark:bg-white/[0.06] dark:text-zinc-300 dark:hover:bg-white/10 cursor-pointer"
                        >
                          <RefreshCw
                            className={cn("size-3", isRefreshing && "animate-spin")}
                          />
                          <span>Sync</span>
                        </button>
                      )}
                    </div>

                    {/* Provider Tabs */}
                    <div className="mt-2 flex flex-wrap items-center gap-1">
                      {providerList.map((prov) => {
                        const active = selectedProvider === prov;
                        return (
                          <button
                            key={prov}
                            type="button"
                            onClick={() => setSelectedProvider(prov)}
                            className={cn(
                              "rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                              active
                                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                                : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200"
                            )}
                          >
                            {prov}
                          </button>
                        );
                      })}
                    </div>

                    {/* Category Pills */}
                    <div className="mt-1.5 flex items-center gap-1 overflow-x-auto pb-1">
                      {CATEGORIES.map((cat) => {
                        const active = selectedCategory === cat.id;
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => setSelectedCategory(cat.id)}
                            className={cn(
                              "shrink-0 rounded-full border px-2 py-0.5 text-[10px] transition-colors cursor-pointer",
                              active
                                ? "border-zinc-400 bg-zinc-100 font-medium text-zinc-900 dark:border-white/25 dark:bg-white/10 dark:text-white"
                                : "border-transparent text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-white/[0.05]"
                            )}
                          >
                            {cat.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* Model List */}
                    <div
                      aria-label="Model"
                      role="radiogroup"
                      className="mt-1 max-h-[290px] overflow-y-auto pr-0.5"
                    >
                      {pinnedItems.length > 0 && (
                        <div className="mb-1">
                          <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                            Pinned
                          </div>
                          {pinnedItems.map(renderRow)}
                        </div>
                      )}

                      {recentItems.length > 0 && (
                        <div className="mb-1">
                          <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                            Recent
                          </div>
                          {recentItems.map(renderRow)}
                        </div>
                      )}

                      {mainItems.length > 0 && (
                        <div>
                          {(pinnedItems.length > 0 || recentItems.length > 0) && (
                            <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                              Models
                            </div>
                          )}
                          {mainItems.map(renderRow)}
                        </div>
                      )}

                      {filteredModels.length === 0 && (
                        <div className="px-3 py-6 text-center text-xs text-zinc-500">
                          No models match the current filter.
                        </div>
                      )}
                    </div>

                    {/* Availability toggle & count */}
                    <div className="mt-1.5 flex items-center justify-between border-t border-zinc-100 pt-1.5 text-[10.5px] text-zinc-500 dark:border-white/10">
                      <span>{filteredModels.length} shown</span>
                      {unavailableCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowUnavailable((v) => !v)}
                          className="text-zinc-500 hover:text-zinc-200 underline-offset-2 hover:underline cursor-pointer"
                        >
                          {showUnavailable
                            ? "Hide unavailable"
                            : `Show unavailable (${unavailableCount})`}
                        </button>
                      )}
                    </div>

                    {/* Effort Track */}
                    <div className="mt-1.5 border-t border-zinc-100 pt-2 dark:border-white/10">
                      <div className="mb-1.5 flex items-baseline justify-between">
                        <p
                          className="font-medium text-[11px] text-zinc-900 dark:text-zinc-100"
                          id={effortLabelId}
                        >
                          Effort
                        </p>
                        <p className="text-[10px] text-zinc-400 dark:text-zinc-500">
                          {effort?.hint}
                        </p>
                      </div>
                      <EffortTrack
                        labelId={effortLabelId}
                        levels={model.efforts}
                        onChange={(index) =>
                          commit({
                            model: model.id,
                            effort: model.efforts[index].id,
                          })
                        }
                        value={level}
                      />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>,
              document.body
            )}
        </div>
      </div>
    </MotionConfig>
  );
}
