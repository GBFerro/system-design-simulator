import type { FaultSpec } from "@/engine/faults/types";
import type { Params } from "@/domain/components/types";
import type { ReferenceEdgeRule } from "@/types/problem";

/**
 * Guided lessons (redesign phase 2, slice 3). One lesson per problem; only the
 * URL Shortener has one. A lesson teaches by measurement: each step carries its
 * own graph, `lib/lesson.ts` measures it off the canvas, and the card shows the
 * measured difference. The copy therefore holds no figure (`lessons.test.ts`
 * fails on a digit outside p50/p95/p99); every claim a step's prose makes about
 * a direction or a bottleneck is listed in `claims`, and `lesson.test.ts` checks
 * each one against the real engine. A claim a measurement refutes is fixed in
 * the copy, never in the engine or the reference.
 */

export type LessonStepKind = "problem" | "technique" | "failure" | "summary";

export const LESSON_KIND_LABELS: Record<LessonStepKind, string> = {
  problem: "Problem",
  technique: "Technique",
  failure: "Failure",
  summary: "Summary",
};

/** A metric line of "What changed" (the card formats each with the app's formatters). */
export type LessonMetric = "p99" | "errorRate" | "throughput" | "focusRps" | "costMonthly";

/**
 * A step's design, in the reference-solution shape without positions (the lesson
 * measures it, it never draws it). A componentId is used once per graph; `async`
 * and `rule` mean what they mean in a problem's reference (`missOf` is a componentId).
 */
export interface LessonGraph {
  nodes: Array<{ componentId: string; params?: Params }>;
  edges: Array<{
    source: string;
    target: string;
    async?: boolean;
    rule?: ReferenceEdgeRule;
  }>;
}

/**
 * Something a step's prose says that a measurement can contradict. Steps are
 * 0-based indexes into the lesson. "Bottleneck" is the engine's own flag
 * (`NodeSteadyState.isBottleneck`); "above"/"below" compare this step's metric
 * with step `stepIndex`'s, strictly (`focusRps` compares each step's own focus load).
 */
export type LessonClaim =
  | { kind: "bottleneck"; componentId: string }
  | { kind: "not-bottleneck"; componentId: string }
  | { kind: "p99-within-slo" }
  | { kind: "above" | "below"; metric: LessonMetric; stepIndex: number }
  | { kind: "load-up"; componentId: string; stepIndex: number };

export interface LessonStep {
  kind: LessonStepKind;
  title: string;
  narrative: string;
  keyIdea: string;
  /** "In the interview, say" items (1 to 4). */
  say: string[];
  /** The "Common mistake" box, on the steps that have one. */
  mistake?: string;
  /** The component the step is about: "Show on canvas" frames it and `focusRps` measures it. */
  focus: string;
  graph: LessonGraph;
  /** The Failure step's fault: `target.id` is a componentId, resolved to the graph's node. */
  fault?: FaultSpec;
  metrics: LessonMetric[];
  claims: LessonClaim[];
}

export interface Lesson {
  problemId: string;
  steps: LessonStep[];
}

/** Step 1: one app server in front of the database. */
const SINGLE_SERVER: LessonGraph = {
  nodes: [{ componentId: "dns" }, { componentId: "app-server" }, { componentId: "nosql-db" }],
  edges: [
    { source: "dns", target: "app-server" },
    { source: "app-server", target: "nosql-db" },
  ],
};

/** Step 2: a load balancer and a fleet of app servers, still no cache. */
const SCALED_OUT: LessonGraph = {
  nodes: [
    { componentId: "dns" },
    { componentId: "load-balancer", params: { instances: 2 } },
    { componentId: "app-server", params: { instances: 45, serviceTimeMs: 10 } },
    { componentId: "nosql-db", params: { instances: 2 } },
  ],
  edges: [
    { source: "dns", target: "load-balancer" },
    { source: "load-balancer", target: "app-server" },
    { source: "app-server", target: "nosql-db" },
  ],
};

