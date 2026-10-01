/**
 * Sizing report of the reference solutions (Spec 09): `npm run refs:report`
 * (optionally `-- -t <problem-id>`). For each reference, measured like the
 * Score button does (`measureDesign`): the hottest tier at the peak and at
 * 2×, the p99 against the SLA (or its scoped component), and for every tier
 * the scalability rule would flag (≥ PEAK_UTILIZATION at the peak, saturated
 * at 2×) the instances that would bring it back under. Use it when an engine,
 * data or catalog change makes a reference fail `scoring.test.ts` ("at least
 * 16/20 …"), instead of resizing by hand.
 *
 * A report, not a test: it never fails. Runs through vitest only for the
 * `@/` aliases (see scripts/vitest.refs.config.ts).
 */
import { it } from "vitest";
import { PROBLEMS } from "@/data/problems";
import { MAX_INSTANCES } from "@/domain/components/registry";
import { analyze } from "@/engine/analyze";
import { analyzeUnderFault } from "@/engine/faults/steady";
import type { SteadyState } from "@/engine/types";
import { buildReferenceGraph } from "@/lib/loadReference";
import { PEAK_UTILIZATION } from "@/scoring/budget";
import { measureDesign } from "@/scoring/measure";
import { ms, pct, rps } from "@/scoring/steady";

const label = new Map<string, string>();

function hottest(s: SteadyState) {
  const n = [...s.nodes].sort((a, b) => b.utilization - a.utilization)[0];
  return n ? `${label.get(n.nodeId) ?? n.nodeId} ${pct(n.utilization)}` : "—";
}

function p99Of(s: SteadyState, scope: string | undefined) {
  const scoped = scope ? s.nodes.filter((n) => n.componentId === scope) : [];
  return scoped.length > 0 ? Math.max(...scoped.map((n) => n.p99Ms)) : s.latency.p99Ms;
}

it.each(PROBLEMS.map((p) => [p.id, p] as const))("%s", async (_id, p) => {
  const { nodes, edges } = buildReferenceGraph(p);
  for (const n of nodes) label.set(n.id, String(n.data.label));
  const m = await measureDesign(nodes, edges, p.id, { analyze, analyzeUnderFault });
  if (!m) return;
  const sla = m.sla.p99Ms;
  const at1 = p99Of(m.atPeak, m.sla.scope);
  const at2 = p99Of(m.atDoublePeak, m.sla.scope);
  const lines = [
    `${p.id} · peak ${rps(m.peakRps)} rps · SLA p99 ${ms(sla)}${m.sla.scope ? ` (${m.sla.scope})` : ""}`,
    `  peak: hottest ${hottest(m.atPeak)} · p99 ${ms(at1)} (${pct(1 - at1 / sla)} headroom)`,
    `  2×:   hottest ${hottest(m.atDoublePeak)} · p99 ${ms(at2)} (${pct(1 - at2 / sla)} headroom)`,
  ];
  const instancesOf = new Map(nodes.map((n) => [n.id, Number(n.data.params?.instances ?? 1)]));
  // 2× must stay unsaturated; keep 5% under 1 so Erlang C tails don't blow the SLA.
  const surgeUtilization = 0.95;
  for (const n of m.atPeak.nodes) {
    const u2 = m.atDoublePeak.nodes.find((x) => x.nodeId === n.nodeId)?.utilization ?? 0;
    const now = instancesOf.get(n.nodeId) ?? 1;
    const need = Math.ceil(
      now * Math.max(n.utilization / PEAK_UTILIZATION, u2 / surgeUtilization) - 1e-9,
    );
    if (need <= now) continue;
    lines.push(
      `  resize ${label.get(n.nodeId)}: ${now} → ${need} instances${need > MAX_INSTANCES ? ` (over MAX_INSTANCES ${MAX_INSTANCES}: raise capacityPerInstance instead)` : ""}`,
    );
  }
  for (const f of m.underFaults) lines.push(`  fault ${f.label}: ${pct(f.errorRate)} errors`);
  process.stdout.write(`${lines.join("\n")}\n`);
});
