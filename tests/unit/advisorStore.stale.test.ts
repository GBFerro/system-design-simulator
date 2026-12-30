/**
 * What the advisor store feeds the stale reads finding (CAP, criterion 10): the
 * window's mean from the run and the active faults from `chaosStore`.
 */
import { compileGraph } from "@/domain/graph/compile";
import { withReturns } from "@/domain/graph/returns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlowEngine } from "@/engine/engine";
import type { FaultRecord } from "@/engine/faults/types";
import type { GlobalRuntimeMetrics, NodeRuntimeMetrics, TickSnapshot } from "@/engine/types";
import { advisorContext, useAdvisorStore } from "@/store/advisorStore";
import { useCanvasStore } from "@/store/canvasStore";
import { useChaosStore } from "@/store/chaosStore";
import { useRuntimeStore } from "@/store/runtimeStore";
import { comp, wire } from "./engineFixtures";

type Stale = { rps: number; share: number } | undefined;
const snap = (t: number, stale: Stale): TickSnapshot => ({
  t,
  offeredRps: 100,
  nodes: {
    client: { rpsIn: 100 } as NodeRuntimeMetrics,
    store: {
      rpsIn: 100,
      ...(stale ? { staleReadRps: stale.rps, staleReadShare: stale.share } : {}),
    } as NodeRuntimeMetrics,
  },
  edges: {},
  global: {} as GlobalRuntimeMetrics,
});
const lossOn = (id: string, over: Partial<FaultRecord> = {}): FaultRecord => ({
  id: "fault-1",
  spec: { type: "replica-loss", target: { kind: "node", id } },
  label: "Replica loss · Store",
  startT: 0,
  active: true,
  notes: [],
  ...over,
});
const setFaults = (faults: FaultRecord[]) =>
  useChaosStore.getState().setFaults(faults, useChaosStore.getState().version + 1);
/** Push the snapshots and let the advisor's throttled load refresh run. */
const live = (...snaps: TickSnapshot[]) => {
  for (const s of snaps) useRuntimeStore.getState().pushSnapshot(s);
  vi.advanceTimersByTime(10_000);
};
const stale = () => useAdvisorStore.getState().findings.find((f) => f.id === "stale:store");
const half = { rps: 40, share: 0.5 };

