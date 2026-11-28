import { useCallback, useEffect, useState } from "react";
import Editor, {
  DiffEditor,
  type DiffOnMount,
  type OnMount,
} from "@monaco-editor/react";
import {
  ChevronRight,
  FileCode2,
  Plus,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { killTerminalSession } from "@/lib/chatApi";
import { detectMonacoLanguage, getExtensionBadgeColor } from "./languageUtils";
import { IdeTerminalView } from "./IdeTerminalView";

export interface OpenEditorTab {
  path: string;
  name: string;
  content: string;
  savedContent: string;
  language: string;
  languageLabel: string;
  isDiff?: boolean;
  originalContent?: string;
}

interface TerminalInstance {
  id: string;
  label: string;
}

type BottomTab = "terminal" | "output" | "problems";

const TERMINAL_HEIGHT_KEY = "leviathan_terminal_height";

interface IdeEditorPaneProps {
  projectDir: string | null;
  tabs: OpenEditorTab[];
  activeTabPath: string | null;
  bottomOpen: boolean;
  outputLogs: string[];
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onChangeTabContent: (path: string, content: string) => void;
  onSaveTab: (path: string) => void;
  onCursorChange: (pos: { line: number; col: number }) => void;
  onToggleBottom: () => void;
}

export function IdeEditorPane({
  projectDir,
  tabs,
  activeTabPath,
  bottomOpen,
  outputLogs,
  onSelectTab,
  onCloseTab,
  onChangeTabContent,
  onSaveTab,
  onCursorChange,
  onToggleBottom,
}: IdeEditorPaneProps) {
  const [bottomTab, setBottomTab] = useState<BottomTab>("terminal");
  const [drawerHeight, setDrawerHeight] = useState<number>(() => {
    const raw = Number(localStorage.getItem(TERMINAL_HEIGHT_KEY));
    return Number.isFinite(raw) && raw >= 110 ? raw : 210;
  });
  const [terminals, setTerminals] = useState<TerminalInstance[]>([
    { id: "term-1", label: "pwsh 1" },
  ]);
  const [activeTerminalId, setActiveTerminalId] = useState<string>("term-1");
  const termCounterRef = useState(() => ({ count: 1 }))[0];

  const activeTab = tabs.find((t) => t.path === activeTabPath) ?? null;

  const relativeSegments = (() => {
    if (!activeTab) return [];
    let rel = activeTab.path;
    if (rel.startsWith("diff:")) {
      rel = rel.slice(5);
    }
    if (projectDir && rel.toLowerCase().startsWith(projectDir.toLowerCase())) {
      rel = rel.slice(projectDir.length).replace(/^[/\\]+/, "");
    }
    return rel.split(/[/\\]/).filter(Boolean);
  })();

  const handleMount: OnMount = useCallback(
    (editor, monaco) => {
      monaco.editor.defineTheme("leviathan-dark", {
        base: "vs-dark",
        inherit: true,
        rules: [],
        colors: {
          "editor.background": "#111114",
          "editor.lineHighlightBackground": "#18181D",
          "editorLineNumber.foreground": "#52525B",
          "editorLineNumber.activeForeground": "#A1A1AA",
          "editorGutter.background": "#111114",
        },
      });
      monaco.editor.setTheme("leviathan-dark");

      editor.onDidChangeCursorPosition((e) => {
        onCursorChange({
          line: e.position.lineNumber,
          col: e.position.column,
        });
      });

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        if (activeTabPath) {
          onSaveTab(activeTabPath);
        }
      });
    },
    [activeTabPath, onCursorChange, onSaveTab]
  );

  const handleDiffMount: DiffOnMount = useCallback((_editor, monaco) => {
    monaco.editor.setTheme("leviathan-dark");
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        if (activeTabPath) {
          e.preventDefault();
          onSaveTab(activeTabPath);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeTabPath, onSaveTab]);

  const startResizeDrawer = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = drawerHeight;
    const maxH = Math.floor(window.innerHeight * 0.65);

    const onMove = (ev: MouseEvent) => {
      const next = Math.min(maxH, Math.max(110, startH + (startY - ev.clientY)));
      setDrawerHeight(next);
      localStorage.setItem(TERMINAL_HEIGHT_KEY, String(next));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleNewTerminal = () => {
    termCounterRef.count += 1;
    const nextId = `term-${Date.now()}-${termCounterRef.count}`;
    const nextLabel = `pwsh ${termCounterRef.count}`;
    setTerminals((prev) => [...prev, { id: nextId, label: nextLabel }]);
    setActiveTerminalId(nextId);
    setBottomTab("terminal");
  };

  const handleKillTerminal = (id: string) => {
    killTerminalSession(id).catch(() => {});
    setTerminals((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (next.length === 0) {
        termCounterRef.count += 1;
        const freshId = `term-${Date.now()}-${termCounterRef.count}`;
        const fresh = { id: freshId, label: `pwsh ${termCounterRef.count}` };
        setActiveTerminalId(freshId);
        return [fresh];
      }
      if (activeTerminalId === id) {
        setActiveTerminalId(next[next.length - 1].id);
      }
      return next;
    });
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-[#111114]">
      {/* Editor Tab Bar (34px) */}
      <div className="flex h-[34px] shrink-0 items-center overflow-x-auto border-b border-white/[0.07] bg-[#16161A]">
        {tabs.length === 0 ? (
          <div className="px-3 text-[11.5px] text-zinc-500">No open files</div>
        ) : (
          tabs.map((tab) => {
            const isSelected = tab.path === activeTabPath;
            const isDirty = tab.content !== tab.savedContent;
            const ext = tab.name.includes(".")
              ? tab.name.split(".").pop() ?? null
              : null;
            return (
              <div
                key={tab.path}
                onClick={() => onSelectTab(tab.path)}
                className={cn(
                  "group flex h-full shrink-0 items-center gap-2 border-r border-white/[0.07] px-3 text-[12px] transition-colors cursor-pointer select-none",
                  isSelected
                    ? "border-t-2 border-t-sky-400 bg-[#111114] text-zinc-100"
                    : "text-zinc-400 hover:bg-white/[0.03] hover:text-zinc-200"
                )}
              >
                <FileCode2
                  className={cn("h-3.5 w-3.5 shrink-0", getExtensionBadgeColor(ext))}
                />
                <span className="max-w-[140px] truncate">{tab.name}</span>
                {isDirty ? (
                  <span
                    className="h-2 w-2 rounded-full bg-amber-400"
                    title="Unsaved changes"
                  />
                ) : null}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.path);
                  }}
                  className="rounded p-0.5 text-zinc-500 opacity-70 hover:bg-white/[0.08] hover:text-white group-hover:opacity-100 cursor-pointer"
                  title="Close tab"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Relative Path Breadcrumb Bar (24px) */}
      {activeTab && (
        <div className="flex h-6 shrink-0 items-center gap-1 border-b border-white/[0.05] bg-[#111114] px-3 font-mono text-[11px] text-zinc-500">
          {relativeSegments.map((seg, idx) => (
            <span key={`${seg}-${idx}`} className="flex items-center gap-1">
              {idx > 0 && <ChevronRight className="h-3 w-3 text-zinc-600" />}
              <span
                className={
                  idx === relativeSegments.length - 1
                    ? "text-zinc-300"
                    : "text-zinc-500"
                }
              >
                {seg}
              </span>
            </span>
          ))}
        </div>
      )}

      {/* Monaco Code Editor Surface */}
      <div className="relative min-h-0 flex-1">
        {activeTab ? (
          activeTab.isDiff ? (
            <DiffEditor
              key={activeTab.path}
              height="100%"
              theme="leviathan-dark"
              language={activeTab.language}
              original={activeTab.originalContent ?? ""}
              modified={activeTab.content}
              onMount={handleDiffMount}
              options={{
                automaticLayout: true,
                wordWrap: "off",
              }}
            />
          ) : (
            <Editor
              key={activeTab.path}
              height="100%"
              theme="leviathan-dark"
              language={
                activeTab.language ||
                detectMonacoLanguage(activeTab.path).id
              }
              value={activeTab.content}
              onChange={(val) =>
                onChangeTabContent(activeTab.path, val ?? "")
              }
              onMount={handleMount}
              options={{
                fontFamily: "'JetBrains Mono', Consolas, monospace",
                fontSize: 13,
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                automaticLayout: true,
                tabSize: 2,
                wordWrap: "off",
                renderLineHighlight: "line",
                padding: { top: 10 },
              }}
            />
          )
        ) : (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <div className="mb-3 text-sm font-medium text-zinc-300">
              LEVIATHAN Monaco Workbench
            </div>
            <div className="grid grid-cols-2 gap-x-8 gap-y-2 text-[12px] text-zinc-500">
              <div className="flex items-center justify-between gap-4">
                <span>Quick Open</span>
                <kbd className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300">
                  Ctrl+P
                </kbd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span>Toggle Sidebar</span>
                <kbd className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300">
                  Ctrl+B
                </kbd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span>Toggle Terminal</span>
                <kbd className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300">
                  Ctrl+`
                </kbd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span>Command Palette</span>
                <kbd className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300">
                  Ctrl+K
                </kbd>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Resizable Multi-Tab Terminal & Output Drawer */}
      {bottomOpen && (
        <div
          style={{ height: drawerHeight }}
          className="relative flex shrink-0 flex-col bg-[#0C0C0E]"
        >
          {/* 4px Horizontal Drag-Resize Handle */}
          <div
            onMouseDown={startResizeDrawer}
            className="h-[4px] w-full shrink-0 cursor-ns-resize border-t border-white/[0.08] bg-transparent transition-colors hover:bg-emerald-500/50"
            title="Drag to resize panel"
          />

          {/* Panel Header */}
          <div className="flex h-8 shrink-0 items-center justify-between border-b border-white/[0.06] px-3">
            <div className="flex items-center gap-4 text-[10.5px] font-semibold uppercase tracking-wider">
              {(["terminal", "output", "problems"] as BottomTab[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setBottomTab(t)}
                  className={cn(
                    "h-8 border-b-2 transition-colors cursor-pointer",
                    bottomTab === t
                      ? "border-emerald-400 text-zinc-100"
                      : "border-transparent text-zinc-500 hover:text-zinc-300"
                  )}
                >
                  {t}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              {bottomTab === "terminal" && (
                <>
                  <div className="flex items-center gap-1 mr-1">
                    {terminals.map((term) => (
                      <button
                        key={term.id}
                        type="button"
                        onClick={() => setActiveTerminalId(term.id)}
                        className={cn(
                          "inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[10.5px] transition-colors cursor-pointer",
                          term.id === activeTerminalId
                            ? "bg-white/[0.1] text-zinc-100"
                            : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
                        )}
                      >
                        <TerminalIcon className="h-2.5 w-2.5 text-emerald-400" />
                        <span>{term.label}</span>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={handleNewTerminal}
                    title="New Terminal"
                    className="rounded p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleKillTerminal(activeTerminalId)}
                    title="Kill Active Terminal"
                    className="rounded p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={onToggleBottom}
                className="rounded p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                title="Hide Panel (Ctrl+`)"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Panel Body */}
          <div className="min-h-0 flex-1 overflow-hidden">
            {bottomTab === "terminal" &&
              terminals.map((term) => (
                <IdeTerminalView
                  key={term.id}
                  sessionId={term.id}
                  cwd={projectDir || ""}
                  visible={bottomTab === "terminal" && term.id === activeTerminalId}
                  heightTrigger={drawerHeight}
                />
              ))}

            {bottomTab === "output" && (
              <div className="h-full overflow-y-auto p-3 font-mono text-[11.5px] leading-relaxed text-zinc-400">
                {outputLogs.length === 0 ? (
                  <div className="text-zinc-600">
                    Runtime & OpenCode logs will appear here.
                  </div>
                ) : (
                  outputLogs.map((line, i) => (
                    <div key={i} className="break-all text-zinc-300">
                      {line}
                    </div>
                  ))
                )}
              </div>
            )}

            {bottomTab === "problems" && (
              <div className="h-full overflow-y-auto p-3 font-mono text-[11.5px] text-zinc-600">
                No workspace problems detected.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
