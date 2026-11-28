import { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  createFsEntry,
  deleteFsEntry,
  readDirTree,
  renameFsEntry,
  type FileNode,
  type OpenCodeSession,
} from "@/lib/chatApi";
import { getExtensionBadgeColor } from "./languageUtils";

export type ActivityView = "explorer" | "sessions" | "search" | "git";

interface IdeExplorerSidebarProps {
  width: number;
  activeView: ActivityView;
  projectDir: string | null;
  recentWorkspaces: string[];
  activeFilePath: string | null;
  sessions: OpenCodeSession[];
  activeSessionId: string | null;
  loadingSessions: boolean;
  onSelectProject: (dir?: string) => void;
  onOpenFile: (filePath: string) => void;
  onSelectSession: (sessionId: string) => void;
  onNewSession: () => void;
  onLogOutput?: (line: string) => void;
}

export function IdeExplorerSidebar({
  width,
  activeView,
  projectDir,
  recentWorkspaces,
  activeFilePath,
  sessions,
  activeSessionId,
  loadingSessions,
  onSelectProject,
  onOpenFile,
  onSelectSession,
  onNewSession,
  onLogOutput,
}: IdeExplorerSidebarProps) {
  const [treeMap, setTreeMap] = useState<Record<string, FileNode[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loadingDir, setLoadingDir] = useState<string | null>(null);

  const [creatingType, setCreatingType] = useState<"file" | "dir" | null>(null);
  const [createName, setCreateName] = useState("");
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const folderBasename = projectDir
    ? projectDir.split(/[/\\]/).filter(Boolean).pop() || projectDir
    : null;

  const loadDirectory = useCallback(
    async (dirPath: string) => {
      if (!projectDir) return;
      setLoadingDir(dirPath);
      try {
        const nodes = await readDirTree(projectDir, dirPath);
        setTreeMap((prev) => ({ ...prev, [dirPath]: nodes }));
      } catch (err) {
        onLogOutput?.(`[Explorer] Failed to read ${dirPath}: ${err}`);
      } finally {
        setLoadingDir(null);
      }
    },
    [projectDir, onLogOutput]
  );

  useEffect(() => {
    setTreeMap({});
    setExpandedDirs({});
    if (projectDir) {
      setExpandedDirs({ [projectDir]: true });
      loadDirectory(projectDir);
    }
  }, [projectDir, loadDirectory]);

  const toggleDir = (dirPath: string) => {
    const next = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: next }));
    if (next && !treeMap[dirPath]) {
      loadDirectory(dirPath);
    }
  };

  const handleRefresh = () => {
    if (!projectDir) return;
    setTreeMap({});
    loadDirectory(projectDir);
    Object.keys(expandedDirs).forEach((d) => {
      if (expandedDirs[d] && d !== projectDir) {
        loadDirectory(d);
      }
    });
  };

  const handleCreateSubmit = async () => {
    const trimmed = createName.trim();
    if (!trimmed || !projectDir || !creatingType) {
      setCreatingType(null);
      setCreateName("");
      return;
    }
    const sep = projectDir.includes("\\") ? "\\" : "/";
    const targetPath = `${projectDir}${sep}${trimmed}`;
    try {
      await createFsEntry(projectDir, targetPath, creatingType === "dir");
      await loadDirectory(projectDir);
      if (creatingType === "file") {
        onOpenFile(targetPath);
      }
    } catch (err) {
      onLogOutput?.(`[Explorer] Create failed: ${err}`);
    } finally {
      setCreatingType(null);
      setCreateName("");
    }
  };

  const handleRenameSubmit = async (node: FileNode) => {
    const trimmed = renameValue.trim();
    if (!trimmed || !projectDir || trimmed === node.name) {
      setRenamingPath(null);
      return;
    }
    const sep = node.path.includes("\\") ? "\\" : "/";
    const parent = node.path.slice(0, node.path.lastIndexOf(sep));
    const nextPath = `${parent}${sep}${trimmed}`;
    try {
      await renameFsEntry(projectDir, node.path, nextPath);
      await loadDirectory(parent || projectDir);
    } catch (err) {
      onLogOutput?.(`[Explorer] Rename failed: ${err}`);
    } finally {
      setRenamingPath(null);
    }
  };

  const handleDelete = async (node: FileNode, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!projectDir) return;
    const sep = node.path.includes("\\") ? "\\" : "/";
    const parent = node.path.slice(0, node.path.lastIndexOf(sep));
    try {
      await deleteFsEntry(projectDir, node.path);
      await loadDirectory(parent || projectDir);
    } catch (err) {
      onLogOutput?.(`[Explorer] Delete failed: ${err}`);
    }
  };

  const renderNodes = (dirPath: string, depth: number) => {
    const nodes = treeMap[dirPath];
    if (!nodes) {
      return loadingDir === dirPath ? (
        <div
          className="py-1 text-[11px] text-zinc-500"
          style={{ paddingLeft: `${depth * 12 + 16}px` }}
        >
          Loading...
        </div>
      ) : null;
    }

    return nodes.map((node) => {
      const isExpanded = Boolean(expandedDirs[node.path]);
      const isActive = activeFilePath === node.path;
      const isRenaming = renamingPath === node.path;

      return (
        <div key={node.path}>
          <div
            onClick={() =>
              node.is_dir ? toggleDir(node.path) : onOpenFile(node.path)
            }
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
            className={cn(
              "group flex h-6 items-center justify-between pr-2 text-[12px] transition-colors cursor-pointer select-none",
              isActive
                ? "bg-white/[0.09] text-white"
                : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"
            )}
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              {node.is_dir ? (
                <>
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  )}
                  {isExpanded ? (
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-3.5 shrink-0" />
                  <FileCode2
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      getExtensionBadgeColor(node.extension)
                    )}
                  />
                </>
              )}

              {isRenaming ? (
                <input
                  autoFocus
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={() => handleRenameSubmit(node)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleRenameSubmit(node);
                    if (e.key === "Escape") setRenamingPath(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="h-5 w-full rounded border border-sky-500/50 bg-[#0C0C0E] px-1 text-[12px] text-white outline-none"
                />
              ) : (
                <span className="truncate">{node.name}</span>
              )}
            </div>

            {!isRenaming && (
              <div className="hidden items-center gap-0.5 group-hover:flex">
                <button
                  type="button"
                  title="Rename"
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenamingPath(node.path);
                    setRenameValue(node.name);
                  }}
                  className="rounded p-0.5 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  title="Delete"
                  onClick={(e) => handleDelete(node, e)}
                  className="rounded p-0.5 text-zinc-500 hover:bg-white/[0.08] hover:text-red-400 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>

          {node.is_dir && isExpanded && renderNodes(node.path, depth + 1)}
        </div>
      );
    });
  };

  return (
    <aside
      style={{ width }}
      className="flex shrink-0 flex-col border-r border-white/[0.07] bg-[#16161A] text-zinc-200"
    >
      {activeView === "explorer" && (
        <>
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.07] px-3">
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
              {folderBasename ? folderBasename : "Explorer"}
            </span>
            {projectDir && (
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  title="New File"
                  onClick={() => {
                    setCreatingType("file");
                    setCreateName("");
                  }}
                  className="rounded p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title="New Folder"
                  onClick={() => {
                    setCreatingType("dir");
                    setCreateName("");
                  }}
                  className="rounded p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title="Refresh Tree"
                  onClick={handleRefresh}
                  className="rounded p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title="Switch Folder"
                  onClick={() => onSelectProject()}
                  className="rounded p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto py-1.5">
            {!projectDir ? (
              <div className="flex flex-col items-center px-4 py-8 text-center">
                <Folder className="mb-3 h-8 w-8 text-zinc-600" />
                <p className="mb-4 text-[12px] text-zinc-400">
                  No workspace folder mounted yet.
                </p>
                <button
                  type="button"
                  onClick={() => onSelectProject()}
                  className="inline-flex h-8 w-full items-center justify-center gap-2 rounded-md border border-white/[0.12] bg-white/[0.06] px-3 text-[12.5px] font-medium text-zinc-100 transition-colors hover:bg-white/[0.1] cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>Open Project Folder</span>
                </button>

                {recentWorkspaces.length > 0 && (
                  <div className="mt-6 w-full text-left">
                    <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">
                      Recent Workspaces
                    </div>
                    <div className="space-y-1">
                      {recentWorkspaces.map((ws) => (
                        <button
                          key={ws}
                          type="button"
                          onClick={() => onSelectProject(ws)}
                          title={ws}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100 cursor-pointer"
                        >
                          <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                          <span className="truncate">
                            {ws.split(/[/\\]/).filter(Boolean).pop() || ws}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <>
                {creatingType && (
                  <div className="mb-1 px-2">
                    <input
                      autoFocus
                      value={createName}
                      placeholder={
                        creatingType === "dir" ? "folder-name" : "filename.ts"
                      }
                      onChange={(e) => setCreateName(e.target.value)}
                      onBlur={handleCreateSubmit}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleCreateSubmit();
                        if (e.key === "Escape") {
                          setCreatingType(null);
                          setCreateName("");
                        }
                      }}
                      className="h-6 w-full rounded border border-sky-500/50 bg-[#0C0C0E] px-2 text-[12px] text-white outline-none"
                    />
                  </div>
                )}
                {renderNodes(projectDir, 0)}
              </>
            )}
          </div>
        </>
      )}

      {activeView === "sessions" && (
        <>
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.07] px-3">
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
              Coding Sessions
            </span>
            <button
              type="button"
              onClick={onNewSession}
              title="New Coding Session"
              className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-zinc-300 hover:bg-white/[0.06] hover:text-white cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New</span>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
            {loadingSessions ? (
              <div className="px-2 py-4 text-[12px] text-zinc-500">
                Loading sessions...
              </div>
            ) : sessions.length === 0 ? (
              <div className="px-2 py-6 text-center text-[12px] text-zinc-500">
                No sessions yet.
              </div>
            ) : (
              sessions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectSession(s.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] transition-colors cursor-pointer",
                    s.id === activeSessionId
                      ? "bg-white/[0.09] font-medium text-white"
                      : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"
                  )}
                >
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-60" />
                  <span className="truncate">{s.title || "Untitled Session"}</span>
                </button>
              ))
            )}
          </div>
        </>
      )}

      {activeView === "search" && (
        <div className="flex flex-1 flex-col p-3">
          <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
            <Search className="h-3.5 w-3.5" />
            <span>Search</span>
          </div>
          <p className="text-[12px] text-zinc-500">
            Workspace-wide ripgrep search will arrive in Phase 2.
          </p>
        </div>
      )}

      {activeView === "git" && (
        <div className="flex flex-1 flex-col p-3">
          <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-400">
            <GitBranch className="h-3.5 w-3.5" />
            <span>Source Control</span>
          </div>
          <p className="text-[12px] text-zinc-500">
            Git status, staging, and diff view will arrive in Phase 2.
          </p>
        </div>
      )}
    </aside>
  );
}
