/**
 * Replica loss: what a lost copy does to a store's reads and writes. Apart from
 * `tech.ts` so the fault catalog, which the first page load carries, reads the
 * same rule without the technology mechanics.
 */
import type { SimNode } from "@/domain/graph/compile";
import { PARAM } from "@/domain/components/params";
import type { TechReplicaSet } from "@/domain/components/technologies/profile";

/**
 * How a replica loss changes a store's reads and writes (the spec's behavior
 * rule, shared by `analyze()` and the tick): the copies go first and the
 * primary last, so `lost = min(lost, replicas − 1)` (a dead primary is
 * `db-primary-failure`'s job) and the same graph and fault always leave the
 * same survivors. A class whose quorum the survivors can't reach is refused;
 * an eventual store serves the rest and counts `lost / replicas` of its reads
 * as stale — unless its copies replicate synchronously (`replicationLagMs ≤ 0`).
 */
export interface ReplicaEffect {
  lost: number;
  survivors: number;
  /** Every read is refused: the survivors can't reach the read quorum. */
  refuseReads: boolean;
  /** Every write is refused: the survivors can't reach the write quorum. */
  refuseWrites: boolean;
  /** Share of the served reads that may come from a copy behind the last write. */
  staleShare: number;
}

export function replicaEffect(
  set: TechReplicaSet,
  lostReplicas: number | undefined,
  replicationLagMs: number | undefined,
): ReplicaEffect {
  const raw =
    lostReplicas !== undefined && Number.isFinite(lostReplicas) ? Math.round(lostReplicas) : 0;
  const lost = Math.min(Math.max(0, raw), set.replicas - 1);
  const survivors = set.replicas - lost;
  const refuseReads = survivors < set.readQuorum;
  const refuseWrites = survivors < set.writeQuorum;
  const inSync =
    replicationLagMs !== undefined && Number.isFinite(replicationLagMs) && replicationLagMs <= 0;
  const staleShare =
    lost > 0 && !refuseReads && set.eventualReads && !inSync ? lost / set.replicas : 0;
  return { lost, survivors, refuseReads, refuseWrites, staleShare };
}

/** A node's `replicationLagMs` when it has one (absent = unknown, not in sync). */
export function replicationLagOf(node: Pick<SimNode, "params">): number | undefined {
  const v = node.params[PARAM.replicationLagMs];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}
