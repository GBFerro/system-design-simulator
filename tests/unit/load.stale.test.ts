/** The stale reads finding (CAP, criterion 10), as the advisor computes it from its context. */
import { withReturns } from "@/domain/graph/returns";
import { describe, expect, it } from "vitest";
import { computeFindings } from "@/advisor/advisor";
import type { AdvisorContext } from "@/advisor/types";
import { comp, wire } from "./engineFixtures";

// The store's label differs from its id, so the two can't be swapped unnoticed.
const store = comp("store", "nosql-db");
const graph = {
  nodes: [
    comp("client", "client"),
    { ...store, data: { ...store.data, label: "Orders DB" } },
    comp("lone", "nosql-db"),
  ],
  edges: withReturns([wire("client", "store")]),
};
const stale = { rps: 40, share: 0.5 };
const ctx = (over: Partial<AdvisorContext> = {}): AdvisorContext => ({
  readRatio: 0.9,
  load: { client: 100, store: 100, lone: 100 },
  staleReads: { store: stale },
  isolating: { store: "Replica loss" },
  ...over,
});
const found = (c: AdvisorContext) => computeFindings(graph, c);
const staleIds = (c: AdvisorContext) =>
  found(c)
    .map((f) => f.id)
    .filter((id) => id.startsWith("stale:"));

describe("stale reads finding", () => {
  it("warns, naming the node, the fault, the rate, the share and what to do", () => {
    const f = found(ctx()).find((x) => x.id === "stale:store")!;
    expect(f).toMatchObject({
      severity: "warning",
      source: "metrics",
      targetIds: ["store"],
      title: "Orders DB serves stale reads (Replica loss)",
      detail:
        "40 rps (50% of reads) may miss the last write while Replica loss is active. " +
        "Read with a quorum or from the primary where the store offers it, or accept stale reads for this data.",
    });
    expect(f.fix).toBeUndefined();
  });

  it.each([
    [3.4, "3"],
    [1234.5, "1.2k"],
    [0.7, "<1"],
    [1, "1"],
  ])("prints a stale rate of %s as %s rps, and a third as 33.3%%", (value, shown) => {
    const f = found(ctx({ staleReads: { store: { rps: value, share: 1 / 3 } } }));
    expect(f.find((x) => x.id === "stale:store")!.detail).toBe(
      `${shown} rps (33.3% of reads) may miss the last write while Replica loss is active. ` +
        "Read with a quorum or from the primary where the store offers it, or accept stale reads for this data.",
    );
  });

  it("says nothing without stale reads or without an active fault on the node", () => {
    const without: Partial<AdvisorContext>[] = [
      { staleReads: undefined },
      { staleReads: {} },
      { staleReads: { store: { rps: 0, share: 0 } } },
      // The rate decides: a share with no rate behind it says nothing.
      { staleReads: { store: { rps: 0, share: 0.5 } } },
      { isolating: undefined },
      { isolating: {} },
      { isolating: { client: "Replica loss" } },
    ];
    for (const over of without) {
      expect(staleIds(ctx(over)), JSON.stringify(over)).toEqual([]);
    }
  });

  it("gives each store its own rate, share and fault name", () => {
    const both = {
      nodes: graph.nodes,
      edges: withReturns([wire("client", "store"), wire("client", "lone")]),
    };
    const all = computeFindings(
      both,
      ctx({
        // `lone` comes first, so reading the first entry instead of the node's shows.
        staleReads: { lone: { rps: 7, share: 0.25 }, store: stale },
        isolating: { lone: "Zone loss", store: "Rack loss" },
      }),
    );
    const of = (id: string) => all.find((f) => f.id === `stale:${id}`)!;
    expect(of("store").title).toBe("Orders DB serves stale reads (Rack loss)");
    expect(of("store").detail).toContain(
      "40 rps (50% of reads) may miss the last write while Rack loss is active.",
    );
    expect(of("lone").title).toBe("lone serves stale reads (Zone loss)");
    expect(of("lone").targetIds).toEqual(["lone"]);
    expect(of("lone").detail).toContain(
      "7 rps (25% of reads) may miss the last write while Zone loss is active.",
    );
  });

  it("says nothing about a node no request reaches", () => {
    const lone = { staleReads: { lone: stale }, isolating: { lone: "Replica loss" } };
    expect(staleIds(ctx(lone))).toEqual([]);
  });

  it("a saturated node gets both the saturation and the stale finding", () => {
    const busy = ctx({ load: { client: 1e7, store: 1e7 } });
    expect(found(busy).map((f) => f.id)).toEqual(
      expect.arrayContaining(["hot:store", "stale:store"]),
    );
  });
});
