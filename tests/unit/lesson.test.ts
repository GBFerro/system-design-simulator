import type { Node } from "@xyflow/react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getLessonByProblemId, type Lesson, type LessonClaim } from "@/data/lessons";
import { getProblemById, PROBLEMS } from "@/data/problems";
import { estimateCost } from "@/cost/estimate";
import { compileGraph } from "@/domain/graph/compile";
import { analyze } from "@/engine/analyze";
import { analyzeUnderFault } from "@/engine/faults/steady";
import { buildReferenceGraph } from "@/lib/loadReference";
import {
  buildLessonGraph,
  checkClaims,
  claimHolds,
  compareIndex,
  diffMetrics,
  diffStructure,
  lessonChange,
  measureLesson,
  measureLessonStep,
  metricValue,
  type LessonMeasurement,
  type LessonMetricLine,
} from "@/lib/lesson";
import { problemSlo } from "@/slo/slo";
import type { ComponentNodeData } from "@/store/canvasStore";

// The real engine, in-thread, through the same lib/lesson.ts the UI uses. Claims and
// determinism only: no figure is pinned, so the tests stay valid when the engine changes.

const deps = { analyze, analyzeUnderFault };
const lesson = getLessonByProblemId("url-shortener") as Lesson;
const problem = getProblemById("url-shortener")!;

let measured: LessonMeasurement[] = [];
beforeAll(async () => {
  measured = await measureLesson(lesson, deps);
});

/** A graph without ids (the loader draws random ones): componentId, params and each edge's rule. */
function shape(graph: {
  nodes: Node<ComponentNodeData>[];
  edges: { source: string; target: string; data?: unknown }[];
}) {
  const comp = new Map(graph.nodes.map((n) => [n.id, n.data.componentId]));
  return {
    nodes: graph.nodes.map((n) => ({
      componentId: n.data.componentId,
      params: n.data.params,
    })),
    edges: graph.edges.map((e) => ({
      source: comp.get(e.source),
      target: comp.get(e.target),
      data: e.data,
    })),
  };
}

/** Ids inside edge data (a response's `responseTo`, a `missOf`) are per-build; map them to componentIds. */
function normalized(graph: ReturnType<typeof buildReferenceGraph>) {
  let text = JSON.stringify(shape(graph));
  for (const n of graph.nodes) text = text.replaceAll(n.id, n.data.componentId);
  expect(text).not.toMatch(/-ref-\d+-/);
  return text;
}

describe("measureLessonStep", () => {
  // Step 2's narrative says the throughput gain needs both the app tier and the database changes
  it("loses throughput at step 2 without the second database instance, or without the app tier's", async () => {
    for (const componentId of ["nosql-db", "app-server"]) {
      const without = structuredClone(lesson);
      const node = without.steps[1].graph.nodes.find((n) => n.componentId === componentId)!;
      node.params = { ...node.params, instances: 1 };
      const m = await measureLessonStep(without, 1, deps);
      expect(metricValue(m, "throughput"), componentId).toBeLessThan(
        metricValue(measured[1], "throughput"),
      );
    }
  });

  it("is bit-identical when called twice", async () => {
    for (let i = 0; i < lesson.steps.length; i++) {
      const a = await measureLessonStep(lesson, i, deps);
      const b = await measureLessonStep(lesson, i, deps);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      expect(a).toEqual(b);
      expect(JSON.stringify(a)).toBe(JSON.stringify(measured[i]));
    }
  });

  it("returns finite, sane values", () => {
    const peak = problem.requirements.readsPerSec + problem.requirements.writesPerSec;
    measured.forEach((m, i) => {
      expect(m.step).toBe(i);
      expect(m.peakRps).toBe(peak);
      for (const v of [m.p99Ms, m.errorRate, m.throughputRps, m.focusRps, m.costMonthly])
        expect(Number.isFinite(v)).toBe(true);
      expect(m.errorRate).toBeGreaterThanOrEqual(0);
      expect(m.errorRate).toBeLessThanOrEqual(1);
      expect(m.throughputRps).toBeGreaterThan(0);
      expect(m.throughputRps).toBeLessThanOrEqual(peak);
      expect(m.costMonthly).toBeGreaterThan(0);
      expect(m.sloThresholdMs).toBe(problemSlo(problem.requirements).latency.thresholdMs);
    });
  });

  it("measures the focus component's offered load", () => {
    lesson.steps.forEach((step, i) => {
      expect(measured[i].focusRps).toBe(measured[i].loadByComponent[step.focus]);
      expect(measured[i].focusRps).toBeGreaterThan(0);
    });
  });

  it("measures at the problem's peak with its read ratio, as scoring does", async () => {
    // Step 3's graph is the reference: measuring it by hand gives the same values.
    const { nodes, edges } = buildReferenceGraph(problem);
    const { readsPerSec, writesPerSec } = problem.requirements;
    const peak = readsPerSec + writesPerSec;
    const direct = analyze(compileGraph(nodes, edges), peak, {
      readRatio: readsPerSec / peak,
    });
    expect(measured[2].throughputRps).toBe(direct.throughputRps);
    expect(measured[2].errorRate).toBe(direct.errorRate);
    expect(measured[2].p99Ms).toBe(direct.latency.p99Ms);
    expect(measured[2].peakRps).toBe(peak);
    // the read ratio matters: another one gives another database load, so this pins it
    const other = analyze(compileGraph(nodes, edges), peak, { readRatio: 0.5 });
    expect(other.nodes.find((n) => n.componentId === "nosql-db")!.offeredRps).not.toBe(
      measured[2].loadByComponent["nosql-db"],
    );
  });

  it("measures the Failure step under its fault, off the same graph as step 3", async () => {
    const { nodes, edges } = buildReferenceGraph(problem);
    const cache = nodes.find((n) => n.data.componentId === "cache")!;
    const { readsPerSec, writesPerSec } = problem.requirements;
    const peak = readsPerSec + writesPerSec;
    const fault = lesson.steps[3].fault!;
    const direct = analyzeUnderFault(
      compileGraph(nodes, edges),
      peak,
      { ...fault, target: { kind: "node", id: cache.id } },
      { readRatio: readsPerSec / peak },
    );
    expect(direct.ok).toBe(true);
    if (!direct.ok) return;
    expect(measured[3].p99Ms).toBe(direct.steady.latency.p99Ms);
    expect(measured[3].errorRate).toBe(direct.steady.errorRate);
    expect(measured[3].throughputRps).toBe(direct.steady.throughputRps);
    // and the fault did something: the healthy step is not the faulted one
    expect(measured[3].loadByComponent["nosql-db"]).not.toBe(
      measured[2].loadByComponent["nosql-db"],
    );
  });

  it("reads the flushed cache in the first seconds: the hit rate is near zero, nearly every read misses", () => {
    // the database is offered the writes plus the misses: back the hit rate out of its load
    const { readsPerSec, writesPerSec } = problem.requirements;
    const missShare = (m: LessonMeasurement) =>
      (m.loadByComponent["nosql-db"] - writesPerSec) / readsPerSec;
    expect(missShare(measured[2])).toBeCloseTo(0.1, 1); // warm: the cache's own hit rate, 0.9
    expect(missShare(measured[3])).toBeGreaterThan(0.9); // flushed: hit rate below 0.1
    expect(missShare(measured[3])).toBeLessThanOrEqual(1);
  });

  it("measures the Summary step on the healthy graph, as step 3", () => {
    expect(lesson.steps[4].fault).toBeUndefined();
    expect(measured[4]).toEqual({ ...measured[2], step: 4 });
  });

  it("throws when the fault cannot resolve (a target the graph lacks)", async () => {
    const broken: Lesson = {
      ...lesson,
      steps: lesson.steps.map((s) =>
        s.fault
          ? {
              ...s,
              fault: {
                ...s.fault,
                target: { kind: "node" as const, id: "waf" },
              },
            }
          : s,
      ),
    };
    await expect(measureLessonStep(broken, 3, deps)).rejects.toThrow(/waf/);
  });

  it("works with an asynchronous engine (the worker)", async () => {
    const asyncDeps = {
      analyze: async (...a: Parameters<typeof analyze>) => analyze(...a),
      analyzeUnderFault: async (...a: Parameters<typeof analyzeUnderFault>) =>
        analyzeUnderFault(...a),
    };
    const m = await measureLessonStep(lesson, 3, asyncDeps);
    expect(JSON.stringify(m)).toBe(JSON.stringify(measured[3]));
  });
});

