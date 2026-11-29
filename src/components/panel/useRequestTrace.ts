"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { Edge, Node } from "@xyflow/react";
import type { GraphTrace } from "@/engine/core/trace";
import { topologySignature } from "@/lib/topology";
import { useCanvasStore, type ComponentNodeData } from "@/store/canvasStore";
import { useChaosStore } from "@/store/chaosStore";
import { useRuntimeStore } from "@/store/runtimeStore";

/** The trace follows the run's load, but only when it moves by more than this factor (not every tick). */
const RPS_STEP = 1.25;

/** What the trace depends on: the structure, the params and the edge calls (never positions). */
function designKey(nodes: readonly Node[], edges: readonly Edge[]): string {
  let key = topologySignature(nodes, edges);
  for (const n of nodes) {
    if (n.type !== "text") key += JSON.stringify((n.data as ComponentNodeData).params);
  }
  for (const e of edges) key += JSON.stringify((e.data as { rule?: unknown } | undefined)?.rule);
  return key;
}

/**
 * The latest snapshot's offered load, followed without re-rendering on every
 * tick: it changes only when the load moves by more than `RPS_STEP`, or a
 * snapshot appears or goes away. Undefined without a snapshot.
 */
function useTraceRps(): number | undefined {
  const [rps, setRps] = useState<number | undefined>(
    () => useRuntimeStore.getState().latest?.offeredRps,
  );
  useEffect(
    () =>
      useRuntimeStore.subscribe((s) => {
        const next = s.latest?.offeredRps;
        setRps((prev) => {
          if (next === undefined || prev === undefined) return next;
          if (!(prev > 0) || !(next > 0)) return next;
          return Math.abs(Math.log(next / prev)) > Math.log(RPS_STEP) ? next : prev;
        });
      }),
    [],
  );
  return rps;
}

/** The run's active faults as a stable key (their ids, sorted): it changes on inject or heal, not on a tick. */
function useActiveFaultsKey(): string {
  return useChaosStore((s) =>
    s.faults
      .filter((f) => f.active)
      .map((f) => f.id)
      .sort()
      .join(","),
  );
}

export interface Traced {
  trace: GraphTrace;
  labels: Record<string, string>;
  /** Traced with a snapshot's load: the times mean something. */
  timed: boolean;
}

export interface UseRequestTrace {
  /** The latest trace, or null before the first one (and while disabled). */
  traced: Traced | null;
  /** The last trace attempt threw. */
  failed: boolean;
  /**
   * Put on the element that shows the trace: the hook writes the traces asked
   * for so far on its `data-traces` (e2e: a tick must not trigger one).
   */
  tracesRef: RefObject<HTMLElement | null>;
}

/**
 * One request through the design, traced in the engine worker (`traceCanvas`,
 * lazy) at the latest snapshot's load under the run's active faults. It is
 * recomputed only when the design, `cls`, `index`, the existence/level of the
 * load, the set of active faults or `enabled` change, never on a tick.
 */
export function useRequestTrace(opts: {
  cls: "read" | "write";
  index: number;
  enabled: boolean;
}): UseRequestTrace {
  const { cls, index, enabled } = opts;
  const key = useCanvasStore((s) => designKey(s.nodes, s.edges));
  const rps = useTraceRps();
  const faultsKey = useActiveFaultsKey();
  const [traced, setTraced] = useState<Traced | null>(null);
  const [failed, setFailed] = useState(false);
  const tracesRef = useRef<HTMLElement | null>(null);
  const runs = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    runs.current++;
    tracesRef.current?.setAttribute("data-traces", String(runs.current));
    const { nodes, edges } = useCanvasStore.getState();
    const faults = useChaosStore
      .getState()
      .faults.filter((f) => f.active)
      .map((f) => f.spec);
    const labels: Record<string, string> = {};
    for (const n of nodes) {
      if (n.type !== "text") labels[n.id] = (n.data as ComponentNodeData).label ?? n.id;
    }
    import("@/engine/client")
      .then(({ traceCanvas }) => traceCanvas(nodes, edges, { rps, cls, index, faults }))
      .then((trace) => {
        if (cancelled) return;
        setTraced({ trace, labels, timed: rps !== undefined });
        setFailed(false);
      })
      .catch((err) => {
        console.error("Request trace failed", err);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [key, rps, cls, index, faultsKey, enabled]);

  return { traced: enabled ? traced : null, failed: enabled && failed, tracesRef };
}
