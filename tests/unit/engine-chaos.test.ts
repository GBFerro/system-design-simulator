import { describe, expect, it } from "vitest";
import { GENERIC_DRILL_QA } from "@/data/interviewData";
import { type SimGraph } from "@/domain/graph/compile";
import { analyze } from "@/engine/analyze";
import { FlowEngine } from "@/engine/engine";
import { analyzeUnderFault } from "@/engine/faults/steady";
import { edgeTargets, FAULT_CATALOG, getFaultType, nodeTargets } from "@/engine/faults/catalog";
import { compileFault } from "@/engine/faults/compile";
import { effectsAt } from "@/engine/faults/effects";
import { BLAST_TAIL_SEC, FaultError } from "@/engine/faults/runner";
import type { CompiledModifier, FaultSpec } from "@/engine/faults/types";
import { TICK_SEC } from "@/engine/traffic/types";
import type { SteadyState, TickSnapshot } from "@/engine/types";
import type { Edge } from "@xyflow/react";
import type { EdgeCall, EdgeRuleV2 } from "@/domain/components/types";
import { comp, wire, compileV3 } from "./engineFixtures";

const TICKS_PER_SEC = Math.round(1 / TICK_SEC);
const RPS = 1500;

/**
 * LB (health check 5 s × 2 = 10 s) → App ×4 (1000 rps each)
 *   App → Cache (hit 80%) → DB on miss      (reads)
 *   App → DB (writes: 10% of requests)
 *   App → Queue → Workers                    (async consumers)
 */
function shop(dbInstances = 2): SimGraph {
  return compileV3(
    [
      comp("lb", "load-balancer", { healthCheckIntervalSec: 5, unhealthyThreshold: 2 }),
      comp("app", "app-server", {
        instances: 4,
        capacityPerInstance: 1000,
        serviceTimeMs: 20,
        maxRetries: 0,
        timeoutMs: 1000,
      }),
      comp("cache", "cache", { instances: 2, capacityPerInstance: 50_000, hitRate: 0.8 }),
      comp("db", "sql-db", {
        instances: dbInstances,
        capacityPerInstance: 5000,
        failoverSec: 10,
      }),
      comp("q", "message-queue", { consumers: 4 }),
      comp("wk", "worker-pool", { instances: 4, capacityPerInstance: 1000 }),
    ],
    [
      wire("lb", "app"),
      wire("app", "cache"),
      wire("cache", "db", { sourceComponent: "cache" }),
      wire("app", "db", { rule: { kind: "writes" } }),
      wire("app", "q"),
      wire("q", "wk"),
    ],
  );
}

/**
 * DNS (10% fresh lookups) → LB (health check 5 s × 2) → App A, App B → DB:
 * what `shop()` lacks for the CHS-03 faults (a resolver, an LB with two targets).
 */
function wide(): SimGraph {
  return compileV3(
    [
      comp("dns", "dns", { lookupShare: 0.1, capacityPerInstance: 100_000 }),
      comp("lb", "load-balancer", { healthCheckIntervalSec: 5, unhealthyThreshold: 2 }),
      comp("a", "app-server", { instances: 2, capacityPerInstance: 1000, maxRetries: 0 }),
      comp("b", "app-server", { instances: 2, capacityPerInstance: 1000, maxRetries: 0 }),
      comp("db", "sql-db", { instances: 2, capacityPerInstance: 5000 }),
    ],
    [wire("dns", "lb"), wire("lb", "a"), wire("lb", "b"), wire("a", "db"), wire("b", "db")],
  );
}

/**
 * Client → App → Store, a Cassandra node with RF 3 over 3 instances (the
 * profile's `replicaSet`, slice 1a): every request calls it, 10% of them writes.
 * `storeRule` overrides the app → store call (a `reads` edge gives a read-only
 * design, where no write can explain an error).
 */
function capStore(
  consistencyLevel: "one" | "quorum" | "all" = "one",
  params: Record<string, unknown> = {},
  storeRule?: Partial<EdgeRuleV2>,
): SimGraph {
  return compileV3(
    [
      comp("client", "client"),
      comp("app", "app-server", { instances: 4, capacityPerInstance: 5000, maxRetries: 0 }),
      comp("store", "nosql-db", {
        technology: "cassandra",
        instances: 3,
        capacityPerInstance: 20_000,
        serviceTimeMs: 1.5,
        replicationFactor: 3,
        consistencyLevel,
        ...params,
      }),
    ],
    [wire("client", "app"), wire("app", "store", storeRule ? { rule: storeRule } : {})],
  );
}

/**
 * Client → App → Store for any store technology (slice 2): the store is the
 * given component with the given params. `storeRule` overrides the
 * app → store call (a `reads` edge gives a read-only design, `writes` a
 * write-only one, where no read can explain an error).
 */
function techStore(
  componentId: string,
  params: Record<string, unknown>,
  storeRule?: Partial<EdgeRuleV2>,
): SimGraph {
  return compileV3(
    [
      comp("client", "client"),
      comp("app", "app-server", { instances: 4, capacityPerInstance: 5000, maxRetries: 0 }),
      comp("store", componentId, {
        capacityPerInstance: 20_000,
        serviceTimeMs: 1.5,
        ...params,
      }),
    ],
    [wire("client", "app"), wire("app", "store", storeRule ? { rule: storeRule } : {})],
  );
}

function engineFor(graph: SimGraph = shop()): FlowEngine {
  const engine = new FlowEngine({ tickSamples: 200 });
  engine.load(graph, { seed: 11 });
  engine.setTraffic({ kind: "constant", rps: RPS });
  return engine;
}

function run(engine: FlowEngine, seconds: number): TickSnapshot[] {
  const out: TickSnapshot[] = [];
  const off = engine.onTick((s) => out.push(s));
  engine.step(Math.round(seconds * TICKS_PER_SEC));
  off();
  return out;
}

const mean = (snaps: TickSnapshot[], f: (s: TickSnapshot) => number) =>
  snaps.reduce((s, x) => s + f(x), 0) / snaps.length;

/** Warm up 5 s, then average `metric` over the next 2 s. */
function baseline(engine: FlowEngine, metric: (s: TickSnapshot) => number): number {
  run(engine, 5);
  return mean(run(engine, 2), metric);
}

const errorRate = (s: TickSnapshot) => s.global.errorRate;

describe("fault catalog", () => {
  it("has one entry per FaultType (the drill's Record<FaultType> is the full list), valid ranges", () => {
    const types = FAULT_CATALOG.map((f) => f.type);
    expect(new Set(types).size).toBe(types.length);
    // GENERIC_DRILL_QA must cover every FaultType to compile: a type added
    // without a catalog entry (or an entry left behind) fails here.
    expect(new Set(types)).toEqual(new Set(Object.keys(GENERIC_DRILL_QA)));
    for (const f of FAULT_CATALOG) {
      expect(f.targets.length).toBeGreaterThan(0);
      if (f.intensity) {
        expect(f.intensity.min).toBeLessThanOrEqual(f.intensity.default);
        expect(f.intensity.default).toBeLessThanOrEqual(f.intensity.max);
      }
    }
  });

  it("filters targets by type", () => {
    const g = shop();
    const ids = (type: string) => nodeTargets(getFaultType(type)!, g).map((n) => n.id);
    expect(ids("cache-flush")).toEqual(["cache"]);
    expect(ids("db-primary-failure")).toEqual(["db"]);
    expect(ids("consumer-stopped")).toEqual(["wk"]);
    expect(ids("traffic-spike")).toEqual(["lb"]);
    expect(ids("kill-node")).toHaveLength(6);
    expect(edgeTargets(getFaultType("partition")!, g)).toHaveLength(6);
    expect(edgeTargets(getFaultType("kill-node")!, g)).toHaveLength(0);
  });
});

describe("compileFault", () => {
  const ctx = { graph: shop(), readRatio: 0.9 };

  it("is pure: same spec + graph + start → same modifiers", () => {
    for (const f of FAULT_CATALOG) {
      const hasTarget = (g: SimGraph) =>
        f.targets.includes("global") ||
        nodeTargets(f, g).length > 0 ||
        edgeTargets(f, g).length > 0;
      const make = [shop, wide, () => capStore("one")].find((g) => hasTarget(g()))!;
      const graph = make();
      const target: FaultSpec["target"] = f.targets.includes("global")
        ? { kind: "global" }
        : f.targets.includes("edge")
          ? { kind: "edge", id: edgeTargets(f, graph)[0].id }
          : { kind: "node", id: nodeTargets(f, graph)[0].id };
      const spec: FaultSpec = { type: f.type, target, durationSec: 30 };
      const a = compileFault(spec, 12.5, { ...ctx, graph });
      const b = compileFault(structuredClone(spec), 12.5, { ...ctx, graph: make() });
      expect(a.ok, f.type).toBe(true);
      expect(a).toEqual(b);
    }
  });

  it("rejects unknown types, wrong target kinds and ineligible targets", () => {
    const bad = (spec: unknown) => compileFault(spec as FaultSpec, 0, ctx);
    expect(bad({ type: "meteor", target: { kind: "global" } }).ok).toBe(false);
    expect(bad({ type: "kill-node", target: { kind: "global" } }).ok).toBe(false);
    expect(bad({ type: "kill-node", target: { kind: "node", id: "ghost" } }).ok).toBe(false);
    expect(bad({ type: "cache-flush", target: { kind: "node", id: "app" } })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/cache/i),
    });
    expect(bad({ type: "partition", target: { kind: "edge", id: "e-x-y" } }).ok).toBe(false);
  });

  it("clamps intensity, sets the auto-heal end and keeps modifier windows inside it", () => {
    const r = compileFault(
      { type: "slow-node", target: { kind: "node", id: "app" }, intensity: 1e9, durationSec: 20 },
      5,
      ctx,
    );
    expect(r.ok && r.spec.intensity).toBe(getFaultType("slow-node")!.intensity!.max);
    expect(r.ok && r.endT).toBe(25);
    const manual = compileFault(
      { type: "slow-node", target: { kind: "node", id: "app" }, durationSec: 20, autoHeal: false },
      5,
      ctx,
    );
    expect(manual.ok && manual.endT).toBeUndefined();
    const kill = compileFault(
      { type: "kill-instances", target: { kind: "node", id: "app" }, intensity: 2, durationSec: 4 },
      0,
      ctx,
    );
    // The 10 s detection window is clipped by the 4 s fault.
    expect(kill.ok && kill.modifiers.every((m) => (m.endT ?? Infinity) <= 4)).toBe(true);
  });
});

