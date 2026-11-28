import { useEffect, useState } from "react";
import { Command } from "cmdk";
import {
  FolderOpen,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Sun,
  Terminal,
  Trash2,
  User,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { AssistantMode } from "./split-nav";

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeMode: AssistantMode;
  onSwitchMode: (mode: AssistantMode) => void;
  onNewSession: () => void;
  onSelectWorkspace: () => void;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  onToggleTheme: () => void;
  isDark: boolean;
  onClearCurrent?: () => void;
  models: Array<{ id: string; name: string }>;
  onSelectModel: (modelId: string) => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  activeMode,
  onSwitchMode,
  onNewSession,
  onSelectWorkspace,
  onToggleSidebar,
  onOpenSettings,
  onToggleTheme,
  isDark,
  onClearCurrent,
  models,
  onSelectModel,
}: CommandPaletteProps) {
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!open) setSearch("");
  }, [open]);

  const run = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        className="max-w-[520px] overflow-hidden border-border/80 bg-popover p-0 shadow-2xl"
      >
        <DialogTitle className="sr-only">Command Palette</DialogTitle>
        <Command
          className="flex h-full w-full flex-col overflow-hidden bg-transparent text-popover-foreground"
          loop
        >
          <div className="flex items-center border-b border-border px-3">
            <Search className="mr-2 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <Command.Input
              value={search}
              onValueChange={setSearch}
              placeholder="Type a command or search..."
              className="flex h-10 w-full bg-transparent py-2 text-xs outline-none placeholder:text-muted-foreground"
              autoFocus
            />
            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              ESC
            </kbd>
          </div>

          <Command.List className="max-h-[320px] overflow-y-auto p-1.5">
            <Command.Empty className="py-6 text-center text-xs text-muted-foreground">
              No matching commands.
            </Command.Empty>

            <Command.Group
              heading="Environment"
              className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-muted-foreground"
            >
              <Command.Item
                onSelect={() => run(() => onSwitchMode("personal"))}
                className="flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
              >
                <span className="flex items-center gap-2">
                  <User className="h-3.5 w-3.5 text-muted-foreground" />
                  Switch to Personal Assistant
                </span>
                {activeMode === "personal" && (
                  <span className="font-mono text-[10px] text-muted-foreground">
                    ACTIVE
                  </span>
                )}
              </Command.Item>
              <Command.Item
                onSelect={() => run(() => onSwitchMode("developer"))}
                className="flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
              >
                <span className="flex items-center gap-2">
                  <Terminal className="h-3.5 w-3.5 text-emerald-500" />
                  Switch to Developer Assistant
                </span>
                {activeMode === "developer" && (
                  <span className="font-mono text-[10px] text-emerald-500">
                    ACTIVE
                  </span>
                )}
              </Command.Item>
            </Command.Group>

            <Command.Separator className="my-1 h-px bg-border" />

            <Command.Group
              heading="Workspace & Session"
              className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-muted-foreground"
            >
              <Command.Item
                onSelect={() => run(onNewSession)}
                className="flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
              >
                <span className="flex items-center gap-2">
                  <Plus className="h-3.5 w-3.5 text-muted-foreground" />
                  {activeMode === "personal"
                    ? "New Personal Chat"
                    : "New Coding Session"}
                </span>
                <kbd className="font-mono text-[10px] text-muted-foreground">
                  Ctrl+N
                </kbd>
              </Command.Item>

              <Command.Item
                onSelect={() => run(onSelectWorkspace)}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
              >
                <FolderOpen className="h-3.5 w-3.5 text-muted-foreground" />
                Select Project Workspace Folder...
              </Command.Item>

              {onClearCurrent && (
                <Command.Item
                  onSelect={() => run(onClearCurrent)}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
                >
                  <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                  Clear Active Conversation View
                </Command.Item>
              )}
            </Command.Group>

            <Command.Separator className="my-1 h-px bg-border" />

            <Command.Group
              heading="Models"
              className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-muted-foreground"
            >
              {models.map((m) => (
                <Command.Item
                  key={m.id}
                  onSelect={() => run(() => onSelectModel(m.id))}
                  className="flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
                >
                  <span>Use Model: {m.name}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {m.id}
                  </span>
                </Command.Item>
              ))}
            </Command.Group>

            <Command.Separator className="my-1 h-px bg-border" />

            <Command.Group
              heading="Interface"
              className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-muted-foreground"
            >
              <Command.Item
                onSelect={() => run(onToggleSidebar)}
                className="flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
              >
                <span className="flex items-center gap-2">
                  <PanelLeft className="h-3.5 w-3.5 text-muted-foreground" />
                  Toggle Sidebar
                </span>
                <kbd className="font-mono text-[10px] text-muted-foreground">
                  Ctrl+B
                </kbd>
              </Command.Item>
              <Command.Item
                onSelect={() => run(onToggleTheme)}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
              >
                {isDark ? (
                  <Sun className="h-3.5 w-3.5 text-muted-foreground" />
                ) : (
                  <Moon className="h-3.5 w-3.5 text-muted-foreground" />
                )}
                Switch to {isDark ? "Light" : "Dark"} Theme
              </Command.Item>
              <Command.Item
                onSelect={() => run(onOpenSettings)}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
              >
                <Settings className="h-3.5 w-3.5 text-muted-foreground" />
                Open Settings & Telemetry
              </Command.Item>
            </Command.Group>
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
