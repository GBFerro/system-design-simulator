/**
 * How active faults rewrite the graph (Spec 08), shared by the tick loop and
 * `analyze()` (steady state under a fault, Spec 09 scoring): faulted nodes
 * get capacity × multiplier and a longer service time (same concurrency, so
 * capacity shrinks by the same factor), an overridden hit rate, and zero
 * availability when down; faulted edges get extra latency and loss (a
 * severed edge loses every call). Unaffected entries are shared as is.
 *
 * What a topology can't express — a node that is down, its dead instances
 * still in rotation, a severed edge (nothing arrives), a drained LB edge, the
 * traffic multipliers — both propagations apply through the helpers below
 * (`admit`, `reaches`, `pullRate`, `lbSplit`, `entryShares`), so a fault
 * means the same thing in Simulate/Score and in Play.
 */
import { PARAM } from "@/domain/components/params";
import type { SimEdge, SimNode } from "@/domain/graph/compile";
import type { EdgeEffect, NodeEffect, TickEffects } from "../faults/effects";
import { clamp01 } from "./queueing";
import { consumerCapacity, lbShares, lookupShareOf, rateLimit } from "./routing";
import type { Topology } from "./settle";

/** A stopped node keeps this share of its capacity (keeps the station math finite). */
const MIN_CAPACITY_FACTOR = 1e-6;

export function withEffects(topo: Topology, effects: TickEffects | null): Topology {
  if (!effects || (effects.nodes.size === 0 && effects.edges.size === 0)) return topo;
  const byId = new Map(topo.byId);
  for (const [id, fx] of effects.nodes) {
    const node = byId.get(id);
    if (!node) continue;
    const serviceTimeMs = node.serviceTimeMs * fx.latency + fx.latencyAddMs;
    const slowdown = serviceTimeMs / node.serviceTimeMs;
    const params = { ...node.params };
    if (fx.hitRate !== undefined) params[PARAM.hitRate] = fx.hitRate;
    if (fx.down) params[PARAM.availability] = 0;
    byId.set(id, {
      ...node,
      params,
      serviceTimeMs,
      capacityPerInstance:
        (node.capacityPerInstance * Math.max(MIN_CAPACITY_FACTOR, fx.capacity)) / slowdown,
    });
  }
  if (effects.edges.size === 0) return { ...topo, byId };
  const out = new Map<string, SimEdge[]>();
  for (const [id, edges] of topo.out) {
    out.set(
      id,
      edges.map((e) => {
        const fx = effects.edges.get(e.id);
        if (!fx || (fx.latencyAddMs === 0 && fx.errorRate === 0 && !fx.severed)) return e;
        const loss = fx.severed ? 1 : 1 - (1 - e.rule.packetLoss) * (1 - fx.errorRate);
        return {
          ...e,
          rule: {
            ...e.rule,
            networkLatencyMs: e.rule.networkLatencyMs + fx.latencyAddMs,
            packetLoss: clamp01(loss),
          },
        };
      }),
    );
  }
  return { ...topo, byId, out };
}

/** What a node takes in from what reaches it (shared by `analyze()` and the tick). */
export interface Admission {
  /** Into the station: after the rate limiter, refused calls and the resolver's cached answers. */
  station: number;
  /** Over a rate limiter's limit. */
  rejected: number;
  /** Failed fast by dead instances still in rotation (fault): no capacity used. */
  refused: number;
  /** A resolver's cached answers: they pass straight through, off the station. */
  bypass: number;
  /** Share of admitted requests that load the station (1 except for resolvers). */
  lookupShare: number;
  /** Per-instance capacity after the rate limiter's queue mode. */
  capacityPerInstance: number;
}

export function admit(node: SimNode, offered: number, fx: NodeEffect | undefined): Admission {
  let capacityPerInstance = node.capacityPerInstance;
  let admitted = offered;
  let rejected = 0;
  if (node.routing === "rate-limiter") {
    const adm = rateLimit(node, offered);
    admitted = adm.admitted;
    rejected = adm.rejected;
    capacityPerInstance = Math.min(capacityPerInstance, adm.capacityLimit / node.instances);
  }
  const refused = fx && fx.errorRate > 0 ? admitted * fx.errorRate : 0;
  admitted -= refused;
  const lookupShare = lookupShareOf(node);
  const bypass = admitted * (1 - lookupShare);
  return {
    station: admitted - bypass,
    rejected,
    refused,
    bypass,
    lookupShare,
    capacityPerInstance,
  };
}

/** Whether calls on an edge arrive (a severed link: they are made, and fail). */
export function reaches(fx: EdgeEffect | undefined): boolean {
  return !fx?.severed;
}

/** How fast a queue's consumer edge can pull (nothing over a severed link). */
export function pullRate(queue: SimNode, target: SimNode, fx: EdgeEffect | undefined): number {
  return reaches(fx) ? consumerCapacity(queue, target) : 0;
}

/** An LB's split over its edges, drained (out-of-rotation) targets removed. */
export function lbSplit(
  node: SimNode,
  edges: readonly SimEdge[],
  byId: ReadonlyMap<string, SimNode>,
  loadSoFar: (id: string) => number,
  effects: TickEffects | null,
): number[] {
  return drainShares(
    lbShares(
      node,
      edges.map((e) => byId.get(e.target)!),
      loadSoFar,
    ),
    edges.map((e) => effects?.edges.get(e.id)?.drained === true),
  );
}

/**
 * LB shares with the drained (out-of-rotation) targets removed and the rest
 * renormalized. If every target is drained there's nowhere else to go: the
 * shares stay as they were.
 */
export function drainShares(split: number[], drained: boolean[]): number[] {
  if (!drained.some(Boolean)) return split;
  const kept = split.reduce((s, v, i) => (drained[i] ? s : s + v), 0);
  if (!(kept > 0)) return split;
  return split.map((v, i) => (drained[i] ? 0 : v / kept));
}

/**
 * How arrivals split over the entry nodes under a traffic spike, and the
 * factor on the total rate: global × the mean of the entry multipliers.
 * Without effects: an even split and 1.
 */
export function entryShares(
  entries: readonly string[],
  effects: TickEffects | null,
): { shares: number[]; factor: number } {
  const weights = entries.map((id) => effects?.entryTraffic.get(id) ?? 1);
  const sum = weights.reduce((s, w) => s + w, 0);
  const spread = entries.length > 0 && sum > 0 ? sum / entries.length : 1;
  return {
    shares: weights.map((w) => (sum > 0 ? w / sum : 1 / entries.length)),
    factor: (effects?.traffic ?? 1) * spread,
  };
}