describe("effectsAt", () => {
  const m = (over: Partial<CompiledModifier>): CompiledModifier => ({
    kind: "capacityMultiplier",
    targetIds: ["a"],
    value: 0.5,
    startT: 0,
    ...over,
  });

  it("is null with nothing active and folds overlapping modifiers", () => {
    expect(effectsAt([m({ startT: 5 })], 1)).toBeNull();
    expect(effectsAt([m({ endT: 1 })], 1)).toBeNull();
    const fx = effectsAt(
      [
        m({}),
        m({ value: 0.5 }),
        m({ kind: "errorRate", value: 0.5 }),
        m({ kind: "errorRate", value: 0.5 }),
        m({ kind: "trafficMultiplier", targetIds: [], value: 2 }),
        m({ kind: "trafficMultiplier", targetIds: [], value: 3 }),
        m({ kind: "latencyAddMs", targetIds: ["e"], onEdges: true, value: 10 }),
        m({ kind: "latencyAddMs", targetIds: ["e"], onEdges: true, value: 5 }),
      ],
      0,
    )!;
    expect(fx.nodes.get("a")).toMatchObject({ capacity: 0.25, errorRate: 0.75 });
    expect(fx.traffic).toBe(6);
    expect(fx.edges.get("e")!.latencyAddMs).toBe(15);
  });

  it("folds overlapping replica losses by the highest count, not the last one", () => {
    // [2, 1]: what is gone at most is gone, so the last-wins value (1) would
    // understate the survivors left (the same graph and faults must agree).
    const fx = effectsAt(
      [m({ kind: "lostReplicas", value: 2 }), m({ kind: "lostReplicas", value: 1 })],
      0,
    )!;
    expect(fx.nodes.get("a")!.lostReplicas).toBe(2);
  });

  it("recovers an overridden hit rate as h(t) = h(1 − e^(−t/τ))", () => {
    const flush = m({
      kind: "hitRateOverride",
      value: 0,
      startT: 10,
      recover: { to: 0.9, tauSec: 20 },
    });
    expect(effectsAt([flush], 10)!.nodes.get("a")!.hitRate).toBeCloseTo(0, 9);
    expect(effectsAt([flush], 30)!.nodes.get("a")!.hitRate).toBeCloseTo(
      0.9 * (1 - Math.exp(-1)),
      9,
    );
  });
});

describe("chaos in the tick loop (each MVP fault: baseline → inject → heal → baseline)", () => {
  it("kill node: every request fails while it's down, then recovers", () => {
    const engine = engineFor();
    expect(baseline(engine, errorRate)).toBeLessThan(0.01);
    const id = engine.inject({ type: "kill-node", target: { kind: "node", id: "app" } });
    const during = run(engine, 2);
    expect(mean(during, errorRate)).toBeGreaterThan(0.99);
    expect(during.at(-1)!.nodes.app.status).toBe("down");
    engine.heal(id);
    run(engine, 3);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);
  });

  it("kill instances behind an LB: errors during the health check window, none after", () => {
    const engine = engineFor();
    const util = baseline(engine, (s) => s.nodes.app.utilization);
    const id = engine.inject({
      type: "kill-instances",
      target: { kind: "node", id: "app" },
      intensity: 2,
    });
    const detecting = run(engine, 10);
    // Half the app's requests hit the dead instances until the LB notices (5 s × 2).
    expect(mean(detecting.slice(5), errorRate)).toBeGreaterThan(0.4);
    const after = run(engine, 5);
    expect(mean(after.slice(20), errorRate)).toBe(0);
    expect(mean(after.slice(20), (s) => s.nodes.app.utilization)).toBeGreaterThan(util * 1.8);
    engine.heal(id);
    run(engine, 3);
    expect(mean(run(engine, 2), (s) => s.nodes.app.utilization)).toBeCloseTo(util, 1);
  });

  it("kill node behind an LB with a second target: routed around after the health check", () => {
    const g = compileV3(
      [
        comp("lb", "load-balancer", { healthCheckIntervalSec: 5, unhealthyThreshold: 2 }),
        comp("a", "app-server", { instances: 2, capacityPerInstance: 1000, maxRetries: 0 }),
        comp("b", "app-server", { instances: 2, capacityPerInstance: 1000, maxRetries: 0 }),
      ],
      [wire("lb", "a"), wire("lb", "b")],
    );
    const engine = engineFor(g);
    baseline(engine, errorRate);
    engine.inject({ type: "kill-node", target: { kind: "node", id: "a" } });
    expect(mean(run(engine, 9), errorRate)).toBeGreaterThan(0.45);
    const routed = run(engine, 3).slice(20);
    expect(mean(routed, errorRate)).toBe(0);
    expect(mean(routed, (s) => s.nodes.b.rpsIn)).toBeGreaterThan(RPS * 0.95);
  });

  it("slow node (grey failure): p99 rises without errors, then returns", () => {
    const engine = engineFor();
    const p99 = baseline(engine, (s) => s.global.p99);
    const id = engine.inject({
      type: "slow-node",
      target: { kind: "node", id: "app" },
      intensity: 5,
    });
    const during = run(engine, 3);
    expect(mean(during, (s) => s.global.p99)).toBeGreaterThan(p99 * 2);
    engine.heal(id);
    run(engine, 5);
    expect(mean(run(engine, 2), (s) => s.global.p99)).toBeLessThan(p99 * 1.3);
  });

  it("traffic spike: offered load ×N while active, auto-heals after its duration", () => {
    const engine = engineFor();
    const offered = baseline(engine, (s) => s.offeredRps);
    engine.inject({
      type: "traffic-spike",
      target: { kind: "global" },
      intensity: 3,
      durationSec: 2,
    });
    const spiked = mean(run(engine, 2), (s) => s.offeredRps);
    expect(Math.abs(spiked / (offered * 3) - 1)).toBeLessThan(0.05);
    expect(engine.faults[0]).toMatchObject({ active: false, endT: expect.closeTo(9, 6) });
    const after = mean(run(engine, 2), (s) => s.offeredRps);
    expect(Math.abs(after / offered - 1)).toBeLessThan(0.05);
  });

  it("latency on a link: end-to-end latency grows by the round trip, then returns", () => {
    const engine = engineFor();
    const p50 = baseline(engine, (s) => s.global.p50);
    const id = engine.inject({
      type: "edge-latency",
      target: { kind: "edge", id: "e-lb-app" },
      intensity: 300,
    });
    expect(mean(run(engine, 2), (s) => s.global.p50)).toBeGreaterThan(p50 + 550);
    engine.heal(id);
    expect(mean(run(engine, 2), (s) => s.global.p50)).toBeLessThan(p50 + 20);
  });

  it("packet loss: calls on the link fail (no retries), then recover", () => {
    const engine = engineFor();
    baseline(engine, errorRate);
    const id = engine.inject({
      type: "packet-loss",
      target: { kind: "edge", id: "e-app-cache" },
      intensity: 0.5,
    });
    expect(mean(run(engine, 2), errorRate)).toBeGreaterThan(0.4);
    engine.heal(id);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);
  });

  it("partition: the target gets nothing over the link and every call fails", () => {
    const engine = engineFor();
    baseline(engine, errorRate);
    const id = engine.inject({ type: "partition", target: { kind: "edge", id: "e-app-cache" } });
    const during = run(engine, 2);
    expect(mean(during, errorRate)).toBeGreaterThan(0.99);
    expect(mean(during, (s) => s.nodes.cache.rpsIn)).toBe(0);
    engine.heal(id);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);
  });

  it("cache flush: every read misses to the DB, then the hit rate warms back", () => {
    const engine = engineFor();
    const dbIn = baseline(engine, (s) => s.nodes.db.rpsIn);
    engine.inject({ type: "cache-flush", target: { kind: "node", id: "cache" }, intensity: 4 });
    const first = run(engine, 0.5);
    // Hit rate ≈ 0: the DB sees all 1500 reads + the writes instead of 20%.
    expect(mean(first, (s) => s.nodes.db.rpsIn)).toBeGreaterThan(dbIn * 3);
    expect(first[0].nodes.cache.extra?.hitRatio).toBeLessThan(0.05);
    run(engine, 5 * 4); // 5τ: auto-healed
    expect(engine.faults[0].active).toBe(false);
    expect(mean(run(engine, 2), (s) => s.nodes.db.rpsIn)).toBeLessThan(dbIn * 1.1);
  });

  it("DB primary failure: writes fail until the failover, then the standby serves", () => {
    const engine = engineFor();
    baseline(engine, errorRate);
    const id = engine.inject({ type: "db-primary-failure", target: { kind: "node", id: "db" } });
    const failingOver = run(engine, 9);
    // Writes are 10% of requests (read ratio 0.9).
    expect(mean(failingOver, errorRate)).toBeGreaterThan(0.07);
    expect(mean(failingOver, errorRate)).toBeLessThan(0.13);
    expect(mean(run(engine, 3).slice(20), errorRate)).toBeLessThan(0.005);
    engine.heal(id);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.005);
  });

  it("DB primary failure with a single instance: down until healed", () => {
    const engine = engineFor(shop(1));
    baseline(engine, errorRate);
    const id = engine.inject({ type: "db-primary-failure", target: { kind: "node", id: "db" } });
    const during = run(engine, 12);
    expect(during.at(-1)!.nodes.db.status).toBe("down");
    expect(mean(during.slice(-20), errorRate)).toBeGreaterThan(0.2);
    engine.heal(id);
    run(engine, 2);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);
  });

  it("consumer stopped: queue lag grows, then drains after the heal", () => {
    const engine = engineFor();
    const depth = baseline(engine, (s) => s.nodes.q.queueDepth);
    const id = engine.inject({ type: "consumer-stopped", target: { kind: "node", id: "wk" } });
    const during = run(engine, 3);
    expect(during.at(-1)!.nodes.q.queueDepth).toBeGreaterThan(RPS * 2.5);
    expect(during.at(-1)!.nodes.q.status).toBe("critical");
    // The user path doesn't wait on the queue's consumers.
    expect(mean(during, errorRate)).toBeLessThan(0.01);
    engine.heal(id);
    run(engine, 5);
    expect(mean(run(engine, 2), (s) => s.nodes.q.queueDepth)).toBeLessThanOrEqual(depth + 1);
  });
});

