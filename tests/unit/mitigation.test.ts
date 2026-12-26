import { withReturns } from "@/domain/graph/returns";
import type { Edge, Node } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { applyDiff } from "@/advisor/graph";
import {
  mitigationsFor,
  MITIGATION_RETRIES,
  STABLE_UNHEALTHY_THRESHOLD,
} from "@/advisor/mitigation";
import type { AdvisorContext } from "@/advisor/types";
import { edgeRuleOf } from "@/domain/graph/edgeRules";
import { technologiesOf } from "@/domain/components/technologies";
import { FlowEngine } from "@/engine/engine";
import { edgeTargets, FAULT_CATALOG, nodeTargets } from "@/engine/faults/catalog";
import type { FaultSpec } from "@/engine/faults/types";
import { TICK_SEC } from "@/engine/traffic/types";
import { comp, wire, compileV3 } from "./engineFixtures";

type Graph = { nodes: Node[]; edges: Edge[] };

const ctx: AdvisorContext = { readRatio: 0.9, load: { lb: 1000, a: 500, b: 500, db: 100, q: 50 } };

/**
 * DNS → LB → App A, App B (no retries) → Payments; A → Cache → DB; A, B → DB;
 * A → Queue → Worker; A → Store (Cassandra, RF 3, for `replica-loss`).
 * One of everything a fault in the catalog can target.
 */
function design(): Graph {
  return {
    nodes: [
      comp("dns", "dns", { lookupShare: 0.2 }),
      comp("lb", "load-balancer", { instances: 2 }),
      comp("a", "app-server", { instances: 2, maxRetries: 0 }),
      comp("b", "app-server", { instances: 2, maxRetries: 0 }),
      comp("pay", "app-server", { instances: 1 }),
      comp("db", "sql-db", { instances: 1 }),
      comp("store", "nosql-db", {
        technology: "cassandra",
        instances: 3,
        capacityPerInstance: 20_000,
        replicationFactor: 3,
      }),
      comp("cache", "cache"),
      comp("q", "message-queue"),
      comp("wk", "worker-pool"),
    ],
    edges: withReturns([
      wire("dns", "lb"),
      wire("lb", "a"),
      wire("lb", "b"),
      wire("a", "pay"),
      wire("a", "cache"),
      wire("cache", "db", { sourceComponent: "cache" }),
      wire("a", "db"),
      wire("b", "db"),
      wire("a", "store", { rule: { kind: "writes" } }),
      wire("a", "q"),
      wire("q", "wk"),
    ]),
  };
}

/** A fault of every type on its first valid target in `design()`. */
function everyFault(): FaultSpec[] {
  const sim = compileV3(design().nodes, design().edges);
  return FAULT_CATALOG.map((f) => ({
    type: f.type,
    target: f.targets.includes("global")
      ? { kind: "global" }
      : f.targets.includes("edge")
        ? { kind: "edge", id: edgeTargets(f, sim)[0].id }
        : { kind: "node", id: nodeTargets(f, sim)[0].id },
    ...(f.intensity ? { intensity: f.intensity.default } : {}),
  }));
}

const fixOf = (fault: FaultSpec, id: string, g = design()) =>
  mitigationsFor(fault, g, ctx).find((m) => m.id === `${fault.type}:${id}`)?.fix;
const params = (g: Graph, id: string) =>
  (g.nodes.find((n) => n.id === id)!.data as { params: Record<string, unknown> }).params;
const ofType = (g: Graph, componentId: string) =>
  g.nodes.find((n) => (n.data as { componentId?: string }).componentId === componentId);

