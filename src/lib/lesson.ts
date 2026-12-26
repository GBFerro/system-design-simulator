/**
 * Lesson measuring (redesign phase 2, slice 3). Pure: each step's graph is built
 * off the canvas with `buildReferenceGraph` and measured through an injected
 * `analyze`/`analyzeUnderFault` pair (the engine worker in the UI, the in-thread
 * functions in unit tests), at the problem's peak with its read ratio, as
 * `scoring/measure.ts` does. Nothing here reads or writes the user's graph, a
 * store or a run: the same lesson gives the same numbers for a given engine
 * (same graph + seed = same result).
 *
 * `measureLessonStep` returns one step's numbers; `lessonChange` turns two of
 * them into the card's "What changed" lines; `checkClaims` evaluates what the
 * step's prose says against them (`tests/unit/lesson.test.ts`).
 */
import type { Lesson, LessonClaim, LessonMetric, LessonStep } from "@/data/lessons";
import { getProblemById } from "@/data/problems";
import { estimateCost } from "@/cost/estimate";
import { instancesOf } from "@/domain/components/registry";
import { compileGraph, type SimGraph } from "@/domain/graph/compile";
import type { SteadyUnderFault } from "@/engine/faults/steady";
import type { FaultSpec } from "@/engine/faults/types";
import type { SimConfig, SteadyState } from "@/engine/types";
import { buildReferenceGraph } from "@/lib/loadReference";
import { problemSlo } from "@/slo/slo";
import type { ComponentNodeData } from "@/store/canvasStore";
import type { Problem } from "@/types/problem";

/** The engine calls a measurement needs: the worker's in the UI, the in-thread ones in tests. */
export interface LessonApi {
  analyze(graph: SimGraph, rps: number, config: SimConfig): Promise<SteadyState> | SteadyState;
  analyzeUnderFault(
    graph: SimGraph,
    rps: number,
    fault: FaultSpec,
    config: SimConfig,
  ): Promise<SteadyUnderFault> | SteadyUnderFault;
}

/** What one step's graph (under its fault, if any) does at the problem's peak. */
export interface LessonMeasurement {
  /** The step's index in the lesson. */
  step: number;
  /** Reads + writes of the problem, req/s. */
  peakRps: number;
  /** End-to-end p99, ms. */
  p99Ms: number;
  /** End-to-end latency at the SLO's own percentile, ms (the pilot's is p99), and its target. */
  sloLatencyMs: number;
  sloThresholdMs: number;
  /** Failed share of the offered load, 0..1. */
  errorRate: number;
  /** Successful end-to-end requests, req/s. */
  throughputRps: number;
  /** Offered load of the step's focus component, req/s. */
  focusRps: number;
  /** $ per month at the measured node loads (`estimateCost`). */
  costMonthly: number;
  /** componentIds of the nodes the engine flags as a bottleneck, sorted. */
  bottlenecks: string[];
  /** Offered load per componentId in the graph, req/s (a lesson graph uses each once). */
  loadByComponent: Record<string, number>;
}

type BuiltGraph = ReturnType<typeof buildReferenceGraph>;

function problemOf(lesson: Lesson): Problem {
  const problem = getProblemById(lesson.problemId);
  if (!problem) throw new Error(`Lesson problem "${lesson.problemId}" does not exist.`);
  return problem;
}

function stepOf(lesson: Lesson, i: number): LessonStep {
  const step = lesson.steps[i];
  if (!step) throw new Error(`Lesson "${lesson.problemId}" has no step ${i}.`);
  return step;
}

/** Spacing of the row the nodes are laid in: the layout is never drawn, only measured. */
const NODE_SPACING = 200;

/** A step's graph as canvas nodes and edges, built the way the loader builds a reference. */
export function buildLessonGraph(lesson: Lesson, i: number): BuiltGraph {
  const { graph } = stepOf(lesson, i);
  return buildReferenceGraph({
    ...problemOf(lesson),
    referenceSolution: {
      nodes: graph.nodes.map((n, index) => ({
        ...n,
        x: index * NODE_SPACING,
        y: 0,
      })),
      edges: graph.edges,
    },
  });
}

/** The value a metric line shows for a measurement. */
export function metricValue(m: LessonMeasurement, metric: LessonMetric): number {
  switch (metric) {
    case "p99":
      return m.p99Ms;
    case "errorRate":
      return m.errorRate;
    case "throughput":
      return m.throughputRps;
    case "focusRps":
      return m.focusRps;
    case "costMonthly":
      return m.costMonthly;
  }
}

function latencyAt(steady: SteadyState, percentile: 50 | 95 | 99): number {
  const { p50Ms, p95Ms, p99Ms } = steady.latency;
  return percentile === 50 ? p50Ms : percentile === 95 ? p95Ms : p99Ms;
}

