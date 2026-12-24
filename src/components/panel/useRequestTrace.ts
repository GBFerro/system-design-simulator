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

/** Whether a snapshot exists (Analyze, a live run or one pushed through `window.__runtimeStore`). */
export function useHasSnapshot(): boolean {
  return useRuntimeStore((s) => s.latest != null);
}

export interface Traced {
  trace: GraphTrace;
  labels: Record<string, string>;
  /** Traced with a snapshot's load: the times mean something. */
  timed: boolean;
}

export interface RequestTraceOptions {
  cls: "read" | "write";
  /** The request's number in the seeded sequence, from 0: the same design, seed and index give the same trace. */
  index: number;
  /**
   * Off, nothing is requested (the trace card without a snapshot). A trace made before it went off
   * stays in the result: the caller shows what it wants to for the state it is in.
   */
  enabled?: boolean;
  /**
   * Where to write the count of traces asked for so far, as `data-traces` (e2e: a tick must not
   * trigger one). Set on the element, never in state, so counting never re-renders.
   */
  counter?: RefObject<HTMLElement | null>;
}

/**
 * One request through the design, traced in the engine worker (`traceCanvas`, lazy) at the latest
 * snapshot's load under the run's active faults. Shared by the Flow tab and the trace card. It is
 * recomputed only when the design, the class, the request number, the existence/level of the load
 * or the set of active faults change, never on a tick. Read-only: it works on reference tabs.
 */
export function useRequestTrace({ cls, index, enabled = true, counter }: RequestTraceOptions): {
  traced: Traced | null;
  failed: boolean;
} {
  const key = useCanvasStore((s) => designKey(s.nodes, s.edges));
  const rps = useTraceRps();
  const faultsKey = useActiveFaultsKey();
  const [traced, setTraced] = useState<Traced | null>(null);
  const [failed, setFailed] = useState(false);
  const runs = useRef(0);

  useEffect(() => {
    if (!enabled) {
      counter?.current?.setAttribute("data-traces", String(runs.current));
      return;
    }
    let cancelled = false;
    runs.current++;
    counter?.current?.setAttribute("data-traces", String(runs.current));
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
    // `counter` is a ref object: its identity never changes
  }, [key, rps, cls, index, faultsKey, enabled, counter]);

  return { traced, failed };
}
