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
        "relative inline-flex h-[26px] items-center rounded-md border border-border bg-background/60 p-0.5 text-xs",
        className
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={value === "personal"}
        onClick={() => onChange("personal")}
        className={cn(
          "relative z-10 inline-flex h-5 items-center gap-1.5 rounded-[4px] px-2.5 text-[11px] font-medium transition-colors duration-150 cursor-pointer",
          value === "personal"
            ? "text-sky-600 dark:text-sky-400"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        {value === "personal" && (
          <motion.span
            layoutId="leviathan-split-nav-pill"
            transition={TRANSITION}
            className="absolute inset-0 -z-10 rounded-[4px] border border-sky-500/30 bg-sky-500/12 shadow-xs"
          />
        )}
        <User className="h-3 w-3" />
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
          "relative z-10 inline-flex h-5 items-center gap-1.5 rounded-[4px] px-2.5 text-[11px] font-medium transition-colors duration-150 cursor-pointer",
          value === "developer"
            ? "text-emerald-600 dark:text-emerald-400"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        {value === "developer" && (
          <motion.span
            layoutId="leviathan-split-nav-pill"
            transition={TRANSITION}
            className="absolute inset-0 -z-10 rounded-[4px] border border-emerald-500/30 bg-emerald-500/12 shadow-xs"
          />
        )}
        <Terminal className="h-3 w-3" />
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
