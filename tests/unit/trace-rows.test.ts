import { describe, expect, it } from "vitest";
import type { RequestTrace, TraceEvent } from "@/engine/types";
import { sequenceLayout } from "@/lib/sequenceLayout";
import { formatTotalMs, traceRows } from "@/lib/traceRows";

/** The trace card's rows (redesign phase 2, slice 2): arrows and marks of one request, as rows. */

const call = (
  from: string,
  to: string,
  t0: number,
  t1: number,
  ok = true,
  attempt = 0,
): TraceEvent => ({
  type: "call",
  edgeId: `${from}-${to}`,
  from,
  to,
  step: 1,
  t0,
  t1,
  ok,
  attempt,
});
const async = (from: string, to: string, t0: number): TraceEvent => ({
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
const trace = (events: TraceEvent[]): RequestTrace => ({
  cls: "read",
  ok: true,
  totalMs: 0,
  events,
});
const LABELS = {
  lb: "Load Balancer",
  app: "App Server",
  cache: "Cache",
  db: "Database",
  mon: "Monitor",
};
const rowsOf = (events: TraceEvent[], cls: "read" | "write" = "read") =>
  traceRows(sequenceLayout(trace(events), LABELS), cls);

describe("traceRows", () => {
  it("one row per arrow, in order, with kind, n, at and the route", () => {
    const rows = rowsOf([call("lb", "app", 0, 40), call("app", "db", 6, 36)]);
    expect(rows.map((r) => [r.kind, r.n, r.at, r.route])).toEqual([
      ["call", 1, 0, "Load Balancer → App Server"],
      ["call", 2, 6, "App Server → Database"],
      ["response", 2, 36, "Database → App Server"],
      ["response", 1, 40, "App Server → Load Balancer"],
    ]);
  });

  it("a route falls back to the node id without a label", () => {
    const rows = traceRows(sequenceLayout(trace([call("a", "b", 0, 1)])), "read");
    expect(rows[0].route).toBe("a → b");
  });

  it("a call carries its round trip, a response and an async call do not", () => {
    const rows = rowsOf([call("lb", "app", 0, 40), async("app", "mon", 40)]);
    expect(rows.map((r) => r.roundTripMs)).toEqual([40, undefined, undefined]);
  });

  it("a call into a cache labels HIT or MISS from its mark and flags only the hit", () => {
    const hit = rowsOf([
      call("lb", "app", 0, 10),
      call("app", "cache", 2, 6),
      cache("cache", true),
    ]);
    const hitCall = hit.find((r) => r.kind === "call" && r.n === 2)!;
    expect([hitCall.label, hitCall.hit]).toEqual(["HIT", true]);
    const miss = rowsOf([
      call("lb", "app", 0, 10),
      call("app", "cache", 2, 6),
      cache("cache", false),
    ]);
    const missCall = miss.find((r) => r.kind === "call" && r.n === 2)!;
    expect([missCall.label, missCall.hit]).toEqual(["MISS", false]);
  });

  it("a failed cache call is a MISS", () => {
    const rows = rowsOf([call("app", "cache", 0, 5, false), cache("cache", false, true)]);
    expect([rows[0].label, rows[0].hit]).toEqual(["MISS", false]);
  });

  it("the cache mark goes to its own call, not to another call or to the response", () => {
    const rows = rowsOf([
      call("lb", "app", 0, 40),
      call("app", "cache", 2, 6),
      cache("cache", true),
      call("app", "db", 6, 36),
    ]);
    expect(rows.map((r) => [r.kind, r.n, r.label, r.hit])).toEqual([
      ["call", 1, "READ", false],
      ["call", 2, "HIT", true],
      ["response", 2, "OK", false],
      ["call", 3, "READ", false],
      ["response", 3, "OK", false],
      ["response", 1, "OK", false],
    ]);
  });

  it("any other call is READ or WRITE, the traced class", () => {
    expect(rowsOf([call("lb", "app", 0, 1)], "read")[0].label).toBe("READ");
    expect(rowsOf([call("lb", "app", 0, 1)], "write")[0].label).toBe("WRITE");
  });

  it("a retry adds ', retry k' to a call's label, also a cache one", () => {
    const rows = rowsOf([
      call("app", "db", 0, 5, false, 0),
      call("app", "db", 5, 9, true, 2),
      call("app", "cache", 9, 10, true, 1),
      cache("cache", true),
    ]);
    const calls = rows.filter((r) => r.kind === "call");
    expect(calls.map((r) => r.label)).toEqual(["READ", "READ, retry 2", "HIT, retry 1"]);
  });

  it("a response never carries a retry suffix", () => {
    const rows = rowsOf([call("app", "db", 0, 5, true, 3)]);
    expect(rows[1].label).toBe("OK");
  });

  it("an async call is ASYNC, with no retry suffix", () => {
    const rows = rowsOf([async("app", "mon", 3)]);
    expect(rows.map((r) => [r.kind, r.label, r.at])).toEqual([["async", "ASYNC", 3]]);
  });

  it("a response is OK, or ERROR when its call failed", () => {
    const rows = rowsOf([call("app", "db", 0, 5, false), call("app", "cache", 5, 6, true)]);
    expect(rows.filter((r) => r.kind === "response").map((r) => [r.label, r.ok])).toEqual([
      ["ERROR", false],
      ["OK", true],
    ]);
  });

  it("keeps the edge id of each arrow", () => {
    expect(rowsOf([call("lb", "app", 0, 1)]).map((r) => r.edgeId)).toEqual(["lb-app", "lb-app"]);
  });

  it("no arrows, no rows", () => {
    expect(rowsOf([])).toEqual([]);
  });
});

describe("formatTotalMs", () => {
  it("one decimal under 10 ms, whole ms from 10", () => {
    expect(formatTotalMs(0)).toBe("0.0 ms");
    expect(formatTotalMs(6.24)).toBe("6.2 ms");
    expect(formatTotalMs(9.96)).toBe("10.0 ms");
    expect(formatTotalMs(10)).toBe("10 ms");
    expect(formatTotalMs(10.4)).toBe("10 ms");
    expect(formatTotalMs(123.6)).toBe("124 ms");
  });

  it("a non-finite value is a dash", () => {
    expect(formatTotalMs(Number.NaN)).toBe("—");
    expect(formatTotalMs(Number.POSITIVE_INFINITY)).toBe("—");
  });
});
