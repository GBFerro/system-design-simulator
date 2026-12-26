"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { useReactFlow } from "@xyflow/react";
import { ChevronLeft, ChevronRight, Crosshair } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getComponentById } from "@/data/components";
import { getConceptByComponentId } from "@/data/conceptLibrary";
import { getLessonByProblemId, LESSON_KIND_LABELS, type Lesson } from "@/data/lessons";
import { getProblemById } from "@/data/problems";
import { framedViewportFrom } from "@/lib/framing";
import { lessonChange, measureLesson, type LessonMeasurement } from "@/lib/lesson";
import {
  formatLessonMetric,
  formatSloTarget,
  lessonMetricLabel,
  lessonStructureText,
} from "@/lib/lessonFormat";
import { useAppStore } from "@/store/appStore";
import { prefersReducedMotion } from "@/store/motionStore";
import { useCanvasStore, type ComponentNodeData } from "@/store/canvasStore";
import type { LessonSession } from "./useLessonSession";
import { SECTION_TITLE } from "./styles";

/**
 * The Lesson tab (redesign phase 2, slice 3): the open problem's guided lesson, or, for any other
 * problem, a fallback built from what the app already teaches (the selected component's concept and
 * the problem's hints). The lesson measures its own step graphs off the canvas (`lib/lesson.ts`, in
 * the engine worker): it never reads or writes the user's graph, an undo entry or a live run.
 */
export function LessonPanel({ session }: { session: LessonSession }) {
  const lesson = getLessonByProblemId(session.problemId);
  return lesson ? (
    <LessonCard lesson={lesson} session={session} />
  ) : (
    <LessonFallback problemId={session.problemId} />
  );
}

/* ---------- measuring ---------- */

/** The measurements of the open problem's lesson: one problem at a time, kept while it stays open. */
let measured: {
  problemId: string;
  promise: Promise<LessonMeasurement[]>;
  done?: LessonMeasurement[];
} | null = null;

function measureOnce(lesson: Lesson): NonNullable<typeof measured> {
  if (measured?.problemId === lesson.problemId) return measured;
  const entry: NonNullable<typeof measured> = {
    problemId: lesson.problemId,
    promise: Promise.resolve([]),
  };
  entry.promise = (async () => {
    // (the engine client and its worker load on demand, never with the first screen)
    const client = await import("@/engine/client");
    return measureLesson(lesson, {
      analyze: client.analyzeGraph,
      analyzeUnderFault: client.analyzeGraphUnderFault,
    });
  })().then(
    (all) => {
      entry.done = all;
      return all;
    },
    (error) => {
      // a failed measurement is tried again the next time the lesson opens
      if (measured === entry) measured = null;
      throw error;
    },
  );
  measured = entry;
  return entry;
}

type Measuring =
  | { status: "measuring" }
  | { status: "error" }
  | { status: "ready"; all: LessonMeasurement[] };

function useLessonMeasurements(lesson: Lesson): Measuring {
  const [result, setResult] = useState<{
    problemId: string;
    all: LessonMeasurement[] | "error";
  } | null>(null);
  useEffect(() => {
    let alive = true;
    const { problemId, promise } = measureOnce(lesson);
    promise.then(
      (all) => alive && setResult({ problemId, all }),
      () => alive && setResult({ problemId, all: "error" }),
    );
    return () => {
      alive = false;
    };
  }, [lesson]);
  const done = measured?.problemId === lesson.problemId ? measured.done : undefined;
  if (done) return { status: "ready", all: done };
  if (result?.problemId !== lesson.problemId) return { status: "measuring" };
  return result.all === "error" ? { status: "error" } : { status: "ready", all: result.all };
}

/* ---------- the lesson card ---------- */

const CHANGE_LINE = "flex flex-wrap items-baseline gap-x-1.5 text-xs text-zinc-300";

