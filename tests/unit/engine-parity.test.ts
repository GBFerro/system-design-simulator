import { describe, expect, it } from "vitest";
import { PROBLEMS } from "@/data/problems";
import { compileGraph, type SimGraph } from "@/domain/graph/compile";
import { analyze, resolveConfig } from "@/engine/analyze";
import { TickSimulator } from "@/engine/core/tick";
import {
  FAULT_CATALOG,
  edgeTargets,
  nodeTargets,
  type FaultTypeSpec,
} from "@/engine/faults/catalog";
import { compileFault } from "@/engine/faults/compile";
import { effectsAt } from "@/engine/faults/effects";
import { DEFAULT_STEADY_FAULT_SEC } from "@/engine/faults/steady";
import type { FaultSpec } from "@/engine/faults/types";
import type { TickSnapshot } from "@/engine/types";
import { buildReferenceGraph } from "@/lib/loadReference";

// analyze() and the tick loop share core/settle.ts and the routing. At a steady
// load below capacity they must show the same picture, or the Simulate button
// and Play would disagree about the same design.
const RPS = 1_000;
const WARMUP_TICKS = 100;
const MEASURE_TICKS = 200;
const REL_TOL = 0.05;

function tickAverage(graphNodes: ReturnType<typeof compileGraph>, ticks: TickSnapshot[]) {
  const rpsIn = new Map<string, number>();
  for (const n of graphNodes.nodes) {
    rpsIn.set(n.id, ticks.reduce((a, s) => a + s.nodes[n.id].rpsIn, 0) / ticks.length);
  }
  const throughput = ticks.reduce((a, s) => a + s.global.throughput, 0) / ticks.length;
  return { rpsIn, throughput };
}

describe("tick loop vs analyze() at steady state", () => {
  const healthy = PROBLEMS.flatMap((p) => {
    const { nodes, edges } = buildReferenceGraph(p);
    const graph = compileGraph(nodes, edges);
    const steady = analyze(graph, RPS);
    const ok = steady.offeredRps > 0 && steady.nodes.every((n) => n.utilization < 0.7);
    return ok ? [{ id: p.id, graph, steady }] : [];
  });

  it("has reference solutions to compare", () => {
    expect(healthy.length).toBeGreaterThanOrEqual(20);
  });

  it.each(healthy.filter((_, i) => i % 4 === 0).map((h) => [h.id, h] as const))(
    "%s: per-node load and throughput agree",
    (_id, h) => {
      const sim = new TickSimulator(h.graph, { seed: 1 });
      for (let i = 0; i < WARMUP_TICKS; i++) sim.step(RPS);
      const ticks: TickSnapshot[] = [];
      for (let i = 0; i < MEASURE_TICKS; i++) ticks.push(sim.step(RPS));
      const avg = tickAverage(h.graph, ticks);

      expect(avg.throughput).toBeCloseTo(h.steady.throughputRps, -Math.log10(RPS * REL_TOL));
      for (const n of h.steady.nodes) {
        const measured = avg.rpsIn.get(n.nodeId)!;
        const tolerance = Math.max(REL_TOL * n.offeredRps, 0.02 * RPS);
        expect(
          Math.abs(measured - n.offeredRps),
          `${n.nodeId}: tick ${measured} vs analyze ${n.offeredRps}`,
        ).toBeLessThanOrEqual(tolerance);
      }
    },
  );
});

