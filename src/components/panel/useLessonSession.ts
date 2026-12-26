"use client";

import { useCallback, useState } from "react";

/**
 * Where the learner is in the open problem's lesson (redesign phase 2, slice 3): the step and the
 * "In the interview, say" ticks. Component state, never persisted and never in a store: it lives in
 * the right panel's tabs (so a tab switch inside the panel keeps it) and starts over when the problem
 * changes, when the panel goes away (the Problem step, an interview) and on a reload.
 */
export interface LessonSession {
  problemId: string;
  /** 0-based index of the step on show. */
  step: number;
  /** The ticked items, as `${step}:${item}`. */
  ticks: ReadonlySet<string>;
  setStep: (step: number) => void;
  toggleTick: (step: number, item: number) => void;
}

interface SessionState {
  problemId: string;
  step: number;
  ticks: ReadonlySet<string>;
}

const fresh = (problemId: string): SessionState => ({ problemId, step: 0, ticks: new Set() });

export function useLessonSession(problemId: string): LessonSession {
  const [state, setState] = useState<SessionState>(() => fresh(problemId));
  // Another problem starts over at step 1 with nothing ticked (state derived while rendering).
  let current = state;
  if (state.problemId !== problemId) {
    current = fresh(problemId);
    setState(current);
  }
  const setStep = useCallback((step: number) => setState((s) => ({ ...s, step })), []);
  const toggleTick = useCallback(
    (step: number, item: number) =>
      setState((s) => {
        const key = `${step}:${item}`;
        const ticks = new Set(s.ticks);
        if (!ticks.delete(key)) ticks.add(key);
        return { ...s, ticks };
      }),
    [],
  );
  return {
    problemId: current.problemId,
    step: current.step,
    ticks: current.ticks,
    setStep,
    toggleTick,
  };
}