/**
 * Measure step `i` at the problem's peak, reads + writes, with its read ratio.
 * The Failure step is read under its fault (its `target.id` is a componentId,
 * resolved to the graph's node).
 */
export async function measureLessonStep(
  lesson: Lesson,
  i: number,
  api: LessonApi,
): Promise<LessonMeasurement> {
  const step = stepOf(lesson, i);
  const problem = problemOf(lesson);
  const { nodes, edges } = buildLessonGraph(lesson, i);
  const graph = compileGraph(nodes, edges);
  const { readsPerSec, writesPerSec } = problem.requirements;
  const peakRps = readsPerSec + writesPerSec;
  const readRatio = peakRps > 0 ? readsPerSec / peakRps : undefined;
  const config: SimConfig = readRatio !== undefined ? { readRatio } : {};

  let steady: SteadyState;
  if (step.fault) {
    const { target } = step.fault;
    const node = target.id ? nodes.find((n) => n.data.componentId === target.id) : undefined;
    if (target.id && !node)
      throw new Error(
        `The fault of step ${i} targets "${target.id}", which the step's graph lacks.`,
      );
    const spec: FaultSpec = node
      ? { ...step.fault, target: { ...target, id: node.id } }
      : step.fault;
    const result = await api.analyzeUnderFault(graph, peakRps, spec, config);
    if (!result.ok) throw new Error(`The fault of step ${i} did not compile: ${result.error}`);
    steady = result.steady;
  } else {
    steady = await api.analyze(graph, peakRps, config);
  }

  const offered = new Map(steady.nodes.map((n) => [n.nodeId, n]));
  const loadByComponent: Record<string, number> = {};
  const bottlenecks = new Set<string>();
  for (const n of steady.nodes) {
    loadByComponent[n.componentId] = (loadByComponent[n.componentId] ?? 0) + n.offeredRps;
    if (n.isBottleneck) bottlenecks.add(n.componentId);
  }
  const slo = problemSlo(problem.requirements).latency;
  const cost = estimateCost(
    nodes,
    (id) => offered.get(id)?.offeredRps ?? 0,
    (id) => offered.get(id)?.writeRps,
    readRatio,
  );
  return {
    step: i,
    peakRps,
    p99Ms: steady.latency.p99Ms,
    sloLatencyMs: latencyAt(steady, slo.percentile),
    sloThresholdMs: slo.thresholdMs,
    errorRate: steady.errorRate,
    throughputRps: steady.throughputRps,
    focusRps: loadByComponent[step.focus] ?? 0,
    costMonthly: cost.monthly,
    bottlenecks: [...bottlenecks].sort(),
    loadByComponent,
  };
}

/**
 * Every step of the lesson. A step that is the same graph, fault and focus as an
 * earlier one (the Summary re-reads step 3) reuses that measurement.
 */
export async function measureLesson(lesson: Lesson, api: LessonApi): Promise<LessonMeasurement[]> {
  const first = new Map<string, number>();
  const jobs = lesson.steps.map((step, i) => {
    const key = JSON.stringify([step.graph, step.fault ?? null, step.focus]);
    const earlier = first.get(key);
    if (earlier !== undefined) return { earlier, i };
    first.set(key, i);
    return { earlier: undefined, i };
  });
  const measured = await Promise.all(
    jobs.map((j) => (j.earlier === undefined ? measureLessonStep(lesson, j.i, api) : undefined)),
  );
  return jobs.map((j) => {
    const m = measured[j.earlier ?? j.i] as LessonMeasurement;
    return j.earlier === undefined ? m : { ...m, step: j.i };
  });
}

/* ---------- what changed ---------- */

export interface LessonMetricLine {
  metric: LessonMetric;
  /** Absent when the step has nothing to compare with (Problem) or the before lacks the component. */
  before?: number;
  after: number;
}

export type LessonStructureLine =
  | { kind: "added" | "removed"; componentId: string; instances: number }
  | { kind: "instances"; componentId: string; before: number; after: number };

export interface LessonChange {
  metrics: LessonMetricLine[];
  structure: LessonStructureLine[];
}

/**
 * The step a step is compared with: none for the first; a Summary against the
 * first step; every other step against the one before it (a Failure step is
 * thus read against the healthy graph it breaks).
 */
export function compareIndex(lesson: Lesson, i: number): number | null {
  const step = stepOf(lesson, i);
  if (i === 0) return null;
  return step.kind === "summary" ? 0 : i - 1;
}

/**
 * The listed metrics, before and after. With `focus`, the focus load before is
 * what the before graph put on that component (none when it lacks it), so a line
 * stays about one component when the step's focus moves.
 */
