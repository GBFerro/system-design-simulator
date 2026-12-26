"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { StageCard } from "@/components/layout/StageCard";
import { useRequestTrace } from "@/components/panel/useRequestTrace";
import { NO_ENTRY_WARNING } from "@/engine/constants";
import { useIsMobile } from "@/hooks/useBreakpoint";
import { sequenceLayout } from "@/lib/sequenceLayout";
import { formatTotalMs, traceRows, type TraceRow } from "@/lib/traceRows";
import { useAppStore } from "@/store/appStore";
import { useChaosStore } from "@/store/chaosStore";
import { useRuntimeStore } from "@/store/runtimeStore";

/** `aria-controls` of the toggle: the card's id. */
export const TRACE_CARD_ID = "trace-card";
/** The requests the card steps through (‹ n/N ›): read requests 1 to N, indexes 0 to N - 1. */
export const TRACE_REQUESTS = 10;
/** Message without a snapshot: the card asks for no trace. */
export const TRACE_EMPTY_MESSAGE = "Run the simulation or Analyze to see a traced request";

/**
 * Wide enough for the route, the result and the time of a row, and narrow enough to end before the
 * dock (`DOCK_LEFT` = 238) when it starts at the zoom controls (15 px in).
 */
const CARD_WIDTH = 216;
/** Room kept between the card and what it stacks against (the rail above, the controls below). */
const GAP = 12;
/** Where the card starts when the zoom controls are not there to read. */
const FALLBACK_LEFT = 15;

interface Place {
  left: number;
  bottom: number;
  maxHeight: number;
}

/**
 * Where the card sits in `host` (the canvas layer it floats over): its left edge on the zoom
 * controls', its bottom `GAP` above the highest of the controls, the minimap (when shown) and the
 * chaos timeline (when shown), its top `GAP` under the rail. Read from their boxes and kept up to
 * date by observers: a box resizing (a minimap or timeline opening or growing, the rail folding,
 * the window), and the stage's inset variables (the dock opening moves the timeline without
 * resizing it).
 */
