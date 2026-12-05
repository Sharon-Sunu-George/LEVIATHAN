import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Titlebar } from "@/components/layout/Titlebar";
import { StatusBar, type IdeTelemetry } from "@/components/layout/StatusBar";
import {
  RightInspector,
  type DeveloperInspectorState,
  type PersonalInspectorState,
} from "@/components/layout/RightInspector";
import { SettingsDrawer } from "@/components/layout/SettingsDrawer";
import { ChatContainer, PERSONAL_MODELS } from "@/components/chat/ChatContainer";
import {
  DeveloperWorkspace,
  DEVELOPER_MODELS,
} from "@/components/developer/DeveloperWorkspace";
import { type AssistantMode } from "@/components/kokonutui/split-nav";
import { CommandPalette } from "@/components/kokonutui/command-palette";
import { type IslandTask } from "@/components/kokonutui/status-island";
import {
  checkBrainHealth,
  checkHermesHealth,
  checkOpenCodeHealth,
  ensureOpenCodeStarted,
  type HealthStatus,
  type HermesHealthStatus,
  type OpenCodeHealthStatus,
} from "@/lib/chatApi";

const THEME_STORAGE_KEY = "leviathan_theme";

export function App() {
  const [activeTab, setActiveTab] = useState<AssistantMode>("personal");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [isDark, setIsDark] = useState<boolean>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved ? saved === "dark" : true;
  });

  const [brainHealth, setBrainHealth] = useState<HealthStatus | null>(null);
  const [openCodeHealth, setOpenCodeHealth] =
    useState<OpenCodeHealthStatus | null>(null);
  const [hermesHealth, setHermesHealth] = useState<HermesHealthStatus | null>(
    null
  );
  const [personalBusy, setPersonalBusy] = useState(false);
  const [developerBusy, setDeveloperBusy] = useState(false);
  const [ideTelemetry, setIdeTelemetry] = useState<IdeTelemetry | undefined>(
    undefined
  );

  const [personalModel, setPersonalModel] = useState(PERSONAL_MODELS[0].id);
  const [developerModelKey, setDeveloperModelKey] = useState(
    DEVELOPER_MODELS[0].id
  );

  const [personalInspector, setPersonalInspector] =
    useState<PersonalInspectorState>({
      modelLabel: PERSONAL_MODELS[0].name,
      modelId: PERSONAL_MODELS[0].id,
      personaLabel: "LEVIATHAN",
      personaCaption: "Balanced reasoning · Local-first context",
      contextSegments: [
        { id: "system", label: "System & Persona", tokens: 320 },
      ],
      contextLimit: 16384,
      messageCount: 0,
    });

  const [developerInspector, setDeveloperInspector] =
    useState<DeveloperInspectorState>({
      projectDir: null,
      modelLabel: DEVELOPER_MODELS[0].name,
      modelId: DEVELOPER_MODELS[0].id,
      pendingPermission: null,
      sessionCount: 0,
    });

  const personalActionsRef = useRef<{
    newChat: () => void;
    clearView: () => void;
  } | null>(null);
  const developerActionsRef = useRef<{
    newSession: () => void;
    selectWorkspace: () => void;
    clearView: () => void;
  } | null>(null);

  // Apply .dark class to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    localStorage.setItem(THEME_STORAGE_KEY, isDark ? "dark" : "light");
  }, [isDark]);

  // Global keyboard shortcuts (Ctrl+K, Ctrl+B, Ctrl+N)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((o) => !o);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen((o) => !o);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        if (activeTab === "personal") {
          personalActionsRef.current?.newChat();
        } else {
          developerActionsRef.current?.newSession();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTab]);

  const refreshAllHealth = useCallback(async () => {
    const [b, oc, hm] = await Promise.allSettled([
      checkBrainHealth(),
      checkOpenCodeHealth(),
      checkHermesHealth(),
    ]);
    if (b.status === "fulfilled") setBrainHealth(b.value);
    if (oc.status === "fulfilled") setOpenCodeHealth(oc.value);
    if (hm.status === "fulfilled") setHermesHealth(hm.value);
  }, []);

  // Auto-boot OpenCode in the background on app mount + 5s health poll
  useEffect(() => {
    let mounted = true;
    async function bootOpenCode() {
      try {
        const status = await checkOpenCodeHealth();
        if (mounted) setOpenCodeHealth(status);
        if (!status.healthy) {
          const started = await ensureOpenCodeStarted();
          if (mounted) setOpenCodeHealth(started);
        }
      } catch {
        // Handled by 5s health poll
      }
    }
    bootOpenCode();
    const timer = setInterval(async () => {
      try {
        const status = await checkOpenCodeHealth();
        if (mounted) setOpenCodeHealth(status);
      } catch {
        // ignore transient poll error
      }
    }, 5000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);

  // Non-blocking Hermes Gateway health probe (optional; never affects Home/OpenCode)
  useEffect(() => {
    let mounted = true;
    async function probeHermes() {
      try {
        const status = await checkHermesHealth();
        if (mounted) setHermesHealth(status);
      } catch {
        // Hermes is optional
      }
    }
    probeHermes();
    const timer = setInterval(probeHermes, 10000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);

  const islandTasks: IslandTask[] = useMemo(() => {
    const tasks: IslandTask[] = [];
    if (personalBusy) {
      tasks.push({
        id: "brain-stream",
        label: "Personal Brain streaming",
        detail: ":8000",
        status: "running",
      });
    }
    if (developerBusy) {
      tasks.push({
        id: "opencode-stream",
        label: "OpenCode agent active",
        detail: ":4096",
        status: "running",
      });
    }
    return tasks;
  }, [personalBusy, developerBusy]);

  const paletteModels = useMemo(() => {
    return activeTab === "personal"
      ? PERSONAL_MODELS.map((m) => ({ id: m.id, name: m.name }))
      : DEVELOPER_MODELS.map((m) => ({ id: m.id, name: m.name }));
  }, [activeTab]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      {/* Zone 1: Top Workbench Bar (38px) */}
      <Titlebar
        activeMode={activeTab}
        onModeChange={setActiveTab}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((o) => !o)}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen((o) => !o)}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        personalBusy={personalBusy}
        developerBusy={developerBusy}
        islandTasks={islandTasks}
        onDismissIslandTask={() => { }}
      />

      {/* Zones 2, 3, 4: Left Explorer + Center Stream + Right Context Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="relative flex min-w-0 flex-1 overflow-hidden">
          <div
            className="h-full w-full"
            style={{ display: activeTab === "personal" ? "flex" : "none" }}
          >
            <ChatContainer
              mode="personal"
              sidebarOpen={sidebarOpen}
              selectedModel={personalModel}
              onSelectModel={setPersonalModel}
              onStreamingChange={setPersonalBusy}
              onHealthChange={setBrainHealth}
              onInspectorStateChange={setPersonalInspector}
              registerActions={(actions) => {
                personalActionsRef.current = actions;
              }}
            />
          </div>

          <div
            className="h-full w-full"
            style={{ display: activeTab === "developer" ? "flex" : "none" }}
          >
            <DeveloperWorkspace
              isActive={activeTab === "developer"}
              sidebarOpen={sidebarOpen}
              selectedModelKey={developerModelKey}
              onSelectModelKey={setDeveloperModelKey}
              onStreamingChange={setDeveloperBusy}
              onHealthChange={setOpenCodeHealth}
              onInspectorStateChange={setDeveloperInspector}
              onTelemetryChange={setIdeTelemetry}
              registerActions={(actions) => {
                developerActionsRef.current = actions;
              }}
            />
          </div>
        </main>

        {activeTab === "developer" && inspectorOpen && (
          <RightInspector
            activeMode={activeTab}
            brainHealth={brainHealth}
            openCodeHealth={openCodeHealth}
            personalState={personalInspector}
            developerState={developerInspector}
            onSelectWorkspace={() => {
              setActiveTab("developer");
              setTimeout(() => {
                developerActionsRef.current?.selectWorkspace();
              }, 50);
            }}
          />
        )}
      </div>

      {/* Zone 5: Unified Bottom Workbench Status Bar (24px) */}
      <StatusBar
        activeMode={activeTab}
        brainHealth={brainHealth}
        openCodeHealth={openCodeHealth}
        hermesHealth={hermesHealth}
        onOpenSettings={() => setSettingsOpen(true)}
        ideTelemetry={ideTelemetry}
      />

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        activeMode={activeTab}
        onSwitchMode={setActiveTab}
        onNewSession={() => {
          if (activeTab === "personal") {
            personalActionsRef.current?.newChat();
          } else {
            developerActionsRef.current?.newSession();
          }
        }}
        onSelectWorkspace={() => {
          setActiveTab("developer");
          setTimeout(() => {
            developerActionsRef.current?.selectWorkspace();
          }, 50);
        }}
        onToggleSidebar={() => setSidebarOpen((o) => !o)}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleTheme={() => setIsDark((d) => !d)}
        isDark={isDark}
        onClearCurrent={() => {
          if (activeTab === "personal") {
            personalActionsRef.current?.clearView();
          } else {
            developerActionsRef.current?.clearView();
          }
        }}
        models={paletteModels}
        onSelectModel={(id) => {
          if (activeTab === "personal") {
            setPersonalModel(id);
          } else {
            setDeveloperModelKey(id);
          }
        }}
      />

      <SettingsDrawer
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        isDark={isDark}
        onToggleTheme={() => setIsDark((d) => !d)}
        brainHealth={brainHealth}
        openCodeHealth={openCodeHealth}
        hermesHealth={hermesHealth}
        onRefreshHealth={refreshAllHealth}
      />
    </div>
  );
}

export default App;