describe("FlowEngine faults", () => {
  it("records the timeline, applies from the next tick and never edits the graph", () => {
    const graph = shop();
    const before = structuredClone(graph);
    const engine = engineFor(graph);
    run(engine, 1);
    const id = engine.inject({
      type: "slow-node",
      target: { kind: "node", id: "app" },
      durationSec: 1,
    });
    expect(engine.faults).toEqual([
      expect.objectContaining({
        id,
        active: true,
        startT: 1,
        endT: 2,
        label: "Slow node (grey failure) · app",
      }),
    ]);
    const v = engine.faultVersion;
    run(engine, 2);
    expect(engine.faults[0]).toMatchObject({ active: false, endT: 2 });
    expect(engine.faultVersion).toBeGreaterThan(v);
    expect(graph).toEqual(before);
  });

  it("same graph + seed + fault calls → bit-identical snapshots", () => {
    const play = () => {
      const engine = engineFor();
      run(engine, 1);
      engine.inject({
        type: "packet-loss",
        target: { kind: "edge", id: "e-app-cache" },
        intensity: 0.3,
      });
      run(engine, 1);
      engine.inject({ type: "traffic-spike", target: { kind: "node", id: "lb" }, intensity: 2 });
      return run(engine, 2);
    };
    expect(play()).toEqual(play());
  });

  it("marks the blast radius and clears it once recovered", () => {
    const engine = engineFor();
    run(engine, 3);
    expect(engine.history.last()!.nodes.app.blast).toBeUndefined();
    const id = engine.inject({ type: "kill-node", target: { kind: "node", id: "cache" } });
    const hit = run(engine, 1).at(-1)!;
    expect(hit.nodes.cache.blast).toBe("target");
    expect(hit.nodes.app.blast).toBe("affected"); // its calls to the cache fail
    expect(hit.nodes.lb.blast).toBe("affected");
    expect(hit.nodes.wk.blast).toBeUndefined();
    expect(hit.edges["e-app-cache"].blast).toBe("affected");
    engine.heal(id);
    const healed = run(engine, 3).at(-1)!;
    expect(Object.values(healed.nodes).every((n) => n.blast === undefined)).toBe(true);
    expect(BLAST_TAIL_SEC).toBeGreaterThan(3);
  });

  it("reset clears faults; a hot-swapped graph heals faults whose target left", () => {
    const engine = engineFor();
    run(engine, 1);
    engine.inject({ type: "kill-node", target: { kind: "node", id: "wk" } });
    engine.load(
      compileV3([comp("lb", "load-balancer"), comp("app", "app-server")], [wire("lb", "app")]),
    );
    expect(engine.faults[0]).toMatchObject({ active: false });
    expect(engine.faults[0].notes.join(" ")).toMatch(/left the design/);
    engine.reset();
    expect(engine.faults).toEqual([]);
    expect(() =>
      engine.inject({ type: "cache-flush", target: { kind: "node", id: "app" } }),
    ).toThrow(FaultError);
  });
});

describe("faults that fail writes: write share per call (request-flow)", () => {
  const callWire = (source: string, target: string, calls: EdgeCall[]): Edge => ({
    id: `e-${source}-${target}`,
    source,
    target,
    data: { protocol: "http", async: false, rule: { calls, networkLatencyMs: 1, packetLoss: 0 } },
  });
  const call = (kind: EdgeCall["kind"], extra: Partial<EdgeCall> = {}): EdgeCall => ({
    kind,
    callsPerRequest: 1,
    ...extra,
  });
  /** The error rate disk-full puts on each edge into the database, by edge source. */
  function diskFullShares(edges: Edge[]): Record<string, number> {
    const graph = compileV3(
      [
        comp("client", "client"),
        comp("svc", "app-server", { instances: 10 }),
        comp("redis", "cache", { hitRate: 0.9 }),
        comp("worker", "worker-pool"),
        comp("db", "sql-db", { instances: 2 }),
      ],
      edges,
    );
    const fault = compileFault({ type: "disk-full", target: { kind: "node", id: "db" } }, 0, {
      graph,
      readRatio: 0.9,
    });
    if (!fault.ok) throw new Error(fault.error);
    const out: Record<string, number> = {};
    for (const m of fault.modifiers) {
      if (m.kind !== "errorRate" || !m.onEdges) continue;
      for (const id of m.targetIds) {
        out[graph.edges.find((e) => e.id === id)!.source] = m.value;
      }
    }
    return out;
  }

  it("writes + reads after a miss: (1 − r) / ((1 − r) + P(after miss))", () => {
    const shares = diskFullShares([
      wire("client", "svc"),
      callWire("svc", "redis", [call("reads")]),
      callWire("svc", "db", [call("writes"), call("after_miss", { missOf: "redis" })]),
    ]);
    // P(after miss) = r × (1 − h) = 0.9 × 0.1
    expect(shares.svc).toBeCloseTo(0.1 / (0.1 + 0.09), 12);
  });

  it("each call weighs by its calls per request: writes ×2 + reads after a miss ×1", () => {
    const shares = diskFullShares([
      wire("client", "svc"),
      callWire("svc", "redis", [call("reads")]),
      callWire("svc", "db", [
        call("writes", { callsPerRequest: 2 }),
        call("after_miss", { missOf: "redis" }),
      ]),
    ]);
    // 2(1 − r) / (2(1 − r) + r(1 − h)), r = 0.9, h = 0.9
    const r = 0.9;
    const h = 0.9;
    const expected = (2 * (1 - r)) / (2 * (1 - r) + r * (1 - h));
    expect(Math.abs(shares.svc - expected)).toBeLessThan(1e-9);
    expect(shares.svc).not.toBeCloseTo((1 - r) / (1 - r + r * (1 - h)), 3); // k matters
  });

  it("an edge with one call keeps the write share it had (writes 1, reads 0, always 1 − r)", () => {
    const shares = diskFullShares([
      wire("client", "svc"),
      callWire("svc", "db", [call("writes")]),
      callWire("worker", "db", [call("always")]),
      callWire("redis", "db", [call("on_miss")]),
    ]);
    expect(shares.svc).toBe(1);
    expect(shares.worker).toBe(1 - 0.9);
    expect(shares.redis).toBeUndefined(); // read-through misses are reads: no error
    const reads = diskFullShares([wire("client", "svc"), callWire("svc", "db", [call("reads")])]);
    expect(reads.svc).toBeUndefined();
  });
});

