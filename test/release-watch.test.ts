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
  withoutMacos,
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

/** The same shortage under a `release.yml` with the gate: it published, and still concluded `failure`. */
const wentOn = {
  run: noRunner.run,
  jobs: [
    ...noRunner.jobs.filter((job) => job.name !== "release"),
    { name: "gate", conclusion: "success", runner_id: 8, steps: [{}] },
    { name: "release", conclusion: "success", runner_id: 9, steps: [{}] },
  ] as Job[],
};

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

  it("counts a `release` job skipped because CI did not pass as nothing to look at", () => {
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

  it("a job cancelled after it started: a timeout, or a runner lost mid-job", () => {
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

describe("a release without macOS", () => {
  const macos = "ci / verify (macos-latest, 22)";
  /** The recorded shortage, with one of its jobs ending another way. */
  const but = (name: string, change: Partial<Job>) =>
    noRunner.jobs.map((job) => (job.name === name ? { ...job, ...change } : job));

  it.each(["0.18.0, macOS never got a runner", "0.19.0, macOS never got a runner"])(
    "goes on after %s",
    (label) => {
      const { go, open } = withoutMacos(attempt(label).jobs);
      expect(go).toBe(true);
      expect(open.map((job) => job.name)).toEqual([macos]);
    },
  );

  it("reads CI's jobs only: the gate itself is still running when it asks", () => {
    const running = { name: "gate", conclusion: null, runner_id: 8, steps: [{}] };
    expect(withoutMacos([...noRunner.jobs, running]).go).toBe(true);
  });

  it("waits after a macOS test failed", () => {
    expect(withoutMacos(testFailed.jobs).go).toBe(false);
  });

  it.each<[string, Job[]]>([
    ["macOS was cancelled after it started", but(macos, { runner_id: 7, steps: [{}, {}] })],
    ["macOS ran out of time", but(macos, { conclusion: "timed_out", runner_id: 7, steps: [{}] })],
    ["macOS is not finished", but(macos, { conclusion: null })],
    [
      "Windows never got a runner either",
      but("ci / verify (windows-latest, 24)", { conclusion: "cancelled", runner_id: 0, steps: [] }),
    ],
    ["another job failed", but("ci / package", { conclusion: "failure" })],
    ["another job was skipped", but("ci / package", { conclusion: "skipped" })],
    ["nothing else ran", noRunner.jobs.filter((job) => job.name === macos)],
    ["there is no CI job at all", []],
    [
      "the jobs are not the CI the release called",
      attempt("PR #115, macOS never got a runner").jobs,
    ],
  ])("waits when %s", (_, jobs) => {
    expect(withoutMacos(jobs).go).toBe(false);
  });

  it("is done once it has published, though GitHub concludes its run a failure", () => {
    expect(wentOn.run.conclusion).toBe("failure");
    expect(rerunDecision(wentOn.run, wentOn.jobs)).toEqual({
      rerun: false,
      kind: "passed",
      open: [],
    });
  });

  it("is re-run when its own publish job is what never got a runner", () => {
    const jobs = wentOn.jobs.map((job) =>
      job.name === "release" ? { ...job, conclusion: "cancelled", runner_id: 0, steps: [] } : job,
    );
    expect(rerunDecision(wentOn.run, jobs)).toMatchObject({ rerun: true, kind: "no-runner" });
  });

  it("goes to a person when its publish failed", () => {
    const jobs = wentOn.jobs.map((job) =>
      job.name === "release" ? { ...job, conclusion: "failure" } : job,
    );
    expect(rerunDecision(wentOn.run, jobs)).toMatchObject({ rerun: false, kind: "failed" });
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

    it("for as long after a run that published without macOS, instead of re-running it", () => {
      const candidate = { ...wentOn.run, updated_at: ago(GRACE_MS - 60_000) };
      expect(publishDecision({ ...state, candidate, jobs: wentOn.jobs })).toHaveProperty("wait");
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

    it("when a run published without macOS long ago and npm still has nothing", () => {
      const candidate = { ...wentOn.run, updated_at: ago(GRACE_MS + 60_000) };
      expect(publishDecision({ ...state, candidate, jobs: wentOn.jobs })).toEqual({
        retry: false,
        alarm: "unpublished",
        open: [],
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

  it("runs a run that published without macOS again from the job it never started", () => {
    const body = alarmBody({ ...facts, alarm: "unpublished", run: wentOn.run, open: [] });
    expect(body).toContain("Its `release` job passed, yet npm does not have the version.");
    expect(body).toContain(
      `gh run rerun ${wentOn.run.id} --failed --repo user01101111000/tailess\n`,
    );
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
    const asked = new Map<Route, number>();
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
      const nth = asked.get(route) ?? 0;
      asked.set(route, nth + 1);
      const [status, answer] = route[2](body, nth);
      return new Response(typeof answer === "string" ? answer : JSON.stringify(answer), { status });
    });
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    const posted = (suffix: string) =>
      requests.filter((request) => request.method === "POST" && request.url.endsWith(suffix));
    return { lines, posted };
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

  describe("the npm job, with 0.19.0 missing from npm", () => {
    const { run, jobs } = noRunner;
    const runUrl = `${api}/actions/runs/${run.id}`;
    const opened: Answer = () => [
      201,
      { number: 120, html_url: `https://github.com/${repo}/issues/120` },
    ];

    function serveNpm(candidate: Run, answers: { rerun?: Answer; run?: Answer; issue?: Answer }) {
      const routes: Route[] = [
        [
          "GET",
          api,
          () => [
            200,
            { default_branch: "main", owner: { type: "User", login: "user01101111000" } },
          ],
        ],
        [
          "GET",
          /\/contents\/package\.json\?ref=/,
          () => [200, { name: "tailess", version: "0.19.0" }],
        ],
        ["GET", /\/issues\?creator=/, () => [200, []]],
        ["GET", "https://registry.npmjs.org/tailess/0.19.0", () => [404, '"version not found"']],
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
      return serve(routes);
    }

    it("re-runs a Release run stuck on a runner, and raises nothing yet", async () => {
      const { lines, posted } = serveNpm(run, { rerun: () => [201, {}] });
      expect(await main(["npm"], env)).toBe(0);
      expect(posted("/rerun-failed-jobs")).toHaveLength(1);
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

  describe("the gate, inside a Release run whose CI did not pass", () => {
    const { run } = noRunner;
    const sha = "198fb4f0c6b7d3a1e2f4958677a8b9c0d1e2f3a4";
    const gateEnv = {
      ...env,
      GITHUB_RUN_ID: String(run.id),
      GITHUB_RUN_ATTEMPT: String(run.run_attempt),
      GITHUB_SHA: sha,
    };
    const NO_RUNNER =
      "The job was not acquired by Runner of type hosted even after multiple attempts";
    const said: Answer = () => [
      200,
      [{ message: "Due to capacity constraints, …" }, { message: NO_RUNNER }],
    ];
    const macos = (conclusion: string | null, at: string, name = "verify (macos-latest, 22)") => ({
      name,
      conclusion,
      runner_id: 7,
      steps: [{}],
      completed_at: `2026-12-08T${at}:00Z`,
    });

    /**
     * `now` is the attempt that asks, `before` what earlier ones left, and `own` every attempt of
     * CI's own run on the commit. Each job gets an id, which GitHub's notes on it are asked by.
     */
    function serveGate(
      now: Job[],
      { notes, before = [], own }: { notes?: Answer; before?: Job[]; own?: Job[] } = {},
    ) {
      const jobs = now.map((job, id) => ({ ...job, id }));
      const list =
        (all: Job[]): Answer =>
        () => [200, { total_count: all.length, jobs: all }];
      const runUrl = `${api}/actions/runs/${run.id}`;
      const routes: Route[] = [
        ["GET", `${runUrl}/attempts/${run.run_attempt}/jobs?per_page=100&page=1`, list(jobs)],
      ];
      for (const { id, name } of jobs) {
        if (notes && name.includes("(macos-")) {
          routes.push(["GET", `${api}/check-runs/${id}/annotations`, notes]);
        }
      }
      if (own) {
        routes.push(
          [
            "GET",
            `${api}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=10`,
            () => [200, { workflow_runs: [{ id: 77 }] }],
          ],
          ["GET", `${api}/actions/runs/77/jobs?filter=all&per_page=100&page=1`, list(own)],
          ["GET", `${runUrl}/jobs?filter=all&per_page=100&page=1`, list([...before, ...jobs])],
        );
      }
      return serve(routes);
    }
    const warnings = (lines: string[]) => lines.filter((line) => line.startsWith("::warning"));

    const earlier = (conclusion: string, at: string) =>
      macos(conclusion, at, "ci / verify (macos-latest, 22)");

    it.each<[string, { before?: Job[]; own: Job[] }, string]>([
      [
        "has not run on this commit",
        { own: [macos(null, "16:00")] },
        "macOS has not run on this commit yet",
      ],
      [
        "passed in CI's own run",
        { own: [macos("success", "16:07")] },
        "macOS has passed on this commit",
      ],
      [
        "failed in CI's own run, and passed when it ran again there",
        { own: [macos("success", "16:30"), macos("failure", "16:07")] },
        "macOS has passed on this commit",
      ],
      [
        "failed in an earlier attempt of this run, and passed in CI's own since",
        { before: [earlier("failure", "16:07")], own: [macos("success", "16:30")] },
        "macOS has passed on this commit",
      ],
    ])("lets the release go on when macOS %s", async (_, elsewhere, says) => {
      const { lines } = serveGate(noRunner.jobs, { notes: said, ...elsewhere });
      expect(await main(["gate"], gateEnv)).toBe(0);
      expect(lines).toContain("without-macos=true");
      expect(warnings(lines)).toEqual([
        expect.stringMatching(
          /^::warning title=Releasing without macOS::.* ci \/ verify \(macos-latest, 22\), /,
        ),
      ]);
      expect(warnings(lines)[0]).toContain(says);
    });

    it.each<[string, { before?: Job[]; own: Job[] }]>([
      ["in CI's own run", { own: [macos("failure", "16:07")] }],
      ["in an earlier attempt, as in 0.18.0's run", { before: testFailed.jobs, own: [] }],
      [
        "in CI's own run, and is waiting to run again there",
        { own: [macos("failure", "16:07"), macos(null, "16:30")] },
      ],
      [
        "in an earlier attempt of this one, after CI's own passed",
        { before: [earlier("failure", "16:20")], own: [macos("success", "16:07")] },
      ],
    ])("holds it when macOS failed on this commit %s", async (_, elsewhere) => {
      const { lines } = serveGate(noRunner.jobs, { notes: said, ...elsewhere });
      expect(await main(["gate"], gateEnv)).toBe(0);
      expect(lines).toContain("without-macos=false");
      expect(lines).toContainEqual(
        expect.stringContaining("The release waits. macOS ran on this commit and did not pass:"),
      );
      expect(warnings(lines)).toEqual([]);
    });

    it.each<[string, unknown[]]>([
      ["gives another reason", [{ message: "The operation was canceled." }]],
      ["gives none", []],
    ])("holds it when GitHub %s", async (_, notes) => {
      const { lines } = serveGate(noRunner.jobs, { notes: () => [200, notes] });
      expect(await main(["gate"], gateEnv)).toBe(0);
      expect(lines).toContain("without-macos=false");
      expect(warnings(lines)).toEqual([]);
    });

    it("holds it when GitHub says so for one macOS job and not for another", async () => {
      const dropped = noRunner.jobs.find((job) => job.name.includes("(macos-")) as Job;
      const jobs = [{ ...dropped, name: "ci / verify (macos-14, 22)" }, ...noRunner.jobs];
      let asked = 0;
      const { lines } = serveGate(jobs, {
        notes: () => [200, asked++ === 0 ? [{ message: NO_RUNNER }] : []],
      });
      expect(await main(["gate"], gateEnv)).toBe(0);
      expect(asked).toBe(2);
      expect(lines).toContain("without-macos=false");
      expect(warnings(lines)).toEqual([]);
    });

    it("holds it after a macOS test failed, with nothing left to ask", async () => {
      const { lines } = serveGate(testFailed.jobs);
      expect(await main(["gate"], gateEnv)).toBe(0);
      expect(lines).toContain("without-macos=false");
      expect(lines).toContain(
        "The release waits. CI did not pass: ci / verify (macos-latest, 22) (failure)",
      );
      expect(warnings(lines)).toEqual([]);
    });

    // A failed gate job would make the run one where something failed, which the watch leaves
    // to a person instead of re-running its macOS job.
    it("holds it without failing when GitHub does not answer", async () => {
      const { lines } = serveGate(noRunner.jobs, { notes: () => [502, "Bad Gateway"] });
      expect(await main(["gate"], gateEnv)).toBe(0);
      expect(lines).toContain("without-macos=false");
      expect(warnings(lines)).toEqual([
        expect.stringMatching(/^::warning title=Could not tell .*answered 502/),
      ]);
    });

    it.each(["GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "GITHUB_SHA"])(
      "holds it without failing when %s is missing",
      async (name) => {
        const { lines } = serveGate(noRunner.jobs, { notes: said, own: [] });
        expect(await main(["gate"], { ...gateEnv, [name]: undefined })).toBe(0);
        expect(lines).toContain("without-macos=false");
        expect(warnings(lines)).toEqual([expect.stringContaining(name)]);
      },
    );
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
    // And CI's own runs, whose file is the one this test reads as `ci`.
    expect(script).toContain("/actions/workflows/ci.yml/runs");
  });

  // The script reads a Release run by its jobs' names: `ci / …` for the CI it called,
  // `(macos-…` for a matrix entry on macOS, and `release`. GitHub makes all three from the
  // files as they are, and a `name:` on any of these jobs would replace its part.
  it("knows a Release run's jobs by the names they have", () => {
    expect(release.jobs.ci.uses).toBe("./.github/workflows/ci.yml");
    expect(release.jobs.ci.name).toBeUndefined();
    expect(release.jobs.release.name).toBeUndefined();
    expect(ci.jobs.verify.name).toBeUndefined();
    expect(ci.jobs.verify.strategy.matrix.include).toContainEqual({ os: "macos-latest", node: 22 });
  });

  it("gives each job only what it changes", () => {
    expect(watch.permissions).toEqual({});
    expect(watch.jobs.rerun.permissions).toEqual({
      actions: "write",
      contents: "read",
      "pull-requests": "read",
    });
    expect(watch.jobs.npm.permissions).toEqual({
      actions: "write",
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