describe("stale reads in the advisor store", () => {
  // The store throttles by wall clock: each test starts well after the last one.
  let clock = Date.now();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime((clock += 3_600_000));
    useRuntimeStore.getState().clear();
    useChaosStore.getState().clear();
    // The store's label differs from its id, so the two can't be swapped unnoticed.
    const store = comp("store", "nosql-db");
    useCanvasStore.setState({
      nodes: [comp("client", "client"), { ...store, data: { ...store.data, label: "Orders DB" } }],
      edges: withReturns([wire("client", "store")]),
      history: [],
      future: [],
      tabs: [{ id: "t", label: "T", nodes: [], edges: [], readOnly: false }],
      activeTabId: "t",
    });
  });
  afterEach(() => {
    useRuntimeStore.getState().clear();
    useChaosStore.getState().clear();
    vi.useRealTimers();
  });

  it("an active replica loss with stale reads gives the finding, with the fault's catalog label", () => {
    setFaults([lossOn("store")]);
    live(snap(1, half));
    expect(stale()?.title).toBe("Orders DB serves stale reads (Replica loss)");
    expect(stale()?.targetIds).toEqual(["store"]);
    // The canvas badge is looked up by node id.
    expect(useAdvisorStore.getState().byNode).toHaveProperty("store", "warning");
    expect(useAdvisorStore.getState().byNode).not.toHaveProperty("Orders DB");
    expect(stale()?.detail).toMatch(/^40 rps \(50% of reads\)/);
    // What the mitigations read is the same context.
    expect(advisorContext().staleReads).toEqual({ store: half });
    expect(advisorContext().isolating).toEqual({ store: "Replica loss" });
  });

  it("no stale reads, no fault, a healed one or another type give none", () => {
    setFaults([lossOn("store")]);
    live(snap(1, undefined));
    expect(stale()).toBeUndefined();

    for (const faults of [
      [],
      [lossOn("store", { active: false })],
      [
        lossOn("store", {
          spec: { type: "kill-instances", target: { kind: "node", id: "store" } },
        }),
      ],
    ]) {
      setFaults(faults);
      live(snap(2, half));
      expect(stale(), JSON.stringify(faults)).toBeUndefined();
    }
  });

  it("reports the mean rate and share over the load window", () => {
    setFaults([lossOn("store")]);
    live(
      snap(1, { rps: 900, share: 0.9 }),
      snap(7, { rps: 10, share: 0.2 }),
      snap(8, { rps: 30, share: 0.4 }),
    );
    expect(stale()?.detail).toMatch(/^20 rps \(30% of reads\)/);
  });

  it("counts a tick with no stale read since the loss as 0 in the rate, not in the share", () => {
    setFaults([lossOn("store")]);
    const quiet = [1, 2, 3].map((t) => snap(t, undefined));
    live(...quiet, snap(4, { rps: 30, share: 0.4 }), snap(5, { rps: 20, share: 0.6 }));
    expect(stale()?.detail).toMatch(/^10 rps \(50% of reads\)/);
  });

  it("leaves out the snapshots up to the fault's start, the one at that instant included", () => {
    setFaults([lossOn("store", { startT: 3 })]);
    live(snap(1, undefined), snap(2, undefined), snap(3, { rps: 900, share: 0.9 }), snap(4, half));
    expect(stale()?.detail).toMatch(/^40 rps \(50% of reads\)/);
  });

  it("says nothing while no snapshot since the start has stale reads", () => {
    setFaults([lossOn("store", { startT: 1 })]);
    live(snap(1, half), snap(2, undefined));
    expect(stale()).toBeUndefined();
    expect(advisorContext().staleReads).toEqual({});
  });

  it("a faulted node with no stale reads doesn't hide the next one's", () => {
    setFaults([lossOn("idle"), lossOn("store", { id: "fault-2" })]);
    live(snap(1, half));
    expect(advisorContext().staleReads).toEqual({ store: half });
  });

  it("averages each node from its own fault's start, not another node's", () => {
    setFaults([lossOn("store"), lossOn("sessions", { id: "fault-2", startT: 2 })]);
    // Binary fractions, so the means are exact.
    const both = (t: number, store: Stale, sessions: Stale): TickSnapshot => {
      const s = snap(t, store);
      return { ...s, nodes: { ...s.nodes, sessions: snap(t, sessions).nodes.store } };
    };
    live(
      both(1, { rps: 10, share: 0.125 }, { rps: 900, share: 1 }),
      both(2, { rps: 20, share: 0.25 }, { rps: 900, share: 1 }),
      both(3, { rps: 30, share: 0.375 }, { rps: 50, share: 0.625 }),
      both(4, { rps: 40, share: 0.5 }, { rps: 70, share: 0.875 }),
    );
    expect(advisorContext().staleReads).toEqual({
      store: { rps: 25, share: 0.3125 },
      sessions: { rps: 60, share: 0.75 },
    });
    expect(advisorContext().isolating).toEqual({
      store: "Replica loss",
      sessions: "Replica loss",
    });
  });

  it("healing one of two faulted stores, with the run paused, clears only its finding", () => {
    const store = comp("store", "nosql-db");
    useCanvasStore.setState({
      nodes: [comp("client", "client"), store, comp("sessions", "nosql-db")],
      edges: withReturns([wire("client", "store"), wire("client", "sessions")]),
    });
    const faults = [lossOn("store"), lossOn("sessions", { id: "fault-2" })];
    setFaults(faults);
    const s = snap(1, half);
    live({ ...s, nodes: { ...s.nodes, sessions: s.nodes.store } });
    const findings = () =>
      useAdvisorStore
        .getState()
        .findings.filter((f) => f.id.startsWith("stale:"))
        .map((f) => f.id)
        .sort();
    expect(findings()).toEqual(["stale:sessions", "stale:store"]);

    setFaults([faults[0], { ...faults[1], active: false, endT: 1 }]);
    expect(findings()).toEqual(["stale:store"]);
    // Back to both, so each heal is told apart from the same two faults.
    setFaults(faults);
    expect(findings()).toEqual(["stale:sessions", "stale:store"]);
    setFaults([{ ...faults[0], active: false, endT: 1 }, faults[1]]);
    expect(findings()).toEqual(["stale:sessions"]);
  });

  it("a re-injected fault doesn't average in the earlier one, with the run paused", () => {
    const first = lossOn("store");
    setFaults([first]);
    live(snap(1, { rps: 90, share: 0.9 }), snap(2, { rps: 90, share: 0.9 }));
    expect(stale()?.detail).toMatch(/^90 rps/);

    // The heal and the new loss arrive in one mirror: same node, same label.
    const healed = { ...first, active: false, endT: 2 };
    setFaults([healed, lossOn("store", { id: "fault-2", startT: 2 })]);
    expect(stale()).toBeUndefined();

    live(snap(3, half));
    expect(stale()?.detail).toMatch(/^40 rps \(50% of reads\)/);
  });

  it("with two active losses on a node, counts from the latest start", () => {
    setFaults([lossOn("store"), lossOn("store", { id: "fault-2", startT: 2 })]);
    live(snap(1, { rps: 900, share: 0.9 }), snap(3, half));
    expect(stale()?.detail).toMatch(/^40 rps \(50% of reads\)/);
  });

  it("clears as soon as the fault is healed, with the run paused and the window still stale", () => {
    setFaults([lossOn("store")]);
    live(snap(1, half));
    expect(stale()).toBeDefined();
    setFaults([lossOn("store", { active: false, endT: 1 })]);
    expect(stale()).toBeUndefined();
    setFaults([lossOn("store")]);
    expect(stale()).toBeDefined();
    useChaosStore.getState().clear();
    expect(stale()).toBeUndefined();
  });

  it("an unchanged re-mirror of the faults recomputes nothing", () => {
    setFaults([lossOn("store")]);
    live(snap(1, half));
    const version = useAdvisorStore.getState().contextVersion;
    setFaults([lossOn("store", { notes: ["mirrored again"] })]);
    expect(useAdvisorStore.getState().contextVersion).toBe(version);
  });

  it("at low load, reports the engine's own mean rate over the ticks since the loss", () => {
    const nodes = [
      comp("client", "client"),
      comp("store", "nosql-db", {
        technology: "cassandra",
        instances: 3,
        consistencyLevel: "one",
      }),
    ];
    const edges = withReturns([wire("client", "store")]);
    useCanvasStore.setState({ nodes, edges });
    const engine = new FlowEngine();
    engine.load(compileGraph(nodes, edges), { seed: 7 });
    engine.setTraffic({ kind: "constant", rps: 10 });
    engine.step(40);
    engine.inject({ type: "replica-loss", target: { kind: "node", id: "store" } });
    engine.step(80);
    setFaults(engine.faults);
    live(...engine.history.toArray());

    const startT = engine.faults[0].startT;
    const since = engine.history.toArray().filter((s) => s.t > startT);
    const rates = since.map((s) => s.nodes.store.staleReadRps ?? 0);
    const truth = rates.reduce((a, b) => a + b, 0) / rates.length;
    // Most ticks at this load complete no read: they are the point of the test.
    expect(since).toHaveLength(80);
    expect(rates.filter((r) => r === 0).length).toBeGreaterThan(20);
    expect(truth).toBeGreaterThan(0);
    const reported = advisorContext().staleReads!.store;
    expect(reported.rps).toBeCloseTo(truth, 9);
    expect(reported.share).toBeCloseTo(1 / 3, 9);
  });

  it("the finding goes with the run's metrics", () => {
    setFaults([lossOn("store")]);
    live(snap(1, half));
    useRuntimeStore.getState().clear();
    expect(stale()).toBeUndefined();
    expect(advisorContext().staleReads).toBeUndefined();
  });
});