describe("analyzeUnderFault (Spec 09 scoring)", () => {
  it("reads the fault after its transients: an LB routes around dead instances", () => {
    const g = shop();
    const base = analyze(g, RPS);
    const r = analyzeUnderFault(g, RPS, {
      type: "kill-instances",
      target: { kind: "node", id: "app" },
      intensity: 2,
      durationSec: 60,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Past the health-check window: no errors, twice the utilization.
    expect(r.steady.errorRate).toBeLessThan(0.01);
    const util = (s: typeof base) => s.nodes.find((n) => n.nodeId === "app")!.utilization;
    expect(util(r.steady)).toBeCloseTo(util(base) * 2, 5);
  });

  it("a dead single target fails every request; a spike multiplies the offered load", () => {
    const g = shop();
    const down = analyzeUnderFault(g, RPS, {
      type: "kill-node",
      target: { kind: "node", id: "app" },
    });
    expect(down.ok && down.steady.errorRate).toBeGreaterThan(0.99);
    const spike = analyzeUnderFault(g, RPS, {
      type: "traffic-spike",
      target: { kind: "global" },
      intensity: 3,
      durationSec: 30,
    });
    expect(spike.ok && spike.steady.offeredRps).toBeCloseTo(RPS * 3, 6);
  });

  it("a DB primary failure with a standby: writes are back after the failover", () => {
    const r = analyzeUnderFault(shop(), RPS, {
      type: "db-primary-failure",
      target: { kind: "node", id: "db" },
      durationSec: 90,
    });
    expect(r.ok && r.steady.errorRate).toBeLessThan(0.01);
  });

  it("rejects a fault that can't apply", () => {
    expect(
      analyzeUnderFault(shop(), RPS, { type: "cache-flush", target: { kind: "node", id: "app" } })
        .ok,
    ).toBe(false);
  });

  it("analyze() without effects is unchanged", () => {
    const g = shop();
    expect(analyze(g, RPS, { seed: 5 }, null)).toEqual(analyze(g, RPS, { seed: 5 }));
  });
});

describe("DNS resolver (lookupShare)", () => {
  const dnsGraph = (share: number) =>
    compileV3(
      [
        comp("dns", "dns", { lookupShare: share, capacityPerInstance: 1000, serviceTimeMs: 20 }),
        comp("app", "app-server", { instances: 10, capacityPerInstance: 5000, serviceTimeMs: 5 }),
      ],
      [wire("dns", "app")],
    );

  it("only the uncached share loads the resolver and pays its lookup time", () => {
    const cached = analyze(dnsGraph(0.01), 10_000);
    const uncached = analyze(dnsGraph(1), 10_000);
    const dns = (s: typeof cached) => s.nodes.find((n) => n.nodeId === "dns")!;
    // 1% of 10k = 100 lookups/s on a 1000/s resolver; all 10k would overload it.
    expect(dns(cached).utilization).toBeCloseTo(0.1, 6);
    expect(dns(uncached).utilization).toBeGreaterThan(1);
    // Every request still reaches the app.
    expect(cached.nodes.find((n) => n.nodeId === "app")!.offeredRps).toBeCloseTo(10_000, 6);
    expect(cached.errorRate).toBe(0);
    // p50 no longer includes the 20 ms lookup.
    expect(cached.latency.p50Ms).toBeLessThan(10);
  });

  it("the tick loop agrees: traffic passes, the resolver sees only lookups", () => {
    const engine = new FlowEngine({ tickSamples: 100 });
    engine.load(dnsGraph(0.01), { seed: 3 });
    engine.setTraffic({ kind: "constant", rps: 10_000 });
    const snaps = run(engine, 3);
    expect(mean(snaps, (s) => s.nodes.app.rpsIn)).toBeGreaterThan(9_000);
    expect(mean(snaps, (s) => s.nodes.dns.utilization)).toBeLessThan(0.2);
  });
});

describe("CHS-03 faults in the tick loop (baseline → inject → heal → baseline)", () => {
  it("zone outage: every tier loses ⌈n/zones⌉ instances; a single-instance tier is down", () => {
    const g = compileV3(
      [
        comp("lb", "load-balancer", { healthCheckIntervalSec: 1, unhealthyThreshold: 1 }),
        comp("app", "app-server", { instances: 3, capacityPerInstance: 1000, maxRetries: 0 }),
        comp("db", "sql-db", { instances: 1, capacityPerInstance: 5000 }),
      ],
      [wire("lb", "app"), wire("app", "db")],
    );
    const engine = engineFor(g);
    const util = baseline(engine, (s) => s.nodes.app.utilization);
    const id = engine.inject({ type: "zone-failure", target: { kind: "global" }, intensity: 3 });
    const during = run(engine, 3);
    expect(during.at(-1)!.nodes.db.status).toBe("down");
    expect(mean(during, errorRate)).toBeGreaterThan(0.99);
    expect(engine.faults[0].notes.join(" ")).toContain("db");
    engine.heal(id);
    run(engine, 3);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);
    expect(mean(run(engine, 2), (s) => s.nodes.app.utilization)).toBeCloseTo(util, 1);
  });

  it("zone outage with redundant tiers: survivors carry it after the health check", () => {
    const g = compileV3(
      [
        comp("lb", "load-balancer", {
          instances: 2,
          healthCheckIntervalSec: 5,
          unhealthyThreshold: 2,
        }),
        comp("app", "app-server", { instances: 4, capacityPerInstance: 1000, maxRetries: 0 }),
        comp("db", "sql-db", { instances: 2, capacityPerInstance: 5000 }),
      ],
      [wire("lb", "app"), wire("app", "db")],
    );
    const engine = engineFor(g);
    const util = baseline(engine, (s) => s.nodes.app.utilization);
    engine.inject({ type: "zone-failure", target: { kind: "global" }, intensity: 2 });
    run(engine, 12); // the LB's health check (5 s × 2) routes around the dead half
    const after = run(engine, 2);
    expect(mean(after, errorRate)).toBeLessThan(0.01);
    // App 4 → 2 instances: twice the utilization.
    expect(mean(after, (s) => s.nodes.app.utilization)).toBeGreaterThan(util * 1.8);
  });

  it("memory leak: latency climbs in steps, then the node crashes until healed", () => {
    const engine = engineFor();
    const p99 = baseline(engine, (s) => s.nodes.app.p99);
    const id = engine.inject({
      type: "memory-leak",
      target: { kind: "node", id: "app" },
      intensity: 20,
    });
    const early = run(engine, 4);
    const late = run(engine, 14);
    expect(mean(late, (s) => s.nodes.app.p99)).toBeGreaterThan(mean(early, (s) => s.nodes.app.p99));
    expect(mean(late, (s) => s.nodes.app.p99)).toBeGreaterThan(p99 * 1.5);
    const crashed = run(engine, 3);
    expect(crashed.at(-1)!.nodes.app.status).toBe("down");
    engine.heal(id);
    run(engine, 3);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);
  });

  it("thread pool exhausted: the node queues without errors from health checks", () => {
    const engine = engineFor();
    const util = baseline(engine, (s) => s.nodes.app.utilization);
    const id = engine.inject({
      type: "thread-pool-exhausted",
      target: { kind: "node", id: "app" },
      intensity: 0.75,
    });
    const during = run(engine, 2);
    expect(mean(during, (s) => s.nodes.app.utilization)).toBeGreaterThan(util * 3.5);
    engine.heal(id);
    run(engine, 8);
    expect(mean(run(engine, 2), (s) => s.nodes.app.utilization)).toBeCloseTo(util, 1);
  });

  it("transient errors: the share fails; a caller's retries multiply the load on it", () => {
    const engine = engineFor();
    baseline(engine, errorRate);
    const id = engine.inject({
      type: "transient-errors",
      target: { kind: "node", id: "app" },
      intensity: 0.3,
    });
    expect(mean(run(engine, 2), errorRate)).toBeCloseTo(0.3, 1);
    engine.heal(id);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);

    // With 3 retries on the caller, the target sees λ(1 − f⁴)/(1 − f) ≈ 1.42 λ.
    const g = compileV3(
      [
        comp("api", "api-gateway", { instances: 4, capacityPerInstance: 10_000, maxRetries: 3 }),
        comp("app", "app-server", { instances: 4, capacityPerInstance: 1000 }),
      ],
      [wire("api", "app")],
    );
    const retrying = engineFor(g);
    const load = baseline(retrying, (s) => s.nodes.app.rpsIn);
    retrying.inject({
      type: "transient-errors",
      target: { kind: "node", id: "app" },
      intensity: 0.3,
    });
    run(retrying, 1);
    expect(mean(run(retrying, 2), (s) => s.nodes.app.rpsIn) / load).toBeCloseTo(1.42, 1);
  });

  it("disk full: writes fail, reads are served", () => {
    const engine = engineFor();
    baseline(engine, errorRate);
    const id = engine.inject({ type: "disk-full", target: { kind: "node", id: "db" } });
    const during = mean(run(engine, 2), errorRate);
    // Writes are 10% of requests; the cache's misses (reads) still work.
    expect(during).toBeGreaterThan(0.08);
    expect(during).toBeLessThan(0.12);
    engine.heal(id);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);
  });

  it("IOPS throttled: the node does a fraction of its work", () => {
    const engine = engineFor();
    const util = baseline(engine, (s) => s.nodes.db.utilization);
    const id = engine.inject({
      type: "iops-throttle",
      target: { kind: "node", id: "db" },
      intensity: 0.25,
    });
    expect(mean(run(engine, 2), (s) => s.nodes.db.utilization)).toBeCloseTo(util * 4, 1);
    engine.heal(id);
    run(engine, 2);
    expect(mean(run(engine, 2), (s) => s.nodes.db.utilization)).toBeCloseTo(util, 2);
  });

  it("deadlocks: a share of the writes is aborted", () => {
    const engine = engineFor();
    baseline(engine, errorRate);
    const id = engine.inject({
      type: "deadlock",
      target: { kind: "node", id: "db" },
      intensity: 0.5,
    });
    // Half of the writes (10% of requests) fail.
    expect(mean(run(engine, 2), errorRate)).toBeCloseTo(0.05, 1);
    engine.heal(id);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);
  });

  it("TLS certificate expired: every call to the node fails", () => {
    const engine = engineFor();
    baseline(engine, errorRate);
    const id = engine.inject({ type: "tls-expired", target: { kind: "node", id: "app" } });
    expect(mean(run(engine, 2), errorRate)).toBeGreaterThan(0.99);
    engine.heal(id);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);
  });

  it("DNS outage: only requests that need a fresh lookup fail", () => {
    const engine = engineFor(wide());
    baseline(engine, errorRate);
    const id = engine.inject({ type: "dns-outage", target: { kind: "node", id: "dns" } });
    expect(mean(run(engine, 2), errorRate)).toBeCloseTo(0.1, 1);
    engine.heal(id);
    expect(mean(run(engine, 2), errorRate)).toBeLessThan(0.01);
    // Same in steady state (`analyze()` under the fault).
    const steady = analyzeUnderFault(wide(), RPS, {
      type: "dns-outage",
      target: { kind: "node", id: "dns" },
    });
    expect(steady.ok && steady.steady.errorRate).toBeCloseTo(0.1, 2);
  });

  it("health check flapping: the target drops in and out of rotation", () => {
    const engine = engineFor(wide());
    baseline(engine, errorRate);
    engine.inject({
      type: "health-check-flapping",
      target: { kind: "edge", id: "e-lb-a" },
      intensity: 4,
      durationSec: 8,
    });
    const snaps = run(engine, 8);
    const aIn = snaps.map((s) => s.nodes.a.rpsIn);
    // In rotation for the first half of each 4 s period, out for the second.
    expect(mean(snaps.slice(0, 30), (s) => s.nodes.a.rpsIn)).toBeGreaterThan(RPS * 0.4);
    expect(mean(snaps.slice(50, 70), (s) => s.nodes.a.rpsIn)).toBe(0);
    expect(Math.max(...aIn)).toBeGreaterThan(0);
    expect(mean(run(engine, 2), (s) => s.nodes.a.rpsIn)).toBeGreaterThan(RPS * 0.4);
  });
});

