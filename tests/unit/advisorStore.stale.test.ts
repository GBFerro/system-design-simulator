/**
 * What the advisor store feeds the stale reads finding (CAP, criterion 10): the
 * window's mean from the run and the active faults from `chaosStore`.
 */
import { withReturns } from "@/domain/graph/returns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    useCanvasStore.setState({
      nodes: [comp("client", "client"), comp("store", "nosql-db")],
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
    expect(stale()?.title).toBe("store serves stale reads (Replica loss)");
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

  it("averages only the snapshots that have stale reads, not the clean ones of the window", () => {
    setFaults([lossOn("store")]);
    const clean = [1, 2, 3, 4].map((t) => snap(t, undefined));
    live(...clean, snap(5, half));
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

  it("the finding goes with the run's metrics", () => {
    setFaults([lossOn("store")]);
    live(snap(1, half));
    useRuntimeStore.getState().clear();
    expect(stale()).toBeUndefined();
    expect(advisorContext().staleReads).toBeUndefined();
  });
});
