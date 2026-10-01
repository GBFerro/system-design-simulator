import { create } from "zustand";
import type { InterviewReport } from "@/interview/report";
import { createDurableKV } from "./durableStorage";

/**
 * Interview reports (Spec 09). The open report is unpersisted UI state; the
 * attempt history lives in IndexedDB (via `createDurableKV`, one key per
 * problem) so progress on a problem survives across sessions.
 */
export const MAX_ATTEMPTS = 20;
/**
 * Shape version of a stored `InterviewReport` (`buildReport` stamps it as
 * `v`). Bump it when the report changes shape, and teach `currentAttempts`
 * to migrate or drop the older ones. Lives here, not in interview/report.ts,
 * so the app shell's static import of this store stays light.
 */
export const REPORT_VERSION = 1;
const key = (problemId: string) => `systemsim-attempts:${problemId}`;

const kv = createDurableKV();

/**
 * The stored attempts the current code can read. Reports of another
 * `REPORT_VERSION` are dropped (there is no older shape to migrate yet); when
 * the shape changes, migrate them here instead.
 */
export function currentAttempts(stored: unknown): InterviewReport[] {
  if (!Array.isArray(stored)) return [];
  return stored.filter(
    (r): r is InterviewReport =>
      typeof r === "object" && r !== null && (r as { v?: unknown }).v === REPORT_VERSION,
  );
}

/** Attempts at a problem, newest first. */
export async function loadAttempts(problemId: string): Promise<InterviewReport[]> {
  return currentAttempts(await kv.get<unknown>(key(problemId)));
}

/** Stores a finished attempt (newest first, capped); returns the updated history. */
export async function saveAttempt(report: InterviewReport): Promise<InterviewReport[]> {
  const list = [report, ...(await loadAttempts(report.problemId))].slice(0, MAX_ATTEMPTS);
  await kv.set(key(report.problemId), list);
  return list;
}

interface ReportState {
  report: InterviewReport | null;
  /** The same problem's attempts, newest first (the current one included). */
  history: InterviewReport[];
  open: boolean;
  show: (report: InterviewReport, history: InterviewReport[]) => void;
  close: () => void;
}

export const useReportStore = create<ReportState>((set) => ({
  report: null,
  history: [],
  open: false,
  show: (report, history) => set({ report, history, open: true }),
  close: () => set({ open: false }),
}));