/** Step 3 (and 4 and 5): the URL Shortener's reference solution (`problems.ts`), cache in front. */
const WITH_CACHE: LessonGraph = {
  nodes: [
    { componentId: "dns" },
    { componentId: "cdn" },
    { componentId: "load-balancer", params: { instances: 2 } },
    { componentId: "rate-limiter", params: { instances: 3, limitRps: 253000 } },
    { componentId: "app-server", params: { instances: 45, serviceTimeMs: 10 } },
    { componentId: "cache", params: { instances: 3 } },
    { componentId: "id-generator" },
    { componentId: "nosql-db", params: { instances: 2 } },
    { componentId: "monitoring" },
  ],
  edges: [
    { source: "dns", target: "load-balancer" },
    { source: "dns", target: "cdn", async: true },
    { source: "load-balancer", target: "rate-limiter" },
    { source: "rate-limiter", target: "app-server" },
    { source: "app-server", target: "cache", rule: { kind: "reads" } },
    {
      source: "app-server",
      target: "nosql-db",
      rule: {
        calls: [{ kind: "writes" }, { kind: "after_miss", missOf: "cache" }],
      },
    },
    { source: "app-server", target: "id-generator", rule: { kind: "writes" } },
    { source: "app-server", target: "monitoring", async: true },
  ],
};