describe("measureLessonStep: the problem's own SLO, costing and faults", () => {
  /** A one-step lesson of the pilot's step 1 graph, about a problem we register for the test. */
  const registered: string[] = [];
  const oneStep = (problemId: string, over: Partial<Lesson["steps"][number]> = {}): Lesson => ({
    problemId,
    steps: [{ ...lesson.steps[0], ...over }],
  });
  function register(id: string, requirements: Partial<typeof problem.requirements>) {
    PROBLEMS.push({ ...problem, id, requirements: { ...problem.requirements, ...requirements } });
    registered.push(id);
  }
  afterAll(() => {
    for (const id of registered)
      PROBLEMS.splice(
        PROBLEMS.findIndex((p) => p.id === id),
        1,
      );
  });

  it.each([
    [50, "p50Ms"],
    [95, "p95Ms"],
    [99, "p99Ms"],
  ] as const)("reads the latency at the SLO's own percentile (p%i)", async (percentile, field) => {
    const id = `zz-slo-${percentile}`;
    register(id, { latencyPercentile: percentile, latencyMs: 250 });
    const one = oneStep(id);
    const m = await measureLessonStep(one, 0, deps);
    const { nodes, edges } = buildLessonGraph(one, 0);
    const { readsPerSec, writesPerSec } = problem.requirements;
    const direct = analyze(compileGraph(nodes, edges), readsPerSec + writesPerSec, {
      readRatio: readsPerSec / (readsPerSec + writesPerSec),
    });
    expect(m.sloLatencyMs).toBe(direct.latency[field]);
    expect(m.sloThresholdMs).toBe(250);
    expect(m.p99Ms).toBe(direct.latency.p99Ms);
    // the three percentiles differ on this graph, so the pick is real
    expect(new Set([direct.latency.p50Ms, direct.latency.p95Ms, direct.latency.p99Ms]).size).toBe(
      3,
    );
  });

  it("throws, naming the step, when the fault does not compile for its target", async () => {
    const bad = oneStep("url-shortener", {
      fault: { type: "cache-flush", target: { kind: "node", id: "dns" }, durationSec: 1 },
    });
    await expect(measureLessonStep(bad, 0, deps)).rejects.toThrow(/step 0 did not compile/);
  });

  it("reads a fault whose target has no id (a global one) as it is, without looking for a node", async () => {
    const fault = {
      type: "traffic-spike" as const,
      target: { kind: "global" as const },
      intensity: 2,
      durationSec: 1,
    };
    const global = oneStep("url-shortener", { fault });
    const specs: unknown[] = [];
    const m = await measureLessonStep(global, 0, {
      ...deps,
      analyzeUnderFault: (...a: Parameters<typeof analyzeUnderFault>) => {
        specs.push(a[2]);
        return analyzeUnderFault(...a);
      },
    });
    expect(specs).toEqual([fault]);
    const { nodes, edges } = buildLessonGraph(global, 0);
    const { readsPerSec, writesPerSec } = problem.requirements;
    const peak = readsPerSec + writesPerSec;
    const direct = analyzeUnderFault(compileGraph(nodes, edges), peak, fault, {
      readRatio: readsPerSec / peak,
    });
    expect(direct.ok).toBe(true);
    if (!direct.ok) return;
    expect(m.p99Ms).toBe(direct.steady.latency.p99Ms);
    expect(m.throughputRps).toBe(direct.steady.throughputRps);
  });

  it("measures a problem with no traffic without a NaN, with the engine's own read ratio", async () => {
    register("zz-idle", { readsPerSec: 0, writesPerSec: 0 });
    const idle = oneStep("zz-idle");
    const configs: unknown[] = [];
    const m = await measureLessonStep(idle, 0, {
      ...deps,
      analyze: (...a: Parameters<typeof analyze>) => {
        configs.push(a[2]);
        return analyze(...a);
      },
    });
    // no traffic has no read ratio: the engine is asked with none (0 / 0 would be a NaN)
    expect(configs).toHaveLength(1);
    expect(configs[0]).toEqual({});
    expect(Object.keys(configs[0] as object)).toEqual([]);
    expect(m.peakRps).toBe(0);
    for (const v of [m.p99Ms, m.errorRate, m.throughputRps, m.focusRps, m.costMonthly])
      expect(Number.isFinite(v)).toBe(true);
    const { nodes, edges } = buildLessonGraph(idle, 0);
    const direct = analyze(compileGraph(nodes, edges), 0, {});
    expect(m.throughputRps).toBe(direct.throughputRps);
    expect(m.p99Ms).toBe(direct.latency.p99Ms);
  });

  it("reports the offered load of a tier past its capacity, not what it served", async () => {
    // step 2's database is over its capacity: it is offered more than it serves
    const { nodes, edges } = buildLessonGraph(lesson, 1);
    const { readsPerSec, writesPerSec } = problem.requirements;
    const peak = readsPerSec + writesPerSec;
    const steady = analyze(compileGraph(nodes, edges), peak, { readRatio: readsPerSec / peak });
    const db = steady.nodes.find((n) => n.componentId === "nosql-db")!;
    expect(db.servedRps).toBeLessThan(db.offeredRps);
    expect(measured[1].loadByComponent["nosql-db"]).toBe(db.offeredRps);
  });

  it("sums the load of a componentId a graph uses more than once", async () => {
    const twice = oneStep("url-shortener", {
      graph: {
        nodes: [
          { componentId: "dns" },
          { componentId: "app-server" },
          { componentId: "app-server" },
        ],
        edges: [
          { source: "dns", target: "app-server" },
          { source: "dns", target: "app-server" },
        ],
      },
    });
    const m = await measureLessonStep(twice, 0, deps);
    const { nodes, edges } = buildLessonGraph(twice, 0);
    const { readsPerSec, writesPerSec } = problem.requirements;
    const peak = readsPerSec + writesPerSec;
    const steady = analyze(compileGraph(nodes, edges), peak, { readRatio: readsPerSec / peak });
    const total = steady.nodes
      .filter((n) => n.componentId === "app-server")
      .reduce((sum, n) => sum + n.offeredRps, 0);
    expect(m.loadByComponent["app-server"]).toBe(total);
  });

  it("prices a per-request tier at what it was offered, not what it served", async () => {
    // a CDN cut down to a sliver of capacity drops most of its traffic but is billed per request
    const squeezed = oneStep("url-shortener", {
      graph: {
        nodes: [
          { componentId: "dns" },
          { componentId: "cdn", params: { capacityPerInstance: 1000 } },
          { componentId: "app-server", params: { instances: 45 } },
        ],
        edges: [
          { source: "dns", target: "cdn" },
          { source: "cdn", target: "app-server" },
        ],
      },
    });
    const m = await measureLessonStep(squeezed, 0, deps);
    const { nodes, edges } = buildLessonGraph(squeezed, 0);
    const { readsPerSec, writesPerSec } = problem.requirements;
    const peak = readsPerSec + writesPerSec;
    const steady = analyze(compileGraph(nodes, edges), peak, { readRatio: readsPerSec / peak });
    const by = new Map(steady.nodes.map((n) => [n.nodeId, n]));
    const cdn = steady.nodes.find((n) => n.componentId === "cdn")!;
    expect(cdn.servedRps).toBeLessThan(cdn.offeredRps);
    const billed = (pick: "offeredRps" | "servedRps") =>
      estimateCost(
        nodes,
        (id) => by.get(id)?.[pick] ?? 0,
        (id) => by.get(id)?.writeRps,
        readsPerSec / peak,
      ).monthly;
    expect(m.costMonthly).toBe(billed("offeredRps"));
    expect(billed("servedRps")).not.toBe(billed("offeredRps"));
  });

  it("throws for an unknown problem and an unknown step", async () => {
    await expect(measureLessonStep({ ...lesson, problemId: "nope" }, 0, deps)).rejects.toThrow(
      /nope/,
    );
    await expect(measureLessonStep(lesson, 9, deps)).rejects.toThrow(/no step 9/);
    expect(() => buildLessonGraph(lesson, -1)).toThrow(/no step -1/);
    expect(() => buildLessonGraph({ ...lesson, problemId: "nope" }, 0)).toThrow(/nope/);
  });

  it("prices each step at its measured node loads, reads and writes apart for a per-request store", async () => {
    // A managed NoSQL store bills its reads and its writes apart (TEC-18): the node's
    // writes and the run's read ratio reach `estimateCost`, so they show in the bill.
    const managed = oneStep("url-shortener", {
      graph: {
        // behind a cache, the database's writes are not its load's share of the problem's writes
        ...lesson.steps[2].graph,
        nodes: lesson.steps[2].graph.nodes.map((n) =>
          n.componentId === "nosql-db" ? { ...n, params: { technology: "dynamodb" } } : n,
        ),
      },
    });
    const m = await measureLessonStep(managed, 0, deps);
    const { nodes, edges } = buildLessonGraph(managed, 0);
    const { readsPerSec, writesPerSec } = problem.requirements;
    const peak = readsPerSec + writesPerSec;
    const ratio = readsPerSec / peak;
    const steady = analyze(compileGraph(nodes, edges), peak, { readRatio: ratio });
    const by = new Map(steady.nodes.map((n) => [n.nodeId, n]));
    const load = (id: string) => by.get(id)?.offeredRps ?? 0;
    const full = estimateCost(nodes, load, (id) => by.get(id)?.writeRps, ratio).monthly;
    expect(m.costMonthly).toBe(full);
    // the node's loads and its writes matter on this graph: leave one out and the bill is another.
    // (The read ratio is only the fallback of a node without `writeRps`, and a node priced by
    // reads and writes always has one, so it is passed for fidelity with the Cost tab.)
    expect(
      estimateCost(
        nodes,
        () => 0,
        (id) => by.get(id)?.writeRps,
        ratio,
      ).monthly,
    ).not.toBe(full);
    expect(estimateCost(nodes, load, undefined, ratio).monthly).not.toBe(full);
  });

  describe("the price when the engine's answer leaves something out", () => {
    // A managed store billed by its reads and writes, behind a cache: its bill moves with the load
    // it is handed (zero when the engine reports no load for it) and, with no writes reported,
    // with the read ratio the run used.
    const managed = (): Lesson =>
      oneStep("url-shortener", {
        graph: {
          ...lesson.steps[2].graph,
          nodes: lesson.steps[2].graph.nodes.map((n) =>
            n.componentId === "nosql-db" ? { ...n, params: { technology: "dynamodb" } } : n,
          ),
        },
      });
    const peak = () => problem.requirements.readsPerSec + problem.requirements.writesPerSec;
    const ratio = () => problem.requirements.readsPerSec / peak();

    type Steady = ReturnType<typeof analyze>;
    /** The real engine, its answer then cut by `leaveOut`; and the same cut measured by hand. */
    async function priced(leaveOut: (steady: Steady) => Steady) {
      const l = managed();
      const m = await measureLessonStep(l, 0, {
        analyze: async (...a: Parameters<typeof analyze>) => leaveOut(analyze(...a)),
        analyzeUnderFault,
      });
      // (each build draws its own node ids: the by-hand bill reads the loads by component)
      const { nodes, edges } = buildLessonGraph(l, 0);
      const cut = leaveOut(analyze(compileGraph(nodes, edges), peak(), { readRatio: ratio() }));
      const byComponent = new Map(cut.nodes.map((n) => [n.componentId, n]));
      const of = (id: string) => byComponent.get(nodes.find((n) => n.id === id)!.data.componentId);
      return { measured: m.costMonthly, nodes, of };
    }

    it("prices a node the engine reports no load for at zero load", async () => {
      const {
        measured: got,
        nodes,
        of,
      } = await priced((s) => ({
        ...s,
        nodes: s.nodes.filter((n) => n.componentId !== "nosql-db"),
      }));
      const bill = (fallback: number) =>
        estimateCost(
          nodes,
          (id) => of(id)?.offeredRps ?? fallback,
          (id) => of(id)?.writeRps,
          ratio(),
        ).monthly;
      expect(got).toBe(bill(0));
      // the database's own load matters on this graph, so another fallback would show
      expect(bill(1)).not.toBe(bill(0));
    });

    it("splits a node's load by the run's read ratio when the engine reports no writes", async () => {
      const {
        measured: got,
        nodes,
        of,
      } = await priced((s) => ({
        ...s,
        nodes: s.nodes.map((n) => ({ ...n, writeRps: undefined })),
      }));
      const bill = (r: number | undefined) =>
        estimateCost(
          nodes,
          (id) => of(id)?.offeredRps ?? 0,
          () => undefined,
          r,
        ).monthly;
      expect(got).toBe(bill(ratio()));
      // the ratio matters on this graph: the default ratio would be another bill
      expect(bill(undefined)).not.toBe(bill(ratio()));
    });
  });

  it("measures each step once per distinct graph, fault and focus", async () => {
    let analyzed = 0;
    let faulted = 0;
    const counting = {
      analyze: (...a: Parameters<typeof analyze>) => (analyzed++, analyze(...a)),
      analyzeUnderFault: (...a: Parameters<typeof analyzeUnderFault>) => (
        faulted++,
        analyzeUnderFault(...a)
      ),
    };
    const all = await measureLesson(lesson, counting);
    expect([analyzed, faulted]).toEqual([3, 1]);
    expect(all.map((m) => m.step)).toEqual([0, 1, 2, 3, 4]);
    expect(JSON.stringify(all)).toBe(JSON.stringify(measured));
  });

  it("reuses the measurement of step 1 (index 0) for a later step that repeats it", async () => {
    let asked = 0;
    const counting = {
      analyze: (...a: Parameters<typeof analyze>) => (asked++, analyze(...a)),
      analyzeUnderFault: deps.analyzeUnderFault,
    };
    const first = lesson.steps[0];
    const again: Lesson = { ...lesson, steps: [first, lesson.steps[1], { ...first }] };
    const all = await measureLesson(again, counting);
    expect(asked).toBe(2); // step 3 is not measured again
    expect(all.map((m) => m.step)).toEqual([0, 1, 2]);
    expect(all[2]).toEqual({ ...all[0], step: 2 });
    expect(all[2].peakRps).toBe(measured[0].peakRps);
    expect(all[2].loadByComponent).toEqual(measured[0].loadByComponent);
  });

  it("does not share a measurement between steps that focus on another component", async () => {
    const [a, b, c] = [lesson.steps[2], lesson.steps[2], lesson.steps[2]];
    const split: Lesson = {
      ...lesson,
      steps: [a, { ...b, focus: "cache" }, { ...c, fault: lesson.steps[3].fault }],
    };
    const all = await measureLesson(split, deps);
    expect(all[1].focusRps).toBe(all[1].loadByComponent["cache"]);
    expect(all[0].focusRps).toBe(all[0].loadByComponent[a.focus]);
    expect(all[1].focusRps).not.toBe(all[0].focusRps);
    // the same graph under a fault is another measurement
    expect(all[2].loadByComponent["nosql-db"]).not.toBe(all[0].loadByComponent["nosql-db"]);
  });

  it("reports no focus load for a component the graph lacks, and sorts the bottlenecks", async () => {
    const m = await measureLessonStep(oneStep("url-shortener", { focus: "waf" }), 0, deps);
    expect(m.focusRps).toBe(0);
    // two single-instance tiers side by side, both far over their capacity at the peak; the
    // database is declared (and met) first, yet the list comes back in alphabetical order
    const two = await measureLessonStep(
      oneStep("url-shortener", {
        graph: {
          nodes: [
            { componentId: "dns" },
            { componentId: "nosql-db" },
            { componentId: "app-server" },
          ],
          edges: [
            { source: "dns", target: "nosql-db" },
            { source: "dns", target: "app-server" },
          ],
        },
      }),
      0,
      deps,
    );
    expect(two.bottlenecks).toEqual(["app-server", "nosql-db"]);
  });
});