describe("mitigations (CHS-06)", () => {
  it("every fault type has tips; every fix is pure and leaves a graph that compiles", () => {
    const g = design();
    const before = JSON.stringify(g);
    for (const fault of everyFault()) {
      const tips = mitigationsFor(fault, g, ctx);
      expect(tips.length, fault.type).toBeGreaterThan(0);
      expect(new Set(tips.map((t) => t.id)).size, fault.type).toBe(tips.length);
      for (const t of tips.filter((x) => x.fix)) {
        const diff = t.fix!.preview(g);
        expect(t.fix!.preview(g), t.id).toEqual(diff);
        expect(JSON.stringify(g), t.id).toBe(before);
        const after = applyDiff(g, diff);
        expect(compileV3(after.nodes, after.edges).warnings, t.id).toEqual([]);
      }
    }
  });

  it("a dead node: N+1 instances (a standby for a single one)", () => {
    const kill: FaultSpec = { type: "kill-node", target: { kind: "node", id: "a" } };
    expect(
      params(applyDiff(design(), fixOf(kill, "redundancy")!.preview(design())), "a").instances,
    ).toBe(3);
    const db: FaultSpec = { type: "db-primary-failure", target: { kind: "node", id: "db" } };
    expect(
      params(applyDiff(design(), fixOf(db, "standby")!.preview(design())), "db").instances,
    ).toBe(2);
  });

  it("a zone outage: every single-instance tier gets a second instance", () => {
    const zone: FaultSpec = { type: "zone-failure", target: { kind: "global" }, intensity: 3 };
    const after = applyDiff(design(), fixOf(zone, "spread")!.preview(design()));
    for (const id of ["pay", "db", "q", "wk"]) expect(params(after, id).instances, id).toBe(2);
    // DNS is managed and multi-zone: untouched.
    expect(params(after, "dns").instances).toBe(params(design(), "dns").instances);
  });

  it("a cut link: a circuit breaker that keeps the link — and opens when it's cut", () => {
    const g = design();
    const partition: FaultSpec = { type: "partition", target: { kind: "edge", id: "e-a-pay" } };
    const after = applyDiff(g, fixOf(partition, "breaker")!.preview(g));
    const cb = ofType(after, "circuit-breaker")!;
    // The faulted link now runs breaker → Payments, under its old id.
    expect(after.edges.find((e) => e.id === "e-a-pay")).toMatchObject({
      source: cb.id,
      target: "pay",
    });
    expect(after.edges.some((e) => e.source === "a" && e.target === cb.id)).toBe(true);

    const engine = new FlowEngine({ tickSamples: 50 });
    engine.load(compileV3(after.nodes, after.edges), { seed: 2 });
    engine.setTraffic({ kind: "constant", rps: 1000 });
    engine.step(Math.round(2 / TICK_SEC));
    engine.inject(partition);
    const states: unknown[] = [];
    engine.onTick((s) => states.push(s.nodes[cb.id].extra?.breakerState));
    engine.step(Math.round(1 / TICK_SEC));
    expect(states).toContain("open");
  });

  it("lossy calls and deadlocks: retries with backoff on the callers", () => {
    const loss: FaultSpec = { type: "packet-loss", target: { kind: "edge", id: "e-a-db" } };
    expect(
      params(applyDiff(design(), fixOf(loss, "retries")!.preview(design())), "a").maxRetries,
    ).toBe(MITIGATION_RETRIES);
    const deadlock: FaultSpec = { type: "deadlock", target: { kind: "node", id: "db" } };
    const after = applyDiff(design(), fixOf(deadlock, "retries")!.preview(design()));
    expect(params(after, "a").maxRetries).toBe(MITIGATION_RETRIES);
    expect(params(after, "b").maxRetries).toBe(MITIGATION_RETRIES);
  });

  it("a stopped consumer: a dead-letter queue off its queue", () => {
    const g = design();
    const stopped: FaultSpec = { type: "consumer-stopped", target: { kind: "node", id: "wk" } };
    const after = applyDiff(g, fixOf(stopped, "dlq")!.preview(g));
    const dlq = ofType(after, "dlq")!;
    const edge = after.edges.find((e) => e.source === "q" && e.target === dlq.id)!;
    expect(edgeRuleOf(after, edge).calls.map((c) => c.kind)).toEqual(["fraction"]);
    // With one already there, no fix.
    expect(fixOf(stopped, "dlq", after)).toBeUndefined();
  });

  it("a traffic spike: a rate limit at 2× the load before the spike", () => {
    const spike: FaultSpec = { type: "traffic-spike", target: { kind: "global" }, intensity: 5 };
    const g: Graph = {
      nodes: [comp("c", "client"), comp("app", "app-server", { instances: 4 })],
      edges: withReturns([wire("c", "app")]),
    };
    const spiking = { ...ctx, load: { c: 5000, app: 5000 } };
    const fix = mitigationsFor(spike, g, spiking).find(
      (m) => m.id === "traffic-spike:rate-limit",
    )!.fix!;
    const after = applyDiff(g, fix.preview(g));
    // 5000 rps with a ×5 spike = 1000 normal → limit 2000.
    expect(params(after, ofType(after, "rate-limiter")!.id).limitRps).toBe(2000);
  });

  it("flapping health checks: hysteresis on the LB; a DNS outage: longer TTLs", () => {
    const flap: FaultSpec = {
      type: "health-check-flapping",
      target: { kind: "edge", id: "e-lb-a" },
    };
    expect(
      params(applyDiff(design(), fixOf(flap, "hysteresis")!.preview(design())), "lb")
        .unhealthyThreshold,
    ).toBe(STABLE_UNHEALTHY_THRESHOLD);
    const dns: FaultSpec = { type: "dns-outage", target: { kind: "node", id: "dns" } };
    expect(
      params(applyDiff(design(), fixOf(dns, "ttl")!.preview(design())), "dns").lookupShare,
    ).toBe(0.1);
  });

  it("no fix when it's already there", () => {
    const g = design();
    const partition: FaultSpec = { type: "partition", target: { kind: "edge", id: "e-a-pay" } };
    const after = applyDiff(g, fixOf(partition, "breaker")!.preview(g));
    const cb = ofType(after, "circuit-breaker")!;
    const again: FaultSpec = { type: "partition", target: { kind: "edge", id: "e-a-pay" } };
    // The link out of the breaker: a breaker in front already.
    expect(fixOf(again, "breaker", after)).toBeUndefined();
    expect(after.edges.find((e) => e.id === "e-a-pay")!.source).toBe(cb.id);
  });
});

