import type { SequenceLayout } from "@/lib/sequenceLayout";

/**
 * The trace card's rows (redesign phase 2, slice 2): one per arrow of `sequenceLayout`, in its
 * order, with the result label of each. Pure: the card only draws what comes out of here.
 *
 * - A call into a cache that has a hit/miss mark is HIT or MISS; any other call is READ or WRITE
 *   (the traced class), with ", retry k" for the k-th retry; an async call is ASYNC; a response is
 *   OK, or ERROR when its call failed. The engine models no HTTP method or status, so none is shown.
 * - The time is the arrow's `at`, cumulative since the request started; a call's round trip is
 *   kept apart (the row's title).
 */

export interface TraceRow {
  /** Unique within the trace (the arrows have no id of their own). */
  key: string;
  kind: "call" | "response" | "async";
  /** The call's number in start order; a response repeats its call's. */
  n: number;
  /** Ms since the request started, as the Flow tab's `data-at`. */
  at: number;
  /** "{from label} → {to label}": a response goes from the callee back to the caller. */
  route: string;
  /** HIT, MISS, READ, WRITE (", retry k"), ASYNC, OK or ERROR. */
  result: string;
  /** How the card paints the result: a hit is highlighted, an error is the error color. */
  tone: "hit" | "miss" | "error" | "neutral";
  /** A call into a cache that hit. */
  hit: boolean;
  /** The call's outcome (async: true). */
  ok: boolean;
  /** `at`, formatted. */
  time: string;
  /** A call's round trip (what the callee did included), raw and formatted. */
  ms?: number;
  round?: string;
}

/** Ms as the Flow tab shows them: one decimal under 10 ms, whole ms from there, a dash if not finite. */
export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

export function traceRows(
  layout: SequenceLayout,
  labels: Readonly<Record<string, string>>,
  cls: "read" | "write",
): TraceRow[] {
  const label = (id: string) => labels[id] ?? id;
  const markOf = new Map(layout.marks.map((m) => [m.n, m]));
  return layout.arrows.map((a) => {
    // A response repeats its call's number, so it finds the call's mark too: only a call row uses it.
    const mark = markOf.get(a.n);
    let result: string;
    let tone: TraceRow["tone"] = "neutral";
    if (a.kind === "response") {
      result = a.ok ? "OK" : "ERROR";
      if (!a.ok) tone = "error";
    } else if (a.kind === "async") {
      result = "ASYNC";
    } else if (mark) {
      result = mark.hit ? "HIT" : "MISS";
      tone = mark.hit ? "hit" : "miss";
    } else {
      result = cls === "read" ? "READ" : "WRITE";
      if (a.attempt > 0) result += `, retry ${a.attempt}`;
    }
    const row: TraceRow = {
      key: `${a.kind}-${a.n}`,
      kind: a.kind,
      n: a.n,
      at: a.at,
      route: `${label(a.from)} → ${label(a.to)}`,
      result,
      tone,
      hit: a.kind === "call" && mark?.hit === true,
      ok: a.ok,
      time: formatMs(a.at),
    };
    if (a.kind === "call" && a.ms !== undefined) {
      row.ms = a.ms;
      row.round = formatMs(a.ms);
    }
    return row;
  });
}
