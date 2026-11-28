import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Copy,
  Minus,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  Square,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { SplitNav, type AssistantMode } from "@/components/kokonutui/split-nav";
import {
  StatusIsland,
  type IslandTask,
} from "@/components/kokonutui/status-island";

interface TitlebarProps {
  activeMode: AssistantMode;
  onModeChange: (mode: AssistantMode) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
  personalBusy: boolean;
  developerBusy: boolean;
  islandTasks: IslandTask[];
  onDismissIslandTask: (id: string) => void;
}

export function Titlebar({
  activeMode,
  onModeChange,
  sidebarOpen,
  onToggleSidebar,
  inspectorOpen,
  onToggleInspector,
  onOpenCommandPalette,
  onOpenSettings,
  personalBusy,
  developerBusy,
  islandTasks,
  onDismissIslandTask,
}: TitlebarProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  const isTauri =
    typeof window !== "undefined" &&
    Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__);

  useEffect(() => {
    if (!isTauri) return;
    let unlisten: (() => void) | undefined;
    try {
      const appWindow = getCurrentWindow();
      appWindow.isMaximized().then(setIsMaximized).catch(() => {});
      appWindow
        .onResized(() => {
          appWindow.isMaximized().then(setIsMaximized).catch(() => {});
        })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    } catch {
      // Browser preview
    }
    return () => {
      unlisten?.();
    };
  }, [isTauri]);

  const handleMinimize = () => {
    try {
      getCurrentWindow().minimize();
    } catch {
      // no-op
    }
  };

  const handleToggleMaximize = () => {
    try {
      getCurrentWindow().toggleMaximize();
    } catch {
      // no-op
    }
  };

  const handleClose = () => {
    try {
      getCurrentWindow().close();
    } catch {
      // no-op
    }
  };

  return (
    <header
      data-tauri-drag-region
      className="relative z-30 flex h-[38px] shrink-0 select-none items-center justify-between border-b border-border bg-chrome px-2.5"
    >
      {/* Left: Sidebar Toggle + Wordmark + Commands Trigger */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarOpen ? "Collapse Explorer (Ctrl+B)" : "Expand Explorer (Ctrl+B)"}
          className={cn(
            "inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer",
            sidebarOpen && "text-foreground"
          )}
        >
          <PanelLeft className="h-3.5 w-3.5" />
        </button>

        <span
          data-tauri-drag-region
          className="pr-1 text-[11px] font-semibold tracking-[0.16em] text-foreground"
        >
          LEVIATHAN
        </span>

        <button
          type="button"
          onClick={onOpenCommandPalette}
          title="Command Palette (Ctrl+K)"
          className="hidden h-6 items-center gap-1.5 rounded border border-border bg-background/60 px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:inline-flex cursor-pointer"
        >
          <Search className="h-3 w-3" />
          <span>Commands</span>
          <kbd className="ml-1 font-mono text-[10px] opacity-70">Ctrl+K</kbd>
        </button>
      </div>

      {/* Center: Antigravity-style Mode Switcher */}
      <div className="absolute left-1/2 -translate-x-1/2">
        <SplitNav
          value={activeMode}
          onChange={onModeChange}
          personalBusy={personalBusy}
          developerBusy={developerBusy}
        />
      </div>

      {/* Right: StatusIsland + Inspector Toggle + Settings + Tauri Window Controls */}
      <div className="flex items-center gap-1">
        {islandTasks.length > 0 && (
          <div className="hidden lg:block mr-1">
            <StatusIsland
              tasks={islandTasks}
              onDismiss={onDismissIslandTask}
              className="scale-90 origin-right"
            />
          </div>
        )}

        {activeMode === "developer" && (
          <button
            type="button"
            onClick={onToggleInspector}
            title={
              inspectorOpen ? "Hide Workspace Inspector" : "Show Workspace Inspector"
            }
            className={cn(
              "inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer",
              inspectorOpen && "text-emerald-500 dark:text-emerald-400"
            )}
          >
            <PanelRight className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          title="Settings & Engine Telemetry"
          className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>

        {isTauri && (
          <div className="ml-1 flex items-center border-l border-border pl-1">
            <button
              type="button"
              onClick={handleMinimize}
              title="Minimize"
              className="inline-flex h-6 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleToggleMaximize}
              title={isMaximized ? "Restore" : "Maximize"}
              className="inline-flex h-6 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
            >
              {isMaximized ? (
                <Copy className="h-3 w-3" />
              ) : (
                <Square className="h-3 w-3" />
              )}
            </button>
            <button
              type="button"
              onClick={handleClose}
              title="Close"
              className="inline-flex h-6 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive hover:text-destructive-foreground cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