describe("replica loss (CAP under a lost replica)", () => {
  const replicaLoss = (intensity: number): FaultSpec => ({
    type: "replica-loss",
    target: { kind: "node", id: "store" },
    intensity,
    durationSec: 120,
  });
  const steadyNode = (s: SteadyState, id: string) => s.nodes.find((n) => n.nodeId === id)!;

  it("is offered only to a store with a technology and at least two replicas", () => {
    const type = getFaultType("replica-loss")!;
    expect(type).toMatchObject({
      label: "Replica loss",
      category: "data",
      targets: ["node"],
      defaultDurationSec: 120,
    });
    expect(type.intensity).toMatchObject({
      label: "Replicas lost",
      min: 1,
      max: 7,
      step: 1,
      default: 1,
      format: "count",
    });

    const mixed = compileV3(
      [
        comp("lb", "load-balancer"),
        comp("q", "message-queue"),
        comp("plain", "nosql-db"),
        comp("single", "nosql-db", { technology: "cassandra", instances: 1 }),
        comp("db", "nosql-db", { technology: "cassandra", instances: 3 }),
        comp("sql", "sql-db", { technology: "postgres", instances: 3 }),
      ],
      [],
    );
    expect(nodeTargets(type, mixed).map((n) => n.id)).toEqual(["db"]);
    for (const id of ["lb", "q", "plain", "single", "sql"]) {
      const r = compileFault({ type: "replica-loss", target: { kind: "node", id } }, 0, {
        graph: mixed,
        readRatio: 0.9,
      });
      expect(r.ok, id).toBe(false);
    }
  });

  it("clamps an out-of-range intensity to replicas - 1 (the picker offers up to 7)", () => {
    // The picker's range is 1..7 for every store, but a lost primary is
    // `db-primary-failure`, so `build()` caps the loss at `replicas - 1`. On a
    // 3-replica set asking for 7 must isolate 2, and the notes the ChaosPanel
    // renders must say so: an unclamped 7 would report -4 survivors.
    const g = capStore("one");
    const r = compileFault(replicaLoss(7), 0, { graph: g, readRatio: 0.9 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // `compileFault` only clamps to the picker's range; the entry clamps again.
    expect(r.spec.intensity).toBe(7);
    const lost = r.modifiers.filter((m) => m.kind === "lostReplicas");
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({ targetIds: ["store"], value: 2, startT: 0 });
    expect(r.notes[0]).toMatch(/2 of 3 replicas cut off from replication/);
    expect(r.notes[0]).toMatch(/1 still in step/);

    // An in-range intensity passes through unchanged: the clamp is not eager.
    const one = compileFault(replicaLoss(1), 0, { graph: g, readRatio: 0.9 });
    expect(one.ok).toBe(true);
    if (!one.ok) return;
    expect(one.modifiers.find((m) => m.kind === "lostReplicas")?.value).toBe(1);
    expect(one.notes[0]).toMatch(/1 of 3 replicas cut off from replication/);
    expect(one.notes[0]).toMatch(/2 still in step/);
  });

  it("the fault notes say how many replicas must be in step: served stale, fresh, refused", () => {
    // The numbers are replicas that must be in step, not replicas one request
    // contacts (a MongoDB w:1 write or a DynamoDB strong read asks one node).
    const notes = (graph: SimGraph, lost: number) => {
      const r = compileFault(replicaLoss(lost), 0, { graph, readRatio: 0.9 });
      return r.ok ? r.notes : [];
    };
    // Eventual DynamoDB: the two numbers differ, so they can't be swapped.
    expect(notes(techStore("nosql-db", { technology: "dynamodb" }), 1)).toEqual([
      "1 of 3 replicas cut off from replication; 2 still in step. Replicas that must be in step: 1 for reads, 2 for writes.",
      "Reads are served; 33% of them may come from a copy that missed the last write.",
      "Writes go through.",
    ]);
    // Reads served and writes refused: each line follows its own quorum.
    expect(notes(techStore("nosql-db", { technology: "dynamodb" }), 2).slice(1)).toEqual([
      "Reads are served; 67% of them may come from a copy that missed the last write.",
      "Writes are refused: not enough replicas are in step.",
    ]);
    expect(notes(capStore("quorum"), 1)).toEqual([
      "1 of 3 replicas cut off from replication; 2 still in step. Replicas that must be in step: 2 for reads, 2 for writes.",
      "Reads are served fresh: enough replicas are in step.",
      "Writes go through.",
    ]);
    expect(notes(capStore("quorum"), 2)).toEqual([
      "2 of 3 replicas cut off from replication; 1 still in step. Replicas that must be in step: 2 for reads, 2 for writes.",
      "Reads are refused: not enough replicas are in step.",
      "Writes are refused: not enough replicas are in step.",
    ]);
  });

  it("ONE, RF 3, one replica lost: reads are served, stale, and no error above the baseline", () => {
    const g = capStore("one");
    const base = steadyNode(analyze(g, RPS), "store");
    const r = analyzeUnderFault(g, RPS, replicaLoss(1));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const store = steadyNode(r.steady, "store");
    // One of three copies is gone: a third of the SERVED reads may come from a
    // copy that missed the last write — `read.served × lost / replicas`.
    const servedReads = store.servedRps * 0.9;
    expect(store.staleReadRps).toBeGreaterThan(0);
    expect(store.staleReadRps!).toBeLessThanOrEqual(servedReads);
    expect(store.staleReadRps!).toBeCloseTo(servedReads * (1 / 3), 6);
    expect(store.staleReadShare).toBeCloseTo(1 / 3, 9);
    expect(store.errorRate).toBe(base.errorRate);
    expect(store.droppedRps).toBe(base.droppedRps);
  });

  it("an overloaded store counts only the reads it completed, in analyze and in 50 ticks", () => {
    // 3 × 100 rps of capacity against 1500 rps (90% reads): most reads are
    // dropped, and a read still queued was not served yet, so it can't be stale.
    const g = capStore("one", { capacityPerInstance: 100 });
    const fault = replicaLoss(1);
    const r = analyzeUnderFault(g, RPS, fault);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const store = steadyNode(r.steady, "store");
    const offeredReads = store.offeredRps * 0.9;
    expect(store.droppedRps).toBeGreaterThan(0);
    expect(store.staleReadRps).toBeGreaterThan(0);
    // Served reads only: at most what left the node, and well below the
    // third of the OFFERED reads the old (wrong) count would report.
    expect(store.staleReadRps!).toBeLessThanOrEqual(store.servedRps);
    expect(store.staleReadRps!).toBeLessThan(offeredReads * (1 / 3));
    expect(store.staleReadShare).toBeCloseTo(1 / 3, 9);

    // The tick must count COMPLETED reads too: `view(0).served` also holds the
    // reads still queued, so on a saturated store it overshoots by ~6×.
    const engine = new FlowEngine({ tickSamples: 100 });
    engine.load(g); // the default seed
    engine.setTraffic({ kind: "constant", rps: RPS });
    engine.inject(fault);
    const during = run(engine, 2.5); // 50 ticks
    expect(during).toHaveLength(50);
    const live = mean(during, (s) => s.nodes.store.staleReadRps ?? 0);
    expect(live).toBeGreaterThan(0);
    expect(Math.abs(live / store.staleReadRps! - 1)).toBeLessThan(0.05);
    for (const s of during) {
      // Stale reads are a share of what the node completed, never more: the
      // admitted (queued included) reads are not a bound on what was served.
      expect(s.nodes.store.staleReadRps ?? 0).toBeLessThanOrEqual(s.nodes.store.rpsOut);
    }
  });

  it("QUORUM with two lost and ALL with one: every read is refused, none is stale", () => {
    for (const [level, lost] of [
      ["quorum", 2],
      ["all", 1],
    ] as const) {
      const r = analyzeUnderFault(capStore(level), RPS, replicaLoss(lost));
      expect(r.ok, level).toBe(true);
      if (!r.ok) continue;
      const store = steadyNode(r.steady, "store");
      expect(store.errorRate, level).toBeGreaterThan(0);
      expect(store.droppedRps, level).toBeGreaterThan(0);
      expect(store.staleReadRps ?? 0, level).toBe(0);
    }
  });

  it("QUORUM with two lost: the LIVE tick refuses every read too, and never marks one stale", () => {
    // The Analyze path is covered above; the tick is the other producer of the
    // same rule (`refusedByClass` in `core/tick.ts`) and had no test of its
    // own. Zeroing that block left the whole suite green while the tick served
    // traffic the quorum can't reach, and then reported it as stale reads.
    const g = capStore("quorum");
    const fault = replicaLoss(2);
    const steady = analyzeUnderFault(g, RPS, fault);
    expect(steady.ok).toBe(true);
    if (!steady.ok) return;
    const store = steadyNode(steady.steady, "store");
    expect(store.errorRate).toBeGreaterThan(0.9);
    expect(store.droppedRps).toBeCloseTo(store.offeredRps, 6);
    expect(store.servedRps).toBeCloseTo(0, 6);

    const engine = new FlowEngine({ tickSamples: 100 });
    engine.load(g); // the default seed
    engine.setTraffic({ kind: "constant", rps: RPS });
    engine.inject(fault);
    const during = run(engine, 2.5); // 50 ticks with the fault active
    expect(during).toHaveLength(50);
    // One survivor can't reach a read quorum of two or a write quorum of two:
    // every request is refused at the store, exactly as `analyzeUnderFault` says.
    expect(mean(during, (s) => s.nodes.store.errorRate)).toBeGreaterThan(0.9);
    const offered = mean(during, (s) => s.nodes.store.rpsIn);
    expect(offered).toBeGreaterThan(RPS * 0.95);
    // Every offered request is dropped (the refusal is all of them, not a share).
    expect(mean(during, (s) => s.nodes.store.drops)).toBeGreaterThanOrEqual(offered * 0.999);
    expect(mean(during, (s) => s.nodes.store.rpsOut)).toBeLessThan(1);
    expect(mean(during, errorRate)).toBeGreaterThan(0.9);
    // Refused, never served: no read came back from a copy, so no stale field.
    expect(during.every((s) => (s.nodes.store.staleReadRps ?? 0) === 0)).toBe(true);
    expect(during.every((s) => (s.nodes.store.staleReadShare ?? 0) === 0)).toBe(true);
    expect(store.staleReadRps ?? 0).toBe(0);
    expect(store.staleReadShare ?? 0).toBe(0);
  });

  it("QUORUM with one lost (survivors == readQuorum): reads are served FRESH, never stale", () => {
    // `eventualReads` gates the stale share: a QUORUM read reaches both
    // survivors, so the answer is fresh even though a third copy is gone.
    // Dropping that guard made the store report a third of its reads as stale.
    const g = capStore("quorum");
    const base = steadyNode(analyze(g, RPS), "store");
    expect(base.errorRate).toBe(0);
    const r = analyzeUnderFault(g, RPS, replicaLoss(1));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const store = steadyNode(r.steady, "store");
    // Served, not refused: two of three survivors still reach a quorum of two.
    expect(store.errorRate).toBe(base.errorRate);
    expect(store.droppedRps).toBe(base.droppedRps);
    expect(store.servedRps).toBeGreaterThan(0);
    // ...and every served read is fresh: a strong read never hits a lagging copy.
    expect(store.staleReadRps ?? 0).toBe(0);
    expect(store.staleReadShare ?? 0).toBe(0);

    const engine = new FlowEngine({ tickSamples: 100 });
    engine.load(g); // the default seed
    engine.setTraffic({ kind: "constant", rps: RPS });
    engine.inject(replicaLoss(1));
    const during = run(engine, 2.5); // 50 ticks
    expect(during).toHaveLength(50);
    expect(mean(during, (s) => s.nodes.store.errorRate)).toBeLessThan(0.01);
    expect(mean(during, (s) => s.nodes.store.rpsOut)).toBeGreaterThan(RPS * 0.9);
    expect(during.every((s) => (s.nodes.store.staleReadRps ?? 0) === 0)).toBe(true);
    expect(during.every((s) => (s.nodes.store.staleReadShare ?? 0) === 0)).toBe(true);
  });

  it("reads alone are refused by a lost read quorum, with no write to blame", () => {
    // A read-only design (`reads` call kind): the error can only come from the
    // read quorum, never from a write refused by the write quorum.
    for (const [level, lost] of [
      ["quorum", 2],
      ["all", 1],
    ] as const) {
      const g = capStore(level, {}, { kind: "reads" });
      const base = steadyNode(analyze(g, RPS), "store");
      expect(base.writeRps, level).toBe(0);
      expect(base.errorRate, level).toBe(0);
      const r = analyzeUnderFault(g, RPS, replicaLoss(lost));
      expect(r.ok, level).toBe(true);
      if (!r.ok) continue;
      const store = steadyNode(r.steady, "store");
      expect(store.writeRps, level).toBe(0);
      expect(store.errorRate, level).toBeGreaterThan(0);
      expect(store.droppedRps, level).toBeGreaterThan(0);
      expect(store.staleReadRps ?? 0, level).toBe(0);
      // Every offered request is a read, and every one is refused.
      expect(store.servedRps, level).toBe(0);
    }
  });

  it("writes alone are refused by a lost write quorum, with no read to blame or mark stale", () => {
    // A write-only design (`writes` call kind): every request is a write, so an
    // error here can only come from `refuseWrites` — no read exists that a lost
    // read quorum could explain, and nothing was served to be stale.
    const g = capStore("quorum", {}, { kind: "writes" });
    const base = steadyNode(analyze(g, RPS), "store");
    expect(base.writeRps).toBeCloseTo(base.offeredRps, 6);
    expect(base.errorRate).toBe(0);
    expect(base.servedRps).toBeGreaterThan(0);
    const r = analyzeUnderFault(g, RPS, replicaLoss(2));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const store = steadyNode(r.steady, "store");
    // Two of three copies gone: a write needs two, so every write is refused.
    expect(store.writeRps).toBeCloseTo(store.offeredRps, 6);
    expect(store.errorRate).toBeGreaterThan(0);
    expect(store.droppedRps).toBeGreaterThan(0);
    expect(store.droppedRps).toBeCloseTo(store.offeredRps, 6);
    expect(store.servedRps).toBe(0);
    // Refused, never served: neither stale field appears.
    expect(store.staleReadRps).toBeUndefined();
    expect(store.staleReadShare).toBeUndefined();
  });

  it("ALL with the whole replica set up (survivors == readQuorum) serves fresh reads", () => {
    // The boundary of `survivors < readQuorum`: three survivors reach a quorum
    // of three, so a `<=` would refuse reads even with no replica lost.
    const g = capStore("all");
    const base = steadyNode(analyze(g, RPS), "store");
    expect(base.errorRate).toBe(0);
    const effects = effectsAt(
      [{ kind: "lostReplicas", targetIds: ["store"], value: 0, startT: 0 }],
      0,
    );
    expect(effects).not.toBeNull();
    const store = steadyNode(analyze(g, RPS, undefined, effects), "store");
    expect(store.errorRate).toBe(base.errorRate);
    expect(store.errorRate).toBe(0);
    expect(store.droppedRps).toBe(0);
    expect(store.staleReadRps ?? 0).toBe(0);
    expect(store.servedRps).toBeCloseTo(base.servedRps, 6);
  });

  it("DynamoDB, 2 of 3 lost: eventual reads are served stale, strong ones are refused", () => {
    // DynamoDB keeps 3 replicas per partition: any one of them serves an
    // eventually consistent read, only the leader serves writes and strongly
    // consistent reads, and the leader needs a quorum (2 of 3) of the group.
    const eventual = techStore("nosql-db", { technology: "dynamodb" }, { kind: "reads" });
    const base = steadyNode(analyze(eventual, RPS), "store");
    expect(base.errorRate).toBe(0);
    const r = analyzeUnderFault(eventual, RPS, replicaLoss(2));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const store = steadyNode(r.steady, "store");
    // One survivor still serves the read; two thirds of the served reads may
    // come from a copy that missed the last write. No write exists to blame.
    expect(store.writeRps).toBe(0);
    expect(store.servedRps).toBeGreaterThan(0);
    expect(store.errorRate).toBe(0);
    expect(store.staleReadRps).toBeCloseTo(store.servedRps * (2 / 3), 6);
    expect(store.staleReadShare).toBeCloseTo(2 / 3, 9);

    // The live tick agrees on the same share of the reads it completed.
    const engine = new FlowEngine({ tickSamples: 100 });
    engine.load(eventual);
    engine.setTraffic({ kind: "constant", rps: RPS });
    engine.inject(replicaLoss(2));
    const during = run(engine, 2.5);
    expect(during).toHaveLength(50);
    const live = mean(during, (s) => s.nodes.store.staleReadRps ?? 0);
    expect(live).toBeGreaterThan(0);
    expect(Math.abs(live / store.staleReadRps! - 1)).toBeLessThan(0.05);

    const strong = techStore(
      "nosql-db",
      { technology: "dynamodb", readConsistency: "strong" },
      { kind: "reads" },
    );
    const s = analyzeUnderFault(strong, RPS, replicaLoss(2));
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    const strongStore = steadyNode(s.steady, "store");
    // Only the leader serves a strong read, and one replica of three is not a
    // quorum to lead with: refused, not stale.
    expect(strongStore.errorRate).toBeGreaterThan(0);
    expect(strongStore.servedRps).toBe(0);
    expect(strongStore.staleReadRps ?? 0).toBe(0);
  });

  it("DynamoDB, 2 of 3 lost on a write-only graph: the write quorum refuses every write", () => {
    for (const readConsistency of ["eventual", "strong"] as const) {
      const g = techStore(
        "nosql-db",
        { technology: "dynamodb", readConsistency },
        { kind: "writes" },
      );
      const base = steadyNode(analyze(g, RPS), "store");
      expect(base.errorRate, readConsistency).toBe(0);
      const r = analyzeUnderFault(g, RPS, replicaLoss(2));
      expect(r.ok, readConsistency).toBe(true);
      if (!r.ok) continue;
      const store = steadyNode(r.steady, "store");
      expect(store.writeRps, readConsistency).toBeCloseTo(store.offeredRps, 6);
      // Only the leader serves writes, and it needs a quorum (2 of 3) of the
      // replication group: one survivor is not enough.
      expect(store.errorRate, readConsistency).toBeGreaterThan(0);
      expect(store.servedRps, readConsistency).toBe(0);
      expect(store.staleReadRps ?? 0, readConsistency).toBe(0);
    }
  });

  it("MongoDB, one of three members lost: secondary reads go stale, primary reads do not", () => {
    for (const writeConcern of ["majority", "1"] as const) {
      const secondary = techStore(
        "nosql-db",
        {
          technology: "mongodb",
          instances: 3,
          shards: 1,
          readPreference: "secondaryPreferred",
          writeConcern,
        },
        { kind: "reads" },
      );
      const base = steadyNode(analyze(secondary, RPS), "store");
      expect(base.errorRate, writeConcern).toBe(0);
      const r = analyzeUnderFault(secondary, RPS, replicaLoss(1));
      expect(r.ok, writeConcern).toBe(true);
      if (!r.ok) continue;
      const store = steadyNode(r.steady, "store");
      expect(store.servedRps, writeConcern).toBeGreaterThan(0);
      expect(store.errorRate, writeConcern).toBe(0);
      expect(store.staleReadRps, writeConcern).toBeCloseTo(store.servedRps * (1 / 3), 6);
      expect(store.staleReadShare, writeConcern).toBeCloseTo(1 / 3, 9);

      const primary = techStore(
        "nosql-db",
        {
          technology: "mongodb",
          instances: 3,
          shards: 1,
          readPreference: "primary",
          writeConcern,
        },
        { kind: "reads" },
      );
      const p = analyzeUnderFault(primary, RPS, replicaLoss(1));
      expect(p.ok, writeConcern).toBe(true);
      if (!p.ok) continue;
      const primaryStore = steadyNode(p.steady, "store");
      expect(primaryStore.servedRps, writeConcern).toBeGreaterThan(0);
      expect(primaryStore.errorRate, writeConcern).toBe(0);
      // The primary serves the read: fresh even with a secondary gone.
      expect(primaryStore.staleReadRps ?? 0, writeConcern).toBe(0);
    }
  });

  it("MongoDB, one of three members lost: writes go through for both write concerns", () => {
    for (const writeConcern of ["majority", "1"] as const) {
      const g = techStore(
        "nosql-db",
        { technology: "mongodb", instances: 3, shards: 1, writeConcern },
        { kind: "writes" },
      );
      const r = analyzeUnderFault(g, RPS, replicaLoss(1));
      expect(r.ok, writeConcern).toBe(true);
      if (!r.ok) continue;
      const store = steadyNode(r.steady, "store");
      // Two of three members still make a majority: the primary stays.
      expect(store.errorRate, writeConcern).toBe(0);
      expect(store.servedRps, writeConcern).toBeGreaterThan(0);
    }
  });

  it("MongoDB, two of three members lost: the primary steps down, so no write goes through", () => {
    for (const writeConcern of ["majority", "1"] as const) {
      const g = techStore(
        "nosql-db",
        { technology: "mongodb", instances: 3, shards: 1, writeConcern },
        { kind: "writes" },
      );
      const base = steadyNode(analyze(g, RPS), "store");
      expect(base.errorRate, writeConcern).toBe(0);
      const r = analyzeUnderFault(g, RPS, replicaLoss(2));
      expect(r.ok, writeConcern).toBe(true);
      if (!r.ok) continue;
      const store = steadyNode(r.steady, "store");
      expect(store.writeRps, writeConcern).toBeCloseTo(store.offeredRps, 6);
      // A primary that sees one of three members is in the minority: whatever
      // the write concern, there is no primary to take the write.
      expect(store.droppedRps, writeConcern).toBeCloseTo(store.offeredRps, 6);
      expect(store.servedRps, writeConcern).toBe(0);
    }
  });

  it("MongoDB, two of three members lost: primary reads are refused, secondary reads stay stale", () => {
    for (const writeConcern of ["majority", "1"] as const) {
      const reads = (readPreference: "primary" | "secondaryPreferred") =>
        techStore(
          "nosql-db",
          { technology: "mongodb", instances: 3, shards: 1, readPreference, writeConcern },
          { kind: "reads" },
        );

      const p = analyzeUnderFault(reads("primary"), RPS, replicaLoss(2));
      expect(p.ok, writeConcern).toBe(true);
      if (!p.ok) continue;
      const primary = steadyNode(p.steady, "store");
      expect(primary.writeRps, writeConcern).toBe(0);
      expect(primary.droppedRps, writeConcern).toBeCloseTo(primary.offeredRps, 6);
      expect(primary.servedRps, writeConcern).toBe(0);
      expect(primary.staleReadRps ?? 0, writeConcern).toBe(0);

      const s = analyzeUnderFault(reads("secondaryPreferred"), RPS, replicaLoss(2));
      expect(s.ok, writeConcern).toBe(true);
      if (!s.ok) continue;
      const secondary = steadyNode(s.steady, "store");
      expect(secondary.errorRate, writeConcern).toBe(0);
      expect(secondary.servedRps, writeConcern).toBeGreaterThan(0);
      expect(secondary.staleReadRps, writeConcern).toBeCloseTo(secondary.servedRps * (2 / 3), 6);
      expect(secondary.staleReadShare, writeConcern).toBeCloseTo(2 / 3, 9);
    }
  });

  it("SQL read replica with lag: a lost replica marks its reads stale, the primary stays as it was", () => {
    const graph = (lagMs: number): SimGraph =>
      compileV3(
        [
          comp("client", "client"),
          comp("app", "app-server", { instances: 4, capacityPerInstance: 5000, maxRetries: 0 }),
          comp("primary", "sql-db", {
            technology: "postgres",
            instances: 3,
            capacityPerInstance: 20_000,
            writeCapacityRps: 5_000,
            writeServiceTimeMs: 1.5,
          }),
          comp("replica", "read-replica", {
            technology: "postgres",
            instances: 2,
            capacityPerInstance: 20_000,
            serviceTimeMs: 1.5,
            replicationLagMs: lagMs,
          }),
        ],
        [
          wire("client", "app"),
          wire("app", "primary", { rule: { kind: "writes" } }),
          wire("app", "replica", { rule: { kind: "reads" } }),
        ],
      );
    const g = graph(100);
    // Only the read replica is offered the fault: the primary belongs to
    // db-primary-failure.
    expect(nodeTargets(getFaultType("replica-loss")!, g).map((n) => n.id)).toEqual(["replica"]);

    const fault: FaultSpec = {
      type: "replica-loss",
      target: { kind: "node", id: "replica" },
      intensity: 1,
      durationSec: 120,
    };
    const base = analyze(g, RPS);
    const r = analyzeUnderFault(g, RPS, fault);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const replica = steadyNode(r.steady, "replica");
    expect(steadyNode(base, "replica").staleReadRps).toBeUndefined();
    // One of two copies gone: half of the reads the replica served may be stale.
    expect(replica.servedRps).toBeGreaterThan(0);
    expect(replica.staleReadRps).toBeCloseTo(replica.servedRps * (1 / 2), 6);
    expect(replica.staleReadShare).toBeCloseTo(1 / 2, 9);

    // The primary keeps the numbers it has without the fault, and never goes stale.
    const primary = steadyNode(r.steady, "primary");
    const primaryBase = steadyNode(base, "primary");
    expect(primary.errorRate).toBe(primaryBase.errorRate);
    expect(primary.servedRps).toBe(primaryBase.servedRps);
    expect(primary.staleReadRps).toBeUndefined();
    expect(primary.staleReadShare).toBeUndefined();

    // Lag 0: the copy is in sync, so a lost copy is never stale.
    const inSync = analyzeUnderFault(graph(0), RPS, fault);
    expect(inSync.ok).toBe(true);
    if (!inSync.ok) return;
    expect(steadyNode(inSync.steady, "replica").staleReadRps ?? 0).toBe(0);
  });

  it("Redis and OpenSearch go stale under a loss; S3 (CP, multi-AZ) keeps serving fresh", () => {
    // Redis has no classes or throttle: the replica set alone must turn the CAP
    // path on. Two copies, one lost: half of the served reads may be stale.
    const redis = techStore("cache", { technology: "redis", instances: 2 }, { kind: "reads" });
    const rr = analyzeUnderFault(redis, RPS, replicaLoss(1));
    expect(rr.ok).toBe(true);
    if (!rr.ok) return;
    const redisStore = steadyNode(rr.steady, "store");
    expect(redisStore.servedRps).toBeGreaterThan(0);
    expect(redisStore.staleReadRps).toBeCloseTo(redisStore.servedRps * (1 / 2), 6);

    // OpenSearch: 1 replica per shard over 2 instances = 2 copies of a shard.
    const search = techStore(
      "search",
      { technology: "opensearch", instances: 2, shards: 5, replicas: 1 },
      { kind: "reads" },
    );
    const sr = analyzeUnderFault(search, RPS, replicaLoss(1));
    expect(sr.ok).toBe(true);
    if (!sr.ok) return;
    const searchStore = steadyNode(sr.steady, "store");
    expect(searchStore.servedRps).toBeGreaterThan(0);
    expect(searchStore.staleReadRps).toBeCloseTo(searchStore.servedRps * (1 / 2), 6);

    // S3 is strongly consistent: 3 copies, but losing 2 refuses nothing and
    // never marks a read stale.
    const s3 = techStore("object-storage", { technology: "s3" }, { kind: "reads" });
    const s3Base = steadyNode(analyze(s3, RPS), "store");
    const s3r = analyzeUnderFault(s3, RPS, replicaLoss(2));
    expect(s3r.ok).toBe(true);
    if (!s3r.ok) return;
    const s3Store = steadyNode(s3r.steady, "store");
    expect(s3Store.servedRps).toBeCloseTo(s3Base.servedRps, 6);
    expect(s3Store.errorRate).toBe(s3Base.errorRate);
    expect(s3Store.staleReadRps).toBeUndefined();

    // Memcached has no replication: a lost node is a miss, so no fault is offered.
    const memcached = compileV3(
      [comp("m", "cache", { technology: "memcached", instances: 3 })],
      [],
    );
    expect(nodeTargets(getFaultType("replica-loss")!, memcached)).toEqual([]);
  });

  it("the live tick marks stale reads on a store with only a replica set (Redis, SQL read replica)", () => {
    // Neither profile has classes or a throttle, so the replica set alone must
    // send the tick down the technology path, as it does `analyze()`.
    for (const [label, params, componentId] of [
      ["redis", { technology: "redis", instances: 2 }, "cache"],
      [
        "read-replica",
        { technology: "postgres", instances: 2, replicationLagMs: 100 },
        "read-replica",
      ],
    ] as const) {
      const engine = new FlowEngine({ tickSamples: 100 });
      engine.load(techStore(componentId, params, { kind: "reads" }));
      engine.setTraffic({ kind: "constant", rps: RPS });
      engine.inject(replicaLoss(1));
      const during = run(engine, 2.5); // 50 ticks
      expect(during, label).toHaveLength(50);
      expect(during.at(-1)!.nodes.store.staleReadShare, label).toBeCloseTo(1 / 2, 9);
      expect(
        mean(during, (s) => s.nodes.store.staleReadRps ?? 0),
        label,
      ).toBeGreaterThan(0);
    }
  });

  it("the notes of a read replica agree with the engine: fresh at lag 0, stale with lag", () => {
    const notes = (replicationLagMs: number) => {
      const g = techStore("read-replica", {
        technology: "postgres",
        instances: 2,
        replicationLagMs,
      });
      const r = compileFault(replicaLoss(1), 0, { graph: g, readRatio: 0.9 });
      return r.ok ? r.notes : [];
    };
    const first =
      "1 of 2 replicas cut off from replication; 1 still in step. Replicas that must be in step: 1 for reads, 1 for writes.";
    expect(notes(0)).toEqual([
      first,
      "Reads are served fresh: replication lag is 0.",
      "Writes go through.",
    ]);
    expect(notes(100)).toEqual([
      first,
      "Reads are served; 50% of them may come from a copy that missed the last write.",
      "Writes go through.",
    ]);
  });

  it("a read replica in sync (lag 0) is never stale in the live tick either, as in analyze", () => {
    const g = techStore(
      "read-replica",
      { technology: "postgres", instances: 2, replicationLagMs: 0 },
      { kind: "reads" },
    );
    const steady = analyzeUnderFault(g, RPS, replicaLoss(1));
    expect(steady.ok).toBe(true);
    if (!steady.ok) return;
    const store = steadyNode(steady.steady, "store");
    expect(store.servedRps).toBeGreaterThan(0);
    expect(store.staleReadRps).toBeUndefined();

    const engine = new FlowEngine({ tickSamples: 100 });
    engine.load(g);
    engine.setTraffic({ kind: "constant", rps: RPS });
    engine.inject(replicaLoss(1));
    const during = run(engine, 2.5); // 50 ticks
    expect(during).toHaveLength(50);
    expect(mean(during, (s) => s.nodes.store.rpsOut)).toBeGreaterThan(0);
    expect(during.every((s) => s.nodes.store.staleReadRps === undefined)).toBe(true);
    expect(during.every((s) => s.nodes.store.staleReadShare === undefined)).toBe(true);
  });

  it("with no replica lost, a store with only a replica set reports exactly what it did without one", () => {
    // Redis and a read replica have no classes or throttle: until a copy is
    // lost they keep the generic station's numbers (p50 = ln 2 × service time,
    // not the union bound of the technology path).
    for (const [componentId, params] of [
      ["cache", { technology: "redis", instances: 2 }],
      ["read-replica", { technology: "postgres", instances: 2, replicationLagMs: 100 }],
    ] as const) {
      // 1,500 rps on 2 × 20,000 (idle) and on 2 × 500 (saturated).
      for (const capacityPerInstance of [20_000, 500]) {
        const label = `${componentId} at ${capacityPerInstance}`;
        const graph = techStore(componentId, { ...params, capacityPerInstance }, { kind: "reads" });
        const without = structuredClone(graph);
        const store = without.nodes.find((n) => n.id === "store")!;
        expect(store.tech?.replicaSet, label).toBeDefined();
        delete store.tech!.replicaSet;
        // With no technology at all the node is certainly on the generic
        // station, so its latencies are the reference.
        const generic = structuredClone(graph);
        delete generic.nodes.find((n) => n.id === "store")!.tech;

        const steady = analyze(graph, RPS);
        expect(steady, label).toStrictEqual(analyze(without, RPS));
        expect(steadyNode(steady, "store").utilization > 1, label).toBe(
          capacityPerInstance === 500,
        );
        const hop = (s: SteadyState) => {
          const n = steadyNode(s, "store");
          return [n.p50Ms, n.p95Ms, n.p99Ms, n.meanLatencyMs, n.queueWaitMs];
        };
        expect(hop(steady), label).toStrictEqual(hop(analyze(generic, RPS)));

        const live = (g: SimGraph) => {
          const engine = new FlowEngine({ tickSamples: 100 });
          engine.load(g);
          engine.setTraffic({ kind: "constant", rps: RPS });
          return run(engine, 2.5); // 50 ticks
        };
        const ticks = live(graph);
        expect(ticks, label).toStrictEqual(live(without));
        const hops = (snaps: TickSnapshot[]) =>
          snaps.map(({ nodes: { store: n } }) => [n.p50, n.p95, n.p99]);
        expect(hops(ticks), label).toStrictEqual(hops(live(generic)));
      }
    }
  });

  it("a lost-replica effect on a store without a replica set changes nothing", () => {
    // A fault stays active when the technology is swapped under it (Redis to
    // Memcached): with no copies to lose, the node keeps the generic path.
    const g = techStore("cache", { technology: "memcached", instances: 2 }, { kind: "reads" });
    const effects = effectsAt(
      [{ kind: "lostReplicas", targetIds: ["store"], value: 1, startT: 0 }],
      0,
    );
    expect(effects).not.toBeNull();
    expect(analyze(g, RPS, undefined, effects)).toStrictEqual(analyze(g, RPS));
  });

  it("never targets the SQL primary once it carries a replica set (db-primary-failure owns it)", () => {
    // Slice 2 gives both SQL types a replica set; the primary stays out of
    // `replica-loss` (its failover is `db-primary-failure`), while the read
    // replica in the same graph is offered.
    const g = compileV3(
      [
        comp("client", "client"),
        comp("app", "app-server", { instances: 4, capacityPerInstance: 5000, maxRetries: 0 }),
        comp("primary", "sql-db", { technology: "postgres", instances: 3 }),
        comp("replica", "read-replica", { technology: "postgres", instances: 2 }),
      ],
      [wire("client", "app"), wire("app", "primary"), wire("app", "replica")],
    );
    const primary = g.nodes.find((n) => n.id === "primary")!;
    expect(primary.tech?.replicaSet).toMatchObject({ replicas: 3 });
    expect(nodeTargets(getFaultType("replica-loss")!, g).map((n) => n.id)).toEqual(["replica"]);
  });

  it("analyzeUnderFault and 50 ticks agree on the stale reads; healing clears them", () => {
    const g = capStore("one");
    const fault = replicaLoss(1);
    const steady = analyzeUnderFault(g, RPS, fault);
    expect(steady.ok).toBe(true);
    if (!steady.ok) return;
    const store = steadyNode(steady.steady, "store");
    expect(store.staleReadRps).toBeGreaterThan(0);
    expect(store.staleReadShare).toBeCloseTo(1 / 3, 9);

    const engine = new FlowEngine({ tickSamples: 100 });
    engine.load(g); // the default seed
    engine.setTraffic({ kind: "constant", rps: RPS });
    const id = engine.inject(fault);
    const during = run(engine, 2.5); // 50 ticks
    expect(during).toHaveLength(50);
    const live = mean(during, (s) => s.nodes.store.staleReadRps ?? 0);
    expect(live).toBeGreaterThan(0);
    expect(Math.abs(live / store.staleReadRps! - 1)).toBeLessThan(0.05);
    // Same key presence in both producers; generic nodes never carry it.
    expect(Object.keys(store)).toContain("staleReadRps");
    expect(Object.keys(store)).toContain("staleReadShare");
    expect(Object.keys(during.at(-1)!.nodes.store)).toContain("staleReadRps");
    expect(during.at(-1)!.nodes.store.staleReadShare).toBeCloseTo(1 / 3, 9);
    expect(during.every((s) => s.nodes.app.staleReadRps === undefined)).toBe(true);
    expect(during.every((s) => s.nodes.app.staleReadShare === undefined)).toBe(true);
    expect(Object.keys(steadyNode(steady.steady, "app"))).not.toContain("staleReadRps");
    expect(Object.keys(steadyNode(steady.steady, "app"))).not.toContain("staleReadShare");

    // Healed (no effects active): the field is absent, not 0.
    engine.heal(id);
    const healed = run(engine, 1);
    expect(healed.every((s) => s.nodes.store.staleReadRps === undefined)).toBe(true);
    expect(healed.every((s) => s.nodes.store.staleReadShare === undefined)).toBe(true);
    expect(steadyNode(analyze(g, RPS), "store").staleReadRps).toBeUndefined();
  });
});

describe("circuit breaker (tick loop)", () => {
  /** Client → App (no retries) → Breaker → Payments. */
  const guarded = (breaker: Record<string, number> = {}) =>
    compileV3(
      [
        comp("app", "app-server", { instances: 4, capacityPerInstance: 1000, maxRetries: 0 }),
        comp("cb", "circuit-breaker", {
          instances: 2,
          capacityPerInstance: 50_000,
          openDurationSec: 5,
          minimumCalls: 100,
          ...breaker,
        }),
        comp("pay", "app-server", { instances: 4, capacityPerInstance: 1000 }),
      ],
      [wire("app", "cb"), wire("cb", "pay")],
    );
  const state = (s: TickSnapshot) => s.nodes.cb.extra?.breakerState;

  it("stays closed (and changes nothing) while the dependency is healthy", () => {
    const engine = engineFor(guarded());
    const snaps = run(engine, 5);
    expect(snaps.every((s) => state(s) === "closed")).toBe(true);
    expect(mean(snaps.slice(20), errorRate)).toBe(0);
  });

  it("opens on failures (nothing reaches the dependency), probes half-open, closes after the heal", () => {
    const engine = engineFor(guarded());
    run(engine, 3);
    const id = engine.inject({ type: "kill-node", target: { kind: "node", id: "pay" } });
    const failing = run(engine, 2);
    expect(failing.some((s) => state(s) === "open")).toBe(true);
    // Open: the dependency gets nothing and callers fail fast (from the tick
    // after the one whose failures tripped it).
    const open = failing.filter((s) => state(s) === "open").slice(1);
    expect(mean(open, (s) => s.nodes.pay.rpsIn)).toBe(0);
    expect(mean(open, errorRate)).toBeGreaterThan(0.99);

    engine.heal(id);
    // After the open duration (5 s) the probes succeed and it closes.
    const recovering = run(engine, 7);
    expect(recovering.some((s) => state(s) === "half-open")).toBe(true);
    expect(state(recovering.at(-1)!)).toBe("closed");
    expect(mean(run(engine, 2), errorRate)).toBe(0);
  });

  it("a slow dependency trips it through its own timeout", () => {
    const engine = engineFor(guarded({ timeoutMs: 50 }));
    run(engine, 3);
    engine.inject({ type: "slow-node", target: { kind: "node", id: "pay" }, intensity: 10 });
    const snaps = run(engine, 3);
    expect(snaps.some((s) => state(s) === "open")).toBe(true);
  });

  it("is bit-identical across runs (no random numbers)", () => {
    const go = () => {
      const engine = engineFor(guarded());
      run(engine, 2);
      engine.inject({ type: "kill-node", target: { kind: "node", id: "pay" } });
      return run(engine, 8).map((s) => [state(s), s.global.errorRate, s.nodes.pay.rpsIn]);
    };
    expect(go()).toEqual(go());
  });
});
