import type { SequenceLayout } from "@/lib/sequenceLayout";

/**
 * The trace card's rows (redesign phase 2, slice 2): the arrows and marks of
 * one request's `sequenceLayout`, as one row per arrow, in order. Pure.
 */

export interface TraceRow {
  kind: "call" | "response" | "async";
  /** Number of the call; a response repeats its call's. */
  n: number;
  /** When it left (call, async) or came back (response), ms since the request started. */
  at: number;
  /** "{from label} → {to label}". */
  route: string;
  edgeId: string;
  /** A call's round trip in ms (what the callee did included). */
  roundTripMs?: number;
  /** A call into a cache that hit. */
  hit: boolean;
  /** The arrow's outcome (a failed call and its response are not ok). */
  ok: boolean;
  /** HIT, MISS, READ, WRITE, ASYNC, OK or ERROR, with ", retry k" on a retried call. */
  label: string;
}

/** Short ms label: one decimal under 10 ms, whole ms above. */
export function formatTotalMs(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

export function traceRows(layout: SequenceLayout, cls: "read" | "write"): TraceRow[] {
  const labelOf = new Map(layout.lifelines.map((l) => [l.nodeId, l.label]));
  // Every arrow's ends are lifelines, and a lifeline's label already falls back to the node id.
  const name = (id: string) => labelOf.get(id)!;
  const markOf = new Map(layout.marks.map((m) => [m.n, m]));

  return layout.arrows.map((a) => {
    const mark = a.kind === "call" ? markOf.get(a.n) : undefined;
    let label: string;
    if (a.kind === "response") label = a.ok ? "OK" : "ERROR";
    else if (a.kind === "async") label = "ASYNC";
    else {
      label = mark ? (mark.hit ? "HIT" : "MISS") : cls === "read" ? "READ" : "WRITE";
      if (a.attempt > 0) label += `, retry ${a.attempt}`;
    }
    return {
      kind: a.kind,
      n: a.n,
      at: a.at,
      route: `${name(a.from)} → ${name(a.to)}`,
      edgeId: a.edgeId,
      roundTripMs: a.kind === "call" ? a.ms : undefined,
      hit: mark?.hit === true,
      ok: a.ok,
      label,
    };
  });
}
