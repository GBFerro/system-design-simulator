/**
 * How the lesson card words its "What changed" lines (redesign phase 2, slice 3), pure: every value
 * goes through the app's own formatters (ms, %, req/s, the display currency), so the card never
 * shows a figure the Sim and Cost tabs would write differently.
 */
import type { LessonMetric } from "@/data/lessons";
import { formatMoney, type Currency } from "@/cost/currency";
import type { LessonStructureLine } from "@/lib/lesson";
import { abbrev, fmtMs, fmtPct } from "@/lib/runtimeMetrics";

/** A metric value as the card shows it. */
export function formatLessonMetric(
  metric: LessonMetric,
  value: number,
  currency: Currency,
): string {
  switch (metric) {
    case "p99":
      return fmtMs(value);
    case "errorRate":
      return fmtPct(value);
    case "throughput":
    case "focusRps":
      return `${abbrev(value)} req/s`;
    case "costMonthly":
      return `${formatMoney(value, currency)}/mo`;
  }
}

/** The p99 line's second figure: what the problem asks for. */
export function formatSloTarget(thresholdMs: number): string {
  return `SLO target ${fmtMs(thresholdMs)}`;
}

/** A metric line's name; the focus load is named after the component it measures. */
export function lessonMetricLabel(metric: LessonMetric, focusLabel: string): string {
  switch (metric) {
    case "p99":
      return "p99 latency";
    case "errorRate":
      return "Error rate";
    case "throughput":
      return "Throughput";
    case "focusRps":
      return `${focusLabel} load`;
    case "costMonthly":
      return "Cost per month";
  }
}

const instancesOf = (n: number) => `${n} ${n === 1 ? "instance" : "instances"}`;

/** A structural line: what the step's graph adds, removes or resizes against the one it is read against. */
export function lessonStructureText(line: LessonStructureLine, label: string): string {
  switch (line.kind) {
    case "added":
      return `Added ${label}, ${instancesOf(line.instances)}`;
    case "removed":
      return `Removed ${label}, ${instancesOf(line.instances)}`;
    case "instances":
      return `${label}: ${line.before} → ${line.after} instances`;
  }
}