function usePlace(card: HTMLElement | null, watch: readonly unknown[]): Place | null {
  const [place, setPlace] = useState<Place | null>(null);
  useLayoutEffect(() => {
    const host = card?.offsetParent;
    if (!card || !(host instanceof HTMLElement)) return;
    const box = (selector: string) => {
      const el = document.querySelector(selector);
      return el ? { el, rect: el.getBoundingClientRect() } : null;
    };
    const measure = () => {
      const area = host.getBoundingClientRect();
      const controls = box(".react-flow__controls");
      const tops = [
        controls,
        box(".react-flow__minimap"),
        box('[data-testid="chaos-timeline"]'),
      ].flatMap((b) => (b ? [b.rect.top] : []));
      const stackTop = tops.length > 0 ? Math.min(...tops) : area.bottom;
      const railBottom = box('[data-testid="stage-rail"]')?.rect.bottom ?? area.top;
      const next: Place = {
        left: controls ? controls.rect.left - area.left : FALLBACK_LEFT,
        bottom: area.bottom - stackTop + GAP,
        maxHeight: Math.max(0, stackTop - GAP - (railBottom + GAP)),
      };
      setPlace((prev) =>
        prev &&
        prev.left === next.left &&
        prev.bottom === next.bottom &&
        prev.maxHeight === next.maxHeight
          ? prev
          : next,
      );
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(host);
    for (const selector of [
      ".react-flow__controls",
      ".react-flow__minimap",
      '[data-testid="chaos-timeline"]',
      '[data-testid="stage-rail"]',
    ]) {
      const el = document.querySelector(selector);
      if (el) resize.observe(el);
    }
    const vars = host.closest('[style*="--stage-inset"]');
    const mutation = new MutationObserver(measure);
    if (vars) mutation.observe(vars, { attributes: true, attributeFilter: ["style"] });
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
    // `watch`: what makes an element to observe appear or go (the minimap, the timeline)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card, ...watch]);
  return place;
}

/** One hop of the request: a numbered circle, the route, the result and when it happened. */
function Row({ row }: { row: TraceRow }) {
  return (
    <li
      data-trace-row=""
      data-kind={row.kind}
      data-n={row.n}
      data-at={row.at}
      data-hit={String(row.hit)}
      title={
        row.roundTripMs !== undefined ? `Round trip ${formatTotalMs(row.roundTripMs)}` : undefined
      }
      className="flex items-center gap-2 px-2.5 py-1"
      style={row.hit ? { background: "var(--sf-accent-soft)" } : undefined}
    >
      <span
        data-trace-circle=""
        className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[10px] font-semibold leading-none"
        style={{
          background: row.kind === "response" ? "var(--sf-resp)" : "var(--sf-req)",
          color: "var(--sf-accent-ink)",
        }}
      >
        {row.n}
      </span>
      <span className="min-w-0 flex-1">
        <span data-trace-route="" className="block truncate text-[11px] text-zinc-100">
          {row.route}
        </span>
        <span className="flex items-baseline justify-between gap-2">
          <span
            data-trace-label=""
            className={`text-[10px] font-medium ${row.hit ? "font-semibold" : ""}`}
            style={{
              color: row.kind === "response" && !row.ok ? "var(--sf-err)" : "var(--sf-soft)",
            }}
          >
            {row.label}
          </span>
          <span data-trace-at="" className="shrink-0 font-mono text-[10px] text-zinc-400">
            {formatTotalMs(row.at)}
          </span>
        </span>
      </span>
    </li>
  );
}

const STEP_BUTTON =
  "flex h-5 w-5 items-center justify-center rounded text-[13px] leading-none text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent";

/** The open card: its own request number and its own trace (`useRequestTrace`, read requests). */
function OpenTraceCard() {
  const [index, setIndex] = useState(0);
  // No snapshot, no trace: an unrun design has no times to show.
  const hasSnapshot = useRuntimeStore((s) => s.latest !== null);
  const { traced, failed, tracesRef } = useRequestTrace({
    cls: "read",
    index,
    enabled: hasSnapshot,
  });

  // The card's element: the hook writes `data-traces` on it, and this writes `data-traced`
  // (the traces that came back, for tests that wait for one).
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const cardRef = useCallback(
    (node: HTMLDivElement | null) => {
      tracesRef.current = node;
      setEl(node);
    },
    [tracesRef],
  );
  const completed = useRef(0);
  useEffect(() => {
    if (!traced) return;
    completed.current++;
    el?.setAttribute("data-traced", String(completed.current));
  }, [traced, el]);

  const minimap = useAppStore((s) => s.minimapVisible);
  const timeline = useChaosStore((s) => s.faults.length > 0);
  const place = usePlace(el, [minimap, timeline]);

  const layout = useMemo(
    () => (traced ? sequenceLayout(traced.trace, traced.labels) : null),
    [traced],
  );
  const rows = useMemo(() => (layout ? traceRows(layout, "read") : []), [layout]);
  const noEntry =
    traced?.trace.events.length === 0 && traced.trace.warnings.includes(NO_ENTRY_WARNING);

  const style: CSSProperties = place
    ? { left: place.left, bottom: place.bottom, maxHeight: place.maxHeight }
    : { left: FALLBACK_LEFT, bottom: 0, visibility: "hidden" };

  let body;
  if (!hasSnapshot) {
    body = (
      <p data-testid="trace-empty" className="px-2.5 py-2 text-[11px] text-zinc-400">
        {TRACE_EMPTY_MESSAGE}
      </p>
    );
  } else if (failed) {
    body = (
      <p className="px-2.5 py-2 text-[11px]" style={{ color: "var(--sf-err)" }}>
        The trace failed. See the console for details.
      </p>
    );
  } else if (!traced) {
    body = <p className="px-2.5 py-2 text-[11px] text-zinc-400">Tracing…</p>;
  } else if (noEntry) {
    body = (
      <p data-testid="trace-no-entry" className="px-2.5 py-2 text-[11px] text-amber-300">
        {NO_ENTRY_WARNING}
      </p>
    );
  } else if (rows.length === 0) {
    body = <p className="px-2.5 py-2 text-[11px] text-zinc-400">This request makes no calls.</p>;
  } else {
    body = (
      <ol
        data-testid="trace-rows"
        aria-label="Hops of the traced request"
        className="min-h-0 flex-1 divide-y divide-zinc-800 overflow-y-auto"
      >
        {rows.map((row, i) => (
          <Row key={i} row={row} />
        ))}
      </ol>
    );
  }

  const showTotal = traced?.timed === true && !noEntry && !failed;
  return (
    <StageCard
      testId="trace-card"
      id={TRACE_CARD_ID}
      ref={cardRef}
      dataAttrs={{ "data-traces": "0" }}
      role="region"
      ariaLabel="Traced request"
      className="absolute z-10 hidden flex-col overflow-hidden md:flex"
      style={{ width: CARD_WIDTH, ...style }}
    >
      <div className="shrink-0 border-b border-zinc-800 px-2.5 py-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-[11px] font-semibold text-zinc-100">Traced request</h2>
          {showTotal && (
            <span
              data-testid="trace-total"
              data-total-ms={traced.trace.totalMs}
              className="font-mono text-[11px] font-semibold text-zinc-100"
            >
              {formatTotalMs(traced.trace.totalMs)}
            </span>
          )}
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <span className="text-[10px] text-zinc-400">Read request</span>
          <div role="group" aria-label="Request number" className="flex items-center gap-0.5">
            <button
              type="button"
              aria-label="Previous request"
              className={STEP_BUTTON}
              disabled={index === 0}
              onClick={() => setIndex((i) => i - 1)}
            >
              ‹
            </button>
            <span
              data-testid="trace-request"
              aria-live="polite"
              className="min-w-[2.25rem] text-center font-mono text-[10px] text-zinc-300"
            >
              {index + 1}/{TRACE_REQUESTS}
            </span>
            <button
              type="button"
              aria-label="Next request"
              className={STEP_BUTTON}
              disabled={index === TRACE_REQUESTS - 1}
              onClick={() => setIndex((i) => i + 1)}
            >
              ›
            </button>
          </div>
        </div>
      </div>
      {body}
    </StageCard>
  );
}

/** The trace card over the canvas: from 768 px up, while its toggle has it open. */
export function TraceCard() {
  const open = useAppStore((s) => s.traceVisible);
  const mobile = useIsMobile();
  return open && !mobile ? <OpenTraceCard /> : null;
}
