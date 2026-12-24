import { describe, expect, it } from "vitest";
import type { RequestTrace, TraceEvent } from "@/engine/types";
import { sequenceLayout } from "@/lib/sequenceLayout";
import { formatMs, traceRows } from "@/lib/traceRows";

/** The trace card's rows (redesign phase 2, slice 2, criteria 16 and 17): one per sequence arrow. */

const call = (
  from: string,
  to: string,
  t0: number,
  t1: number,
  opts: { ok?: boolean; attempt?: number } = {},
): TraceEvent => ({
  type: "call",
  edgeId: `${from}-${to}`,
  from,
  to,
  step: 1,
  t0,
  t1,
  ok: opts.ok ?? true,
  attempt: opts.attempt ?? 0,
});
const asyncCall = (from: string, to: string, t0: number): TraceEvent => ({
  type: "async",
  edgeId: `${from}-${to}`,
  from,
  to,
  step: 2,
  t0,
});
const cache = (nodeId: string, hit: boolean, viaFailure = false): TraceEvent => ({
  type: "cache",
  nodeId,
  hit,
  viaFailure,
});
const trace = (events: TraceEvent[], cls: "read" | "write" = "read"): RequestTrace => ({
  cls,
  ok: true,
  totalMs: 0,
  events,
});

const LABELS = {
  lb: "Load Balancer",
  app: "App Server",
  cache: "Cache / Redis",
  db: "NoSQL Database",
  mon: "Monitoring",
};

const rowsOf = (events: TraceEvent[], cls: "read" | "write" = "read") =>
  traceRows(sequenceLayout(trace(events, cls), LABELS), LABELS, cls);

/** A read that misses the cache: lb -> app; app -> cache (miss); app -> db; app -> mon (async). */
const MISS_READ: TraceEvent[] = [
  call("lb", "app", 0, 40),
  call("app", "cache", 2, 6),
  cache("cache", false),
  call("app", "db", 6, 36),
  asyncCall("app", "mon", 36),
];