describe("replica loss tips follow the store's technology", () => {
  const CASSANDRA = ["replication", "consistency", "repair"];
  const SQL_FACTS = [/asynchronous/, /read-your-writes traffic to the primary/, /out of rotation/];
  /** [componentId, technology, tip keys, a fact each store must be told] */
  const STORES: [string, string, string[], RegExp[]][] = [
    ["nosql-db", "cassandra", CASSANDRA, [/replication factor of 3/, /\bONE\b/, /anti-entropy/]],
    ["nosql-db", "scylladb", CASSANDRA, [/replication factor of 3/, /\bONE\b/, /anti-entropy/]],
    [
      "nosql-db",
      "dynamodb",
      ["replication", "consistency"],
      [
        /three copies across zones/,
        /ConsistentRead/,
        /twice the read capacity/,
        /global secondary/,
      ],
    ],
    [
      "nosql-db",
      "mongodb",
      ["replication", "consistency", "durability"],
      [
        /odd number of voting members/,
        /steps down and writes stop/,
        /Read from the primary/,
        /secondaryPreferred/,
        /w: "majority"/,
      ],
    ],
    ["read-replica", "postgres", ["consistency", "repair"], SQL_FACTS],
    ["read-replica", "mysql", ["consistency", "repair"], SQL_FACTS],
    ["read-replica", "aurora-postgres", ["consistency", "repair"], SQL_FACTS],
    [
      "cache",
      "redis",
      ["consistency", "writes"],
      [/read from the primary/, /TTL/, /min-replicas-to-write/],
    ],
    ["search", "opensearch", ["replication", "repair"], [/per shard/, /source of truth/]],
    [
      "object-storage",
      "s3",
      ["consistency"],
      [/strongly consistent/, /three Availability Zones/, /no consistency setting/],
    ],
  ];
  /** Settings of one store that must not be offered to another. */
  const SETTINGS: [RegExp, string[]][] = [
    [/[Rr]eplication factor|\bONE\b|anti-entropy|R \+ W|quorum/, ["cassandra", "scylladb"]],
    [/ConsistentRead|secondary ind/, ["dynamodb"]],
    [/secondaryPreferred|w: "majority"|voting member/, ["mongodb"]],
    [/min-replicas-to-write|TTL/, ["redis"]],
    [/shard/, ["opensearch"]],
  ];
  const fault: FaultSpec = { type: "replica-loss", target: { kind: "node", id: "s" } };
  const graphOf = (componentId: string, technology: string): Graph => ({
    nodes: [comp("s", componentId, { technology, instances: 3 })],
    edges: [],
  });

  it("covers every technology the fault is offered for", () => {
    const entry = FAULT_CATALOG.find((f) => f.type === "replica-loss")!;
    const offered = ["nosql-db", "read-replica", "cache", "search", "object-storage", "sql-db"]
      .flatMap((c) => technologiesOf(c).map((t) => [c, t.id]))
      .filter(([c, t]) => {
        const g = graphOf(c, t);
        return nodeTargets(entry, compileV3(g.nodes, g.edges)).length > 0;
      })
      .map(([c, t]) => `${c}:${t}`);
    expect(offered.sort()).toEqual(STORES.map(([c, t]) => `${c}:${t}`).sort());
  });

  it.each(STORES)("%s on %s: its own tips and no other store's settings", (c, t, keys, facts) => {
    const tips = mitigationsFor(fault, graphOf(c, t), ctx);
    expect(tips.map((m) => m.id)).toEqual(keys.map((k) => `replica-loss:${k}`));
    const text = tips.map((m) => m.text).join(" ");
    for (const fact of facts) expect(text).toMatch(fact);
    for (const [setting, owners] of SETTINGS) {
      if (!owners.includes(t)) expect(text).not.toMatch(setting);
    }
  });

  it("a store without a technology, or a target that left the design, gets neutral tips", () => {
    for (const g of [graphOf("nosql-db", "generic"), { nodes: [], edges: [] }]) {
      const tips = mitigationsFor(fault, g, ctx);
      expect(tips.map((m) => m.id)).toEqual([
        "replica-loss:replication",
        "replica-loss:consistency",
      ]);
      const text = tips.map((m) => m.text).join(" ");
      expect(text).toMatch(/leaves enough to serve.*must see the last write/);
      for (const [setting] of SETTINGS) expect(text).not.toMatch(setting);
    }
  });
});
