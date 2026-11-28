import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useMotionValue, useSpring } from "motion/react";
import { cn } from "@/lib/utils";

export type LeviState =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "offline";

interface LeviCompanionProps {
  variant?: "hero" | "avatar";
  state?: LeviState;
  /** Organic situational triggers (1500ms pulses) */
  happy?: boolean;
  laugh?: boolean;
  /** Character count of current prompt input for typing gaze sweep */
  inputLength?: number;
  /** Optional normalized audio level (0..1) for mic/TTS modulation */
  audioLevel?: number;
  onClick?: () => void;
  className?: string;
}

type TalkingShape = "closed" | "small" | "mid" | "wide" | "oh";

const EXPRESSIVE_GLANCES: ReadonlyArray<readonly [number, number]> = [
  [-11, 0], // Far Left
  [11, 0], // Far Right
  [0, -9], // Look Up
  [0, 9], // Look Down
  [-9, -7], // Up-Left
  [9, -7], // Up-Right
  [-9, 7], // Down-Left
  [9, 7], // Down-Right
];

function getTalkingShape(level: number): TalkingShape {
  if (level < 0.16) return "closed";
  if (level < 0.36) return "small";
  if (level < 0.58) return "mid";
  if (level < 0.8) return "wide";
  return "oh";
}

