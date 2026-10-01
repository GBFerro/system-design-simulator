import { create } from "zustand";
import type {
  DrillSlo,
  DrillStepPhase,
  DrillStepResult,
  ResolvedDrillStep,
} from "@/interview/drill";
import type { FaultId } from "@/engine/faults/types";

/**
 * Failure drill of the interview's phase 6 (Spec 09). NOT persisted: a drill
 * lives inside one simulation run, which a refresh loses anyway. Driven by
 * `components/interview/drillDriver.ts` from the simulated clock.
 */
export type DrillStatus = "idle" | "running" | "done" | "aborted";

export type { DrillStepPhase };

export interface IncidentPoint {
  t: number;
  p99: number;
  errorRate: number;
}

export interface DrillStepState {
  phase: DrillStepPhase;
  /** Simulated time to inject at (Infinity until the previous step ends). */
  at: number;
  resolved?: ResolvedDrillStep;
  faultId?: FaultId;
  label?: string;
  startT?: number;
  /** Planned end while active; actual end once healed. */
  endT?: number;
  firstActionT?: number;
  result?: DrillStepResult;
  /** The step's p99/error series, kept for the incident chart. */
  incident?: IncidentPoint[];
  /** The candidate's written answer. */
  answerText: string;
}

interface DrillState {
  status: DrillStatus;
  problemId: string | null;
  slo: DrillSlo | null;
  loadRps: number;
  steps: DrillStepState[];
  current: number;
  /** Why the drill stopped early. */
  abortReason?: string;

  begin: (init: {
    problemId: string;
    slo: DrillSlo;
    loadRps: number;
    steps: number;
    firstAt: number;
  }) => void;
  updateStep: (index: number, patch: Partial<DrillStepState>) => void;
  /** Move to the next step (or finish) at simulated time `t`. */
  advance: (t: number) => void;
  setAnswer: (index: number, text: string) => void;
  abort: (reason: string) => void;
  reset: () => void;
}

const initial = {
  status: "idle" as DrillStatus,
  problemId: null,
  slo: null,
  loadRps: 0,
  steps: [] as DrillStepState[],
  current: 0,
  abortReason: undefined,
};

/**
 * The scored steps of a finished drill of this problem, else undefined. The
 * one rule for both readers: the Score (they replace the steady-state fault
 * check) and the interview report — so they never disagree about a run.
 */
export function finishedDrillSteps(
  s: Pick<DrillState, "status" | "problemId" | "steps">,
  problemId: string,
): DrillStepState[] | undefined {
  if (s.status !== "done" || s.problemId !== problemId) return undefined;
  const scored = s.steps.filter((x) => x.result);
  return scored.length > 0 ? scored : undefined;
}

export const useDrillStore = create<DrillState>((set, get) => ({
  ...initial,

  begin: ({ problemId, slo, loadRps, steps, firstAt }) =>
    set({
      ...initial,
      status: "running",
      problemId,
      slo,
      loadRps,
      steps: Array.from({ length: steps }, (_, i) => ({
        phase: "pending",
        at: i === 0 ? firstAt : Infinity,
        answerText: "",
      })),
    }),

  updateStep: (index, patch) =>
    set((s) => ({ steps: s.steps.map((x, i) => (i === index ? { ...x, ...patch } : x)) })),

  advance: (t) => {
    const { current, steps } = get();
    const next = current + 1;
    if (next >= steps.length) {
      set({ status: "done" });
      return;
    }
    set({
      current: next,
      steps: steps.map((x, i) => (i === next ? { ...x, at: t } : x)),
    });
  },

  setAnswer: (index, text) =>
    set((s) => ({ steps: s.steps.map((x, i) => (i === index ? { ...x, answerText: text } : x)) })),

  abort: (reason) => set({ status: "aborted", abortReason: reason }),
  reset: () => set({ ...initial }),
}));