export const LESSONS: Record<string, Lesson> = {
  "url-shortener": {
    problemId: "url-shortener",
    steps: [
      {
        kind: "problem",
        title: "One server, a lot of redirects",
        narrative:
          "Start with the simplest design: DNS resolves the short domain, a single app server looks the short code up in a NoSQL database and answers with the redirect. Almost every request is a read, because far more people follow a link than create one. Measure it at the problem's peak and ask one question: which resource runs out first?",
        keyIdea:
          "The bottleneck is the first resource to run out of capacity at the peak. It sets how much traffic the whole system can serve, and requests beyond it fail or wait.",
        say: [
          "State the peak first: reads per second, writes per second and the read to write ratio.",
          "Size the simplest design against that peak and name its bottleneck before adding anything.",
          "A short code is looked up by its key, so a key-value or NoSQL store fits the read path.",
        ],
        mistake:
          "Reaching for a cache, a queue or sharding by habit, before checking which resource actually runs out first.",
        focus: "app-server",
        graph: SINGLE_SERVER,
        metrics: ["p99", "errorRate", "throughput", "costMonthly"],
        claims: [
          { kind: "bottleneck", componentId: "app-server" },
          { kind: "above", metric: "errorRate", stepIndex: 1 },
        ],
      },
      {
        kind: "technique",
        title: "Scale the app tier out",
        narrative:
          "The app server holds no state, so you can run many identical copies behind a load balancer and add more as traffic grows. The load balancer is itself run as more than one instance so it is not a single point of failure. The app tier stops being the limit, and the bottleneck moves to the next tier: the database now receives every single request. The database gets a second instance as well, and the gain in throughput needs both changes.",
        keyIdea:
          "Scaling a stateless tier out adds capacity almost linearly, but it only moves the bottleneck to the next tier. The stateful tier, the database, is the hard one to scale.",
        say: [
          "Keep app servers stateless, with session data outside them, so any copy can serve any request.",
          "Put a load balancer in front and run more than one, so the balancer is not a single point of failure.",
          "After each change, say what the new bottleneck is.",
        ],
        mistake:
          "Scaling the stateless tier and forgetting that every request still lands on the database.",
        focus: "nosql-db",
        graph: SCALED_OUT,
        metrics: ["p99", "errorRate", "throughput", "focusRps", "costMonthly"],
        claims: [
          { kind: "not-bottleneck", componentId: "app-server" },
          { kind: "bottleneck", componentId: "nosql-db" },
          { kind: "above", metric: "throughput", stepIndex: 0 },
          { kind: "below", metric: "errorRate", stepIndex: 0 },
          { kind: "load-up", componentId: "nosql-db", stepIndex: 0 },
        ],
      },
      {
        kind: "technique",
        title: "Put a cache in front of the database",
        narrative:
          "Reads dominate and a short code almost never changes, so they are ideal to cache. This design is the reference solution of the problem. The app server asks the cache first and only on a miss reads the database, which is a look-aside cache. Writes still go to the database. Most reads now stop at the cache, so the database serves the writes plus the misses. The reference also adds supporting components: a rate limiter against abuse, an ID generator for unique codes, a CDN at the edge and monitoring off the request path.",
        keyIdea:
          "A cache pays off when reads dominate and the data changes rarely. A good hit rate takes most reads off the database, so it serves the writes plus the misses.",
        say: [
          "Say why a cache fits: reads dominate, a mapping rarely changes, and the same hot links are read again and again.",
          "Describe look-aside: check the cache, on a miss read the database and fill the cache.",
          "Name the price: stale data after an update, and what happens when the cache is cold.",
        ],
        mistake:
          "Treating the cache as a fix for write load. It takes reads off the database, and every write still reaches it.",
        focus: "nosql-db",
        graph: WITH_CACHE,
        metrics: ["p99", "errorRate", "throughput", "focusRps"],
        claims: [
          { kind: "p99-within-slo" },
          { kind: "not-bottleneck", componentId: "nosql-db" },
          { kind: "below", metric: "focusRps", stepIndex: 1 },
          { kind: "below", metric: "p99", stepIndex: 1 },
          { kind: "below", metric: "errorRate", stepIndex: 1 },
        ],
      },
      {
        kind: "failure",
        title: "The cache goes cold",
        narrative:
          "A cache protects the database only while it is warm. Flush it, by a restart or a mass expiry, and for a moment almost every read misses and goes to the database: a cache stampede. This step reads the design in the first second after the flush, with the hit rate near zero, before the cache refills. The same design now sends nearly all reads to the database, which becomes the bottleneck, and p99 rises. The fix is to protect the database from the stampede: coalesce concurrent misses for the same key so only one request refills the cache, add jitter to expiry times so hot keys do not expire together, and keep headroom for the cold case.",
        keyIdea:
          "Size and protect the database for a cold cache, not only a warm one. Request coalescing keeps concurrent misses from all reaching the database, and TTL jitter keeps hot keys from expiring together.",
        say: [
          "Name the failure: a cold cache sends every read to the database at once, a cache stampede.",
          "Mitigate it: coalesce concurrent misses for a key, add jitter to expiry times and warm the cache before it takes traffic.",
          "Say what the design does when the database is saturated: limit the misses that reach it and fail fast on the rest, rather than fall over.",
        ],
        mistake:
          "Sizing the database only for the warm-cache load, as if the hit rate were a constant.",
        focus: "nosql-db",
        graph: WITH_CACHE,
        fault: {
          type: "cache-flush",
          target: { kind: "node", id: "cache" },
          durationSec: 1,
        },
        metrics: ["p99", "errorRate", "throughput", "focusRps"],
        claims: [
          { kind: "bottleneck", componentId: "nosql-db" },
          { kind: "above", metric: "p99", stepIndex: 2 },
          { kind: "load-up", componentId: "nosql-db", stepIndex: 2 },
        ],
      },
      {
        kind: "summary",
        title: "From one server to a cache-backed design",
        narrative:
          "Each step answered the same question: where is the bottleneck now? One app server could not serve the peak. A load balancer and many app servers moved the bottleneck to the database, and a cache took most reads off it. Compare the first design with the last: latency falls and fewer requests fail, and the design now meets the latency target. The cost line is the other side of the trade: the full design costs more than a single server, so it is the price of the whole reference design, not of the cache alone.",
        keyIdea:
          "A design is a chain of bottlenecks: find the first, remove it, then find the next. Each fix has a price, in money and in a new way to fail.",
        say: [
          "Walk the request path and name the bottleneck at each step, then the change that removes it.",
          "Tie every component to a measured need: capacity, latency or availability.",
          "Close with the failure you worried about, the cold cache, and how the design survives it.",
        ],
        focus: "nosql-db",
        graph: WITH_CACHE,
        metrics: ["p99", "errorRate", "throughput", "costMonthly"],
        claims: [
          { kind: "p99-within-slo" },
          { kind: "below", metric: "p99", stepIndex: 0 },
          { kind: "below", metric: "errorRate", stepIndex: 0 },
          { kind: "above", metric: "throughput", stepIndex: 0 },
          { kind: "above", metric: "costMonthly", stepIndex: 0 },
        ],
      },
    ],
  },
};

export function getLessonByProblemId(problemId: string): Lesson | undefined {
  return Object.hasOwn(LESSONS, problemId) ? LESSONS[problemId] : undefined;
}
