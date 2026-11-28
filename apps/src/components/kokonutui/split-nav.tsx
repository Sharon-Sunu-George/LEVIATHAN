import { motion } from "motion/react";
import { Terminal, User } from "lucide-react";
import { cn } from "@/lib/utils";

export type AssistantMode = "personal" | "developer";

interface SplitNavProps {
  value: AssistantMode;
  onChange: (mode: AssistantMode) => void;
  personalBusy?: boolean;
  developerBusy?: boolean;
  className?: string;
}

const TRANSITION = { duration: 0.15, ease: [0.23, 1, 0.32, 1] as const };

export function SplitNav({
  value,
  onChange,
  personalBusy = false,
  developerBusy = false,
  className,
}: SplitNavProps) {
  return (
    <div
      role="tablist"
      aria-label="Workbench Mode"
      className={cn(
        "relative inline-flex items-center rounded-full border border-white/[0.09] bg-white/[0.04] p-0.5 text-xs",
        className
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={value === "personal"}
        onClick={() => onChange("personal")}
        className={cn(
          "relative z-10 inline-flex h-7 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium transition-colors duration-150 cursor-pointer",
          value === "personal"
            ? "text-white"
            : "text-zinc-400 hover:text-zinc-100"
        )}
      >
        {value === "personal" && (
          <motion.span
            layoutId="leviathan-split-nav-pill"
            transition={TRANSITION}
            className="absolute inset-0 -z-10 rounded-full border border-white/20 bg-white/[0.11] shadow-[0_0_16px_rgba(56,189,248,0.22)]"
          />
        )}
        <User className="h-3.5 w-3.5" />
        <span>Personal</span>
        {personalBusy && (
          <span
            className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse"
            title="Streaming response"
          />
        )}
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={value === "developer"}
        onClick={() => onChange("developer")}
        className={cn(
          "relative z-10 inline-flex h-7 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium transition-colors duration-150 cursor-pointer",
          value === "developer"
            ? "text-white"
            : "text-zinc-400 hover:text-zinc-100"
        )}
      >
        {value === "developer" && (
          <motion.span
            layoutId="leviathan-split-nav-pill"
            transition={TRANSITION}
            className="absolute inset-0 -z-10 rounded-full border border-white/20 bg-white/[0.11] shadow-[0_0_16px_rgba(16,185,129,0.20)]"
          />
        )}
        <Terminal className="h-3.5 w-3.5" />
        <span>Developer</span>
        {developerBusy && (
          <span
            className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse"
            title="Agent active"
          />
        )}
      </button>
    </div>
  );
}
