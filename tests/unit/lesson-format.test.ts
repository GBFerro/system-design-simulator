import { describe, expect, it } from "vitest";
import { formatMoney } from "@/cost/currency";
import {
  formatLessonMetric,
  formatSloTarget,
  lessonMetricLabel,
  lessonStructureText,
} from "@/lib/lessonFormat";
import { abbrev, fmtMs, fmtPct } from "@/lib/runtimeMetrics";
import type { LessonMetric } from "@/data/lessons";

// The "What changed" lines of the lesson card (redesign phase 2, criterion 23): the values read
// through the app's own formatters (ms, %, req/s, the display currency), never a format of their own.

describe("formatLessonMetric", () => {
  it("shows latency in ms, the error rate as a percentage and loads as req/s", () => {
    expect(formatLessonMetric("p99", 187.4, "USD")).toBe(fmtMs(187.4));
    expect(formatLessonMetric("p99", 187.4, "USD")).toBe("187 ms");
    expect(formatLessonMetric("errorRate", 0.0123, "USD")).toBe(fmtPct(0.0123));
    expect(formatLessonMetric("errorRate", 0.0123, "USD")).toBe("1.2%");
    expect(formatLessonMetric("throughput", 101000, "USD")).toBe(`${abbrev(101000)} req/s`);
    expect(formatLessonMetric("throughput", 101000, "USD")).toBe("101K req/s");
    expect(formatLessonMetric("focusRps", 11000, "USD")).toBe("11K req/s");
  });

  it("shows the cost per month in the display currency", () => {
    expect(formatLessonMetric("costMonthly", 1234.5, "USD")).toBe(
      `${formatMoney(1234.5, "USD")}/mo`,
    );
    expect(formatLessonMetric("costMonthly", 1234.5, "USD")).toBe("$1,235/mo");
    expect(formatLessonMetric("costMonthly", 1234.5, "BRL")).toMatch(/^R\$6,666\/mo$/);
    expect(formatLessonMetric("costMonthly", 1234.5, "EUR")).toMatch(/^€1,062\/mo$/);
  });

  it("formats each metric differently, so a swapped branch shows", () => {
    const metrics: LessonMetric[] = ["p99", "errorRate", "throughput", "costMonthly"];
    const out = metrics.map((m) => formatLessonMetric(m, 0.5, "USD"));
    expect(new Set(out).size).toBe(metrics.length);
  });
});

describe("formatSloTarget", () => {
  it("reads the target in ms", () => {
    expect(formatSloTarget(100)).toBe("SLO target 100 ms");
    expect(formatSloTarget(2.5)).toBe("SLO target 2.5 ms");
  });
});

describe("lessonMetricLabel", () => {
  it("names each metric, and the focus load after its component", () => {
    expect(lessonMetricLabel("p99", "NoSQL Database")).toBe("p99 latency");
    expect(lessonMetricLabel("errorRate", "NoSQL Database")).toBe("Error rate");
    expect(lessonMetricLabel("throughput", "NoSQL Database")).toBe("Throughput");
    expect(lessonMetricLabel("focusRps", "NoSQL Database")).toBe("NoSQL Database load");
    expect(lessonMetricLabel("costMonthly", "NoSQL Database")).toBe("Cost per month");
  });
});

describe("lessonStructureText", () => {
  it("names what a step adds, removes and resizes, with the instance counts", () => {
    expect(
      lessonStructureText({ kind: "added", componentId: "cache", instances: 3 }, "Cache"),
    ).toBe("Added Cache, 3 instances");
    expect(lessonStructureText({ kind: "added", componentId: "dns", instances: 1 }, "DNS")).toBe(
      "Added DNS, 1 instance",
    );
    expect(
      lessonStructureText({ kind: "removed", componentId: "cache", instances: 3 }, "Cache"),
    ).toBe("Removed Cache, 3 instances");
    expect(
      lessonStructureText(
        { kind: "instances", componentId: "app-server", before: 1, after: 45 },
        "App Server",
      ),
    ).toBe("App Server: 1 → 45 instances");
  });
});