export function diffMetrics(
  before: LessonMeasurement | undefined,
  after: LessonMeasurement,
  metrics: readonly LessonMetric[],
  focus?: string,
): LessonMetricLine[] {
  return metrics.map((metric) => {
    const value = metricValue(after, metric);
    if (!before) return { metric, after: value };
    // (a component the before graph lacks has no entry: no before)
    const was: number | undefined =
      metric === "focusRps" && focus !== undefined
        ? before.loadByComponent[focus]
        : metricValue(before, metric);
    return was === undefined ? { metric, after: value } : { metric, before: was, after: value };
  });
}

function instancesByComponent(nodes: readonly { data: ComponentNodeData | object }[]) {
  const out = new Map<string, number>();
  for (const n of nodes) {
    const data = n.data as ComponentNodeData;
    out.set(data.componentId, (out.get(data.componentId) ?? 0) + instancesOf(data));
  }
  return out;
}

/** The components `after` adds or removes compared with `before`, and the instance counts it changes. */
export function diffStructure(
  before: readonly { data: ComponentNodeData | object }[] | undefined,
  after: readonly { data: ComponentNodeData | object }[],
): LessonStructureLine[] {
  if (!before) return [];
  const was = instancesByComponent(before);
  const now = instancesByComponent(after);
  const lines: LessonStructureLine[] = [];
  for (const [componentId, instances] of now)
    if (!was.has(componentId)) lines.push({ kind: "added", componentId, instances });
  for (const [componentId, instances] of was)
    if (!now.has(componentId)) lines.push({ kind: "removed", componentId, instances });
  for (const [componentId, instances] of now) {
    const prev = was.get(componentId);
    if (prev !== undefined && prev !== instances)
      lines.push({
        kind: "instances",
        componentId,
        before: prev,
        after: instances,
      });
  }
  return lines;
}

/** The "What changed" lines of step `i`, from the measurements of every step (indexed by step). */
export function lessonChange(
  lesson: Lesson,
  i: number,
  measurements: ReadonlyArray<LessonMeasurement | undefined>,
): LessonChange {
  const step = stepOf(lesson, i);
  const after = measurements[i];
  if (!after) throw new Error(`Step ${i} is not measured.`);
  const from = compareIndex(lesson, i);
  const before = from === null ? undefined : measurements[from];
  if (from !== null && !before)
    throw new Error(`Step ${from}, which step ${i} is read against, is not measured.`);
  return {
    metrics: diffMetrics(before, after, step.metrics, step.focus),
    structure:
      from === null
        ? []
        : diffStructure(buildLessonGraph(lesson, from).nodes, buildLessonGraph(lesson, i).nodes),
  };
}

/* ---------- claims ---------- */

/**
 * Whether a claim holds for `own`, the measurement of its step. `all` is indexed
 * by step, for the claims that compare with another. A claim about a component
 * the measured graph lacks never holds: it cannot be true of nothing.
 */
export function claimHolds(
  claim: LessonClaim,
  own: LessonMeasurement,
  all: ReadonlyArray<LessonMeasurement | undefined>,
): boolean {
  const has = (componentId: string, m: LessonMeasurement) =>
    Object.hasOwn(m.loadByComponent, componentId);
  switch (claim.kind) {
    case "bottleneck":
      return own.bottlenecks.includes(claim.componentId);
    case "not-bottleneck":
      return has(claim.componentId, own) && !own.bottlenecks.includes(claim.componentId);
    case "p99-within-slo":
      return own.sloLatencyMs <= own.sloThresholdMs;
    case "above":
    case "below": {
      const other = all[claim.stepIndex];
      if (other === undefined) return false;
      const [a, b] = [metricValue(own, claim.metric), metricValue(other, claim.metric)];
      return claim.kind === "above" ? a > b : a < b;
    }
    case "load-up": {
      // (a graph without the component has no load for it: the claim cannot hold)
      const now: number | undefined = own.loadByComponent[claim.componentId];
      const was: number | undefined = all[claim.stepIndex]?.loadByComponent[claim.componentId];
      return (now ?? -Infinity) > (was ?? Infinity);
    }
  }
}

/** Each of step `i`'s claims with whether the measurements bear it out. */
export function checkClaims(
  lesson: Lesson,
  i: number,
  measurements: ReadonlyArray<LessonMeasurement | undefined>,
): Array<{ claim: LessonClaim; holds: boolean }> {
  const own = measurements[i];
  if (!own) throw new Error(`Step ${i} is not measured.`);
  return stepOf(lesson, i).claims.map((claim) => ({
    claim,
    holds: claimHolds(claim, own, measurements),
  }));
}
