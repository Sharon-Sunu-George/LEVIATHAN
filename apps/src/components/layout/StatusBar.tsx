import { cn } from "@/lib/utils";
import type { HealthStatus, OpenCodeHealthStatus } from "@/lib/chatApi";
import type { AssistantMode } from "@/components/kokonutui/split-nav";

interface StatusBarProps {
  activeMode: AssistantMode;
  brainHealth: HealthStatus | null;
  openCodeHealth: OpenCodeHealthStatus | null;
  onOpenSettings: () => void;
}

export function StatusBar({
  activeMode,
  brainHealth,
  openCodeHealth,
  onOpenSettings,
}: StatusBarProps) {
  const brainOk = brainHealth?.healthy === true;
  const openCodeOk = openCodeHealth?.healthy === true;

  return (
    <footer className="flex h-[24px] shrink-0 select-none items-center justify-between border-t border-white/[0.06] bg-chrome px-3 font-mono text-[11px] text-muted-foreground">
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
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              openCodeOk ? "bg-emerald-400" : "bg-zinc-500"
            )}
          />
          <span>OpenCode :4096</span>
        </button>
      </div>

      <div className="flex items-center gap-3">
        <span className="hidden sm:inline">SQLite WAL · Local</span>
        <span
          className={cn(
            "uppercase tracking-wider text-[10px]",
            activeMode === "developer"
              ? "text-emerald-400"
              : "text-sky-400"
          )}
        >
          {activeMode}
        </span>
      </div>
    </footer>
  );
}
