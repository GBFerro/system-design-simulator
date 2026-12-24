import { describe, expect, it } from "vitest";
import { getComponentById } from "@/data/components";
import { getLessonByProblemId, LESSON_KIND_LABELS, LESSONS } from "@/data/lessons";
import { getProblemById } from "@/data/problems";

// Criterion 25: the lesson's content rules. The numbers on screen are measured
// (lesson.test.ts), so no static string may carry a figure.

const KINDS = ["problem", "technique", "technique", "failure", "summary"] as const;

/** Every string value of a lesson (copy, ids, claims), however deep. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === "object")
    for (const v of Object.values(value)) strings(v, out);
  return out;
}

/** The digits of a text, leaving out the percentile names `p50`, `p95` and `p99`. */
const figuresIn = (text: string) => text.replace(/p(?:50|95|99)/g, "").match(/\d+/g) ?? [];

const lessons = Object.values(LESSONS);

describe("lessons data", () => {
  it("has the URL Shortener pilot and nothing else", () => {
    expect(Object.keys(LESSONS)).toEqual(["url-shortener"]);
    expect(getLessonByProblemId("url-shortener")).toBe(LESSONS["url-shortener"]);
    expect(getLessonByProblemId("twitter-feed")).toBeUndefined();
    expect(getLessonByProblemId("custom-1")).toBeUndefined();
    // an id is never a property of Object.prototype
    expect(getLessonByProblemId("constructor")).toBeUndefined();
    expect(getLessonByProblemId("toString")).toBeUndefined();
    for (const [id, lesson] of Object.entries(LESSONS)) {
      expect(lesson.problemId).toBe(id);
      expect(getProblemById(id)).toBeDefined();
    }
  });

  it("has the five step kinds in order", () => {
    for (const lesson of lessons) expect(lesson.steps.map((s) => s.kind)).toEqual(KINDS);
    expect(LESSON_KIND_LABELS).toEqual({
      problem: "Problem",
      technique: "Technique",
      failure: "Failure",
      summary: "Summary",
    });
  });

  it("only uses componentIds that exist, in graphs, focus and fault targets", () => {
    for (const lesson of lessons)
      for (const step of lesson.steps) {
        for (const n of step.graph.nodes) expect(getComponentById(n.componentId)).toBeDefined();
        for (const e of step.graph.edges) {
          expect(getComponentById(e.source)).toBeDefined();
          expect(getComponentById(e.target)).toBeDefined();
        }
        expect(getComponentById(step.focus)).toBeDefined();
        if (step.fault?.target.id) expect(getComponentById(step.fault.target.id)).toBeDefined();
        for (const claim of step.claims)
          if ("componentId" in claim) expect(getComponentById(claim.componentId)).toBeDefined();
      }
  });

  it("uses no componentId twice in a step graph and gives every graph an entry node", () => {
    for (const lesson of lessons)
      for (const step of lesson.steps) {
        const ids = step.graph.nodes.map((n) => n.componentId);
        expect(new Set(ids).size).toBe(ids.length);
        const targets = new Set(step.graph.edges.map((e) => e.target));
        const entries = step.graph.edges.filter((e) => !targets.has(e.source));
        expect(entries.length).toBeGreaterThan(0);
        // every edge joins two nodes of the graph
        for (const e of step.graph.edges) {
          expect(ids).toContain(e.source);
          expect(ids).toContain(e.target);
        }
        // the focus component is in the graph, so "Show on canvas" has a target to measure
        expect(ids).toContain(step.focus);
      }
  });

  it("the URL Shortener's steps each say three things (the card shows them all)", () => {
    expect(LESSONS["url-shortener"].steps.map((s) => s.say.length)).toEqual([3, 3, 3, 3, 3]);
  });

  it("gives each step a title, narrative, key idea and one to four say items", () => {
    for (const lesson of lessons)
      for (const step of lesson.steps) {
        expect(step.title.trim()).not.toBe("");
        expect(step.narrative.trim()).not.toBe("");
        expect(step.keyIdea.trim()).not.toBe("");
        expect(step.say.length).toBeGreaterThanOrEqual(1);
        expect(step.say.length).toBeLessThanOrEqual(4);
        for (const s of step.say) expect(s.trim()).not.toBe("");
        if (step.mistake !== undefined) expect(step.mistake.trim()).not.toBe("");
        expect(step.metrics.length).toBeGreaterThan(0);
        expect(step.claims.length).toBeGreaterThan(0);
      }
  });

  it("puts the fault on the Failure step only, on a node, ending early enough to measure", () => {
    for (const lesson of lessons)
      lesson.steps.forEach((step) => {
        if (step.kind === "failure") {
          expect(step.fault?.type).toBe("cache-flush");
          expect(step.fault?.target.kind).toBe("node");
          expect(step.fault?.durationSec).toBeGreaterThan(0);
          // the narrative reads "the first second after the flush": the fault lasts exactly that
          expect(step.narrative).toContain("the first second after the flush");
          expect(step.fault?.durationSec).toBe(1);
          // the cache must be in the graph the fault hits
          expect(step.graph.nodes.map((n) => n.componentId)).toContain(step.fault?.target.id);
        } else expect(step.fault).toBeUndefined();
      });
  });

  it("contains no digit outside p50, p95 and p99: every figure on screen is measured", () => {
    for (const lesson of lessons)
      for (const text of strings(lesson)) {
        expect(figuresIn(text), text).toEqual([]);
      }
  });

  it("keeps clear of the strings the e2e locators use", () => {
    for (const lesson of lessons)
      for (const text of strings(lesson)) {
        expect(text).not.toContain("Read-heavy: cache-aside in front of the DB");
        expect(text).not.toContain("click events");
        expect(text).not.toContain("URL Shortener (Reference)");
      }
  });

  it("writes English prose: no empty or placeholder text", () => {
    for (const lesson of lessons)
      for (const text of strings(lesson)) expect(text).not.toMatch(/TODO|lorem|TBD/i);
  });

  it("tells the pilot's arc: what each step looks at, and that the Summary prices the design", () => {
    const steps = LESSONS["url-shortener"].steps;
    expect(steps.map((s) => s.focus)).toEqual([
      "app-server",
      "nosql-db",
      "nosql-db",
      "nosql-db",
      "nosql-db",
    ]);
    // the Problem and Summary steps show the price; a step only lists a metric once
    expect(steps[0].metrics).toContain("costMonthly");
    expect(steps[4].metrics).toContain("costMonthly");
    // the cache step does not: its graph is the whole reference, and most of the bill that
    // appears there is per-request charges of components the cache did not add (the CDN)
    expect(steps[2].metrics).not.toContain("costMonthly");
    for (const s of steps) expect(new Set(s.metrics).size).toBe(s.metrics.length);
    // what each step shows: the focus load (the database's) wherever the bottleneck moves or the
    // cache takes load off it, and the price where the design grows (steps 1, 2 and 5)
    expect(steps.map((s) => s.metrics)).toEqual([
      ["p99", "errorRate", "throughput", "costMonthly"],
      ["p99", "errorRate", "throughput", "focusRps", "costMonthly"],
      ["p99", "errorRate", "throughput", "focusRps"],
      ["p99", "errorRate", "throughput", "focusRps"],
      ["p99", "errorRate", "throughput", "costMonthly"],
    ]);
    // the Failure step reads a stampede: the cache of the step-3 graph, flushed
    expect(steps[3].fault).toMatchObject({ type: "cache-flush", target: { id: "cache" } });
    // steps 4 and 5 reuse step 3's graph itself, not a copy
    expect(steps[3].graph).toBe(steps[2].graph);
    expect(steps[4].graph).toBe(steps[2].graph);
    // only the first Technique step differs from the second in what it builds
    expect(steps[0].graph).not.toBe(steps[1].graph);
  });

  it("says in step 2 that the database gets a second instance too, and that the gain needs it", () => {
    const [one, two] = LESSONS["url-shortener"].steps;
    const database = (step: typeof one) =>
      step.graph.nodes.find((n) => n.componentId === "nosql-db")!.params?.instances;
    expect(database(one)).toBeUndefined();
    expect(database(two)).toBe(2);
    expect(two.narrative).toContain("The database gets a second instance as well");
    expect(two.narrative).toContain("the gain in throughput needs both changes");
  });

  it("gives the Problem and Technique steps a mistake box, the Summary none", () => {
    const steps = LESSONS["url-shortener"].steps;
    expect(steps.map((s) => s.mistake !== undefined)).toEqual([true, true, true, true, false]);
  });
});

describe("the digit check", () => {
  // The rule would pass everything if `figuresIn` never matched: pin it on text that must trip it.
  it("finds a figure and ignores the percentile names", () => {
    expect(figuresIn("p99 and p95 and p50")).toEqual([]);
    expect(figuresIn("a 10% share")).toEqual(["10"]);
    expect(figuresIn("p990")).toEqual(["0"]);
    expect(figuresIn("tier 2, then 3")).toEqual(["2", "3"]);
    expect(figuresIn("no figure here")).toEqual([]);
  });
});
