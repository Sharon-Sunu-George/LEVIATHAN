import { PanelBottom } from "lucide-react";
import { cn } from "@/lib/utils";
import type { HealthStatus, HermesHealthStatus, OpenCodeHealthStatus } from "@/lib/chatApi";
import type { AssistantMode } from "@/components/kokonutui/split-nav";
import { LeviCompanion } from "@/components/personal/LeviCompanion";

export interface IdeTelemetry {
  activeWorkspaceName: string | null;
  cursorPosition: { line: number; column: number } | null;
  language: string | null;
  isPanelOpen: boolean;
  onTogglePanel: () => void;
}

interface StatusBarProps {
  activeMode: AssistantMode;
  brainHealth: HealthStatus | null;
  openCodeHealth: OpenCodeHealthStatus | null;
  hermesHealth?: HermesHealthStatus | null;
  onOpenSettings: () => void;
  ideTelemetry?: IdeTelemetry;
}

export function StatusBar({
  activeMode,
  brainHealth,
  openCodeHealth,
  hermesHealth,
  onOpenSettings,
  ideTelemetry,
}: StatusBarProps) {
  const brainOk = brainHealth?.healthy === true;
  const openCodeOk = openCodeHealth?.healthy === true;
  const hermesOk = hermesHealth?.available === true;
  const isDev = activeMode === "developer";

  return (
    <footer
      className={cn(
        "flex h-[24px] shrink-0 select-none items-center justify-between border-t border-white/[0.06] px-3 font-mono text-[11px] text-muted-foreground",
        isDev ? "bg-[#0B0B0E]" : "bg-chrome"
      )}
    >
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground cursor-pointer"
          title="Click to inspect Brain service"
        >
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              brainOk ? "bg-sky-400" : "bg-amber-400"
            )}
          />
          <span>Brain :8000</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground cursor-pointer"
          title="Click to inspect OpenCode server"
        >
          {isDev && (
            <LeviCompanion
              variant="avatar"
              size={14}
              mode="developer"
              state={openCodeOk ? "idle" : "offline"}
            />
          )}
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              openCodeOk ? "bg-emerald-400" : "bg-zinc-500"
            )}
          />
          <span>OpenCode :4096</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground cursor-pointer"
          title={
            hermesOk
              ? `Hermes Gateway connected (${hermesHealth?.version || "ready"})`
              : hermesHealth?.error || "Hermes Gateway offline (optional)"
          }
        >
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              hermesOk ? "bg-violet-400" : "bg-zinc-500"
            )}
          />
          <span>Hermes :8642</span>
        </button>

        {isDev && ideTelemetry?.activeWorkspaceName && (
          <span className="hidden sm:inline text-zinc-300">
            {ideTelemetry.activeWorkspaceName}
          </span>
        )}

        {isDev && ideTelemetry && (
          <button
            type="button"
            onClick={ideTelemetry.onTogglePanel}
            className={cn(
              "inline-flex items-center gap-1 transition-colors hover:text-zinc-100 cursor-pointer",
              ideTelemetry.isPanelOpen ? "text-zinc-200" : "text-zinc-400"
            )}
            title="Toggle Bottom Panel (Ctrl+`)"
          >
            <PanelBottom className="h-3 w-3" />
            <span>Panel</span>
          </button>
        )}
      </div>

      <div className="flex items-center gap-3">
        {isDev && ideTelemetry?.cursorPosition ? (
          <>
            <span>
              Ln {ideTelemetry.cursorPosition.line}, Col{" "}
              {ideTelemetry.cursorPosition.column}
            </span>
            <span>UTF-8</span>
            {ideTelemetry.language && <span>{ideTelemetry.language}</span>}
          </>
        ) : (
          <span className="hidden sm:inline">SQLite WAL · Local</span>
        )}
        <span
          className={cn(
            "uppercase tracking-wider text-[10px]",
            isDev ? "text-emerald-400" : "text-sky-400"
          )}
        >
          {activeMode}
        </span>
      </div>
    </footer>
  );
}