export function LeviCompanion({
  variant = "hero",
  state = "idle",
  happy = false,
  laugh = false,
  inputLength = 0,
  audioLevel,
  onClick,
  className,
}: LeviCompanionProps) {
  const isHero = variant === "hero";
  const orbRef = useRef<HTMLDivElement | null>(null);
  const lastMouseMoveRef = useRef<number>(0);

  const [isBlinking, setIsBlinking] = useState(false);
  const [isOrbHovered, setIsOrbHovered] = useState(false);
  const [isCursorActive, setIsCursorActive] = useState(false);
  const [hoverHappy, setHoverHappy] = useState(false);
  const [streamStep, setStreamStep] = useState(0);
  const [idleGlance, setIdleGlance] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const [laughPhase, setLaughPhase] = useState<"none" | "squash" | "chevrons">(
    "none"
  );
  const [laughTick, setLaughTick] = useState(0);
  const lastHoverTriggerRef = useRef<number>(0);

  // Snappy eye saccade spring physics
  const targetGazeX = useMotionValue(0);
  const targetGazeY = useMotionValue(0);
  const gazeX = useSpring(targetGazeX, { stiffness: 280, damping: 24 });
  const gazeY = useSpring(targetGazeY, { stiffness: 280, damping: 24 });

  const isLaughing = laugh && state !== "offline";
  const isHappy = (happy || hoverHappy) && !isLaughing && state !== "offline";

  // Laugh choreography: 80ms pill squash -> swap to > < chevrons + 150ms bounce/mouth toggle
  useEffect(() => {
    if (!isLaughing) {
      setLaughPhase("none");
      return;
    }
    setLaughPhase("squash");
    const t = setTimeout(() => {
      setLaughPhase("chevrons");
    }, 80);
    return () => clearTimeout(t);
  }, [isLaughing]);

  useEffect(() => {
    if (laughPhase !== "chevrons") return;
    const id = setInterval(() => {
      setLaughTick((t) => (t + 1) % 2);
    }, 150);
    return () => clearInterval(id);
  }, [laughPhase]);

  // Full-Window Mouse Tracking + 2.5s Inactivity Handoff
  useEffect(() => {
    if (!isHero) return;

    let inactivityTimer: ReturnType<typeof setTimeout>;

    const handleWindowMouseMove = (e: MouseEvent) => {
      lastMouseMoveRef.current = Date.now();
      setIsCursorActive(true);

      clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        setIsCursorActive(false);
      }, 2500);

      // Only apply cursor vector when not locked onto typing/speaking/thinking/happy/laugh
      if (
        state !== "idle" ||
        isHappy ||
        isLaughing ||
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
  }, [isHero, state, isHappy, isLaughing, targetGazeX, targetGazeY]);

  // Bold Idle Look-Around (when cursor is stationary > 2.5s and input not focused)
  useEffect(() => {
    if (!isHero || state !== "idle" || isCursorActive || isHappy || isLaughing) {
      setIdleGlance({ x: 0, y: 0 });
      return;
    }

    let waitTimer: ReturnType<typeof setTimeout>;
    let returnTimer: ReturnType<typeof setTimeout>;

    const scheduleGlance = () => {
      const waitDelay = 4000 + Math.random() * 3000; // 4–7s
      waitTimer = setTimeout(() => {
        const [gx, gy] =
          EXPRESSIVE_GLANCES[
            Math.floor(Math.random() * EXPRESSIVE_GLANCES.length)
          ];
        setIdleGlance({ x: gx, y: gy });

        const holdDuration = 1200 + Math.random() * 600; // 1.2–1.8s
        returnTimer = setTimeout(() => {
          setIdleGlance({ x: 0, y: 0 });
          scheduleGlance();
        }, holdDuration);
      }, waitDelay);
    };

    scheduleGlance();
    return () => {
      clearTimeout(waitTimer);
      clearTimeout(returnTimer);
    };
  }, [isHero, state, isCursorActive, isHappy, isLaughing]);

  // Non-cursor Gaze Priority Resolver (Typing, Thinking, Speaking, Idle Glances)
  useEffect(() => {
    if (!isHero) return;

    // Bold Message-Bar Gaze when focused / typing
    if (state === "listening") {
      const ratio = Math.min(1, inputLength / 60);
      targetGazeX.set(ratio * 16 - 8); // -8 to +8 sweep
      targetGazeY.set(9.5);
      return;
    }

    if (state === "thinking") {
      targetGazeX.set(0);
      targetGazeY.set(-2);
      return;
    }

    if (state === "speaking" || isHappy || isLaughing) {
      targetGazeX.set(0);
      targetGazeY.set(0);
      return;
    }

    // Idle: only overwrite gaze when cursor is inactive
    if (!isCursorActive) {
      targetGazeX.set(idleGlance.x);
      targetGazeY.set(idleGlance.y);
    }
  }, [
    isHero,
    state,
    inputLength,
    isHappy,
    isLaughing,
    isCursorActive,
    idleGlance,
    targetGazeX,
    targetGazeY,
  ]);

  // Natural 130ms blinks every 4–6s
  useEffect(() => {
    if (state === "offline" || isLaughing) {
      setIsBlinking(false);
      return;
    }

    let mainTimer: ReturnType<typeof setTimeout>;
    let endTimer1: ReturnType<typeof setTimeout>;
    let startTimer2: ReturnType<typeof setTimeout>;
    let endTimer2: ReturnType<typeof setTimeout>;

    const scheduleBlink = () => {
      const delay = 4000 + Math.random() * 2000;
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
              }, 130);
            }, 200);
          } else {
            scheduleBlink();
          }
        }, 130);
      }, delay);
    };

    scheduleBlink();
    return () => {
      clearTimeout(mainTimer);
      clearTimeout(endTimer1);
      clearTimeout(startTimer2);
      clearTimeout(endTimer2);
    };
  }, [state, isLaughing]);

  // Rhythmic pseudo-volume envelope when streaming without external audioLevel
  useEffect(() => {
    if (state !== "speaking" || typeof audioLevel === "number") {
      return;
    }
    const id = setInterval(() => {
      setStreamStep((s) => (s + 1) % 10);
    }, 125);
    return () => clearInterval(id);
  }, [state, audioLevel]);

  // Orb hover triggers happy cheek-squish with 4s cooldown
  const handleMouseEnter = () => {
    if (!isHero) return;
    setIsOrbHovered(true);
    if (state === "offline" || isLaughing) return;
    const now = Date.now();
    if (now - lastHoverTriggerRef.current < 4000) return;
    lastHoverTriggerRef.current = now;
    setHoverHappy(true);
    setTimeout(() => setHoverHappy(false), 1500);
  };

  const handleMouseLeave = () => {
    setIsOrbHovered(false);
  };

  const micVol =
    typeof audioLevel === "number" ? Math.max(0, Math.min(1, audioLevel)) : 0;

  const rimDuration =
    state === "thinking" || state === "speaking" || isLaughing
      ? 3
      : state === "listening"
        ? 8
        : 14;

  const rimOpacity =
    state === "offline"
      ? 0.35
      : state === "listening"
        ? Math.min(1, 0.8 + micVol * 0.2)
        : state === "thinking" || state === "speaking" || isLaughing
          ? 1
          : 0.8;

  const rimGradient =
    state === "offline"
      ? "conic-gradient(from 0deg, #92400e, #475569, #b45309, #334155, #92400e)"
      : "conic-gradient(from 0deg, #2563EB, #7C3AED, #06B6D4, #d946ef, #10b981, #2563EB)";

  const hasActiveMouth =
    state === "speaking" ||
    state === "listening" ||
    state === "thinking" ||
    isHappy ||
    isLaughing;

  const baseEyeY = hasActiveMouth ? 31 : 35;
  const isSquashed = isBlinking || laughPhase === "squash";
  const effectiveScaleY =
    state === "offline" ? 0.35 : isSquashed ? 0.1 : 1;
  const activeCenterY = baseEyeY + 15;

  const pseudoEnvelope = [
    0.1, 0.28, 0.52, 0.74, 0.92, 0.65, 0.44, 0.85, 0.3, 0.12,
  ];
  const effectiveAudio =
    typeof audioLevel === "number" ? micVol : pseudoEnvelope[streamStep];
  const talkingShape = getTalkingShape(effectiveAudio);

  return (
    <motion.div
      ref={orbRef}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={(e) => {
        if (onClick && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onClick();
        }
      }}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      aria-label={`LEVIATHAN companion (${state})`}
      animate={
        isHero
          ? laughPhase === "chevrons"
            ? { y: laughTick === 0 ? -2 : 0, scale: 1 }
            : state === "idle"
              ? { y: 0, scale: isOrbHovered ? 1.02 : [1, 1.015, 1] }
              : { y: 0, scale: isOrbHovered ? 1.02 : 1 }
          : { y: 0, scale: 1 }
      }
      transition={
        laughPhase === "chevrons"
          ? { duration: 0.14, ease: "easeOut" }
          : isHero && state === "idle" && !isOrbHovered
            ? { scale: { duration: 3, repeat: Infinity, ease: "easeInOut" } }
            : { duration: 0.22, ease: "easeOut" }
      }
      style={
        isHero
          ? {
              width: "clamp(170px, 22vw, 210px)",
              height: "clamp(170px, 22vw, 210px)",
            }
          : { width: 28, height: 28 }
      }
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center select-none outline-none",
        onClick && "cursor-pointer",
        className
      )}
    >
      {/* Outer Ambient Halo */}
      <motion.div
        animate={{
          rotate: 360,
          opacity: isHero ? rimOpacity * 0.52 : rimOpacity * 0.4,
          scale:
            state === "thinking" || state === "speaking" || isLaughing
              ? [1, 1.07, 1]
              : 1,
        }}
        transition={{
          rotate: { duration: rimDuration, repeat: Infinity, ease: "linear" },
          scale:
            state === "thinking" || state === "speaking" || isLaughing
              ? { duration: 1.5, repeat: Infinity, ease: "easeInOut" }
              : { duration: 0.2 },
          opacity: { duration: 0.2 },
        }}
        style={{ background: rimGradient }}
        className={cn(
          "pointer-events-none absolute rounded-full",
          isHero ? "-inset-4 blur-[32px]" : "-inset-0.5 blur-[4px]"
        )}
      />

      {/* Crisp Rotating Iridescent Rim */}
      <motion.div
        animate={{ rotate: 360, opacity: rimOpacity }}
        transition={{
          rotate: { duration: rimDuration, repeat: Infinity, ease: "linear" },
          opacity: { duration: 0.2 },
        }}
        style={{ background: rimGradient }}
        className={cn(
          "pointer-events-none absolute inset-0 rounded-full",
          isHero ? "p-[2.5px]" : "p-[1.5px]"
        )}
      >
        <div className="h-full w-full rounded-full bg-[#030407]" />
      </motion.div>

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
        {/* Top-Left Specular Glass Reflection */}
        <div
          className="pointer-events-none absolute top-[8%] left-[12%] h-[36%] w-[52%] -rotate-20 rounded-full"
          style={{
            background:
              "radial-gradient(ellipse at 38% 32%, rgba(255,255,255,0.14) 0%, rgba(255,255,255,0.03) 52%, transparent 74%)",
          }}
        />

        {/* Normalized 100x100 SVG Face Layer with 0.92 Inner-Face Factor */}
        <svg
          viewBox="0 0 100 100"
          className="relative z-10 h-full w-full overflow-visible"
        >
          <defs>
            <filter id="levi-glow" x="-40%" y="-40%" width="180%" height="180%">
              <feDropShadow
                dx="0"
                dy="0"
                stdDeviation={isHero ? "2.4" : "1"}
                floodColor="#ffffff"
                floodOpacity={state === "offline" ? "0" : "0.65"}
              />
            </filter>

            <mask
              id="levi-eye-mask"
              maskUnits="userSpaceOnUse"
              x="0"
              y="0"
              width="100"
              height="100"
            >
              <rect x="0" y="0" width="100" height="100" fill="white" />
              <motion.ellipse
                cx={33.5}
                rx={10}
                ry={7.5}
                fill="black"
                animate={{ cy: isHappy ? 63.5 : 75 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
              />
              <motion.ellipse
                cx={66.5}
                rx={10}
                ry={7.5}
                fill="black"
                animate={{ cy: isHappy ? 63.5 : 75 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
              />
            </mask>
          </defs>

          <g transform="translate(50 50) scale(0.92) translate(-50 -50)">
            <motion.g style={isHero ? { x: gazeX, y: gazeY } : undefined}>
              {/* Eyes */}
              <g filter="url(#levi-glow)">
                {laughPhase === "chevrons" ? (
                  <>
                    <motion.path
                      d="M 27.5 39 L 38.3 46 L 27.5 52.5"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={5}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      style={{ transformOrigin: "33.5px 46px" }}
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
                      style={{ transformOrigin: "66.5px 46px" }}
                      initial={{ scale: 0 }}
                      animate={{ scale: 1 }}
                      transition={{ duration: 0.12, ease: "easeOut" }}
                    />
                  </>
                ) : (
                  <g mask="url(#levi-eye-mask)">
                    <motion.rect
                      x={28}
                      width={11}
                      height={30}
                      rx={5.5}
                      fill="#FFFFFF"
                      style={{ transformOrigin: `33.5px ${activeCenterY}px` }}
                      animate={{
                        y: baseEyeY,
                        scaleY: effectiveScaleY,
                      }}
                      transition={{
                        y: { duration: 0.25, ease: "easeInOut" },
                        scaleY: {
                          duration:
                            laughPhase === "squash"
                              ? 0.08
                              : isBlinking
                                ? 0.11
                                : 0.25,
                          ease: "easeInOut",
                        },
                      }}
                    />
                    <motion.rect
                      x={61}
                      width={11}
                      height={30}
                      rx={5.5}
                      fill="#FFFFFF"
                      style={{ transformOrigin: `66.5px ${activeCenterY}px` }}
                      animate={{
                        y: baseEyeY,
                        scaleY: effectiveScaleY,
                      }}
                      transition={{
                        y: { duration: 0.25, ease: "easeInOut" },
                        scaleY: {
                          duration:
                            laughPhase === "squash"
                              ? 0.08
                              : isBlinking
                                ? 0.11
                                : 0.25,
                          ease: "easeInOut",
                        },
                      }}
                    />
                  </g>
                )}
              </g>

              {/* Mouth Area */}
              <g filter="url(#levi-glow)">
                <AnimatePresence mode="wait">
                  {isLaughing ? (
                    <motion.g
                      key="mouth-laugh"
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0, opacity: 0 }}
                      transition={{ duration: 0.15, ease: "easeOut" }}
                      style={{ transformOrigin: "50px 70px" }}
                    >
                      {laughTick === 0 ? (
                        <path
                          d="M 40 67 L 60 67 C 60 79, 40 79, 40 67 Z"
                          fill="#FFFFFF"
                        />
                      ) : (
                        <path
                          d="M 42 67 L 58 67 C 58 76.3, 42 76.3, 42 67 Z"
                          fill="#FFFFFF"
                        />
                      )}
                    </motion.g>
                  ) : state === "speaking" ? (
                    <motion.g
                      key="mouth-speaking"
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0, opacity: 0 }}
                      transition={{ duration: 0.15, ease: "easeOut" }}
                      style={{ transformOrigin: "50px 66px" }}
                    >
                      {talkingShape === "closed" ? (
                        <path
                          d="M 44.5 65 Q 50 68 55.5 65"
                          fill="none"
                          stroke="#FFFFFF"
                          strokeWidth={3}
                          strokeLinecap="round"
                        />
                      ) : talkingShape === "small" ? (
                        <ellipse cx={50} cy={66.5} rx={3.5} ry={2.5} fill="#FFFFFF" />
                      ) : talkingShape === "mid" ? (
                        <path
                          d="M 43 62.5 L 57 62.5 C 57 70.5, 43 70.5, 43 62.5 Z"
                          fill="#FFFFFF"
                        />
                      ) : talkingShape === "wide" ? (
                        <path
                          d="M 40.5 62 L 59.5 62 C 59.5 73.3, 40.5 73.3, 40.5 62 Z"
                          fill="#FFFFFF"
                        />
                      ) : (
                        <ellipse cx={50} cy={66} rx={4} ry={5} fill="#FFFFFF" />
                      )}
                    </motion.g>
                  ) : state === "thinking" ? (
                    <motion.path
                      key="mouth-thinking"
                      d="M 44.5 65 Q 50 66.5 55.5 65"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={2.6}
                      strokeLinecap="round"
                      initial={{ opacity: 0, scale: 0.7 }}
                      animate={{ opacity: 0.9, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.7 }}
                      transition={{ duration: 0.15, ease: "easeOut" }}
                      style={{ transformOrigin: "50px 65px" }}
                    />
                  ) : state === "listening" ? (
                    <motion.circle
                      key="mouth-listening"
                      cx={50}
                      cy={66}
                      r={4}
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={2.4}
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0, opacity: 0 }}
                      transition={{ duration: 0.15, ease: "easeOut" }}
                      style={{ transformOrigin: "50px 66px" }}
                    />
                  ) : isHappy ? (
                    <motion.path
                      key="mouth-happy"
                      d="M 44 68 Q 50 74 56 68"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={3.3}
                      strokeLinecap="round"
                      initial={{ opacity: 0, scale: 0.6 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.6 }}
                      transition={{ duration: 0.2, ease: "easeOut" }}
                      style={{ transformOrigin: "50px 68px" }}
                    />
                  ) : null}
                </AnimatePresence>
              </g>
            </motion.g>
          </g>
        </svg>
      </div>
    </motion.div>
  );
}
