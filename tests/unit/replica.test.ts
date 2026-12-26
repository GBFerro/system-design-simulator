/** The replica loss rule `analyze()`, the tick and the fault notes share (`core/replica.ts`). */
import { describe, expect, it } from "vitest";
import { replicaEffect, replicationLagOf } from "@/engine/core/replica";

const eventual = { replicas: 3, readQuorum: 1, writeQuorum: 2, eventualReads: true };

describe("replicaEffect", () => {
  it("serves stale reads and refuses what the survivors can't reach", () => {
    expect(replicaEffect(eventual, 2, undefined)).toEqual({
      lost: 2,
      survivors: 1,
      refuseReads: false,
      refuseWrites: true,
      staleShare: 2 / 3,
    });
    const strong = { ...eventual, readQuorum: 2 };
    expect(replicaEffect(strong, 2, undefined)).toMatchObject({
      refuseReads: true,
      staleShare: 0,
    });
  });

  it("clamps the loss to replicas - 1, never below 0", () => {
    expect(replicaEffect(eventual, 7, undefined).lost).toBe(2);
    expect(replicaEffect(eventual, -1, undefined).lost).toBe(0);
    expect(replicaEffect(eventual, undefined, undefined).lost).toBe(0);
  });

  it("is never stale at lag 0, and is with a lag or an unknown one", () => {
    expect(replicaEffect(eventual, 1, 0).staleShare).toBe(0);
    expect(replicaEffect(eventual, 1, 100).staleShare).toBe(1 / 3);
    expect(replicaEffect(eventual, 1, undefined).staleShare).toBe(1 / 3);
  });

  it("reads a node's lag only when it is a finite number", () => {
    expect(replicationLagOf({ params: { replicationLagMs: 0 } })).toBe(0);
    expect(replicationLagOf({ params: {} })).toBeUndefined();
  });
});
