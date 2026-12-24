import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import "@xterm/xterm/css/xterm.css";
import {
  resizeTerminalSession,
  spawnTerminalSession,
  writeTerminalInput,
} from "@/lib/chatApi";

interface IdeTerminalViewProps {
  sessionId: string;
  cwd: string;
  visible: boolean;
  heightTrigger: number;
}

export function IdeTerminalView({
  sessionId,
  cwd,
  visible,
  heightTrigger,
}: IdeTerminalViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const spawnedRef = useRef(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
    cursorBlink: true,
    fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, monospace",
    fontSize: 12,
    lineHeight: 1.45,
    letterSpacing: 0,
      theme: {
        background: "#0C0C0E",
        foreground: "#E4E4E7",
        cursor: "#10B981",
        selectionBackground: "rgba(56, 189, 248, 0.25)",
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);

    termRef.current = term;
    fitRef.current = fitAddon;

    let unlisten: UnlistenFn | null = null;
    let disposed = false;

    const initPty = async () => {
      try {
        fitAddon.fit();
      } catch {
        // ignore initial zero-size
      }
      const cols = Math.max(40, term.cols || 80);
      const rows = Math.max(8, term.rows || 18);

      try {
        unlisten = await listen<string>(
          `terminal-output-${sessionId}`,
          (event) => {
            if (!disposed) {
              term.write(event.payload);
            }
          }
        );
      } catch {
        // Browser fallback
      }

      if (!spawnedRef.current) {
        spawnedRef.current = true;
        try {
          await spawnTerminalSession(sessionId, cwd, cols, rows);
        } catch (err) {
          term.writeln(`\r\n\x1b[33m[PTY unavailable: ${err}]\x1b[0m`);
        }
      }
    };

    initPty();

    const dataSub = term.onData((data) => {
      writeTerminalInput(sessionId, data).catch(() => {});
    });

    const ro = new ResizeObserver(() => {
      if (!visible || !fitRef.current || !termRef.current) return;
      try {
        fitRef.current.fit();
        resizeTerminalSession(
          sessionId,
          Math.max(20, termRef.current.cols),
          Math.max(4, termRef.current.rows)
        ).catch(() => {});
      } catch {
        // ignore resize errors while hidden
      }
    });
    ro.observe(el);

    return () => {
      disposed = true;
      ro.disconnect();
      dataSub.dispose();
      if (unlisten) unlisten();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!visible || !fitRef.current || !termRef.current) return;
    const t = setTimeout(() => {
      try {
        fitRef.current?.fit();
        if (termRef.current) {
          resizeTerminalSession(
            sessionId,
            Math.max(20, termRef.current.cols),
            Math.max(4, termRef.current.rows)
          ).catch(() => {});
          termRef.current.focus();
        }
      } catch {
        // ignore
      }
    }, 20);
    return () => clearTimeout(t);
  }, [visible, heightTrigger, sessionId]);

  return (
    <div
      ref={containerRef}
      style={{ display: visible ? "block" : "none" }}
      className="h-full w-full overflow-hidden bg-[#0C0C0E] px-2 py-1"
    />
  );
}