describe("formatMs", () => {
  it("one decimal under 10 ms, whole ms from 10", () => {
    expect(formatMs(0)).toBe("0.0 ms");
    expect(formatMs(2.34)).toBe("2.3 ms");
    expect(formatMs(9.96)).toBe("10.0 ms");
    expect(formatMs(10)).toBe("10 ms");
    expect(formatMs(10.4)).toBe("10 ms");
    expect(formatMs(123.6)).toBe("124 ms");
  });

  it("a number that is not finite is a dash", () => {
    expect(formatMs(Number.NaN)).toBe("—");
    expect(formatMs(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("traceRows", () => {
  it("one row per arrow of the layout, in the same order, with its kind, number and time", () => {
    const layout = sequenceLayout(trace(MISS_READ), LABELS);
    const rows = traceRows(layout, LABELS, "read");
    expect(rows).toHaveLength(layout.arrows.length);
    expect(rows.map((r) => [r.kind, r.n, r.at])).toEqual(
      layout.arrows.map((a) => [a.kind, a.n, a.at]),
    );
    // a response repeats its call's number; start order numbers the calls
    expect(rows.map((r) => `${r.kind}${r.n}`)).toEqual([
      "call1",
      "call2",
      "response2",
      "call3",
      "response3",
      "async4",
      "response1",
    ]);
  });

  it("the route is the label of the arrow's start, an arrow, the label of its end; an unknown id stays an id", () => {
    const rows = rowsOf(MISS_READ);
    expect(rows[0].route).toBe("Load Balancer → App Server");
    // a response goes from the callee back to the caller
    expect(rows[2].route).toBe("Cache / Redis → App Server");
    const unnamed = traceRows(sequenceLayout(trace(MISS_READ)), {}, "read");
    expect(unnamed[0].route).toBe("lb → app");
  });

  it("the time column is the arrow's cumulative time, as the Flow tab formats it", () => {
    const rows = rowsOf(MISS_READ);
    expect(rows.map((r) => r.time)).toEqual([
      "0.0 ms",
      "2.0 ms",
      "6.0 ms",
      "6.0 ms",
      "36 ms",
      "36 ms",
      "40 ms",
    ]);
  });

  it("only a call carries its round trip, raw and formatted; a response and an async call carry none", () => {
    const rows = rowsOf(MISS_READ);
    expect(rows[0].ms).toBe(40);
    expect(rows[1].ms).toBe(4);
    expect(rows[3].ms).toBe(30);
    expect(rows[0].round).toBe("40 ms");
    expect(rows[1].round).toBe("4.0 ms");
    expect(rows[3].round).toBe("30 ms");
    for (const i of [2, 4, 5, 6]) {
      expect(rows[i].ms, `row ${i}`).toBeUndefined();
      expect(rows[i].round, `row ${i}`).toBeUndefined();
    }
  });

  it("a call arrow with no round trip, or a response that has one, carries no title", () => {
    // (the layout always sets `ms` on a call, but its type allows both: the rows follow the kind)
    const arrow = (kind: "call" | "response", ms?: number) => ({
      kind,
      n: 1,
      edgeId: "e",
      from: "a",
      to: "b",
      x1: 0,
      x2: 1,
      y: 0,
      ok: true,
      ms,
      at: 3,
      attempt: 0,
    });
    const layout = {
      lifelines: [],
      arrows: [arrow("call"), arrow("response", 5), arrow("call", 5)],
      marks: [],
      width: 0,
      height: 0,
    };
    const rows = traceRows(layout, {}, "read");
    expect(rows[0].ms).toBeUndefined();
    expect(rows[0].round).toBeUndefined();
    expect(rows[1].ms).toBeUndefined();
    expect(rows[1].round).toBeUndefined();
    expect(rows[2].ms).toBe(5);
    expect(rows[2].round).toBe("5.0 ms");
  });

  it("a call into a cache with a mark is HIT or MISS, the response after it OK", () => {
    const hit = rowsOf([call("app", "cache", 0, 2), cache("cache", true)]);
    expect(hit.map((r) => r.result)).toEqual(["HIT", "OK"]);
    expect(hit[0].hit).toBe(true);
    expect(hit[0].tone).toBe("hit");
    const miss = rowsOf(MISS_READ);
    expect(miss[1].result).toBe("MISS");
    expect(miss[1].hit).toBe(false);
    expect(miss[1].tone).toBe("miss");
    // a miss because the cache call failed is still a MISS
    const failed = rowsOf([call("app", "cache", 0, 2, { ok: false }), cache("cache", false, true)]);
    expect(failed.map((r) => r.result)).toEqual(["MISS", "ERROR"]);
  });

  it("only the hit row is a hit: a call into a cache without a mark, or a response, is not", () => {
    const rows = rowsOf([
      call("app", "cache", 0, 2),
      cache("cache", true),
      call("app", "db", 2, 9),
    ]);
    expect(rows.map((r) => r.hit)).toEqual([true, false, false, false]);
    const bare = rowsOf([call("app", "cache", 0, 2)]); // no cache event: a plain call
    expect(bare[0].result).toBe("READ");
    expect(bare[0].hit).toBe(false);
  });

  it("any other call is READ or WRITE, the class that was traced", () => {
    const read = rowsOf([call("app", "db", 0, 5)], "read");
    expect(read[0].result).toBe("READ");
    expect(read[0].tone).toBe("neutral");
    const write = rowsOf([call("app", "db", 0, 5)], "write");
    expect(write[0].result).toBe("WRITE");
  });

  it("a retried call adds ', retry k' with its attempt number", () => {
    const rows = rowsOf([
      call("app", "db", 0, 5, { ok: false, attempt: 0 }),
      call("app", "db", 5, 9, { attempt: 1 }),
      call("app", "db", 9, 12, { attempt: 2 }),
    ]);
    const calls = rows.filter((r) => r.kind === "call");
    expect(calls.map((r) => r.result)).toEqual(["READ", "READ, retry 1", "READ, retry 2"]);
    // a response is OK or ERROR only, whatever its attempt
    expect(rows.filter((r) => r.kind === "response").map((r) => r.result)).toEqual([
      "ERROR",
      "OK",
      "OK",
    ]);
  });

  it("an async call is ASYNC", () => {
    const rows = rowsOf(MISS_READ);
    const async = rows.find((r) => r.kind === "async")!;
    expect(async.result).toBe("ASYNC");
    expect(async.tone).toBe("neutral");
    expect(async.ok).toBe(true);
  });

  it("a response is OK, or ERROR when the call failed", () => {
    const rows = rowsOf([call("app", "db", 0, 5, { ok: false }), call("app", "cache", 5, 7)]);
    const responses = rows.filter((r) => r.kind === "response");
    expect(responses.map((r) => [r.result, r.tone, r.ok])).toEqual([
      ["ERROR", "error", false],
      ["OK", "neutral", true],
    ]);
  });

  it("a request with no calls has no rows", () => {
    expect(rowsOf([])).toEqual([]);
  });

  it("each row has a key of its own", () => {
    const rows = rowsOf(MISS_READ);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });
});
