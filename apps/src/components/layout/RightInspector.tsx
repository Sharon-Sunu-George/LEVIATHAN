import {
  Cpu,
  Database,
  FolderGit2,
  ShieldAlert,
  Sparkles,
  Terminal,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import type { ContextSegment } from "@/components/kokonutui/ai-context-meter";
import type { AssistantMode } from "@/components/kokonutui/split-nav";
import type {
  HealthStatus,
  OpenCodeHealthStatus,
  PermissionRequest,
} from "@/lib/chatApi";

export interface PersonalInspectorState {
  modelLabel: string;
  modelId: string;
  personaLabel: string;
  personaCaption: string;
  contextSegments: ContextSegment[];
  contextLimit: number;
  messageCount: number;
}

export interface DeveloperInspectorState {
  projectDir: string | null;
  modelLabel: string;
  modelId: string;
  pendingPermission: PermissionRequest | null;
  sessionCount: number;
}

interface RightInspectorProps {
  activeMode: AssistantMode;
  brainHealth: HealthStatus | null;
  openCodeHealth: OpenCodeHealthStatus | null;
  personalState: PersonalInspectorState;
  developerState: DeveloperInspectorState;
  onSelectWorkspace?: () => void;
}

export function RightInspector({
  activeMode,
  brainHealth,
  openCodeHealth,
  personalState,
  developerState,
  onSelectWorkspace,
}: RightInspectorProps) {
  const totalTokens = personalState.contextSegments.reduce(
    (sum, s) => sum + s.tokens,
    0
  );
  const pct = Math.min(
    100,
    Math.round((totalTokens / personalState.contextLimit) * 100)
  );

  return (
    <aside className="flex w-[280px] shrink-0 flex-col border-l border-border bg-sidebar">
      <div className="flex h-9 items-center justify-between border-b border-border px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {activeMode === "personal"
            ? "Session Context"
            : "Workspace Inspector"}
        </span>
        <Badge
          variant={activeMode === "developer" ? "emerald" : "secondary"}
          className="h-4 px-1.5 font-mono text-[9px]"
        >
          {activeMode === "personal" ? "BRAIN" : "OPENCODE"}
        </Badge>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {activeMode === "personal" ? (
          <>
            {/* Active Model Card */}
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <Cpu className="h-3.5 w-3.5 text-sky-400" />
                <span>Active Model</span>
              </div>
              <div className="text-xs font-medium text-foreground">
                {personalState.modelLabel}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                {personalState.modelId}
              </div>
            </div>

            {/* Context Window Bar */}
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="mb-2 flex items-center justify-between text-[11px]">
                <span className="font-medium text-muted-foreground">
                  Context Window
                </span>
                <span className="font-mono text-foreground">
                  {totalTokens.toLocaleString()} /{" "}
                  {personalState.contextLimit.toLocaleString()}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-background">
                <div
                  className="h-full rounded-full bg-sky-400 transition-all duration-200"
                  style={{ width: `${Math.max(2, pct)}%` }}
                />
              </div>
              <div className="mt-2.5 space-y-1">
                {personalState.contextSegments.map((seg) => (
                  <div
                    key={seg.id}
                    className="flex items-center justify-between text-[11px]"
                  >
                    <span className="text-muted-foreground">{seg.label}</span>
                    <span className="font-mono text-foreground/85">
                      {seg.tokens.toLocaleString()} tok
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Persona Instructions */}
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                <span>Persona · {personalState.personaLabel}</span>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {personalState.personaCaption}
              </p>
            </div>

            {/* Persistence Status */}
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <Database className="h-3.5 w-3.5 text-sky-400" />
                <span>Local Persistence</span>
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-muted-foreground">SQLite WAL</span>
                <span
                  className={cn(
                    "font-mono",
                    brainHealth?.healthy ? "text-sky-400" : "text-amber-400"
                  )}
                >
                  {brainHealth?.healthy ? "Connected" : "Offline"}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px]">
                <span className="text-muted-foreground">Turns in thread</span>
                <span className="font-mono text-foreground/85">
                  {personalState.messageCount}
                </span>
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Workspace Directory */}
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <FolderGit2 className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Active Directory</span>
                </span>
                {onSelectWorkspace && (
                  <button
                    type="button"
                    onClick={onSelectWorkspace}
                    className="text-[10px] text-sky-400 hover:underline cursor-pointer"
                  >
                    Change
                  </button>
                )}
              </div>
              <div className="break-all font-mono text-[11px] text-foreground/90">
                {developerState.projectDir || "No folder mounted"}
              </div>
            </div>

            {/* OpenCode Server State */}
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                <span>OpenCode Runtime</span>
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-muted-foreground">127.0.0.1:4096</span>
                <Badge
                  variant={openCodeHealth?.healthy ? "emerald" : "amber"}
                  className="h-4 px-1.5 text-[10px]"
                >
                  {openCodeHealth?.healthy ? "Ready" : "Stopped"}
                </Badge>
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[11px]">
                <span className="text-muted-foreground">Model</span>
                <span className="font-mono text-foreground/85">
                  {developerState.modelLabel}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px]">
                <span className="text-muted-foreground">Sessions</span>
                <span className="font-mono text-foreground/85">
                  {developerState.sessionCount}
                </span>
              </div>
            </div>

            {/* Pending Permission Queue */}
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
                <span>Permission Queue</span>
              </div>
              {developerState.pendingPermission ? (
                <div className="rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-300">
                  <div className="font-medium">
                    {developerState.pendingPermission.title}
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] opacity-80">
                    {developerState.pendingPermission.type}
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  No pending tool approvals.
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
