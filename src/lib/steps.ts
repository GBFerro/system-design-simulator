/**
 * The steps of the guided layout (guided-ui, WIZ-*), pure: which tools a step
 * shows. Free mode walks Problem → Design → Simulate → Failures → Evaluate;
 * an interview walks its six phases (phases 1–4 fill the screen, 5–6 show the
 * canvas). Changing step only changes what is visible: it never edits the
 * graph or touches a live run (AD-004).
 */

/** The tabs of the right panel. */
export type RightTab =
  | "lesson"
  | "properties"
  | "simulation"
  | "flow"
  | "chaos"
  | "slo"
  | "score"
  | "advisor"
  | "cost"
  | "capacity"
  | "tradeoffs";

export const STEPS = ["problem", "design", "simulate", "failures", "evaluate"] as const;
export type Step = (typeof STEPS)[number];

export const STEP_LABELS: Record<Step, string> = {
  problem: "Problem",
  design: "Design",
  simulate: "Simulate",
  failures: "Failures",
  evaluate: "Evaluate",
};

/**
 * The right panel's tabs per step, first = the one that opens. Props is in every
 * step with a canvas because adjusting a node happens at any step. Problem has no
 * canvas: its tools (problem, requirements, Capacity, Learning Path) fill the screen.
 */
export const TOOLS_BY_STEP: Record<Step, readonly RightTab[]> = {
  problem: [],
  design: ["lesson", "properties", "flow"],
  simulate: ["lesson", "simulation", "flow", "properties"],
  failures: ["lesson", "chaos", "slo", "properties"],
  evaluate: ["score", "advisor", "cost", "tradeoffs", "properties"],
};

/** What the Problem screen holds instead of the right panel. */
export const PROBLEM_SCREEN_TOOLS: readonly RightTab[] = ["capacity"];

export const canvasVisible = (step: Step): boolean => step !== "problem";
/** The palette is the Design step's tool; elsewhere the canvas stays editable by other means. */
export const paletteVisible = (step: Step): boolean => step === "design";

export function sanitizeStep(value: unknown): Step {
  return (STEPS as readonly unknown[]).includes(value) ? (value as Step) : "problem";
}

/**
 * The step to show when a tool is asked for (the cost chip opens Cost, Score
 * opens the report): the current step if it has the tool, else the first that does.
 */
export function stepForTab(tab: RightTab, current: Step): Step {
  if (
    TOOLS_BY_STEP[current].includes(tab) ||
    (current === "problem" && PROBLEM_SCREEN_TOOLS.includes(tab))
  )
    return current;
  if (PROBLEM_SCREEN_TOOLS.includes(tab)) return "problem";
  return STEPS.find((s) => TOOLS_BY_STEP[s].includes(tab)) ?? current;
}

export const stepIndex = (step: Step): number => STEPS.indexOf(step);

/** Interview phases (0-based): 1–4 are full-screen forms, 5 is High-Level Design, 6 the Deep Dive. */
export const INTERVIEW_FORM_PHASES = 4;
export const INTERVIEW_DESIGN_PHASE = 4;
export const INTERVIEW_DEEP_DIVE_PHASE = 5;

export const interviewCanvasVisible = (phase: number): boolean => phase >= INTERVIEW_DESIGN_PHASE;
export const interviewPaletteVisible = (phase: number): boolean => phase === INTERVIEW_DESIGN_PHASE;

/**
 * The tools of the interview's canvas phases: High-Level Design shows Design + Simulate's, the Deep Dive the drill panel (no tabs).
 * The Lesson tab is left out: it would hand the candidate the answer.
 */
export function interviewTools(phase: number): readonly RightTab[] {
  if (phase !== INTERVIEW_DESIGN_PHASE) return [];
  return [...new Set([...TOOLS_BY_STEP.design, ...TOOLS_BY_STEP.simulate])].filter(
    (tab) => tab !== "lesson",
  );
}
