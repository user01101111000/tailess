// Types for the pure half of release-watch.mjs, so test/release-watch.test.ts can import it.

export interface Job {
  id?: number;
  name: string;
  conclusion: string | null;
  runner_id?: number | null;
  completed_at?: string | null;
  runner_name?: string | null;
  steps?: unknown[];
}

export interface Run {
  id: number;
  run_number: number;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  head_sha: string;
  updated_at: string;
  html_url: string;
}

export type Kind = "passed" | "no-runner" | "failed" | "cut-short" | "cancelled" | "broken";

export const QUICK: number;
export const CAP: number;
export const GRACE_MS: number;

export function neverStarted(job: Job): boolean;
export function classify(run: Pick<Run, "conclusion">, jobs: Job[]): { kind: Kind; open: Job[] };
export function describeJob(job: Job): string;
export function rerunDecision(
  run: Pick<Run, "conclusion" | "run_attempt">,
  jobs: Job[],
): { rerun: boolean; kind: Kind; open: Job[] };
export function withoutMacos(jobs: Job[]): { go: boolean; open: Job[] };
export function macosVerdicts(jobs: Job[]): Job[];
export function publishDecision(state: {
  event: string;
  now: number;
  candidate: Pick<Run, "status" | "conclusion" | "run_attempt" | "updated_at"> | null;
  jobs: Job[];
  headDate: string | null;
}): { wait: string } | { retry: boolean; alarm: string | null; open: Job[] };
export function changesetFiles(entries: Array<{ name: string; type: string }>): string[];
export function alarmTitle(name: string, version: string): string;
export function alarmVersion(title: string, name: string): string | null;
export function alarmBody(facts: {
  name: string;
  version: string;
  latest: string | null;
  branch: string;
  repo: string;
  owner: string | null;
  alarm: string;
  refused: string | null;
  run: Pick<Run, "id" | "run_number" | "run_attempt" | "head_sha" | "conclusion" | "html_url"> | null;
  open: Job[];
}): string;
export function main(argv?: string[], env?: Record<string, string | undefined>): Promise<number>;