// Under a fault both propagations go through core/faultView.ts (topology
// rewrite, admission, severed/drained edges, entry shares). With the fault's
// effects held constant (read at the end of its window, like scoring does),
// a design that stays below capacity must again show the same picture.
describe("tick loop vs analyze() under each fault type", () => {
  const FAULT_RPS = 400;
  const candidates = PROBLEMS.map((p) => {
    const { nodes, edges } = buildReferenceGraph(p);
    return { id: p.id, graph: compileGraph(nodes, edges) };
  });

  function targetsOf(type: FaultTypeSpec, graph: SimGraph, busy: Map<string, number>) {
    const byLoad = <T>(xs: T[], load: (x: T) => number) =>
      [...xs].sort((a, b) => load(b) - load(a));
    const out: FaultSpec["target"][] = [];
    if (type.targets.includes("global")) out.push({ kind: "global" });
    for (const n of byLoad(nodeTargets(type, graph), (n) => busy.get(n.id) ?? 0))
      out.push({ kind: "node", id: n.id });
    for (const e of byLoad(edgeTargets(type, graph), (e) => busy.get(e.source) ?? 0))
      out.push({ kind: "edge", id: e.id });
    return out;
  }

  /** The first reference + target where the fault bites, partially, and nothing saturates. */
  function caseFor(type: FaultTypeSpec) {
    for (const { id, graph } of candidates) {
      const clean = analyze(graph, FAULT_RPS);
      if (clean.offeredRps <= 0) continue;
      const busy = new Map(clean.nodes.map((n) => [n.nodeId, n.offeredRps]));
      const readRatio = resolveConfig(graph, new Map(graph.nodes.map((n) => [n.id, n]))).readRatio;
      for (const target of targetsOf(type, graph, busy)) {
        if (target.kind !== "global" && !(busy.get(target.id!) ?? 1)) continue;
        const spec: FaultSpec = { type: type.type, target };
        const compiled = compileFault(spec, 0, { graph, readRatio });
        if (!compiled.ok) continue;
        const end = compiled.endT ?? DEFAULT_STEADY_FAULT_SEC;
        // End of the window (as scoring reads it), or early on for faults that fade (cache warm-up).
        for (const t of [end - 1e-3, 1]) {
          const effects = effectsAt(compiled.modifiers, t);
          if (!effects) continue;
          const steady = analyze(graph, FAULT_RPS, undefined, effects);
          if (steady.nodes.some((n) => n.utilization >= 0.8)) continue;
          // It must bite without taking everything down: load moves, calls fail or slow down.
          const moved = steady.nodes.some(
            (n, i) => Math.abs(n.offeredRps - clean.nodes[i].offeredRps) > 0.05 * FAULT_RPS,
          );
          const fails = steady.errorRate - clean.errorRate > 0.01;
          const slower = steady.latency.p50Ms > 1.1 * clean.latency.p50Ms;
          if (!(moved || fails || slower) || steady.errorRate > 0.9) continue;
          return { problem: id, graph, effects, steady, label: compiled.label };
        }
      }
    }
    return null;
  }

  it.each(FAULT_CATALOG.map((t) => [t.type, t] as const))(
    "%s: per-node load and throughput agree",
    (_type, type) => {
      const c = caseFor(type);
      expect(c, `no reference solution takes ${type.type} below saturation`).not.toBeNull();
      const { graph, effects, steady, label, problem } = c!;
      const sim = new TickSimulator(graph, { seed: 1 });
      for (let i = 0; i < WARMUP_TICKS; i++) sim.step(FAULT_RPS, effects);
      const ticks: TickSnapshot[] = [];
      for (let i = 0; i < MEASURE_TICKS; i++) ticks.push(sim.step(FAULT_RPS, effects));
      const avg = tickAverage(graph, ticks);

      const tol = (v: number) => Math.max(REL_TOL * v, 0.02 * FAULT_RPS);
      expect(
        Math.abs(avg.throughput - steady.throughputRps),
        `${problem} · ${label}: throughput tick ${avg.throughput} vs analyze ${steady.throughputRps}`,
      ).toBeLessThanOrEqual(tol(steady.offeredRps));
      for (const n of steady.nodes) {
        const measured = avg.rpsIn.get(n.nodeId)!;
        expect(
          Math.abs(measured - n.offeredRps),
          `${problem} · ${label} · ${n.nodeId}: tick ${measured} vs analyze ${n.offeredRps}`,
        ).toBeLessThanOrEqual(tol(n.offeredRps));
      }
      const p50 = ticks.reduce((a, s) => a + s.global.p50, 0) / ticks.length;
      expect(
        Math.abs(p50 - steady.latency.p50Ms),
        `${problem} · ${label}: p50 tick ${p50} vs analyze ${steady.latency.p50Ms}`,
      ).toBeLessThanOrEqual(Math.max(0.15 * steady.latency.p50Ms, 2));
    },
  );
});