describe("the lesson's graphs", () => {
  it("step 3 is the URL Shortener's reference solution: same componentIds, params and edge rules", () => {
    const reference = buildReferenceGraph(problem);
    const step = buildLessonGraph(lesson, 2);
    expect(normalized(step)).toBe(normalized(reference));
    expect(step.nodes).toHaveLength(problem.referenceSolution.nodes.length);
    expect(step.edges).toHaveLength(reference.edges.length);
  });

  it("steps 4 and 5 reuse step 3's graph", () => {
    expect(normalized(buildLessonGraph(lesson, 3))).toBe(normalized(buildLessonGraph(lesson, 2)));
    expect(normalized(buildLessonGraph(lesson, 4))).toBe(normalized(buildLessonGraph(lesson, 2)));
  });

  it("step 1 is the plain three-tier design at default sizing, step 2 the reference's own tiers", () => {
    expect(lesson.steps[0].graph.nodes).toEqual([
      { componentId: "dns" },
      { componentId: "app-server" },
      { componentId: "nosql-db" },
    ]);
    expect(lesson.steps[1].graph.nodes.map((n) => n.componentId)).toEqual([
      "dns",
      "load-balancer",
      "app-server",
      "nosql-db",
    ]);
    // each tier of step 2 is sized exactly like the reference's, so only the cache differs from step 3
    for (const n of lesson.steps[1].graph.nodes) {
      const ref = problem.referenceSolution.nodes.find((r) => r.componentId === n.componentId);
      expect(n.params).toEqual(ref?.params);
    }
    expect(lesson.steps[1].graph.edges.map((e) => `${e.source}>${e.target}`)).toEqual([
      "dns>load-balancer",
      "load-balancer>app-server",
      "app-server>nosql-db",
    ]);
    expect(lesson.steps[0].graph.edges.map((e) => `${e.source}>${e.target}`)).toEqual([
      "dns>app-server",
      "app-server>nosql-db",
    ]);
  });

  it("builds a different graph for each of steps 1, 2 and 3", () => {
    const [a, b, c] = [0, 1, 2].map((i) => normalized(buildLessonGraph(lesson, i)));
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("builds from the lesson, never from the problem's own reference", () => {
    const ids = (i: number) => buildLessonGraph(lesson, i).nodes.map((n) => n.data.componentId);
    expect(ids(0).length).toBeLessThan(ids(1).length);
    expect(ids(1).length).toBeLessThan(ids(2).length);
  });
});

describe("claims", () => {
  it("every step's claims hold for the measured values", () => {
    lesson.steps.forEach((step, i) => {
      const results = checkClaims(lesson, i, measured);
      expect(results).toHaveLength(step.claims.length);
      for (const r of results)
        expect(r.holds, `step ${i + 1}: ${JSON.stringify(r.claim)}`).toBe(true);
    });
  });

  it("states the arc the copy tells", () => {
    // each step's complete list, exact and in order: a dropped or altered claim is a change of copy
    const claims: LessonClaim[][] = [
      [
        { kind: "bottleneck", componentId: "app-server" },
        { kind: "above", metric: "errorRate", stepIndex: 1 },
      ],
      [
        { kind: "not-bottleneck", componentId: "app-server" },
        { kind: "bottleneck", componentId: "nosql-db" },
        { kind: "above", metric: "throughput", stepIndex: 0 },
        { kind: "below", metric: "errorRate", stepIndex: 0 },
        { kind: "load-up", componentId: "nosql-db", stepIndex: 0 },
      ],
      [
        { kind: "p99-within-slo" },
        { kind: "not-bottleneck", componentId: "nosql-db" },
        { kind: "below", metric: "focusRps", stepIndex: 1 },
        { kind: "below", metric: "p99", stepIndex: 1 },
        { kind: "below", metric: "errorRate", stepIndex: 1 },
      ],
      [
        { kind: "bottleneck", componentId: "nosql-db" },
        { kind: "above", metric: "p99", stepIndex: 2 },
        { kind: "load-up", componentId: "nosql-db", stepIndex: 2 },
      ],
      [
        { kind: "p99-within-slo" },
        { kind: "below", metric: "p99", stepIndex: 0 },
        { kind: "below", metric: "errorRate", stepIndex: 0 },
        { kind: "above", metric: "throughput", stepIndex: 0 },
        { kind: "above", metric: "costMonthly", stepIndex: 0 },
      ],
    ];
    expect(lesson.steps).toHaveLength(claims.length);
    lesson.steps.forEach((step, i) => expect(step.claims, `step ${i + 1}`).toEqual(claims[i]));
  });

  it("separates the measured claims from the ones that do not hold", () => {
    const m = measured[1];
    expect(claimHolds({ kind: "bottleneck", componentId: "nosql-db" }, m, measured)).toBe(true);
    expect(claimHolds({ kind: "bottleneck", componentId: "app-server" }, m, measured)).toBe(false);
    expect(claimHolds({ kind: "not-bottleneck", componentId: "app-server" }, m, measured)).toBe(
      true,
    );
    expect(claimHolds({ kind: "not-bottleneck", componentId: "nosql-db" }, m, measured)).toBe(
      false,
    );
    // a component the step does not have is neither: the claim cannot be true of nothing
    expect(claimHolds({ kind: "not-bottleneck", componentId: "cache" }, m, measured)).toBe(false);
    expect(claimHolds({ kind: "bottleneck", componentId: "cache" }, m, measured)).toBe(false);
  });

  it("checkClaims reports a claim the measurement refutes as not holding, in the step's order", () => {
    const wrong: LessonClaim = { kind: "bottleneck", componentId: "nosql-db" };
    const right: LessonClaim = { kind: "bottleneck", componentId: "app-server" };
    const refuted: Lesson = {
      ...lesson,
      steps: lesson.steps.map((s, i) => (i === 0 ? { ...s, claims: [wrong, right] } : s)),
    };
    // step 1 is app-server-bound: the database claim is the refuted one
    expect(checkClaims(refuted, 0, measured)).toEqual([
      { claim: wrong, holds: false },
      { claim: right, holds: true },
    ]);
  });

  it("p99 within the SLO compares the SLO's own percentile and threshold", () => {
    const base = measured[2];
    const claim: LessonClaim = { kind: "p99-within-slo" };
    expect(claimHolds(claim, { ...base, sloLatencyMs: 10, sloThresholdMs: 10 }, measured)).toBe(
      true,
    );
    expect(claimHolds(claim, { ...base, sloLatencyMs: 10.5, sloThresholdMs: 10 }, measured)).toBe(
      false,
    );
    expect(claimHolds(claim, { ...base, sloLatencyMs: 0, sloThresholdMs: 10 }, measured)).toBe(
      true,
    );
  });

  it("above and below are strict, per metric, and read the named step's measurement", () => {
    const own = { ...measured[3], p99Ms: 50 };
    const all = measured.map((m, i) => (i === 2 ? { ...m, p99Ms: 40 } : m));
    const above: LessonClaim = { kind: "above", metric: "p99", stepIndex: 2 };
    const below: LessonClaim = { kind: "below", metric: "p99", stepIndex: 2 };
    expect(claimHolds(above, own, all)).toBe(true);
    expect(claimHolds(above, { ...own, p99Ms: 40 }, all)).toBe(false);
    expect(claimHolds(above, { ...own, p99Ms: 30 }, all)).toBe(false);
    expect(claimHolds({ ...above, stepIndex: 9 }, own, all)).toBe(false);
    expect(claimHolds(below, { ...own, p99Ms: 30 }, all)).toBe(true);
    expect(claimHolds(below, { ...own, p99Ms: 40 }, all)).toBe(false);
    expect(claimHolds(below, own, all)).toBe(false);
    expect(claimHolds({ ...below, stepIndex: 9 }, { ...own, p99Ms: 30 }, all)).toBe(false);
    // another metric reads its own field, not p99
    for (const metric of ["errorRate", "throughput", "focusRps", "costMonthly"] as const) {
      const field = {
        errorRate: "errorRate",
        throughput: "throughputRps",
        focusRps: "focusRps",
        costMonthly: "costMonthly",
      }[metric] as keyof LessonMeasurement;
      const bumped = all.map((m, i) => (i === 2 ? { ...m, [field]: 5 } : m));
      expect(
        claimHolds({ kind: "above", metric, stepIndex: 2 }, { ...own, [field]: 6 }, bumped),
      ).toBe(true);
      expect(
        claimHolds({ kind: "above", metric, stepIndex: 2 }, { ...own, [field]: 4 }, bumped),
      ).toBe(false);
      expect(
        claimHolds({ kind: "below", metric, stepIndex: 2 }, { ...own, [field]: 4 }, bumped),
      ).toBe(true);
    }
  });

  it("offered load went up is strict, against the named step, and false for an absent component", () => {
    const own = {
      ...measured[3],
      loadByComponent: { ...measured[3].loadByComponent, "nosql-db": 200 },
    };
    const all = measured.map((m, i) =>
      i === 2 ? { ...m, loadByComponent: { ...m.loadByComponent, "nosql-db": 100 } } : m,
    );
    const claim: LessonClaim = {
      kind: "load-up",
      componentId: "nosql-db",
      stepIndex: 2,
    };
    expect(claimHolds(claim, own, all)).toBe(true);
    expect(claimHolds(claim, { ...own, loadByComponent: { "nosql-db": 100 } }, all)).toBe(false);
    expect(claimHolds(claim, { ...own, loadByComponent: { "nosql-db": 50 } }, all)).toBe(false);
    expect(claimHolds({ ...claim, componentId: "waf" }, own, all)).toBe(false);
    // present in only one of the two steps: nothing to compare, so it cannot have gone up
    expect(claimHolds(claim, { ...own, loadByComponent: {} }, all)).toBe(false);
    const lacking = all.map((m, i) => (i === 2 ? { ...m, loadByComponent: {} } : m));
    expect(claimHolds(claim, own, lacking)).toBe(false);
    expect(claimHolds({ ...claim, stepIndex: 9 }, own, all)).toBe(false);
  });

  it("offered load: an earlier load of exactly 0 is a load, an absent one is not", () => {
    const claim: LessonClaim = { kind: "load-up", componentId: "nosql-db", stepIndex: 2 };
    const at = (load: number | undefined) =>
      measured.map((m, i) =>
        i === 2 ? { ...m, loadByComponent: load === undefined ? {} : { "nosql-db": load } } : m,
      );
    const own = (load: number) => ({ ...measured[3], loadByComponent: { "nosql-db": load } });
    expect(claimHolds(claim, own(5), at(0))).toBe(true);
    expect(claimHolds(claim, own(0), at(0))).toBe(false);
    expect(claimHolds(claim, own(5), at(undefined))).toBe(false);
    // a later load of exactly 0 is a load too: it is compared, here with a lower earlier value
    expect(claimHolds(claim, own(0), at(-1))).toBe(true);
    expect(claimHolds(claim, own(-2), at(-1))).toBe(false);
  });
});

describe("compareIndex", () => {
  it("compares step 1 to nothing, Technique and Failure to the step before, Summary to step 1", () => {
    expect([0, 1, 2, 3, 4].map((i) => compareIndex(lesson, i))).toEqual([null, 0, 1, 2, 0]);
  });
});

describe("lessonChange: what changed (criterion 23)", () => {
  const metricLines = (i: number) => lessonChange(lesson, i, measured).metrics;
  const line = (i: number, metric: string) => metricLines(i).find((l) => l.metric === metric);

  it("lists the step's metrics in its order", () => {
    lesson.steps.forEach((step, i) =>
      expect(metricLines(i).map((l) => l.metric)).toEqual(step.metrics),
    );
  });

  it("step 1 shows its values with no before", () => {
    for (const l of metricLines(0)) {
      expect(l.before).toBeUndefined();
      expect(l.after).toBe(metricValue(measured[0], l.metric));
    }
    expect(lessonChange(lesson, 0, measured).structure).toEqual([]);
  });

  it("steps 2 and 3: before is the previous step's after for the same metric", () => {
    for (const i of [1, 2]) {
      for (const l of metricLines(i)) {
        expect(l.after).toBe(metricValue(measured[i], l.metric));
        // a metric the previous step also shows chains to it exactly
        if (lesson.steps[i - 1].metrics.includes(l.metric))
          expect(l.before).toBe(metricLines(i - 1).find((p) => p.metric === l.metric)!.after);
        else expect(l.before).toBeDefined();
      }
    }
  });

  it("chains the focus load to the same component's load in the step before", () => {
    // the focus load before is what the previous graph put on this step's focus component
    for (const i of [1, 2]) {
      const l = line(i, "focusRps");
      if (!l) continue;
      expect(l.before).toBe(measured[i - 1].loadByComponent[lesson.steps[i].focus]);
    }
    expect(line(1, "focusRps")).toBeDefined();
    expect(line(2, "focusRps")).toBeDefined();
  });

  it("step 4: before is step 3 healthy, after is the same graph under the fault", () => {
    for (const l of metricLines(3)) {
      expect(l.before).toBe(metricValue(measured[2], l.metric));
      expect(l.after).toBe(metricValue(measured[3], l.metric));
    }
    expect(lessonChange(lesson, 3, measured).structure).toEqual([]);
  });

  it("step 5: before is step 1 and after is step 3", () => {
    for (const l of metricLines(4)) {
      expect(l.before).toBe(metricValue(measured[0], l.metric));
      expect(l.after).toBe(metricValue(measured[2], l.metric));
    }
  });

  it("names the components a step adds, compared with the one before", () => {
    const names = (i: number, kind: string) =>
      lessonChange(lesson, i, measured)
        .structure.filter((s) => s.kind === kind)
        .map((s) => s.componentId);
    expect(names(1, "added")).toContain("load-balancer");
    expect(names(1, "added")).not.toContain("app-server");
    expect(names(1, "removed")).toEqual([]);
    expect(names(2, "added")).toContain("cache");
    expect(names(2, "removed")).toEqual([]);
    // Summary: step 3 against step 1
    expect(names(4, "added")).toEqual(expect.arrayContaining(["load-balancer", "cache"]));
    expect(names(4, "removed")).toEqual([]);
  });

  it("lists the instance counts a step changes, with before and after", () => {
    const inst = lessonChange(lesson, 1, measured).structure.find(
      (s) => s.kind === "instances" && s.componentId === "app-server",
    );
    expect(inst).toBeDefined();
    const count = (i: number, id: string) =>
      buildLessonGraph(lesson, i).nodes.find((n) => n.data.componentId === id)!.data.params
        .instances;
    expect(inst).toMatchObject({
      before: count(0, "app-server"),
      after: count(1, "app-server"),
    });
    expect((inst as { before: number; after: number }).before).not.toBe(
      (inst as { before: number; after: number }).after,
    );
  });

  it("throws when a measurement the change needs is missing", () => {
    expect(() => lessonChange(lesson, 1, [])).toThrow(/Step 1 is not measured/);
    expect(() => lessonChange(lesson, 1, [undefined, measured[1]])).toThrow(
      /Step 0, which step 1 is read against, is not measured/,
    );
    expect(() =>
      lessonChange(lesson, 4, [undefined, undefined, undefined, undefined, measured[4]]),
    ).toThrow(/Step 0, which step 4 is read against/);
    expect(() => checkClaims(lesson, 1, [])).toThrow(/Step 1 is not measured/);
  });
});

describe("diffMetrics", () => {
  const m = (over: Partial<LessonMeasurement>): LessonMeasurement => ({
    ...measured[0],
    ...over,
  });
  it("pairs each listed metric with its before and after, and skips the rest", () => {
    const before = m({
      p99Ms: 10,
      errorRate: 0.5,
      throughputRps: 100,
      focusRps: 7,
      costMonthly: 1000,
    });
    const after = m({
      p99Ms: 20,
      errorRate: 0.25,
      throughputRps: 200,
      focusRps: 9,
      costMonthly: 2000,
    });
    const lines = diffMetrics(before, after, [
      "costMonthly",
      "p99",
      "focusRps",
      "errorRate",
      "throughput",
    ]);
    expect(lines).toEqual<LessonMetricLine[]>([
      { metric: "costMonthly", before: 1000, after: 2000 },
      { metric: "p99", before: 10, after: 20 },
      { metric: "focusRps", before: 7, after: 9 },
      { metric: "errorRate", before: 0.5, after: 0.25 },
      { metric: "throughput", before: 100, after: 200 },
    ]);
    expect(diffMetrics(before, after, ["p99"])).toHaveLength(1);
    expect(diffMetrics(undefined, after, ["p99"])).toEqual([{ metric: "p99", after: 20 }]);
  });

  it("measures the focus load before on the component the after step focuses on", () => {
    const before = m({ focusRps: 5, loadByComponent: { "nosql-db": 77 } });
    const after = m({ focusRps: 9, loadByComponent: { "nosql-db": 3 } });
    expect(diffMetrics(before, after, ["focusRps"], "nosql-db")).toEqual([
      { metric: "focusRps", before: 77, after: 9 },
    ]);
    // the component is not in the before graph: no before
    const noBefore = diffMetrics(before, after, ["focusRps"], "cache");
    expect(noBefore).toEqual([{ metric: "focusRps", after: 9 }]);
    expect(Object.hasOwn(noBefore[0], "before")).toBe(false);
    // without a focus the before is the before's own focus load
    expect(diffMetrics(before, after, ["focusRps"])).toEqual([
      { metric: "focusRps", before: 5, after: 9 },
    ]);
  });
});

describe("diffStructure", () => {
  const node = (componentId: string, instances: number) =>
    ({
      id: componentId,
      data: { componentId, params: { instances } },
    }) as unknown as Node<ComponentNodeData>;

  it("names added, removed and resized components, each once", () => {
    const before = [node("dns", 1), node("app-server", 1), node("waf", 2), node("cache", 3)];
    const after = [
      node("dns", 1),
      node("app-server", 45),
      node("cache", 3),
      node("load-balancer", 2),
    ];
    expect(diffStructure(before, after)).toEqual([
      { kind: "added", componentId: "load-balancer", instances: 2 },
      { kind: "removed", componentId: "waf", instances: 2 },
      { kind: "instances", componentId: "app-server", before: 1, after: 45 },
    ]);
  });

  it("is empty for the same structure and for no before", () => {
    const g = [node("dns", 1), node("cache", 3)];
    expect(diffStructure(g, g)).toEqual([]);
    expect(diffStructure(undefined, g)).toEqual([]);
  });

  it("adds the instances of a component a graph holds more than once", () => {
    const split = [node("cache", 1), node("cache", 2), node("dns", 1)];
    expect(diffStructure(split, [node("cache", 3), node("dns", 1)])).toEqual([]);
    expect(diffStructure([node("cache", 3), node("dns", 1)], split)).toEqual([]);
    expect(diffStructure(split, [node("cache", 4), node("dns", 1)])).toEqual([
      { kind: "instances", componentId: "cache", before: 3, after: 4 },
    ]);
  });

  it("counts a component's instances from its schema default when the node sets none", () => {
    const bare = {
      id: "a",
      data: { componentId: "app-server", params: {} },
    } as unknown as Node<ComponentNodeData>;
    const out = diffStructure([bare], [node("app-server", 5)]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "instances", after: 5 });
    expect((out[0] as { before: number }).before).toBeGreaterThanOrEqual(1);
  });
});
