import { describe, expect, it } from "vitest";
import { INTERVIEW_DATA } from "@/data/interviewData";
import { LEARNING_PATH, PROBLEM_CONCEPTS } from "@/data/learningPath";
import { PROBLEMS } from "@/data/problems";
import { SYSTEM_COMPONENTS } from "@/data/components";
import { defaultParams, sanitizeParams } from "@/domain/components/registry";
import { compileGraph } from "@/domain/graph/compile";
import { defaultEdgeRule, sanitizeEdgeRule } from "@/domain/graph/edgeRules";
import { getFaultType } from "@/engine/faults/catalog";
import { compileFault } from "@/engine/faults/compile";
import { resolveDrillStep } from "@/interview/drill";
import { buildReferenceGraph } from "@/lib/loadReference";

// Ids, duplicates and learning-path coverage are in catalog.test.ts; this file
// checks the "Data conventions" of CLAUDE.md that are about order and wiring.

/** Problem ids in learning-path order (tiers in order, problems in tier order). */
const pathOrder = LEARNING_PATH.flatMap((tier) => tier.problemIds);

describe("learning path", () => {
  it("prerequisites are concepts taught by a strictly earlier problem", () => {
    const concepts = new Map(PROBLEM_CONCEPTS.map((c) => [c.problemId, c]));
    const taught = new Set<string>();
    for (const problemId of pathOrder) {
      const entry = concepts.get(problemId);
      expect(entry, `${problemId} has no PROBLEM_CONCEPTS entry`).toBeDefined();
      for (const prereq of entry!.prerequisites)
        expect(taught.has(prereq), `${problemId} requires "${prereq}" before it is taught`).toBe(
          true,
        );
      for (const concept of entry!.concepts) taught.add(concept);
    }
  });

  it("every problem has a tier and interview data", () => {
    const withInterviewData = INTERVIEW_DATA.map((d) => d.problemId);
    expect(new Set(withInterviewData).size).toBe(withInterviewData.length);
    for (const { id } of PROBLEMS) {
      expect(pathOrder, `${id} has no learning-path tier`).toContain(id);
      expect(withInterviewData, `${id} has no interviewData entry`).toContain(id);
    }
  });
});

describe("reference solutions", () => {
  it("each has an entry node (in-degree 0 with an outgoing edge)", () => {
    for (const { id, referenceSolution } of PROBLEMS) {
      const { nodes, edges } = referenceSolution;
      const hasEntry = nodes.some(
        (n) =>
          edges.some((e) => e.source === n.componentId && e.target !== n.componentId) &&
          !edges.some((e) => e.target === n.componentId && e.source !== n.componentId),
      );
      expect(hasEntry, `${id}: no entry node, nothing on the request path is reachable`).toBe(true);
    }
  });

  // The loader sanitizes through the schema, which drops an unknown key and
  // replaces an invalid value with the default: the sizing would be lost silently.
  it("every sized param and edge rule survives the schema as written", () => {
    const lost: string[] = [];
    for (const { id, referenceSolution } of PROBLEMS) {
      for (const n of referenceSolution.nodes) {
        const raw = n.params ?? {};
        const kept = sanitizeParams(n.componentId, { ...defaultParams(n.componentId), ...raw });
        for (const [k, v] of Object.entries(raw)) {
          if (kept[k] !== v) lost.push(`${id} · ${n.componentId}.${k}: ${v} → ${kept[k]}`);
        }
      }
      for (const e of referenceSolution.edges) {
        if (!e.rule) continue;
        const fallback = defaultEdgeRule(e.source, e.target, "http");
        const kept = sanitizeEdgeRule({ ...fallback, ...e.rule }, fallback);
        for (const [k, v] of Object.entries(e.rule)) {
          const got = kept[k as keyof typeof kept];
          if (got !== v) lost.push(`${id} · ${e.source} → ${e.target}.rule.${k}: ${v} → ${got}`);
        }
      }
    }
    expect(lost, "reference values the schema rejects").toEqual([]);
  });

  it("an SLA scope names a component of the reference solution", () => {
    for (const { id, requirements, referenceSolution } of PROBLEMS) {
      if (requirements.slaScope === undefined) continue;
      expect(
        referenceSolution.nodes.map((n) => n.componentId),
        `${id}: slaScope "${requirements.slaScope}"`,
      ).toContain(requirements.slaScope);
    }
  });
});

describe("failure drill scripts (Spec 09)", () => {
  const catalogIds = new Set(SYSTEM_COMPONENTS.map((c) => c.id));

  it("every problem has 2–3 valid faults in the catalog", () => {
    for (const d of INTERVIEW_DATA) {
      expect(d.drill.length, `${d.problemId}: drill length`).toBeGreaterThanOrEqual(2);
      expect(d.drill.length, `${d.problemId}: drill length`).toBeLessThanOrEqual(3);
      for (const step of d.drill) {
        const type = getFaultType(step.fault.type);
        expect(type, `${d.problemId}: unknown fault ${step.fault.type}`).toBeDefined();
        expect(step.window, `${d.problemId}: window`).toBeGreaterThan(0);
        if (step.fault.intensity !== undefined) {
          expect(
            type!.intensity,
            `${d.problemId}: ${step.fault.type} takes no intensity`,
          ).toBeDefined();
          expect(step.fault.intensity).toBeGreaterThanOrEqual(type!.intensity!.min);
          expect(step.fault.intensity).toBeLessThanOrEqual(type!.intensity!.max);
        }
        if (step.followUpId)
          expect(
            d.followUpQuestions.some((q) => q.id === step.followUpId),
            `${d.problemId}: follow-up ${step.followUpId}`,
          ).toBe(true);
        const t = step.fault.target;
        const ids =
          t.kind === "node" ? t.componentIds : t.kind === "edge" ? [...t.from, ...t.to] : [];
        for (const id of ids) expect(catalogIds.has(id), `${d.problemId}: ${id}`).toBe(true);
      }
    }
  });

  it("every scripted fault applies to the problem's reference solution as written", () => {
    for (const p of PROBLEMS) {
      const d = INTERVIEW_DATA.find((x) => x.problemId === p.id)!;
      const { nodes, edges } = buildReferenceGraph(p);
      const graph = compileGraph(nodes, edges);
      d.drill.forEach((step, i) => {
        const r = resolveDrillStep(step, d, graph, null);
        expect(r, `${p.id} step ${i + 1}`).not.toBeNull();
        expect(r!.note, `${p.id} step ${i + 1} fell back`).toBeUndefined();
        const compiled = compileFault(r!.spec, 0, { graph, readRatio: 0.9 });
        expect(compiled.ok, `${p.id} step ${i + 1}: ${compiled.ok ? "" : compiled.error}`).toBe(
          true,
        );
      });
    }
  });
});
