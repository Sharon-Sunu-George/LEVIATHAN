import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion, useMotionValue, useSpring } from "motion/react";
import { cn } from "@/lib/utils";

export type LeviExpression =
  | "idle"
  | "listening"
  | "typing"
  | "talking"
  | "happy"
  | "laugh"
  | "surprised"
  | "angry"
  | "sad";

export type LeviState =
  | LeviExpression
  | "thinking"
  | "speaking"
  | "offline"
  | "executing";

export type LeviMode = "personal" | "developer";

interface LeviCompanionProps {
  variant?: "hero" | "avatar";
  /** Explicit square dimension in px; overrides the variant's default sizing */
  size?: number;
  /** "developer" enables the big round glasses + extra agent animations */
  mode?: LeviMode;
  /** Shared layout id for framer-motion morph transitions */
  layoutId?: string;
  state?: LeviState;
  /** Temporary override pulses */
  happy?: boolean;
  laugh?: boolean;
  /** True when mic/voice capture is active (centers eyes & modulates height) */
  isMicActive?: boolean;
  /** True when user is focused/typing in the bottom composer */
  isComposerActive?: boolean;
  isComposerFocused?: boolean;
  /** Character count of current prompt input for typing gaze sweep */
  inputLength?: number;
  composerLength?: number;
  /** Optional normalized audio level (0..1) for mic/TTS modulation */
  audioVolume?: number;
  /** Alias for audioVolume (0..1) */
  volume?: number;
  /** Streamed text for 75ms/char phoneme-based mouth animation */
  speakingText?: string;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onOrbInteract?: () => void;
  className?: string;
}

type TalkingShape = "closed" | "small" | "mid" | "wide" | "oh";

const PREVIEW_CYCLE: LeviExpression[] = [
  "happy",
  "laugh",
  "surprised",
  "angry",
  "sad",
];

function normalizeExpression(
  state: LeviState,
  happy: boolean,
  laugh: boolean
): LeviExpression {
  if (laugh) return "laugh";
  if (happy) return "happy";
  if (state === "thinking") return "typing";
  if (state === "speaking") return "talking";
  if (state === "offline") return "angry";
  return state as LeviExpression;
}

function getTalkingShapeFromVolume(vol: number): TalkingShape {
  if (vol < 0.05) return "closed";
  if (vol < 0.2) return "small";
  if (vol < 0.4) return "mid";
  return "wide";
}

function getTalkingShapeFromChar(ch: string): TalkingShape {
  const c = ch.toLowerCase();
  if (c === "a") return "wide";
  if (c === "o" || c === "u") return "oh";
  if (c === "e" || c === "i") return "mid";
  if (
    c === "m" ||
    c === "b" ||
    c === "p" ||
    c === " " ||
    /[.,!?;:\-\n]/.test(c)
  ) {
    return "closed";
  }
  return "small";
}