function LessonCard({ lesson, session }: { lesson: Lesson; session: LessonSession }) {
  const last = lesson.steps.length - 1;
  const index = Math.min(Math.max(session.step, 0), last);
  const step = lesson.steps[index];
  const currency = useAppStore((s) => s.currency);
  const measurements = useLessonMeasurements(lesson);
  const all = measurements.status === "ready" ? measurements.all : undefined;
  const change = useMemo(
    () => (all ? lessonChange(lesson, index, all) : null),
    [lesson, index, all],
  );
  const target = all?.[index];
  const focusLabel = getComponentById(step.focus)?.label ?? step.focus;
  const nextStep = index < last ? lesson.steps[index + 1] : undefined;

  return (
    <div data-testid="lesson-card" data-lesson-card className="space-y-3">
      <div className="space-y-2">
        <p data-lesson-progress className="text-xs font-semibold text-zinc-200">
          Step {index + 1} of {lesson.steps.length}
        </p>
        <ol aria-label="Lesson steps" className="grid grid-cols-5 gap-1">
          {lesson.steps.map((s, i) => (
            <li
              key={i}
              aria-current={i === index ? "step" : undefined}
              className={`space-y-1 text-[10px] ${i === index ? "font-semibold text-zinc-100" : "text-zinc-400"}`}
            >
              <span
                aria-hidden="true"
                data-reached={i <= index}
                className={`block h-1 rounded-full ${i <= index ? "bg-orange-500" : "bg-zinc-700"}`}
              />
              {LESSON_KIND_LABELS[s.kind]}
            </li>
          ))}
        </ol>
      </div>

      {/* keyed by the step, so a step change replays the body's fade-in (and reduced motion shows none) */}
      <div key={index} data-lesson-body className="space-y-3">
        <div className="space-y-1.5">
          <h3 data-lesson-title className="text-sm font-semibold text-zinc-100">
            {step.title}
          </h3>
          <p data-lesson-narrative className="text-xs leading-relaxed text-zinc-300">
            {step.narrative}
          </p>
        </div>

        <div
          data-lesson-key-idea
          className="rounded-md border border-zinc-700 border-l-2 border-l-orange-500 bg-zinc-800 p-2.5"
        >
          <p className={SECTION_TITLE}>Key idea</p>
          <p className="mt-1 text-xs leading-relaxed text-zinc-200">{step.keyIdea}</p>
        </div>

        <section className="space-y-1.5">
          <h4 className={SECTION_TITLE}>What changed</h4>
          {measurements.status === "measuring" && (
            <p role="status" className="text-xs text-zinc-400">
              Measuring…
            </p>
          )}
          {measurements.status === "error" && (
            <p role="alert" className="text-xs text-rose-400">
              This lesson could not be measured. Close the tab and open it again.
            </p>
          )}
          {change && target && (
            <ul className="space-y-1">
              {change.metrics.map((line) => (
                <li
                  key={line.metric}
                  data-lesson-change="metric"
                  data-metric={line.metric}
                  data-before={line.before}
                  data-after={line.after}
                  className={CHANGE_LINE}
                >
                  <span className="text-zinc-400">
                    {lessonMetricLabel(line.metric, focusLabel)}
                  </span>
                  {line.before !== undefined && (
                    <>
                      <span className="font-mono">
                        {formatLessonMetric(line.metric, line.before, currency)}
                      </span>
                      <span aria-hidden="true">→</span>
                    </>
                  )}
                  <span className="font-mono font-semibold text-zinc-100">
                    {formatLessonMetric(line.metric, line.after, currency)}
                  </span>
                  {line.metric === "p99" && (
                    <span className="text-zinc-400">
                      ({formatSloTarget(target.sloThresholdMs)})
                    </span>
                  )}
                </li>
              ))}
              {change.structure.map((line) => (
                <li
                  key={`${line.kind}:${line.componentId}`}
                  data-lesson-change={line.kind}
                  data-component={line.componentId}
                  className={CHANGE_LINE}
                >
                  {lessonStructureText(
                    line,
                    getComponentById(line.componentId)?.label ?? line.componentId,
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <ShowOnCanvas componentId={step.focus} label={focusLabel} />

        <section className="space-y-1.5">
          <h4 className={SECTION_TITLE}>In the interview, say</h4>
          <ul className="space-y-1.5">
            {step.say.map((line, item) => (
              <li key={item}>
                <label className="flex cursor-pointer items-start gap-2 text-xs leading-relaxed text-zinc-300">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-orange-500"
                    checked={session.ticks.has(`${index}:${item}`)}
                    onChange={() => session.toggleTick(index, item)}
                  />
                  <span>{line}</span>
                </label>
              </li>
            ))}
          </ul>
        </section>

        {step.mistake && (
          <div
            data-lesson-mistake
            className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5"
          >
            <p className={SECTION_TITLE}>Common mistake</p>
            <p className="mt-1 text-xs leading-relaxed text-zinc-200">{step.mistake}</p>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 pt-1">
        <Button
          data-lesson-back
          variant="outline"
          size="sm"
          disabled={index === 0}
          onClick={() => session.setStep(index - 1)}
        >
          <ChevronLeft aria-hidden="true" />
          Back
        </Button>
        <Button
          data-lesson-next
          size="sm"
          disabled={!nextStep}
          onClick={() => session.setStep(index + 1)}
          className="min-w-0 shrink"
        >
          <span className="truncate">{nextStep ? `Next: ${nextStep.title}` : "Next"}</span>
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

/** Zoom limits of the canvas's own fits (`DesignCanvas`): one node is framed at most at 1:1. */
const FOCUS_ZOOM = { minZoom: 0.2, maxZoom: 1 };
const FOCUS_GLIDE_MS = 300;

/**
 * "Show on canvas": the camera moves to the step's focus component, in the part of the canvas the
 * floating cards, or the phone's bottom sheet, leave. A view change only: no selection, no undo
 * entry, no store write.
 */
function ShowOnCanvas({ componentId, label }: { componentId: string; label: string }) {
  const { getNodes, getNodesBounds, setViewport } = useReactFlow();
  const hintId = useId();
  // The canvas's own nodes (a text note has no component): the button follows the active tab.
  const nodeId = useCanvasStore(
    (s) =>
      s.nodes.find(
        (n) => n.type === "component" && (n.data as ComponentNodeData).componentId === componentId,
      )?.id,
  );

  const show = (button: Element) => {
    // (an expanded node is drawn as its instance cards: frame them together)
    const drawn = getNodes()
      .filter((n) => n.id === nodeId || (n.data as { nodeId?: string }).nodeId === nodeId)
      .map((n) => n.id);
    if (drawn.length === 0) return;
    const view = framedViewportFrom(getNodesBounds(drawn), button, FOCUS_ZOOM);
    if (view) void setViewport(view, { duration: prefersReducedMotion() ? 0 : FOCUS_GLIDE_MS });
  };

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Button
        data-lesson-focus
        variant="outline"
        size="sm"
        disabled={!nodeId}
        aria-describedby={nodeId ? undefined : hintId}
        onClick={(e) => show(e.currentTarget)}
      >
        <Crosshair aria-hidden="true" />
        Show on canvas
      </Button>
      <span className="text-[11px] text-zinc-400">Focus: {label}</span>
      {!nodeId && (
        <span id={hintId} className="text-[11px] text-zinc-400">
          Not on this canvas
        </span>
      )}
    </div>
  );
}

/* ---------- the fallback ---------- */

function ConceptList({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <section className="space-y-1.5">
      <h4 className={SECTION_TITLE}>{title}</h4>
      <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-zinc-300">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Any problem without a lesson: the selected component's concept (when to use it, its trade-offs
 * and what to say about it) and the problem's hints, all content the app already has.
 */
function LessonFallback({ problemId }: { problemId: string }) {
  const problem = getProblemById(problemId);
  const hints = problem?.hints ?? [];
  const componentId = useCanvasStore(
    (s) =>
      s.nodes.find((n) => n.selected && n.type === "component")?.data.componentId as
        | string
        | undefined,
  );
  const concept = componentId ? getConceptByComponentId(componentId) : undefined;
  const label = componentId ? (getComponentById(componentId)?.label ?? componentId) : undefined;

  return (
    <div data-testid="lesson-fallback" className="space-y-4">
      <p className="text-xs leading-relaxed text-zinc-400">
        {problem
          ? `${problem.title} has no guided lesson yet.`
          : "This problem has no guided lesson yet."}{" "}
        Here is what the app teaches about the component you select, and the problem&apos;s hints.
      </p>

      {concept ? (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-zinc-100">{label}</p>
          <ConceptList title="When to use" items={concept.whenToUse} />
          <ConceptList title="Key trade-offs" items={concept.keyTradeoffs} />
          <ConceptList title="In the interview, say" items={concept.interviewTips} />
        </div>
      ) : componentId ? (
        <p className="text-xs text-zinc-400">There is no concept for {label} yet.</p>
      ) : (
        <p className="text-xs text-zinc-400">Select a component to see what to say about it</p>
      )}

      <section className="space-y-1.5">
        <h4 className={SECTION_TITLE}>Hints</h4>
        {hints.length === 0 ? (
          <p className="text-xs text-zinc-400">No hints for this problem yet</p>
        ) : (
          <ul className="space-y-2">
            {hints.map((hint, i) => (
              <li key={i} className="text-xs leading-relaxed">
                <p className="font-medium text-zinc-200">{hint.title}</p>
                <p className="text-zinc-400">{hint.content}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
