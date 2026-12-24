"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { StageCard } from "@/components/layout/StageCard";
import { useRequestTrace, useHasSnapshot } from "@/components/panel/useRequestTrace";
import { NO_ENTRY_WARNING } from "@/engine/constants";
import { useMinWidth } from "@/hooks/useBreakpoint";
import { sequenceLayout } from "@/lib/sequenceLayout";
import { formatMs, traceRows, type TraceRow } from "@/lib/traceRows";
import { useAppStore } from "@/store/appStore";
import { useChaosStore } from "@/store/chaosStore";

/** The card's `id`, for the toggle's `aria-controls`. */
export const TRACE_CARD_ID = "trace-card";
/** How many requests the ‹ n/N › control walks: read requests 1 to N of the seeded sequence. */
export const TRACE_REQUESTS = 10;
/** Room kept between the card and what sits around it. */
const GAP = 12;
/** The zoom controls' margin from the canvas's edge (React Flow's panel margin) until they are measured. */
const FALLBACK_LEFT = 15;
/** The trace card and its toggle show from the `md` breakpoint (768 px) up. */
export const TRACE_MIN_WIDTH = 768;

export const NO_SNAPSHOT_MESSAGE = "Run the simulation or Analyze to see a traced request";

/**
 * Where the card sits in the canvas layer, measured from what is around it: its left edge lines up
 * with the zoom controls', its bottom is `GAP` above the highest of the zoom controls, the minimap
 * (when shown) and the chaos timeline (when shown), and its top stops `GAP` below the rail, so the
 * row list scrolls inside what is free. Written straight on the element (no state, no re-render),
 * and re-read when any of them changes size or moves. Returns the ref to put on the card.
 */
function useCardGeometry() {
  const card = useRef<HTMLDivElement>(null);
  const minimapVisible = useAppStore((s) => s.minimapVisible);
  const lanes = useChaosStore((s) => s.faults.length);
  useLayoutEffect(() => {
    const el = card.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const place = () => {
      const hostBox = host.getBoundingClientRect();
      const shown = (target: Element | null) => {
        const box = target?.getBoundingClientRect();
        return box && box.width > 0 && box.height > 0 ? box : null;
      };
      const controls = shown(host.querySelector(".react-flow__controls"));
      const around = [
        controls,
        shown(host.querySelector(".react-flow__minimap")),
        shown(host.querySelector('[data-testid="chaos-timeline"]')),
      ].filter((box): box is DOMRect => box !== null);
      const highest = Math.min(...around.map((box) => box.top));
      const rail = shown(document.querySelector('[data-testid="stage-rail"]'));
      const bottom = around.length > 0 ? hostBox.bottom - highest + GAP : GAP;
      const top = rail ? rail.bottom - hostBox.top + GAP : GAP;
      el.style.left = `${controls ? controls.left - hostBox.left : FALLBACK_LEFT}px`;
      el.style.bottom = `${bottom}px`;
      el.style.maxHeight = `${Math.max(0, hostBox.height - top - bottom)}px`;
    };
    place();
    const frame = requestAnimationFrame(place);
    const resize = new ResizeObserver(place);
    // The canvas resizing (the window) and the rail resizing (it collapses to icons under 1280 px).
    // The minimap and the timeline come and go with `minimapVisible` and `lanes`, which re-run this.
    resize.observe(host);
    const rail = document.querySelector('[data-testid="stage-rail"]');
    if (rail) resize.observe(rail);
    // The timeline moves without resizing when the dock opens or closes (`--stage-inset-bottom`).
    const layer = host.closest("[style*='--stage-inset']");
    const mutation = new MutationObserver(place);
    if (layer) mutation.observe(layer, { attributes: true, attributeFilter: ["style"] });
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
    };
  }, [minimapVisible, lanes]);
  return card;
}

/**
 * The trace card (redesign phase 2, slice 2): one sampled read request of the last run or Analyze,
 * hop by hop, over the canvas at the bottom-left. A stage card (`data-stage-card`), so tap-add, a
 * drop and Fit View keep clear of it. Closed by default, below 768 px not rendered at all.
 */
export function TraceCard() {
  const open = useAppStore((s) => s.traceCardOpen);
  const wide = useMinWidth(TRACE_MIN_WIDTH);
  return open && wide ? <OpenTraceCard /> : null;
}