export function LeviCompanion({
  variant = "hero",
  size,
  mode = "personal",
  layoutId,
  state = "idle",
  happy = false,
  laugh = false,
  isMicActive = false,
  isComposerActive = false,
  isComposerFocused = false,
  inputLength = 0,
  composerLength,
  audioVolume,
  volume,
  speakingText = "",
  onClick,
  onDoubleClick,
  onOrbInteract,
  className,
}: LeviCompanionProps) {
  const isHero = variant === "hero";
  const isDev = mode === "developer";
  const D = size ?? (isHero ? 200 : 28);
  const showGlasses = isDev && D >= 20;
  const showRichDetail = D >= 64;

  // Sanitized, per-instance ids (React useId may contain chars invalid in url(#id))
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const maskId = `levi-mask-${uid}`;
  const glowId = `levi-glow-${uid}`;
  const faceGradId = `levi-face-${uid}`;
  const glassGradId = `levi-glass-${uid}`;
  const glintGradId = `levi-glint-${uid}`;

  const orbRef = useRef<HTMLDivElement | null>(null);
  const [cutProgress, setCutProgress] = useState(0);

  const [previewExpr, setPreviewExpr] = useState<LeviExpression | null>(null);
  const previewIndexRef = useRef(0);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const effectiveComposerActive = isComposerFocused || isComposerActive;
  const effectiveInputLength =
    typeof composerLength === "number" ? composerLength : inputLength;

  const [isBlinking, setIsBlinking] = useState(false);
  const [isOrbHovered, setIsOrbHovered] = useState(false);
  const [isCursorActive, setIsCursorActive] = useState(false);
  const [idleGlance, setIdleGlance] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const [typingSweep, setTypingSweep] = useState(0);
  const [charIndex, setCharIndex] = useState(0);
  const [laughPhase, setLaughPhase] = useState<"none" | "squash" | "chevrons">(
    "none"
  );
  const [laughTick, setLaughTick] = useState(0);
  const [delayedMouthVisible, setDelayedMouthVisible] = useState(false);
  const [delayedEyeLifted, setDelayedEyeLifted] = useState(false);
  const [thinkAlt, setThinkAlt] = useState(false);
  const [coffeePhase, setCoffeePhase] = useState<"rest" | "tilt" | "hold">(
    "rest"
  );

  // Snappy eye saccade spring physics
  const targetGazeX = useMotionValue(0);
  const targetGazeY = useMotionValue(0);
  const gazeX = useSpring(targetGazeX, { stiffness: 280, damping: 24 });
  const gazeY = useSpring(targetGazeY, { stiffness: 280, damping: 24 });
  // Glasses trail the eyes with a softer spring (~40ms lag "wobble")
  const glassX = useSpring(targetGazeX, { stiffness: 170, damping: 16, mass: 0.7 });
  const glassY = useSpring(targetGazeY, { stiffness: 170, damping: 16, mass: 0.7 });

  const isThinkingState = isDev && state === "thinking";
  const isExecutingState = isDev && state === "executing";

  const baseExpr = normalizeExpression(state, happy, laugh);
  const activeExpr: LeviExpression =
    previewExpr && baseExpr === "idle" ? previewExpr : baseExpr;

  const effVolume =
    typeof volume === "number"
      ? Math.max(0, Math.min(1, volume))
      : typeof audioVolume === "number"
        ? Math.max(0, Math.min(1, audioVolume))
        : undefined;

  // Animate SVG <mask> cutout attributes via requestAnimationFrame
  useEffect(() => {
    if (activeExpr !== "happy" && activeExpr !== "angry" && activeExpr !== "sad") {
      setCutProgress(0);
      return;
    }

    const duration =
      activeExpr === "angry" ? 120 : activeExpr === "happy" ? 200 : 400;
    const start = performance.now();
    let rafId = 0;
    setCutProgress(0);

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setCutProgress(eased);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [activeExpr]);

  const suppressMouth = isThinkingState || isExecutingState;
  // LOD: small developer orbs (message avatar / status micro) show eyes + glasses only
  const compactLod = isDev && D < 64;
  const hideProps = suppressMouth || compactLod;

  const hasMouthOrDots =
    !hideProps &&
    (activeExpr === "typing" ||
      activeExpr === "talking" ||
      activeExpr === "happy" ||
      activeExpr === "laugh" ||
      activeExpr === "surprised" ||
      (activeExpr === "listening" && !isMicActive) ||
      activeExpr === "angry" ||
      activeExpr === "sad");

  const wantsEyesLifted = hasMouthOrDots || activeExpr === "listening";

  // Sequenced Transition Choreography
  useEffect(() => {
    let t1: ReturnType<typeof setTimeout> | undefined;
    let t2: ReturnType<typeof setTimeout> | undefined;
    if (wantsEyesLifted) {
      setDelayedEyeLifted(true);
      if (hasMouthOrDots) {
        t1 = setTimeout(() => setDelayedMouthVisible(true), 140);
      } else {
        setDelayedMouthVisible(false);
      }
    } else {
      setDelayedMouthVisible(false);
      t2 = setTimeout(() => setDelayedEyeLifted(false), 150);
    }
    return () => {
      if (t1) clearTimeout(t1);
      if (t2) clearTimeout(t2);
    };
  }, [wantsEyesLifted, hasMouthOrDots]);

  // Laugh choreography
  useEffect(() => {
    if (activeExpr !== "laugh") {
      setLaughPhase("none");
      return;
    }
    setLaughPhase("squash");
    const t = setTimeout(() => {
      setLaughPhase("chevrons");
    }, 80);
    return () => clearTimeout(t);
  }, [activeExpr]);

  useEffect(() => {
    if (laughPhase !== "chevrons") return;
    const id = setInterval(() => {
      setLaughTick((t) => (t + 1) % 2);
    }, 150);
    return () => clearInterval(id);
  }, [laughPhase]);

  // Typing expression: sideways scan ±3 every 600ms
  useEffect(() => {
    if (activeExpr !== "typing" || isThinkingState) {
      setTypingSweep(0);
      return;
    }
    setTypingSweep(-3);
    const id = setInterval(() => {
      setTypingSweep((prev) => (prev <= 0 ? 3 : -3));
    }, 600);
    return () => clearInterval(id);
  }, [activeExpr, isThinkingState]);

  // Thinking: alternate up-right / up-left every 1.6s
  useEffect(() => {
    if (!isThinkingState) {
      setThinkAlt(false);
      return;
    }
    const id = setInterval(() => setThinkAlt((v) => !v), 1600);
    return () => clearInterval(id);
  }, [isThinkingState]);

  // Executing: coffee sip cycle (~4s)
  useEffect(() => {
    if (!isExecutingState) {
      setCoffeePhase("rest");
      return;
    }
    let cancelled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const loop = () => {
      setCoffeePhase("rest");
      timers.push(
        setTimeout(() => {
          if (cancelled) return;
          setCoffeePhase("tilt");
          timers.push(
            setTimeout(() => {
              if (cancelled) return;
              setCoffeePhase("hold");
              timers.push(
                setTimeout(() => {
                  if (cancelled) return;
                  loop();
                }, 700)
              );
            }, 450)
          );
        }, 3300)
      );
    };
    loop();
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    };
  }, [isExecutingState]);

  // Talking expression: advance speakingText at 75ms/char when no volume
  useEffect(() => {
    if (activeExpr !== "talking" || typeof effVolume === "number") {
      return;
    }
    const id = setInterval(() => {
      setCharIndex((i) => i + 1);
    }, 75);
    return () => clearInterval(id);
  }, [activeExpr, effVolume]);

  useEffect(() => {
    if (activeExpr !== "talking") {
      setCharIndex(0);
    }
  }, [activeExpr]);

  // Full-Window Mouse Tracking + 2.5s Inactivity Handoff
  useEffect(() => {
    if (!isHero) return;
    let inactivityTimer: ReturnType<typeof setTimeout>;

    const handleWindowMouseMove = (e: MouseEvent) => {
      setIsCursorActive(true);
      clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        setIsCursorActive(false);
      }, 2500);

      if (
        (activeExpr !== "idle" &&
          !(activeExpr === "listening" && !isMicActive && !effectiveComposerActive)) ||
        !orbRef.current
      ) {
        return;
      }

      const rect = orbRef.current.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const halfW = Math.max(240, window.innerWidth * 0.45);
      const halfH = Math.max(200, window.innerHeight * 0.45);

      const nx = Math.tanh(((e.clientX - cx) / halfW) * 1.45);
      const ny = Math.tanh(((e.clientY - cy) / halfH) * 1.45);

      targetGazeX.set(nx * 12);
      targetGazeY.set(ny * 10);
    };

    const handleMouseLeaveWindow = () => {
      clearTimeout(inactivityTimer);
      setIsCursorActive(false);
    };

    window.addEventListener("mousemove", handleWindowMouseMove, { passive: true });
    document.addEventListener("mouseleave", handleMouseLeaveWindow);
    return () => {
      clearTimeout(inactivityTimer);
      window.removeEventListener("mousemove", handleWindowMouseMove);
      document.removeEventListener("mouseleave", handleMouseLeaveWindow);
    };
  }, [isHero, activeExpr, isMicActive, isComposerActive, targetGazeX, targetGazeY]);

  // Idle Look-Around every 2–3s
  useEffect(() => {
    if (!isHero || activeExpr !== "idle" || isCursorActive) {
      setIdleGlance({ x: 0, y: 0 });
      return;
    }

    let timer: ReturnType<typeof setTimeout>;
    const scheduleGlance = () => {
      const waitDelay = 2000 + Math.random() * 1000;
      timer = setTimeout(() => {
        if (Math.random() < 1 / 3) {
          setIdleGlance({ x: 0, y: 0 });
        } else {
          const gx = (Math.random() * 2 - 1) * 5.5;
          const gy = (Math.random() * 2 - 1) * 2.0;
          setIdleGlance({ x: gx, y: gy });
        }
        scheduleGlance();
      }, waitDelay);
    };

    scheduleGlance();
    return () => clearTimeout(timer);
  }, [isHero, activeExpr, isCursorActive]);

  // Gaze Priority Resolver
  useEffect(() => {
    if (!isHero) return;

    if (isThinkingState) {
      targetGazeX.set(thinkAlt ? -3.5 : 5.5);
      targetGazeY.set(-5.5);
      return;
    }

    if (isExecutingState) {
      targetGazeX.set(5.5);
      targetGazeY.set(3.5);
      return;
    }

    if (activeExpr === "listening") {
      if (isMicActive) {
        targetGazeX.set(0);
        targetGazeY.set(0);
      } else {
        const ratio = Math.min(1, effectiveInputLength / 60);
        targetGazeX.set(ratio * 16 - 8);
        targetGazeY.set(9.5);
      }
      return;
    }

    if (activeExpr === "typing") {
      targetGazeX.set(typingSweep);
      targetGazeY.set(0);
      return;
    }

    if (activeExpr !== "idle") {
      targetGazeX.set(0);
      targetGazeY.set(0);
      return;
    }

    if (!isCursorActive) {
      targetGazeX.set(idleGlance.x);
      targetGazeY.set(idleGlance.y);
    }
  }, [
    isHero,
    isThinkingState,
    isExecutingState,
    thinkAlt,
    activeExpr,
    isMicActive,
    effectiveInputLength,
    typingSweep,
    isCursorActive,
    idleGlance,
    targetGazeX,
    targetGazeY,
  ]);

  // Natural blinks
  useEffect(() => {
    if (activeExpr === "laugh" || activeExpr === "surprised") {
      setIsBlinking(false);
      return;
    }

    let mainTimer: ReturnType<typeof setTimeout>;
    let endTimer1: ReturnType<typeof setTimeout>;
    let startTimer2: ReturnType<typeof setTimeout>;
    let endTimer2: ReturnType<typeof setTimeout>;

    const [minMs, spanMs] =
      activeExpr === "sad"
        ? [5000, 2000]
        : activeExpr === "listening"
          ? [4000, 2000]
          : [3000, 2000];

    const scheduleBlink = () => {
      const delay = minMs + Math.random() * spanMs;
      mainTimer = setTimeout(() => {
        setIsBlinking(true);
        const isDouble = Math.random() < 0.2;

        endTimer1 = setTimeout(() => {
          setIsBlinking(false);
          if (isDouble) {
            startTimer2 = setTimeout(() => {
              setIsBlinking(true);
              endTimer2 = setTimeout(() => {
                setIsBlinking(false);
                scheduleBlink();
              }, 120);
            }, 200);
          } else {
            scheduleBlink();
          }
        }, 120);
      }, delay);
    };

    scheduleBlink();
    return () => {
      clearTimeout(mainTimer);
      clearTimeout(endTimer1);
      clearTimeout(startTimer2);
      clearTimeout(endTimer2);
    };
  }, [activeExpr]);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onOrbInteract?.();
    if (baseExpr === "idle") {
      const next = PREVIEW_CYCLE[previewIndexRef.current % PREVIEW_CYCLE.length];
      previewIndexRef.current =
        (previewIndexRef.current + 1) % PREVIEW_CYCLE.length;
      setPreviewExpr(next);
      if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
      previewTimerRef.current = setTimeout(() => {
        setPreviewExpr(null);
      }, 1500);
    }
    onClick?.();
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onOrbInteract?.();
    setPreviewExpr("laugh");
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    previewTimerRef.current = setTimeout(() => {
      setPreviewExpr(null);
    }, 1500);
    onDoubleClick?.();
  };

  const micVol = effVolume ?? 0;

  // Eye geometry per expression
  const isCuriousTyping = activeExpr === "listening" && !isMicActive;
  let eyeWidth =
    activeExpr === "surprised" || isCuriousTyping ? 12.32 : 11;
  let eyeHeight =
    activeExpr === "surprised" || isCuriousTyping
      ? 34.5
      : activeExpr === "typing" || activeExpr === "sad"
        ? 27
        : activeExpr === "listening"
          ? 30 * (1.08 + micVol * 0.04)
          : 30;
  let eyeY =
    activeExpr === "surprised" || isCuriousTyping
      ? 29
      : activeExpr === "typing" || activeExpr === "sad"
        ? 33
        : activeExpr === "listening"
          ? 31
          : delayedEyeLifted
            ? 31
            : 35;

  if (isThinkingState) {
    eyeWidth = 11;
    eyeHeight = 30 * 0.85;
    eyeY = 33;
  } else if (isExecutingState) {
    eyeWidth = 11;
    eyeHeight = 30;
    eyeY = 35;
  }

  const leftEyeX = 33.5 - eyeWidth / 2;
  const rightEyeX = 66.5 - eyeWidth / 2;
  const coffeeClosed =
    isExecutingState && (coffeePhase === "tilt" || coffeePhase === "hold");
  const isSquashed =
    isBlinking || laughPhase === "squash" || coffeeClosed;
  const effectiveScaleY = coffeeClosed ? 0.12 : isSquashed ? 0.1 : 1;

  // Talking mouth shape
  const activeChar =
    speakingText.length > 0
      ? speakingText[charIndex % speakingText.length]
      : "a";
  const talkingShape: TalkingShape =
    typeof effVolume === "number"
      ? getTalkingShapeFromVolume(micVol)
      : getTalkingShapeFromChar(activeChar);

  const isAngry = activeExpr === "angry";

  // Glasses geometry (viewBox units)
  const lensCy = hasMouthOrDots ? 46 : 50;
  const glassStroke = Math.max(3.6, 150 / D);
  const fogged = coffeeClosed;

  return (
    <motion.div
      ref={orbRef}
      layoutId={layoutId}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onKeyDown={(e) => {
        if (onClick && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          handleClick(e as unknown as React.MouseEvent);
        }
      }}
      onMouseEnter={() => {
        if (!isHero) return;
        setIsOrbHovered(true);
        onOrbInteract?.();
      }}
      onMouseLeave={() => setIsOrbHovered(false)}
      aria-label={`LEVIATHAN companion (${activeExpr})`}
      animate={
        isHero
          ? isAngry
            ? { x: [0, -1.5, 1.5, -1.5, 1.5, 0], y: 0, scale: 1 }
            : laughPhase === "chevrons"
              ? { x: 0, y: laughTick === 0 ? -2 : 0, scale: 1 }
              : activeExpr === "surprised"
                ? { x: 0, y: -3, scale: 1 }
                : activeExpr === "sad"
                  ? { x: 0, y: [0, 1, 0], scale: 1 }
                  : { x: 0, y: 0, scale: isOrbHovered ? 1.02 : 1 }
          : { x: 0, y: 0, scale: 1 }
      }
      transition={
        isAngry
          ? { x: { duration: 0.18, ease: "easeInOut" } }
          : laughPhase === "chevrons"
            ? { duration: 0.14, ease: "easeOut" }
            : activeExpr === "surprised"
              ? { duration: 0.25, ease: "easeOut" }
              : activeExpr === "sad"
                ? { y: { duration: 2, repeat: Infinity, ease: "easeInOut" } }
                : { duration: 0.22, ease: "easeOut" }
      }
      style={
        size !== undefined
          ? { width: size, height: size }
          : isHero
            ? {
                width: "clamp(170px, 22vw, 210px)",
                height: "clamp(170px, 22vw, 210px)",
              }
            : { width: 28, height: 28 }
      }
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center select-none outline-none",
        isHero && "cursor-pointer",
        onClick && "cursor-pointer",
        className
      )}
    >
      <div className="levi-breathe relative flex h-full w-full items-center justify-center">
      {/* Continuous Rotating Bloom Aura */}
      <motion.div
        animate={{
          rotate: 360,
          opacity: isHero ? 0.9 : 0.45,
        }}
        transition={{
          rotate: {
            duration:
              activeExpr === "typing" ||
              activeExpr === "talking" ||
              activeExpr === "laugh" ||
              isThinkingState
                ? 1.5
                : 4.5,
            repeat: Infinity,
            ease: "linear",
          },
          opacity: { duration: 0.25 },
        }}
        style={{
          background:
            "conic-gradient(from 0deg, #00F0FF 0deg, #3B82F6 90deg, #8B5CF6 180deg, #EC4899 250deg, #06B6D4 310deg, #00F0FF 360deg)",
        }}
        className={cn(
          "pointer-events-none absolute rounded-full",
          isHero ? "-inset-6 blur-2xl" : "-inset-1 blur-[5px]"
        )}
      />

      {/* Angry tint overlay on bloom aura */}
      <motion.div
        animate={{ opacity: isAngry ? (isHero ? 0.95 : 0.6) : 0 }}
        transition={{ duration: 0.3, ease: "easeInOut" }}
        style={{ background: "#FF4D6D" }}
        className={cn(
          "pointer-events-none absolute rounded-full",
          isHero ? "-inset-6 blur-2xl" : "-inset-1 blur-[5px]"
        )}
      />

      {/* Crisp Hugging Luminous Edge Ring */}
      <motion.div
        animate={{ rotate: 360, opacity: 1 }}
        transition={{
          rotate: {
            duration:
              activeExpr === "typing" ||
              activeExpr === "talking" ||
              activeExpr === "laugh" ||
              isThinkingState
                ? 1.2
                : 3.2,
            repeat: Infinity,
            ease: "linear",
          },
        }}
        style={{
          background:
            "conic-gradient(from 0deg, #E0F2FE 0deg, #00F0FF 35deg, #3B82F6 115deg, #8B5CF6 200deg, #EC4899 275deg, #06B6D4 330deg, #E0F2FE 360deg)",
        }}
        className={cn(
          "pointer-events-none absolute rounded-full",
          isHero ? "-inset-[3px]" : "-inset-[1.5px]"
        )}
      />

      {/* Angry tint overlay on outer rim */}
      <motion.div
        animate={{ opacity: isAngry ? 1 : 0 }}
        transition={{ duration: 0.3, ease: "easeInOut" }}
        style={{ background: "#FF4D6D" }}
        className={cn(
          "pointer-events-none absolute rounded-full",
          isHero ? "-inset-[3px]" : "-inset-[1.5px]"
        )}
      />

      {/* Glossy Obsidian Sphere Core */}
      <div
        className={cn(
          "relative flex items-center justify-center overflow-hidden rounded-full bg-[#030407]",
          isHero
            ? "h-[calc(100%-5px)] w-[calc(100%-5px)]"
            : "h-[calc(100%-3px)] w-[calc(100%-3px)]"
        )}
        style={{
          boxShadow: isHero
            ? "inset 0 0 32px rgba(37, 99, 235, 0.18), inset 0 -18px 34px rgba(0, 0, 0, 0.94)"
            : "inset 0 0 8px rgba(37, 99, 235, 0.15)",
        }}
      >
        {/* Normalized 100x100 Inner SVG Face */}
        <svg
          viewBox="0 0 100 100"
          className="pointer-events-none relative z-10 h-full w-full overflow-visible"
        >
          <defs>
            <radialGradient
              id={faceGradId}
              cx="35%"
              cy="28%"
              r="78%"
            >
              <stop offset="0%" stopColor="#1A1B25" />
              <stop offset="55%" stopColor="#0C0C13" />
              <stop offset="100%" stopColor="#07070B" />
            </radialGradient>

            <linearGradient id={glassGradId} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#2FB7AA" />
              <stop offset="50%" stopColor="#8A6CF0" />
              <stop offset="100%" stopColor="#4F70F0" />
            </linearGradient>

            <linearGradient id={glintGradId} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="rgba(255,255,255,0)" />
              <stop offset="50%" stopColor="rgba(255,255,255,0.85)" />
              <stop offset="100%" stopColor="rgba(255,255,255,0)" />
            </linearGradient>

            <filter id={glowId} x="-40%" y="-40%" width="180%" height="180%">
              <feDropShadow
                dx="0"
                dy="0"
                stdDeviation={isHero ? "2.4" : "1"}
                floodColor="#ffffff"
                floodOpacity="0.65"
              />
            </filter>

            <mask
              id={maskId}
              maskUnits="userSpaceOnUse"
              x="0"
              y="0"
              width="100"
              height="100"
            >
              <rect x="0" y="0" width="100" height="100" fill="white" />
              {activeExpr === "happy" && (
                <>
                  <ellipse
                    cx={33.5}
                    cy={70 - 6.5 * cutProgress}
                    rx={10}
                    ry={7.5}
                    fill="black"
                  />
                  <ellipse
                    cx={66.5}
                    cy={70 - 6.5 * cutProgress}
                    rx={10}
                    ry={7.5}
                    fill="black"
                  />
                </>
              )}
              {activeExpr === "angry" &&
                (() => {
                  const dy = -20 * (1 - cutProgress);
                  return (
                    <>
                      <polygon
                        points={`27,${30 + dy} 40,${38 + dy} 40,0 27,0`}
                        fill="black"
                      />
                      <polygon
                        points={`73,${30 + dy} 60,${38 + dy} 60,0 73,0`}
                        fill="black"
                      />
                    </>
                  );
                })()}
              {activeExpr === "sad" &&
                (() => {
                  const dy = -20 * (1 - cutProgress);
                  return (
                    <>
                      <polygon
                        points={`27,${39 + dy} 40,${31 + dy} 40,0 27,0`}
                        fill="black"
                      />
                      <polygon
                        points={`73,${39 + dy} 60,${31 + dy} 60,0 73,0`}
                        fill="black"
                      />
                    </>
                  );
                })()}
            </mask>
          </defs>

          {/* Face sphere fill + specular highlight */}
          <circle cx="50" cy="50" r="50" fill={`url(#${faceGradId})`} />
          <ellipse
            cx="38"
            cy="26"
            rx="18"
            ry="10"
            transform="rotate(-25 38 26)"
            fill="#FFFFFF"
            opacity={0.04}
          />

          <g transform="translate(50 50) scale(0.92) translate(-50 -50)">
            {/* Thinking spinner arc */}
            {isThinkingState && !compactLod && (
              <motion.circle
                cx={50}
                cy={50}
                r={46}
                fill="none"
                stroke="#FFFFFF"
                strokeOpacity={0.6}
                strokeWidth={2.4}
                strokeLinecap="round"
                strokeDasharray="35 254"
                animate={{ rotate: 360 }}
                transition={{ duration: 1.4, repeat: Infinity, ease: "linear" }}
                style={{ transformBox: "fill-box", transformOrigin: "center" }}
              />
            )}

            <motion.g style={isHero ? { x: gazeX, y: gazeY } : undefined}>
              {/* Eyes */}
              <g filter={`url(#${glowId})`}>
                {laughPhase === "chevrons" ? (
                  <>
                    <motion.path
                      d="M 27.5 39 L 38.3 46 L 27.5 52.5"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={5}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                      initial={{ scale: 0 }}
                      animate={{ scale: 1 }}
                      transition={{ duration: 0.12, ease: "easeOut" }}
                    />
                    <motion.path
                      d="M 72.5 39 L 61.7 46 L 72.5 52.5"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={5}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                      initial={{ scale: 0 }}
                      animate={{ scale: 1 }}
                      transition={{ duration: 0.12, ease: "easeOut" }}
                    />
                  </>
                ) : (
                  <g mask={`url(#${maskId})`}>
                    <motion.g
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                      animate={{ scaleY: effectiveScaleY }}
                      transition={{
                        scaleY: {
                          duration:
                            laughPhase === "squash"
                              ? 0.08
                              : isBlinking
                                ? 0.12
                                : 0.25,
                          ease: "easeInOut",
                        },
                      }}
                    >
                      <rect
                        x={leftEyeX}
                        y={eyeY}
                        width={eyeWidth}
                        height={eyeHeight}
                        rx={eyeWidth / 2}
                        fill="#FFFFFF"
                      />
                    </motion.g>
                    <motion.g
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                      animate={{ scaleY: effectiveScaleY }}
                      transition={{
                        scaleY: {
                          duration:
                            laughPhase === "squash"
                              ? 0.08
                              : isBlinking
                                ? 0.12
                                : 0.25,
                          ease: "easeInOut",
                        },
                      }}
                    >
                      <rect
                        x={rightEyeX}
                        y={eyeY}
                        width={eyeWidth}
                        height={eyeHeight}
                        rx={eyeWidth / 2}
                        fill="#FFFFFF"
                      />
                    </motion.g>
                  </g>
                )}
              </g>

              {/* Mouth / Dots Area */}
              <g filter={`url(#${glowId})`}>
                <AnimatePresence mode="wait">
                  {delayedMouthVisible && activeExpr === "typing" ? (
                    <motion.g
                      key="mouth-typing-dots"
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{
                        scale: 1,
                        opacity: 1,
                        transition: { duration: 0.22, ease: [0.3, 1.7, 0.5, 1] },
                      }}
                      exit={{
                        scale: 0,
                        opacity: 0,
                        transition: { duration: 0.15, ease: "easeIn" },
                      }}
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                    >
                      {[42.5, 50, 57.5].map((cx, idx) => (
                        <motion.circle
                          key={cx}
                          cx={cx}
                          cy={70}
                          r={2.25}
                          fill="#FFFFFF"
                          style={{ transformBox: "fill-box", transformOrigin: "center" }}
                          animate={{ y: [0, -2.5, 0], opacity: [0.7, 1, 0.7] }}
                          transition={{
                            duration: 0.6,
                            repeat: Infinity,
                            delay: idx * 0.15,
                            ease: "easeInOut",
                          }}
                        />
                      ))}
                    </motion.g>
                  ) : delayedMouthVisible && activeExpr === "laugh" ? (
                    <motion.g
                      key="mouth-laugh"
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{
                        scale: 1,
                        opacity: 1,
                        transition: { duration: 0.22, ease: [0.3, 1.7, 0.5, 1] },
                      }}
                      exit={{
                        scale: 0,
                        opacity: 0,
                        transition: { duration: 0.15, ease: "easeIn" },
                      }}
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                    >
                      {laughTick === 0 ? (
                        <path d="M 40 67 L 60 67 C 60 79, 40 79, 40 67 Z" fill="#FFFFFF" />
                      ) : (
                        <path d="M 42 67 L 58 67 C 58 76.3, 42 76.3, 42 67 Z" fill="#FFFFFF" />
                      )}
                    </motion.g>
                  ) : delayedMouthVisible && activeExpr === "talking" ? (
                    <motion.g
                      key="mouth-talking"
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{
                        scale: 1,
                        opacity: 1,
                        transition: { duration: 0.22, ease: [0.3, 1.7, 0.5, 1] },
                      }}
                      exit={{
                        scale: 0,
                        opacity: 0,
                        transition: { duration: 0.15, ease: "easeIn" },
                      }}
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                    >
                      {talkingShape === "closed" ? (
                        <path
                          d="M 44.5 70 Q 50 71.5 55.5 70"
                          fill="none"
                          stroke="#FFFFFF"
                          strokeWidth={3.3}
                          strokeLinecap="round"
                        />
                      ) : talkingShape === "small" ? (
                        <ellipse cx={50} cy={70} rx={3.5} ry={2.5} fill="#FFFFFF" />
                      ) : talkingShape === "mid" ? (
                        <path d="M 43 66.5 L 57 66.5 C 57 74.5, 43 74.5, 43 66.5 Z" fill="#FFFFFF" />
                      ) : talkingShape === "wide" ? (
                        <path d="M 40.5 66.5 L 59.5 66.5 C 59.5 77.8, 40.5 77.8, 40.5 66.5 Z" fill="#FFFFFF" />
                      ) : (
                        <ellipse cx={50} cy={70} rx={4} ry={5} fill="#FFFFFF" />
                      )}
                    </motion.g>
                  ) : delayedMouthVisible &&
                    (activeExpr === "surprised" || isCuriousTyping) ? (
                    <motion.ellipse
                      key="mouth-surprised"
                      cx={50}
                      cy={70}
                      rx={3.5}
                      ry={4.5}
                      fill="#FFFFFF"
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{
                        scale: 1,
                        opacity: 1,
                        transition: { duration: 0.22, ease: [0.3, 1.7, 0.5, 1] },
                      }}
                      exit={{
                        scale: 0,
                        opacity: 0,
                        transition: { duration: 0.15, ease: "easeIn" },
                      }}
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                    />
                  ) : delayedMouthVisible && activeExpr === "happy" ? (
                    <motion.path
                      key="mouth-happy"
                      d="M 44 68 Q 50 71 56 68"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={3.3}
                      strokeLinecap="round"
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{
                        scale: 1,
                        opacity: 1,
                        transition: { duration: 0.22, ease: [0.3, 1.7, 0.5, 1] },
                      }}
                      exit={{
                        scale: 0,
                        opacity: 0,
                        transition: { duration: 0.15, ease: "easeIn" },
                      }}
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                    />
                  ) : delayedMouthVisible && activeExpr === "angry" ? (
                    <motion.path
                      key="mouth-angry"
                      d="M 45 71 Q 50 66 55 71"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={3.3}
                      strokeLinecap="round"
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{
                        scale: 1,
                        opacity: 1,
                        transition: { duration: 0.22, ease: [0.3, 1.7, 0.5, 1] },
                      }}
                      exit={{
                        scale: 0,
                        opacity: 0,
                        transition: { duration: 0.15, ease: "easeIn" },
                      }}
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                    />
                  ) : delayedMouthVisible && activeExpr === "sad" ? (
                    <motion.path
                      key="mouth-sad"
                      d="M 45 71 Q 50 67 55 71"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={3.3}
                      strokeLinecap="round"
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{
                        scale: 1,
                        opacity: 1,
                        transition: { duration: 0.22, ease: [0.3, 1.7, 0.5, 1] },
                      }}
                      exit={{
                        scale: 0,
                        opacity: 0,
                        transition: { duration: 0.15, ease: "easeIn" },
                      }}
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                    />
                  ) : null}
                </AnimatePresence>
              </g>

              {/* Executing coffee mug + steam (D >= 64) */}
              {isExecutingState && showRichDetail && (
                <g>
                  <motion.g
                    initial={false}
                    animate={
                      coffeePhase === "rest"
                        ? { x: 0, y: 0, rotate: 0 }
                        : { x: -21, y: -13, rotate: -28 }
                    }
                    transition={{ duration: 0.45, ease: "easeInOut" }}
                    style={{ transformBox: "fill-box", transformOrigin: "center" }}
                  >
                    <rect
                      x={68}
                      y={60}
                      width={17}
                      height={12}
                      rx={2}
                      fill="#FFFFFF"
                    />
                    <path
                      d="M 85 63 q 5 0 5 3 q 0 3 -5 3"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={2}
                      strokeLinecap="round"
                    />
                    <rect x={68} y={67.5} width={17} height={4.5} rx={1.5} fill={`url(#${glassGradId})`} />
                  </motion.g>

                  {/* Steam */}
                  {coffeePhase === "rest" &&
                    [0, 1].map((i) => (
                      <motion.path
                        key={`steam-${i}`}
                        d="M 74 57 q 2 -3 0 -6 q -2 -3 0 -6"
                        fill="none"
                        stroke="#CFD3DA"
                        strokeWidth={1.4}
                        strokeLinecap="round"
                        style={{ transformBox: "fill-box", transformOrigin: "bottom" }}
                        animate={{ y: [2, -5], opacity: [0, 0.8, 0] }}
                        transition={{
                          duration: 2,
                          repeat: Infinity,
                          delay: i * 1,
                          ease: "easeInOut",
                        }}
                      />
                    ))}
                </g>
              )}

              {/* Thinking thought bubbles (D >= 64) */}
              {isThinkingState && showRichDetail && (
                <g>
                  {[
                    { r: 7.25, cx: 76, cy: 24 },
                    { r: 5, cx: 84, cy: 16 },
                    { r: 3.5, cx: 90, cy: 9 },
                  ].map((b, i) => (
                    <motion.circle
                      key={`bubble-${i}`}
                      cx={b.cx}
                      cy={b.cy}
                      r={b.r}
                      fill="#CFD3DA"
                      animate={{ y: [3, -5, 3], opacity: [0.15, 0.85, 0.15] }}
                      transition={{
                        duration: 1.8,
                        repeat: Infinity,
                        delay: i * 0.3,
                        ease: "easeInOut",
                      }}
                    />
                  ))}
                </g>
              )}

              {/* Happy glint sweep across the face */}
              {activeExpr === "happy" && (
                <motion.g
                  initial={{ x: -60, opacity: 0 }}
                  animate={{ x: 60, opacity: [0, 0.8, 0] }}
                  transition={{ duration: 0.3, ease: "easeInOut" }}
                >
                  <rect
                    x={30}
                    y={0}
                    width={14}
                    height={100}
                    fill={`url(#${glintGradId})`}
                  />
                </motion.g>
              )}
            </motion.g>

            {/* Big Round Developer Glasses (on top of eyes) */}
            {showGlasses && (
              <motion.g
                initial={{ y: -30, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ duration: 0.25, ease: "easeOut" }}
              >
                <motion.g style={{ x: glassX, y: glassY }}>
                  {/* Lenses */}
                  <circle
                    cx={27.6}
                    cy={lensCy}
                    r={19.5}
                    fill="none"
                    stroke={`url(#${glassGradId})`}
                    strokeWidth={glassStroke}
                  />
                  <circle
                    cx={72.4}
                    cy={lensCy}
                    r={19.5}
                    fill="none"
                    stroke={`url(#${glassGradId})`}
                    strokeWidth={glassStroke}
                  />
                  {/* Bridge */}
                  <path
                    d="M 47 47 Q 50 43 53 47"
                    fill="none"
                    stroke={`url(#${glassGradId})`}
                    strokeWidth={glassStroke}
                    strokeLinecap="round"
                  />
                  {/* Side arms */}
                  <path
                    d="M 8.1 47 L 2 43"
                    fill="none"
                    stroke={`url(#${glassGradId})`}
                    strokeWidth={glassStroke}
                    strokeLinecap="round"
                  />
                  <path
                    d="M 91.9 47 L 98 43"
                    fill="none"
                    stroke={`url(#${glassGradId})`}
                    strokeWidth={glassStroke}
                    strokeLinecap="round"
                  />
                  {/* Upper-right lens glints */}
                  {D >= 20 && (
                    <>
                      <line
                        x1={27.6 + 5}
                        y1={lensCy - 13}
                        x2={27.6 + 11}
                        y2={lensCy - 7}
                        stroke="#FFFFFF"
                        strokeOpacity={0.6}
                        strokeWidth={2}
                        strokeLinecap="round"
                      />
                      <line
                        x1={72.4 + 5}
                        y1={lensCy - 13}
                        x2={72.4 + 11}
                        y2={lensCy - 7}
                        stroke="#FFFFFF"
                        strokeOpacity={0.6}
                        strokeWidth={2}
                        strokeLinecap="round"
                      />
                    </>
                  )}
                  {/* Coffee sip lens fog */}
                  <motion.circle
                    cx={27.6}
                    cy={lensCy}
                    r={19.5}
                    fill="rgba(255,255,255,0.45)"
                    initial={false}
                    animate={{ opacity: fogged ? 1 : 0 }}
                    transition={{ duration: fogged ? 0.3 : 1.4, ease: "easeInOut" }}
                  />
                  <motion.circle
                    cx={72.4}
                    cy={lensCy}
                    r={19.5}
                    fill="rgba(255,255,255,0.45)"
                    initial={false}
                    animate={{ opacity: fogged ? 1 : 0 }}
                    transition={{ duration: fogged ? 0.3 : 1.4, ease: "easeInOut" }}
                  />
                </motion.g>
              </motion.g>
            )}
          </g>
        </svg>
      </div>
      </div>
    </motion.div>
  );
}
