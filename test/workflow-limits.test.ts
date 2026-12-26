import { readdirSync, readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, it } from "vitest";

const folder = new URL("../.github/workflows/", import.meta.url);

const jobs = readdirSync(folder).flatMap((file) => {
  const workflow = load(readFileSync(new URL(file, folder), "utf8")) as {
    jobs: Record<string, { uses?: string; "timeout-minutes"?: number }>;
  };
  return Object.entries(workflow.jobs).map(([name, job]) => ({ job: `${file} / ${name}`, ...job }));
});

// GitHub's own limit is six hours. A job that hangs holds the release behind it that long, and
// nothing reports a run that has not ended. A job that calls a workflow can't have a limit: the
// jobs of that workflow have their own.
it.each(jobs.filter(({ uses }) => uses === undefined))("$job ends within the half hour", (job) => {
  expect(job["timeout-minutes"]).toBeLessThanOrEqual(30);
});