function OpenTraceCard() {
  // The request's number, 0-based: 1/10 when the card opens, because opening mounts it anew.
  const [index, setIndex] = useState(0);
  const hasSnapshot = useHasSnapshot();
  const card = useCardGeometry();
  const { traced, failed } = useRequestTrace({
    cls: "read",
    index,
    enabled: hasSnapshot,
    counter: card,
  });

  const layout = useMemo(
    () => (traced ? sequenceLayout(traced.trace, traced.labels) : null),
    [traced],
  );
  const rows = useMemo(
    () => (layout && traced ? traceRows(layout, traced.labels, "read") : []),
    [layout, traced],
  );
  const ready = hasSnapshot && traced !== null && layout !== null;
  const noEntry =
    ready && traced.trace.events.length === 0 && traced.trace.warnings.includes(NO_ENTRY_WARNING);
  const showTotal = ready && !noEntry;

  return (
    <StageCard
      id={TRACE_CARD_ID}
      ref={card}
      testId="trace-card"
      role="region"
      ariaLabel="Traced request"
      // Placed by `useCardGeometry` (left, bottom and max-height are written on the element)
      className="absolute z-10 flex min-h-0 w-[320px] max-w-[calc(100%-30px)] flex-col overflow-hidden"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800 px-3 py-2">
        <span className="text-xs font-semibold text-zinc-100">Traced request</span>
        {showTotal && (
          <span
            data-testid="trace-total"
            data-total-ms={traced.trace.totalMs}
            className="font-mono text-[11px] text-zinc-300"
          >
            {formatMs(traced.trace.totalMs)}
          </span>
        )}
        <div role="group" aria-label="Request number" className="ml-auto flex items-center gap-1">
          <StepButton
            label="Previous request"
            glyph="‹"
            disabled={!ready || noEntry || index === 0}
            onClick={() => setIndex((i) => i - 1)}
          />
          <span
            data-testid="trace-index"
            className="min-w-[34px] text-center font-mono text-[11px] tabular-nums text-zinc-300"
          >
            {index + 1}/{TRACE_REQUESTS}
          </span>
          <StepButton
            label="Next request"
            glyph="›"
            disabled={!ready || noEntry || index === TRACE_REQUESTS - 1}
            onClick={() => setIndex((i) => i + 1)}
          />
        </div>
      </div>

      {!hasSnapshot ? (
        <p data-testid="trace-empty" className="px-3 py-3 text-[11px] text-zinc-400">
          {NO_SNAPSHOT_MESSAGE}
        </p>
      ) : failed ? (
        <p className="px-3 py-3 text-[11px]" style={{ color: "var(--sf-err)" }}>
          The trace failed. See the console for details.
        </p>
      ) : !ready ? (
        <p className="px-3 py-3 text-[11px] text-zinc-400">Tracing…</p>
      ) : noEntry ? (
        <p data-testid="trace-no-entry" className="px-3 py-3 text-[11px] text-zinc-300">
          {NO_ENTRY_WARNING}
        </p>
      ) : rows.length === 0 ? (
        <p className="px-3 py-3 text-[11px] text-zinc-400">This request makes no calls.</p>
      ) : (
        <ol
          data-testid="trace-rows"
          aria-label="Hops of the request"
          className="min-h-0 flex-1 overflow-y-auto py-1"
        >
          {rows.map((row) => (
            <Row key={row.key} row={row} />
          ))}
        </ol>
      )}
    </StageCard>
  );
}

function StepButton({
  label,
  glyph,
  disabled,
  onClick,
}: {
  label: string;
  glyph: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-6 w-6 items-center justify-center rounded-md text-sm leading-none text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 disabled:hover:bg-transparent"
    >
      <span aria-hidden>{glyph}</span>
    </button>
  );
}

const RESULT_COLOR: Record<TraceRow["tone"], string> = {
  hit: "var(--sf-ink)",
  miss: "var(--sf-muted)",
  error: "var(--sf-err)",
  neutral: "var(--sf-muted)",
};

function Row({ row }: { row: TraceRow }) {
  return (
    <li
      data-trace-row=""
      data-kind={row.kind}
      data-n={row.n}
      data-at={row.at}
      data-hit={row.hit ? "true" : undefined}
      title={row.round}
      className="flex items-center gap-2 px-3 py-1 text-[11px]"
      style={row.hit ? { background: "var(--sf-accent-soft)" } : undefined}
    >
      <span
        data-trace-circle=""
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold"
        style={{
          background: row.kind === "response" ? "var(--sf-resp)" : "var(--sf-req)",
          color: "var(--sf-accent-ink)",
        }}
      >
        {row.n}
      </span>
      <span data-trace-route="" className="min-w-0 flex-1 truncate text-zinc-200">
        {row.route}
      </span>
      <span
        data-trace-result=""
        className={`shrink-0 font-mono text-[10px] ${row.tone === "hit" || row.tone === "error" ? "font-semibold" : ""}`}
        style={{ color: RESULT_COLOR[row.tone] }}
      >
        {row.result}
      </span>
      <span
        data-trace-time=""
        className="w-[52px] shrink-0 text-right font-mono text-[10px] text-zinc-300"
      >
        {row.time}
      </span>
    </li>
  );
}
