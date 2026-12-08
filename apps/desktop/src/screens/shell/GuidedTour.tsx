import { Button } from "@vault/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { PageId } from "./nav.js";
import { TOUR_STEPS, type TourStep } from "./tourSteps.js";

/**
 * A guided tour of the app: dims the screen, spotlights one control at a time
 * and explains it. Each step can be set up right away ("Set this up" opens the
 * page and parks the tour as a "Resume tour" button) or skipped.
 *
 * Starts by itself the first time someone signs in on this device, and again
 * from Settings (window event `vault:start-tour`).
 */

const KEY = "guided-tour";
type Saved = { state: "done" } | { state: "paused"; step: number };

function load(): Saved | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Saved) : null;
  } catch {
    return null;
  }
}

function save(v: Saved): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // Not remembered; the tour may show again next time.
  }
}

export function startTour(): void {
  window.dispatchEvent(new Event("vault:start-tour"));
}

const PAD = 6;
const CARD_W = 340;
const GAP = 14;

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

function findTarget(step: TourStep): HTMLElement | null {
  if (!step.target) return null;
  // The same control can exist twice (sidebar and phone tabs); use the visible one.
  const all = document.querySelectorAll<HTMLElement>(`[data-tour="${step.target}"]`);
  return (
    Array.from(all).find((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }) ?? null
  );
}

/** Card placement: right of the spotlight, else below, else above, else centred. */
function placeCard(rect: Rect | null, cardH: number): CSSProperties {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampTop = (t: number) => Math.max(GAP, Math.min(t, vh - cardH - GAP));
  const clampLeft = (l: number) => Math.max(GAP, Math.min(l, vw - CARD_W - GAP));
  if (!rect) return { top: clampTop((vh - cardH) / 2), left: clampLeft((vw - CARD_W) / 2) };
  if (rect.left + rect.width + GAP + CARD_W + GAP <= vw) {
    return { top: clampTop(rect.top), left: rect.left + rect.width + GAP };
  }
  if (rect.top + rect.height + GAP + cardH + GAP <= vh) {
    return { top: rect.top + rect.height + GAP, left: clampLeft(rect.left) };
  }
  if (rect.top - GAP - cardH >= GAP) {
    return { top: rect.top - GAP - cardH, left: clampLeft(rect.left) };
  }
  return { top: clampTop((vh - cardH) / 2), left: clampLeft((vw - CARD_W) / 2) };
}

export function GuidedTour({ onNavigate }: { onNavigate: (p: PageId) => void }) {
  const [step, setStep] = useState<number | null>(null);
  const [paused, setPaused] = useState<number | null>(() => {
    const saved = load();
    return saved?.state === "paused" ? saved.step : null;
  });
  const [rect, setRect] = useState<Rect | null>(null);
  const [cardH, setCardH] = useState(220);
  const cardRef = useRef<HTMLDivElement>(null);

  const current = step === null ? null : TOUR_STEPS[step]!;
  const total = TOUR_STEPS.length;

  const finish = useCallback(() => {
    save({ state: "done" });
    setStep(null);
    setPaused(null);
  }, []);

  const go = useCallback(
    (i: number) => {
      if (i < 0) return;
      if (i >= total) return finish();
      const s = TOUR_STEPS[i]!;
      if (s.page) onNavigate(s.page);
      setStep(i);
    },
    [total, finish, onNavigate],
  );

  // First sign-in on this device: start once no other dialog (device
  // approval, an update prompt…) is on screen, so the tour never covers one.
  useEffect(() => {
    if (load()) return;
    const t = setInterval(() => {
      if (document.querySelector('[aria-modal="true"]:not(.tour-card), [role="alertdialog"]')) return;
      clearInterval(t);
      go(0);
    }, 800);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);

  useEffect(() => {
    const start = () => {
      setPaused(null);
      go(0);
    };
    window.addEventListener("vault:start-tour", start);
    return () => window.removeEventListener("vault:start-tour", start);
  }, [go]);

  // Track the highlighted control: after page changes, on resize and scroll.
  useLayoutEffect(() => {
    if (!current) return;
    let frame = 0;
    const measure = () => {
      const el = findTarget(current);
      if (!el) return setRect(null);
      const r = el.getBoundingClientRect();
      setRect({ top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 });
    };
    // The page may still be rendering after navigation; measure again shortly.
    const el = findTarget(current);
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    measure();
    const t = setTimeout(measure, 120);
    const onChange = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    window.addEventListener("resize", onChange);
    window.addEventListener("scroll", onChange, true);
    return () => {
      clearTimeout(t);
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onChange);
      window.removeEventListener("scroll", onChange, true);
    };
  }, [current]);

  useLayoutEffect(() => {
    if (cardRef.current) setCardH(cardRef.current.offsetHeight);
  }, [step, rect]);

  useEffect(() => {
    if (current) cardRef.current?.querySelector<HTMLButtonElement>("[data-tour-primary]")?.focus();
  }, [current]);

  useEffect(() => {
    if (step === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish();
      else if (e.key === "ArrowRight") go(step + 1);
      else if (e.key === "ArrowLeft") go(step - 1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [step, go, finish]);

  if (paused !== null && step === null) {
    return createPortal(
      <button
        type="button"
        className="tour-resume"
        onClick={() => {
          setPaused(null);
          go(paused + 1);
        }}
      >
        Resume tour · {Math.min(paused + 2, total)} of {total}
      </button>,
      document.body,
    );
  }
  if (!current || step === null) return null;

  const setUp = () => {
    save({ state: "paused", step });
    setPaused(step);
    setStep(null);
    if (current.setup) onNavigate(current.setup.page);
  };

  const spot: CSSProperties = rect
    ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height }
    : { top: window.innerHeight / 2, left: window.innerWidth / 2, width: 0, height: 0 };

  return createPortal(
    <div className="tour-layer">
      {/* Clicks outside the card are caught here, so the tour stays in charge. */}
      <div className="tour-catcher" onClick={(e) => e.stopPropagation()} />
      <div className="tour-spot" style={spot} data-empty={rect ? undefined : "true"} aria-hidden="true" />
      <div
        ref={cardRef}
        className="tour-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        style={{ width: CARD_W, ...placeCard(rect, cardH) }}
      >
        <div className="tour-progress" aria-hidden="true">
          <div style={{ width: `${((step + 1) / total) * 100}%` }} />
        </div>
        <div className="tour-count">
          Step {step + 1} of {total}
        </div>
        <h2 id="tour-title" className="tour-title">
          {current.title}
        </h2>
        <div id="tour-body" className="tour-body">
          {current.body.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
        <div className="tour-actions">
          {step > 0 && (
            <Button variant="ghost" onClick={() => go(step - 1)}>
              Back
            </Button>
          )}
          <span style={{ flex: 1 }} />
          {current.setup && (
            <Button variant="secondary" onClick={setUp}>
              {current.setup.label}
            </Button>
          )}
          <Button data-tour-primary="" variant="primary" onClick={() => go(step + 1)}>
            {step === total - 1 ? "Finish" : step === 0 ? "Start the tour" : "Next"}
          </Button>
        </div>
        {step < total - 1 && (
          <button type="button" className="tour-skip" onClick={finish}>
            Skip the tour
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
