import { useState } from "react";
import {
  Activity,
  Cpu,
  Moon,
  Play,
  RefreshCw,
  Square,
  Sun,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  ensureOpenCodeStarted,
  stopOpenCode,
  startHermesGateway,
  type HealthStatus,
  type HermesHealthStatus,
  type OpenCodeHealthStatus,
} from "@/lib/chatApi";

interface SettingsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isDark: boolean;
  onToggleTheme: () => void;
  brainHealth: HealthStatus | null;
  openCodeHealth: OpenCodeHealthStatus | null;
  hermesHealth?: HermesHealthStatus | null;
  onRefreshHealth: () => Promise<void>;
}

export function SettingsDrawer({
  open,
  onOpenChange,
  isDark,
  onToggleTheme,
  brainHealth,
  openCodeHealth,
  hermesHealth,
  onRefreshHealth,
}: SettingsDrawerProps) {
  const [busyOpenCode, setBusyOpenCode] = useState(false);
  const [busyHermes, setBusyHermes] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshHealth();
    } finally {
      setRefreshing(false);
    }
  };

  const handleStartOpenCode = async () => {
    setBusyOpenCode(true);
    try {
      await ensureOpenCodeStarted();
      await onRefreshHealth();
    } finally {
      setBusyOpenCode(false);
    }
  };

  const handleStopOpenCode = async () => {
    setBusyOpenCode(true);
    try {
      await stopOpenCode();
      await onRefreshHealth();
    } finally {
      setBusyOpenCode(false);
    }
  };

  const handleStartHermes = async () => {
    setBusyHermes(true);
    try {
      await startHermesGateway();
      await onRefreshHealth();
    } finally {
      setBusyHermes(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md border-border bg-card p-5">
        <div className="flex items-start justify-between pr-6">
          <div>
            <DialogTitle className="text-sm font-semibold">
              LEVIATHAN Settings & Telemetry
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-[11px]">
              Local engine health, appearance, and keyboard shortcuts.
            </DialogDescription>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={handleRefresh}
            disabled={refreshing}
            title="Refresh health checks"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
          </Button>
        </div>

        <Separator className="my-3.5" />

        {/* Appearance */}
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs font-medium">Appearance</div>
            <div className="text-[11px] text-muted-foreground">
              Switch between high-contrast dark and crisp light mode
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={onToggleTheme}
            className="gap-1.5"
          >
            {isDark ? (
              <>
                <Sun className="h-3.5 w-3.5" />
                <span>Light</span>
              </>
            ) : (
              <>
                <Moon className="h-3.5 w-3.5" />
                <span>Dark</span>
              </>
            )}
          </Button>
        </div>

        <Separator className="my-3.5" />

        {/* Local Engines */}
        <div className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            <Activity className="h-3 w-3" />
            <span>Local Engine Bridge</span>
          </div>

          {/* Brain :8000 */}
          <div className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-3 py-2">
            <div>
              <div className="flex items-center gap-2 text-xs font-medium">
                <span>Python FastAPI Brain</span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  127.0.0.1:8000
                </span>
              </div>
              <div className="text-[11px] text-muted-foreground">
                {brainHealth?.healthy
                  ? `Connected • v${brainHealth.version || "0.1.0"}`
                  : brainHealth?.error || "Offline"}
              </div>
            </div>
            <Badge variant={brainHealth?.healthy ? "emerald" : "amber"}>
              {brainHealth?.healthy ? "Online" : "Offline"}
            </Badge>
          </div>

          {/* OpenCode :4096 */}
          <div className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-3 py-2">
            <div>
              <div className="flex items-center gap-2 text-xs font-medium">
                <span>OpenCode Server</span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  127.0.0.1:4096
                </span>
              </div>
              <div className="text-[11px] text-muted-foreground">
                {openCodeHealth?.healthy
                  ? openCodeHealth.managed
                    ? "Managed process running"
                    : "External instance connected"
                  : openCodeHealth?.error || "Stopped (lazy start)"}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {openCodeHealth?.healthy ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleStopOpenCode}
                  disabled={busyOpenCode}
                  className="h-6 px-2 text-[11px]"
                >
                  <Square className="h-2.5 w-2.5" />
                  <span>Stop</span>
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleStartOpenCode}
                  disabled={busyOpenCode}
                  className="h-6 px-2 text-[11px]"
                >
                  <Play className="h-2.5 w-2.5" />
                  <span>Start</span>
                </Button>
              )}
            </div>
          </div>

          {/* Hermes :8642 */}
          <div className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-3 py-2">
            <div className="min-w-0 pr-2">
              <div className="flex items-center gap-2 text-xs font-medium">
                <span>Hermes Gateway</span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {hermesHealth?.hostname || "127.0.0.1"}:{hermesHealth?.port || 8642}
                </span>
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {hermesHealth?.available
                  ? `Connected • v${hermesHealth.version || "0.23.3"}`
                  : hermesHealth?.error || "Offline (optional)"}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {hermesHealth?.available ? (
                <Badge variant="emerald">Online</Badge>
              ) : (
                <>
                  <Badge variant="amber">
                    {hermesHealth?.configured === false ? "Unconfigured" : "Offline"}
                  </Badge>
                  {hermesHealth?.configured && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleStartHermes}
                      disabled={busyHermes}
                      className="h-6 px-2 text-[11px]"
                    >
                      <Play className="h-2.5 w-2.5" />
                      <span>Start</span>
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Local Ollama Note */}
          <div className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-3 py-2">
            <div className="flex items-center gap-2">
              <Cpu className="h-3.5 w-3.5 text-muted-foreground" />
              <div>
                <div className="text-xs font-medium">Local Ollama Runtime</div>
                <div className="font-mono text-[10px] text-muted-foreground">
                  qwen3.5:4b • gemma4:e2b (16K ctx)
                </div>
              </div>
            </div>
            <Badge variant="outline">127.0.0.1:11434</Badge>
          </div>
        </div>

        <Separator className="my-3.5" />

        {/* Shortcuts */}
        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div className="flex items-center justify-between rounded border border-border px-2 py-1">
            <span className="text-muted-foreground">Command Palette</span>
            <kbd className="font-mono text-[10px]">Ctrl+K</kbd>
          </div>
          <div className="flex items-center justify-between rounded border border-border px-2 py-1">
            <span className="text-muted-foreground">Toggle Sidebar</span>
            <kbd className="font-mono text-[10px]">Ctrl+B</kbd>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
