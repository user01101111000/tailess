import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  alarmBody,
  alarmTitle,
  alarmVersion,
  CAP,
  changesetFiles,
  classify,
  GRACE_MS,
  type Job,
  main,
  neverStarted,
  publishDecision,
  QUICK,
  type Run,
  rerunDecision,
} from "../scripts/release-watch.mjs";

/**
 * The runs the watch was written for, recorded from the GitHub API: every job of each
 * attempt, with its conclusion, runner and steps as GitHub reported them.
 */
const recorded = JSON.parse(
  readFileSync(new URL("./fixtures/release-watch.json", import.meta.url), "utf8"),
) as Record<string, { run: Run; jobs: Job[] }>;

function attempt(label: string) {
  const found = recorded[label];
  if (found === undefined) throw new Error(`no recorded run "${label}"`);
  return found;
}

const noRunner = attempt("0.19.0, macOS never got a runner");
const testFailed = attempt("0.18.0, a macOS test failed");
const published = attempt("0.18.0, published");
const outOfTime = attempt("0.30.1, a macOS job ran out of time");
const replaced = attempt("a Release run that a newer one replaced while it waited");

const workflow = (file: string) =>
  load(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8")) as Record<
    string,
    // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow file
    any
  >;

describe("the runs it was written for", () => {
  it.each([
    "0.18.0, macOS never got a runner",
    "0.19.0, macOS never got a runner",
    "PR #115, macOS never got a runner",
  ])("re-runs %s", (label) => {
    const { run, jobs } = attempt(label);
    const decision = rerunDecision(run, jobs);
    expect(decision).toMatchObject({ rerun: true, kind: "no-runner" });
    expect(decision.open.map((job) => job.name)).toEqual([
      expect.stringMatching(/verify \(macos-latest, 22\)$/),
    ]);
  });

  it("leaves the run where a macOS test failed to a person", () => {
    expect(rerunDecision(testFailed.run, testFailed.jobs)).toMatchObject({
      rerun: false,
      kind: "failed",
    });
  });

  it("leaves the run where a macOS job hung until its time limit to a person", () => {
    expect(rerunDecision(outOfTime.run, outOfTime.jobs)).toMatchObject({
      rerun: false,
      kind: "cut-short",
      open: [{ name: "ci / verify (macos-26-intel, 22)" }],
    });
  });

  it("counts the `release` job a failed gate skipped as nothing to look at", () => {
    const release = noRunner.jobs.find((job) => job.name === "release");
    expect(release?.conclusion).toBe("skipped");
    expect(classify(noRunner.run, noRunner.jobs).open).not.toContain(release);
  });

  it("does nothing with a run that passed", () => {
    expect(rerunDecision(published.run, published.jobs)).toMatchObject({
      rerun: false,
      kind: "passed",
    });
  });
});

describe("what it never re-runs", () => {
  it("a run cancelled by hand or by its concurrency group, though its jobs look the same", () => {
    // A superseded run concludes `cancelled`, and every job it had not started is cancelled
    // with no runner and no step: the shape a runner shortage leaves. Only the run tells.
    const run = { ...noRunner.run, conclusion: "cancelled" };
    expect(rerunDecision(run, noRunner.jobs)).toMatchObject({ rerun: false, kind: "cancelled" });
  });

  it(`a run that has had ${QUICK} attempts`, () => {
    const run = { ...noRunner.run, run_attempt: QUICK };
    expect(rerunDecision(run, noRunner.jobs)).toMatchObject({ rerun: false, kind: "no-runner" });
    expect(rerunDecision({ ...run, run_attempt: QUICK - 1 }, noRunner.jobs).rerun).toBe(true);
  });

  it("a run where one job never started and another failed", () => {
    const failed = testFailed.jobs.find((job) => job.conclusion === "failure");
    const jobs = [...noRunner.jobs, { ...(failed as Job), name: "ci / package" }];
    expect(rerunDecision(noRunner.run, jobs)).toMatchObject({ rerun: false, kind: "failed" });
  });

  it("a job cancelled after it started, in a run that failed for it", () => {
    const started = {
      name: "ci / verify (macos-latest, 22)",
      conclusion: "cancelled",
      runner_id: 7,
      steps: [{}, {}],
    };
    expect(neverStarted(started)).toBe(false);
    expect(rerunDecision(noRunner.run, [started])).toMatchObject({
      rerun: false,
      kind: "cut-short",
    });
  });

  it("a job that had a runner but no step", () => {
    const job = { name: "ci / example", conclusion: "cancelled", runner_id: 1000002401, steps: [] };
    expect(neverStarted(job)).toBe(false);
    expect(classify(noRunner.run, [job]).kind).toBe("cut-short");
  });

  it("a workflow file GitHub could not start", () => {
    // Recorded: CI run 47899896485 concluded `startup_failure` with no jobs at all.
    expect(rerunDecision({ conclusion: "startup_failure", run_attempt: 1 }, [])).toMatchObject({
      rerun: false,
      kind: "broken",
    });
  });

  it("a timed-out job, or one waiting on approval", () => {
    for (const conclusion of ["timed_out", "action_required"]) {
      expect(classify(noRunner.run, [{ name: "x", conclusion, steps: [] }]).kind).toBe("failed");
    }
  });
});

describe("a run that ended `cancelled`", () => {
  // GitHub ends a run so for a job that ran out of time too, and only its notes on the jobs tell
  // that from a cancel. Nobody has cancelled one here with its jobs under way, so what it notes
  // then is from public runs, microsoft/vscode's 51770041100 and nodejs/node's 52039141502, with
  // the names changed.
  const { run } = outOfTime;
  const [hung] = classify(run, outOfTime.jobs).open as [Job];
  const started = { name: "ci / package", conclusion: "cancelled", runner_id: 7, steps: [{}, {}] };
  const byHand = {
    ...started,
    notes: ["The run was canceled by @someone.", "The operation was canceled."],
  };
  const byNewer = {
    ...started,
    notes: [
      "Canceling since a higher priority waiting request for Release-refs/heads/main exists",
      "The operation was canceled.",
    ],
  };
  const waiting = { name: "ci / example", conclusion: "cancelled", runner_id: 0, steps: [] };

  it("ran out of time, whatever else had not begun by then", () => {
    expect(hung.notes).toEqual(["The job has exceeded the maximum execution time of 20m0s"]);
    expect(classify(run, [hung]).kind).toBe("cut-short");
    expect(classify(run, [waiting, hung]).kind).toBe("cut-short");
  });

  it("failed, when a job did so beside the one that ran out of time", () => {
    const failed = { ...started, conclusion: "failure" };
    expect(classify({ conclusion: "failure" }, [hung, failed]).kind).toBe("failed");
  });

  it.each([
    ["by hand", [byHand, waiting]],
    ["by hand, after a job had run out of time", [hung, byHand]],
    ["by a newer run in its concurrency group", [byNewer]],
  ])("was cancelled %s", (_, jobs) => {
    expect(classify(run, jobs).kind).toBe("cancelled");
  });

  it("was replaced by a newer run while it waited, and never had a job", () => {
    expect(replaced.jobs).toEqual([]);
    expect(classify(replaced.run, replaced.jobs)).toEqual({ kind: "cancelled", open: [] });
  });

  it.each([
    ["GitHub gave no reason", []],
    ["the reason could not be read", null],
  ])("counts as cancelled where %s", (_, notes) => {
    expect(classify(run, [{ ...hung, notes }]).kind).toBe("cancelled");
  });
});

describe("a version that is not on npm", () => {
  const now = Date.parse("2026-12-08T18:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const state = { event: "workflow_run", now, jobs: noRunner.jobs, headDate: null };

  describe("stays quiet", () => {
    it("while the run that would publish it is going", () => {
      for (const status of ["queued", "in_progress", "waiting", "pending", "requested"]) {
        const candidate = { ...noRunner.run, status, conclusion: null };
        expect(publishDecision({ ...state, candidate })).toHaveProperty("wait");
      }
    });

    it("for a while after that run passed, since the registry may lag", () => {
      const candidate = { ...published.run, updated_at: ago(GRACE_MS - 60_000) };
      expect(publishDecision({ ...state, candidate, jobs: published.jobs })).toHaveProperty("wait");
    });

    it("while a fresh push may not have its Release run yet", () => {
      const decision = publishDecision({ ...state, candidate: null, headDate: ago(60_000) });
      expect(decision).toHaveProperty("wait");
    });

    it("while the quick re-runs last: it re-runs, and raises nothing", () => {
      expect(publishDecision({ ...state, candidate: noRunner.run })).toEqual({
        retry: true,
        alarm: null,
        open: [expect.objectContaining({ name: "ci / verify (macos-latest, 22)" })],
      });
    });
  });

  describe("raises it", () => {
    it("when a job failed, without re-running anything", () => {
      const decision = publishDecision({
        ...state,
        candidate: testFailed.run,
        jobs: testFailed.jobs,
      });
      expect(decision).toMatchObject({ retry: false, alarm: "failed" });
    });

    it(`after ${QUICK} attempts without a runner, and the schedule keeps re-running it`, () => {
      const candidate = { ...noRunner.run, run_attempt: QUICK };
      expect(publishDecision({ ...state, candidate })).toMatchObject({
        retry: false,
        alarm: "no-runner",
      });
      expect(publishDecision({ ...state, event: "schedule", candidate })).toMatchObject({
        retry: true,
        alarm: "no-runner",
      });
    });

    it(`and stops re-running at GitHub's limit of ${CAP}`, () => {
      const candidate = { ...noRunner.run, run_attempt: CAP };
      expect(publishDecision({ ...state, event: "schedule", candidate })).toMatchObject({
        retry: false,
        alarm: "no-runner",
      });
    });

    it("when the run passed long ago and npm still has nothing", () => {
      const candidate = { ...published.run, updated_at: ago(GRACE_MS + 60_000) };
      expect(publishDecision({ ...state, candidate, jobs: published.jobs })).toMatchObject({
        retry: false,
        alarm: "unpublished",
      });
    });

    it("when no Release run would publish it", () => {
      const decision = publishDecision({
        ...state,
        candidate: null,
        headDate: ago(GRACE_MS + 60_000),
      });
      expect(decision).toMatchObject({ retry: false, alarm: "missing" });
    });

    it("when a job ran out of time, without re-running anything", () => {
      for (const event of ["workflow_run", "schedule"]) {
        const { run: candidate, jobs } = outOfTime;
        expect(publishDecision({ ...state, event, candidate, jobs })).toMatchObject({
          retry: false,
          alarm: "cut-short",
        });
      }
    });

    it("when its run was cancelled", () => {
      const candidate = { ...noRunner.run, conclusion: "cancelled" };
      expect(publishDecision({ ...state, candidate })).toMatchObject({
        retry: false,
        alarm: "cancelled",
      });
    });
  });
});

describe("which commits publish", () => {
  it("reads changesets the way changesets/action does", () => {
    const listing = [
      { name: "README.md", type: "file" },
      { name: "readme.md", type: "file" },
      { name: "AGENTS.md", type: "file" },
      { name: "config.json", type: "file" },
      { name: ".draft.md", type: "file" },
      { name: "pre", type: "dir" },
      { name: "brave-dogs-sing.md", type: "file" },
    ];
    expect(changesetFiles(listing)).toEqual(["brave-dogs-sing.md"]);
    expect(changesetFiles(listing.filter((entry) => entry.name !== "brave-dogs-sing.md"))).toEqual(
      [],
    );
  });
});

describe("the issue", () => {
  it("is found again by its title, and nothing else is", () => {
    expect(alarmVersion(alarmTitle("tailess", "0.19.0"), "tailess")).toBe("0.19.0");
    expect(alarmVersion(alarmTitle("tailess", "0.20.0-next.1"), "tailess")).toBe("0.20.0-next.1");
    for (const title of [
      "chore: release",
      "tailess is not on npm",
      "other 0.19.0 is not on npm",
      "tailess 0.19.0 is not on npm yet",
    ]) {
      expect(alarmVersion(title, "tailess")).toBeNull();
    }
  });

  const facts = {
    name: "tailess",
    version: "0.19.0",
    latest: "0.18.0",
    branch: "main",
    repo: "user01101111000/tailess",
    owner: "user01101111000",
    refused: null,
    run: { ...noRunner.run, run_attempt: QUICK },
    open: classify(noRunner.run, noRunner.jobs).open,
  };

  it("names the run, the job, why it was not re-run, and the command", () => {
    const body = alarmBody({ ...facts, alarm: "no-runner" });
    expect(body).toContain("@user01101111000 `package.json` on `main` says **0.19.0**");
    expect(body).toContain("Its latest there is 0.18.0.");
    expect(body).toContain(
      `[#${noRunner.run.run_number}, attempt ${QUICK}](${noRunner.run.html_url})`,
    );
    expect(body).toContain("| ci / verify (macos-latest, 22) | never got a runner |");
    expect(body).toContain("re-runs it once an hour");
    expect(body).toContain(
      `gh run rerun ${noRunner.run.id} --failed --repo user01101111000/tailess`,
    );
  });

  it("says a failure is left to a person", () => {
    const body = alarmBody({
      ...facts,
      alarm: "failed",
      run: testFailed.run,
      open: classify(testFailed.run, testFailed.jobs).open,
    });
    expect(body).toContain("| ci / verify (macos-latest, 22) | failure |");
    expect(body).toContain("A job failed, so the watch leaves this to you");
    expect(body).not.toContain("once an hour");
  });

  /** The issue on a recorded run, or on one with other jobs. */
  const bodyOf = (run: Run, jobs: Job[]) => {
    const { kind, open } = classify(run, jobs);
    return alarmBody({ ...facts, alarm: kind, run, open });
  };

  it("names the time limit a job was stopped at, and sends nobody looking for who cancelled it", () => {
    const body = bodyOf(outOfTime.run, outOfTime.jobs);
    expect(body).toContain(
      "| ci / verify (macos-26-intel, 22) | stopped at its time limit of 20m0s |",
    );
    expect(body).toContain("Nobody cancelled it: a job ran out of time");
    expect(body).not.toContain("by hand");
    expect(body).toContain(`gh run rerun ${outOfTime.run.id} --failed --repo`);
  });

  it("names the limit beside a failed job too", () => {
    const failed = testFailed.jobs.filter((job) => job.conclusion === "failure");
    const body = bodyOf(testFailed.run, [...outOfTime.jobs, ...failed]);
    expect(body).toContain("stopped at its time limit of 20m0s |");
    expect(body).toContain("| failure |");
    expect(body).toContain("A job failed, so the watch leaves this to you");
  });

  it("says a run was replaced, and runs it again whole, since it has no job for `--failed`", () => {
    const body = bodyOf(replaced.run, replaced.jobs);
    expect(body).toContain("by hand or by a newer Release run in its concurrency group");
    expect(body).toContain(`gh run rerun ${replaced.run.id} --repo user01101111000/tailess\n`);
    expect(body).not.toContain("| Job |");
  });

  it("owns up to a reason it could not read, and only then", () => {
    const unread = "GitHub's notes on its jobs could not be read";
    const jobs = outOfTime.jobs.map(({ notes, ...job }) => ({
      ...job,
      ...(notes && { notes: null }),
    }));
    const body = bodyOf(outOfTime.run, jobs);
    expect(body).toContain("| ci / verify (macos-26-intel, 22) | cancelled after it started |");
    expect(body).toContain(unread);
    for (const { run, jobs } of [outOfTime, replaced, testFailed]) {
      expect(bodyOf(run, jobs)).not.toContain(unread);
    }
  });

  it("mentions nobody when the owner is an organisation, and links the runs when there is none", () => {
    const body = alarmBody({ ...facts, owner: null, alarm: "missing", run: null, open: [] });
    // `tailess@0.19.0` stays; a mention is an @ that starts a word.
    expect(body).not.toMatch(/(^|\s)@/);
    expect(body).toContain("actions/workflows/release.yml?query=branch%3Amain");
    expect(body).not.toContain("gh run rerun");
  });

  it("runs a run that passed again whole, since `--failed` would pick no job", () => {
    const body = alarmBody({ ...facts, alarm: "unpublished", run: published.run, open: [] });
    expect(body).toContain(`gh run rerun ${published.run.id} --repo user01101111000/tailess\n`);
    expect(body).not.toContain("--failed");
    expect(body).not.toContain("| Job |");
  });

  it("says what GitHub answered when it refused a re-run", () => {
    const body = alarmBody({ ...facts, alarm: "refused", refused: "403 over the limit" });
    expect(body).toContain("GitHub refused: 403 over the limit");
  });
});

describe("talking to GitHub", () => {
  // The requests the watch makes, answered in the shapes the live dry runs got back. A request
  // nothing here answers fails the test, so each case also says what the watch must not ask.
  const repo = "user01101111000/tailess";
  const api = `https://api.github.com/repos/${repo}`;
  const env = { GITHUB_TOKEN: "token", GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: "workflow_run" };

  type Answer = (body: Record<string, unknown> | undefined, nth: number) => [number, unknown];
  type Route = [method: string, url: string | RegExp, answer: Answer];

  function serve(routes: Route[]) {
    const requests: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    const answered = new Map<Route, number>();
    vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? "GET";
      const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
      requests.push({ method, url, body });
      const route = routes.find(
        ([verb, pattern]) =>
          verb === method && (typeof pattern === "string" ? pattern === url : pattern.test(url)),
      );
      if (route === undefined) throw new Error(`nothing answers ${method} ${url}`);
      const nth = answered.get(route) ?? 0;
      answered.set(route, nth + 1);
      const [status, answer] = route[2](body, nth);
      return new Response(typeof answer === "string" ? answer : JSON.stringify(answer), { status });
    });
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    const posted = (suffix: string) =>
      requests.filter((request) => request.method === "POST" && request.url.endsWith(suffix));
    const asked = (part: string) => requests.filter((request) => request.url.includes(part));
    return { lines, posted, asked };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const refused: Answer = () => [403, { message: "refused" }];
  const waiting =
    (run: Run): Answer =>
    () => [200, { status: "completed", run_attempt: run.run_attempt }];
  const movedOn =
    (run: Run): Answer =>
    () => [200, { status: "queued", run_attempt: run.run_attempt + 1 }];

  describe("the npm job, with a version missing from npm", () => {
    const { run } = noRunner;
    const opened: Answer = () => [
      201,
      { number: 120, html_url: `https://github.com/${repo}/issues/120` },
    ];

    function serveNpm(
      candidate: Run,
      answers: { rerun?: Answer; run?: Answer; issue?: Answer; notes?: Answer },
      { version = "0.19.0", jobs = noRunner.jobs } = {},
    ) {
      const runUrl = `${api}/actions/runs/${candidate.id}`;
      const routes: Route[] = [
        [
          "GET",
          api,
          () => [
            200,
            { default_branch: "main", owner: { type: "User", login: "user01101111000" } },
          ],
        ],
        ["GET", /\/contents\/package\.json\?ref=/, () => [200, { name: "tailess", version }]],
        ["GET", /\/issues\?creator=/, () => [200, []]],
        [
          "GET",
          `https://registry.npmjs.org/tailess/${version}`,
          () => [404, '"version not found"'],
        ],
        ["GET", "https://registry.npmjs.org/tailess/latest", () => [200, { version: "0.18.0" }]],
        [
          "GET",
          /\/actions\/workflows\/release\.yml\/runs\?/,
          () => [200, { workflow_runs: [candidate] }],
        ],
        [
          "GET",
          /\/contents\/\.changeset\?ref=/,
          () => [
            200,
            [
              { name: "README.md", type: "file" },
              { name: "config.json", type: "file" },
            ],
          ],
        ],
        [
          "GET",
          `${runUrl}/attempts/${candidate.run_attempt}/jobs?per_page=100&page=1`,
          () => [200, { total_count: jobs.length, jobs }],
        ],
      ];
      if (answers.rerun) routes.push(["POST", `${runUrl}/rerun-failed-jobs`, answers.rerun]);
      if (answers.run) routes.push(["GET", runUrl, answers.run]);
      if (answers.issue) routes.push(["POST", `${api}/issues`, answers.issue]);
      if (answers.notes) routes.push(["GET", /\/check-runs\/\d+\/annotations\?/, answers.notes]);
      return serve(routes);
    }

    it("re-runs a Release run stuck on a runner, and raises nothing yet", async () => {
      const { lines, posted, asked } = serveNpm(run, { rerun: () => [201, {}] });
      expect(await main(["npm"], env)).toBe(0);
      expect(posted("/rerun-failed-jobs")).toHaveLength(1);
      // A job that never started has nothing to tell.
      expect(asked("/annotations")).toEqual([]);
      expect(lines).toContainEqual(
        expect.stringMatching(
          new RegExp(`^::notice title=Re-ran Release run #${run.run_number}::`),
        ),
      );
    });

    it("raises GitHub's refusal when the run is still where it was", async () => {
      const { lines, posted } = serveNpm(run, { rerun: refused, run: waiting(run), issue: opened });
      expect(await main(["npm"], env)).toBe(1);
      const [issue] = posted("/issues");
      expect(issue?.body).toMatchObject({
        title: "tailess 0.19.0 is not on npm",
        assignees: ["user01101111000"],
      });
      expect(issue?.body?.body).toContain(
        `GitHub refused: POST /repos/${repo}/actions/runs/${run.id}/rerun-failed-jobs answered 403`,
      );
      expect(lines).toContain(
        `::error title=tailess@0.19.0 is not on npm::Opened #120: https://github.com/${repo}/issues/120`,
      );
    });

    it("leaves it be when another re-run got there first", async () => {
      const { lines } = serveNpm(run, { rerun: refused, run: movedOn(run) });
      expect(await main(["npm"], env)).toBe(0);
      expect(lines).toContain(
        `Release run #${run.run_number} has moved on to attempt ${run.run_attempt + 1} (queued).`,
      );
    });

    describe("after a job was cancelled midway", () => {
      const [hung] = classify(outOfTime.run, outOfTime.jobs).open as [Job];
      // As the API lists them: the notes are a request of their own.
      const jobs = outOfTime.jobs.map(({ notes, ...job }) => job as Job);
      const from = { version: "0.30.1", jobs };

      it("asks GitHub why, and gives the reason in the log and the issue", async () => {
        const { lines, posted, asked } = serveNpm(
          outOfTime.run,
          { issue: opened, notes: () => [200, hung.notes?.map((message) => ({ message }))] },
          from,
        );
        expect(await main(["npm"], env)).toBe(1);
        expect(asked("/annotations").map((request) => request.url)).toEqual([
          `${api}/check-runs/${hung.id}/annotations?per_page=100`,
        ]);
        expect(lines).toContain(
          "Release run #130, attempt 1 ended cancelled: ci / verify (macos-26-intel, 22) (stopped at its time limit of 20m0s).",
        );
        expect(posted("/issues")[0]?.body?.body).toContain("stopped at its time limit of 20m0s |");
        expect(posted("/rerun-failed-jobs")).toEqual([]);
      });

      it("raises the issue all the same when GitHub does not say, and asks once", async () => {
        const second = { ...(jobs.find((job) => job.id) as Job), id: 2, name: "ci / package" };
        const { lines, posted, asked } = serveNpm(
          outOfTime.run,
          { issue: opened, notes: refused },
          { ...from, jobs: [...jobs, second] },
        );
        expect(await main(["npm"], env)).toBe(1);
        expect(asked("/annotations")).toHaveLength(1);
        expect(lines).toContainEqual(
          expect.stringMatching(/^Could not read why GitHub cancelled a job: GET .* answered 403/),
        );
        const body = posted("/issues")[0]?.body?.body;
        expect(body).toContain("| ci / package | cancelled after it started |");
        expect(body).toContain("GitHub's notes on its jobs could not be read");
      });
    });

    it("still opens the issue when GitHub will not take the assignee", async () => {
      const { posted } = serveNpm(
        { ...run, run_attempt: QUICK },
        {
          issue: (body, nth) =>
            body?.assignees ? [422, { message: "Validation Failed" }] : opened(body, nth),
        },
      );
      expect(await main(["npm"], env)).toBe(1);
      expect(posted("/issues").map((request) => request.body?.assignees)).toEqual([
        ["user01101111000"],
        undefined,
      ]);
    });
  });

  describe("the rerun job, after PR #115's CI run", () => {
    const { run, jobs } = attempt("PR #115, macOS never got a runner");
    const runUrl = `${api}/actions/runs/${run.id}`;
    const rerunEnv = { ...env, RUN_ID: String(run.id), RUN_ATTEMPT: String(run.run_attempt) };

    function serveRerun(
      answer: Answer,
      after?: Answer,
      { event = "pull_request", owner = "user01101111000", pulls = [{ number: 115 }] } = {},
    ) {
      return serve([
        [
          "GET",
          `${runUrl}/attempts/${run.run_attempt}`,
          () => [
            200,
            {
              ...run,
              event,
              path: ".github/workflows/ci.yml",
              workflow_id: 1,
              head_branch: "test/watch",
              head_repository: { owner: { login: owner } },
            },
          ],
        ],
        [
          "GET",
          `${runUrl}/attempts/${run.run_attempt}/jobs?per_page=100&page=1`,
          () => [200, { total_count: jobs.length, jobs }],
        ],
        // Asked once before the re-run, and once more only if GitHub says no.
        [
          "GET",
          runUrl,
          (body, nth) => {
            if (nth === 0) return waiting(run)(body, nth);
            if (after === undefined) throw new Error(`asked for run ${run.id} again`);
            return after(body, nth);
          },
        ],
        ["GET", /\/actions\/workflows\/1\/runs\?/, () => [200, { workflow_runs: [run] }]],
        // Only for a run a pull request started, and by the owner of the branch it came from.
        [
          "GET",
          `${api}/pulls?state=open&head=${owner}%3Atest%2Fwatch&per_page=1`,
          () => {
            if (event !== "pull_request") throw new Error(`a ${event} run has no pull request`);
            return [200, pulls];
          },
        ],
        ["POST", `${runUrl}/rerun-failed-jobs`, answer],
      ]);
    }

    it("re-runs the job that never started, and says so to the npm job", async () => {
      const { lines } = serveRerun(() => [201, {}]);
      expect(await main(["rerun"], rerunEnv)).toBe(0);
      expect(lines).toContain("rerun=true");
    });

    it("leaves it alone once its pull request is closed", async () => {
      const { lines, posted } = serveRerun(() => [201, {}], undefined, { pulls: [] });
      expect(await main(["rerun"], rerunEnv)).toBe(0);
      expect(posted("/rerun-failed-jobs")).toEqual([]);
      expect(lines).toContain("rerun=false");
      expect(lines).toContainEqual(
        expect.stringContaining("but its pull request from test/watch is closed."),
      );
    });

    it.each([
      ["a fork's open pull request, asked for by the fork's owner", { owner: "someone" }],
      ["a run no pull request started, without asking for one", { event: "push" }],
    ])("still re-runs %s", async (_, from) => {
      const { lines } = serveRerun(() => [201, {}], undefined, from);
      expect(await main(["rerun"], rerunEnv)).toBe(0);
      expect(lines).toContain("rerun=true");
    });

    it("takes a re-run another got to first as done", async () => {
      const { lines } = serveRerun(refused, movedOn(run));
      expect(await main(["rerun"], rerunEnv)).toBe(0);
      expect(lines).toContain("rerun=false");
      expect(lines).toContainEqual(
        expect.stringContaining(`moved on to attempt ${run.run_attempt + 1} (queued)`),
      );
    });

    it("fails when GitHub refuses a run that is still waiting for it", async () => {
      const { lines } = serveRerun(refused, waiting(run));
      expect(await main(["rerun"], rerunEnv)).toBe(1);
      expect(lines).toContain("rerun=false");
      expect(lines).toContainEqual(
        expect.stringMatching(
          /^::error title=Could not re-run CI run #\d+%2C attempt 1::POST .* answered 403/,
        ),
      );
    });
  });
});

describe("the workflow that runs it", () => {
  const watch = workflow("release-watch.yml");
  const ci = workflow("ci.yml");
  const release = workflow("release.yml");

  // `workflow_run` names the workflows it follows by their `name:`, and a name that matches
  // nothing is no error: the watch would simply never run again.
  it("follows CI and Release by the names they have", () => {
    expect(watch.on.workflow_run.workflows).toEqual([ci.name, release.name]);
    expect(watch.jobs.npm.if).toContain(`github.event.workflow_run.name == '${release.name}'`);
  });

  it("finds the Release runs where the script looks for them", () => {
    const script = readFileSync(new URL("../scripts/release-watch.mjs", import.meta.url), "utf8");
    expect(script).toContain("/actions/workflows/release.yml/runs");
    expect(script).toContain('".github/workflows/release.yml"');
    expect(release.jobs.release.needs).toBe("ci");
  });

  it("gives each job only what it changes", () => {
    expect(watch.permissions).toEqual({});
    expect(watch.jobs.rerun.permissions).toEqual({
      actions: "write",
      checks: "read",
      contents: "read",
      "pull-requests": "read",
    });
    expect(watch.jobs.npm.permissions).toEqual({
      actions: "write",
      checks: "read",
      contents: "read",
      issues: "write",
    });
  });

  it("runs each mode the script has, on main's code", () => {
    for (const [job, mode] of [
      ["rerun", "rerun"],
      ["npm", "npm"],
    ] as const) {
      const steps = watch.jobs[job].steps as Array<{
        run?: string;
        uses?: string;
        with?: Record<string, unknown>;
      }>;
      expect(steps.map((step) => step.run).filter(Boolean)).toEqual([
        `node scripts/release-watch.mjs ${mode}`,
      ]);
      const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkout?.with?.ref).toBeUndefined();
    }
  });
});
