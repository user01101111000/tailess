/**
 * The watch behind `.github/workflows/release-watch.yml`. Its two jobs call it:
 *
 *   node scripts/release-watch.mjs rerun   a CI or Release run just ended
 *   node scripts/release-watch.mjs npm     is the version on the default branch on npm?
 *
 * and so does `release.yml`, between its CI and its publish:
 *
 *   node scripts/release-watch.mjs gate    may this run publish without macOS?
 *
 * `--dry-run` prints what it would do and changes nothing. It reads GITHUB_TOKEN and
 * GITHUB_REPOSITORY, which Actions sets; locally, `GITHUB_TOKEN=$(gh auth token)` and
 * `GITHUB_REPOSITORY=user01101111000/tailess`. `rerun` also wants RUN_ID and RUN_ATTEMPT, and
 * `gate` GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_SHA, which Actions sets too.
 *
 * Why it exists. The Release workflow publishes only after the whole CI matrix passes, and
 * GitHub's macOS arm64 pool keeps failing to start `verify (macos-latest, 22)`: the job sits
 * queued for 15 minutes, runs no step, and is cancelled with "The job was not acquired by
 * Runner of type hosted even after multiple attempts". The run fails, `release` is skipped,
 * and nothing says so: 0.19.0 waited for someone to re-run it by hand. A CI that fails for a
 * real reason is as quiet. 0.18.0 sat unpublished for three days after a macOS test failed.
 *
 * Re-running was not enough. In December 2026 the pool dropped nearly one macOS job in four, and
 * the release of 0.27.1 lost four attempts in a row to it. So `gate` lets a release go on
 * without a macOS job GitHub never started. One that ran and failed still holds it, whether in
 * the Release run or in CI's own run on the same commit.
 *
 * Everything that decides is a pure function exported below. `test/fixtures/release-watch.json`
 * holds the runs it was written for, as the API returned them, and the tests judge those.
 */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Attempts a run gets straight away when GitHub never starts some of its jobs: an hour of shortage. */
export const QUICK = 5;

/**
 * GitHub re-runs one run at most 50 times. The hourly re-runs of a stuck Release stop one short
 * of that, so the last word is never a refused request.
 */
export const CAP = 50;

/** How long a fresh push or a fresh publish has before its absence counts. */
export const GRACE_MS = 15 * 60 * 1000;

/** Conclusions that leave nothing to look at. A CI that does not pass leaves `release` `skipped`, and one that does, `gate`. */
const SETTLED = new Set(["success", "skipped", "neutral"]);

/**
 * A job GitHub never started: cancelled, with no runner and not one step, not even "Set up
 * job". That is all a runner shortage leaves behind.
 *
 * A run cancelled by a person, or superseded in its concurrency group, leaves jobs that look
 * exactly like this too. `classify` tells them apart by the run's own conclusion.
 */
export function neverStarted(job) {
  return job.conclusion === "cancelled" && (job.steps ?? []).length === 0 && !(job.runner_id > 0);
}

/**
 * What one attempt of a run comes to.
 *
 * - `passed`: the run succeeded, or it is a Release run whose `release` job did. One that went
 *   on without macOS published, and GitHub still concludes it `failure`. CI's own run on that
 *   commit is the one whose macOS job is worth re-running.
 * - `no-runner`: every job that did not pass was one GitHub never started, and the run failed
 *   for it. Nothing was verified, so running it again verifies something for the first time.
 *   It is the only kind the watch ever re-runs.
 * - `failed`: a job failed or timed out. Re-running that until it passes is how a flaky or
 *   broken check publishes, so it goes to a person.
 * - `cut-short`: a job was cancelled after it started. That is a timeout or a runner lost
 *   mid-job, and a hang can be a real failure, so it goes to a person too.
 * - `cancelled`: the run itself was cancelled, by hand or by a newer run in its concurrency
 *   group. GitHub concludes that run `cancelled`, not `failure`.
 * - `broken`: it did not succeed, yet no job did anything else: a workflow file GitHub could
 *   not start.
 *
 * @param {{ conclusion: string | null }} run the run, or one attempt of it
 * @param {Array<{ conclusion: string | null, steps?: unknown[], runner_id?: number | null }>} jobs
 *   that attempt's jobs
 */
export function classify(run, jobs) {
  const open = jobs.filter((job) => !SETTLED.has(job.conclusion ?? ""));
  const released = jobs.some((job) => job.name === "release" && job.conclusion === "success");
  if (run.conclusion === "success" || released) return { kind: "passed", open: [] };
  if (open.length === 0) return { kind: "broken", open };
  if (open.some((job) => job.conclusion !== "cancelled")) return { kind: "failed", open };
  if (run.conclusion !== "failure") return { kind: "cancelled", open };
  if (open.every(neverStarted)) return { kind: "no-runner", open };
  return { kind: "cut-short", open };
}

/** One job's outcome, in the words the issue and the log use. */
export function describeJob(job) {
  if (neverStarted(job)) return "never got a runner";
  if (job.conclusion === "cancelled") return "cancelled after it started";
  if (job.conclusion === "timed_out") return "timed out";
  return job.conclusion ?? "unfinished";
}

/**
 * Whether an attempt that just ended should be re-run at once: only `no-runner`, and only
 * while the run has had fewer than `QUICK` attempts.
 *
 * @param {{ conclusion: string | null, run_attempt: number }} run the attempt that ended
 * @param {Parameters<typeof classify>[1]} jobs its jobs
 */
export function rerunDecision(run, jobs) {
  const { kind, open } = classify(run, jobs);
  if (kind !== "no-runner") return { rerun: false, kind, open };
  return { rerun: run.run_attempt < QUICK, kind, open };
}

/** A matrix entry on macOS: GitHub names it `verify (macos-latest, 22)`, after what the matrix gave it. */
const onMacos = (job) => job.name.includes("(macos-");

/**
 * Whether a Release run whose CI did not pass may publish all the same, by the jobs of the CI
 * it called. Only when every one of them passed but macOS jobs GitHub never started. A macOS
 * job that failed or was cut short holds the release, as any other job that did not pass does.
 *
 * @param {Array<{ name: string, conclusion: string | null, steps?: unknown[], runner_id?: number | null }>} jobs
 */
export function withoutMacos(jobs) {
  const ci = jobs.filter((job) => job.name.startsWith("ci / "));
  const open = ci.filter((job) => job.conclusion !== "success");
  const dropped = open.filter((job) => onMacos(job) && neverStarted(job));
  return { go: open.length > 0 && dropped.length === open.length && ci.length > open.length, open };
}

/**
 * The last word on macOS among all the jobs that ran on a commit: for each macOS job, the newest
 * one that had a runner and has ended. Empty while none has. `ci / verify (…)` in a Release run
 * is the same job as `verify (…)` in CI's own.
 *
 * @param {Array<{ name: string, conclusion: string | null, runner_id?: number | null, completed_at?: string | null }>} jobs
 */
export function macosVerdicts(jobs) {
  const last = new Map();
  for (const job of jobs) {
    if (!onMacos(job) || !(job.runner_id > 0) || job.conclusion === null) continue;
    const name = job.name.replace(/^ci \/ /, "");
    const seen = last.get(name);
    if (seen === undefined || seen.completed_at < job.completed_at) last.set(name, job);
  }
  return [...last.values()];
}

/**
 * The version on the default branch is not on npm. What now?
 *
 * `candidate` is the newest Release run that would publish it: one on a commit at that
 * version with no pending changeset, since a commit with one opens a release PR instead.
 * `jobs` are its latest attempt's, `headDate` is when the branch's newest commit landed.
 *
 * - No candidate: wait out a fresh push, whose run may not exist yet; otherwise raise it.
 * - Candidate still running: wait. Its end starts the watch again.
 * - Candidate passed: wait out the registry for a while, then raise it, since a run that
 *   publishes and leaves no version behind is something to read.
 * - Candidate never got a runner: re-run it while it has had fewer than `QUICK` attempts.
 *   After that the re-runs come from the hourly schedule, up to `CAP`, and the issue goes up,
 *   because an hour without a runner is worth knowing about even though the watch keeps going.
 * - Anything else: raise it, and leave the re-run to a person.
 *
 * @param {{
 *   event: string,
 *   now: number,
 *   candidate: { status: string, conclusion: string | null, run_attempt: number, updated_at: string } | null,
 *   jobs: Parameters<typeof classify>[1],
 *   headDate: string | null,
 * }} state
 * @returns {{ wait: string } | { retry: boolean, alarm: string | null, open: Array<object> }}
 */
export function publishDecision({ event, now, candidate, jobs, headDate }) {
  if (candidate === null) {
    if (headDate !== null && now - Date.parse(headDate) < GRACE_MS) {
      return {
        wait: "the branch's newest commit is under 15 minutes old, and its Release run may not exist yet",
      };
    }
    return { retry: false, alarm: "missing", open: [] };
  }
  if (candidate.status !== "completed") {
    return { wait: `its Release run is ${candidate.status.replaceAll("_", " ")}` };
  }
  const { kind, open } = classify(candidate, jobs);
  if (kind === "passed") {
    if (now - Date.parse(candidate.updated_at) < GRACE_MS) {
      return {
        wait: "its Release run passed under 15 minutes ago, and the registry may still be catching up",
      };
    }
    return { retry: false, alarm: "unpublished", open };
  }
  if (kind === "no-runner") {
    const attempt = candidate.run_attempt;
    return {
      retry: attempt < CAP && (attempt < QUICK || event !== "workflow_run"),
      alarm: attempt >= QUICK ? kind : null,
      open,
    };
  }
  return { retry: false, alarm: kind, open };
}

const IGNORED = [/^README\.md$/i, "AGENTS.md", "CLAUDE.md", "GEMINI.md"];

/**
 * The changesets a folder listing holds, by the rule `changesets/action` reads them with
 * (`@changesets/read`, as bundled in the pinned v2.1.2): Markdown files, not dotfiles, not
 * the folder's README or agent notes.
 *
 * @param {Array<{ name: string, type: string }>} entries a contents-API listing
 */
export function changesetFiles(entries) {
  return entries
    .filter(
      (entry) => entry.type === "file" && !entry.name.startsWith(".") && entry.name.endsWith(".md"),
    )
    .filter(
      (entry) =>
        !IGNORED.some((rule) =>
          typeof rule === "string" ? rule === entry.name : rule.test(entry.name),
        ),
    )
    .map((entry) => entry.name);
}

/** The title an alarm issue has. One per version, so it is also how the watch finds its own. */
export function alarmTitle(name, version) {
  return `${name} ${version} is not on npm`;
}

/** The version an alarm title names, or null for any other title. */
export function alarmVersion(title, name) {
  const prefix = `${name} `;
  const suffix = " is not on npm";
  if (!title.startsWith(prefix) || !title.endsWith(suffix)) return null;
  const version = title.slice(prefix.length, -suffix.length);
  return /^\S+$/.test(version) ? version : null;
}

const WHY = {
  failed:
    "A job failed, so the watch leaves this to you: re-running a failure until it passes is how a flaky or broken check would publish.",
  "cut-short":
    "A job was cancelled after it started: it ran out of time, or lost its runner mid-job. A hang can be a real failure, so the watch does not re-run it.",
  cancelled:
    "The run was cancelled, by hand or by a newer Release run in its concurrency group, and the watch does not undo a cancel.",
  broken:
    "It ended without any job failing, which is what a workflow file GitHub could not start looks like.",
  unpublished:
    "Its `release` job passed, yet npm does not have the version. Read that job's log: its publish step should have sent it.",
  missing:
    "No recent Release run would publish it: none ran on a commit at this version with no pending changeset. A push GitHub never started a run for looks like this.",
};

/**
 * The issue raised when a version is not on npm and the watch will not, or cannot yet, get
 * it there by itself.
 *
 * @param {{
 *   name: string, version: string, latest: string | null, branch: string, repo: string,
 *   owner: string | null, alarm: string, refused: string | null,
 *   run: { id: number, run_number: number, run_attempt: number, head_sha: string, conclusion: string | null, html_url: string } | null,
 *   open: Array<{ name: string, conclusion: string | null }>,
 * }} facts
 */
export function alarmBody({
  name,
  version,
  latest,
  branch,
  repo,
  owner,
  alarm,
  refused,
  run,
  open,
}) {
  const lines = [];
  const npm = latest === null ? "" : ` Its latest there is ${latest}.`;
  lines.push(
    `${owner === null ? "" : `@${owner} `}\`package.json\` on \`${branch}\` says **${version}**, and npm has no \`${name}@${version}\`.${npm}`,
    "",
  );
  if (run === null) {
    lines.push(
      WHY.missing,
      "",
      `See the [Release runs on \`${branch}\`](https://github.com/${repo}/actions/workflows/release.yml?query=branch%3A${encodeURIComponent(branch)}) for the push that set ${version}.`,
    );
  } else {
    lines.push(
      `The Release run that should publish it is [#${run.run_number}, attempt ${run.run_attempt}](${run.html_url}), on ${run.head_sha.slice(0, 7)}. It ended \`${run.conclusion}\`.`,
      "",
    );
    if (open.length > 0) {
      lines.push("| Job | Result |", "| --- | --- |");
      for (const job of open) lines.push(`| ${job.name} | ${describeJob(job)} |`);
      lines.push("");
    }
    if (refused !== null) {
      lines.push(`The watch tried to re-run it, and GitHub refused: ${refused}`);
    } else if (alarm === "no-runner") {
      lines.push(
        run.run_attempt < CAP
          ? `No job failed: GitHub has not started these in ${run.run_attempt} attempts, so nothing was verified. The watch re-runs it once an hour until they start. Re-run it sooner if you like.`
          : `No job failed: GitHub has not started these in ${run.run_attempt} attempts. GitHub allows a run only 50 re-runs, so the watch has stopped.`,
      );
    } else {
      lines.push(WHY[alarm] ?? `It ended \`${run.conclusion}\`.`);
    }
    // A run that passed has no failed job for `--failed` to pick, so it goes again whole.
    const passed = run.conclusion === "success";
    lines.push(
      "",
      passed ? "Once you know why, run it again:" : "Once you know why, re-run what did not pass:",
      "",
      "```sh",
      `gh run rerun ${run.id}${passed ? "" : " --failed"} --repo ${repo}`,
      "```",
      "",
      `A re-run checks out that run's own commit, so it publishes ${version} even after \`${branch}\` has moved on.`,
    );
  }
  lines.push(
    "",
    `This issue closes itself once ${version} is on npm. Close it yourself and the watch will not raise ${version} again.`,
  );
  return `${lines.join("\n")}\n`;
}

/* ------------------------------------------------------------------------------------- */
/* Everything below talks to GitHub and npm.                                             */
/* ------------------------------------------------------------------------------------- */

const API = "https://api.github.com";
const REGISTRY = "https://registry.npmjs.org";

/** A workflow command's text, escaped the way the runner reads it back. */
function encode(text, property = false) {
  const data = String(text).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  return property ? data.replaceAll(":", "%3A").replaceAll(",", "%2C") : data;
}

function digits(value, label) {
  if (!/^\d+$/.test(value ?? ""))
    throw new Error(`${label} must be a number, got ${JSON.stringify(value)}`);
  return Number(value);
}

function connect(env, dryRun) {
  const token = env.GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY;
  if (!token) throw new Error("GITHUB_TOKEN is not set");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? ""))
    throw new Error("GITHUB_REPOSITORY is not owner/name");

  async function request(method, path, { body, raw = false } = {}) {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: {
        accept: raw ? "application/vnd.github.raw" : "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "tailess-release-watch",
        "x-github-api-version": "2022-11-28",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (!response.ok) {
      const error = new Error(
        `${method} ${path} answered ${response.status}: ${text.slice(0, 300)}`,
      );
      error.status = response.status;
      throw error;
    }
    if (raw) return text;
    return text === "" ? null : JSON.parse(text);
  }

  const say = (kind, title, message) =>
    console.log(`::${kind} title=${encode(title, true)}::${encode(message)}`);

  return {
    repo,
    dryRun,
    get: (path, options) => request("GET", path, options),
    /** A request that changes something. A dry run prints it instead. */
    async change(method, path, body) {
      if (dryRun) {
        console.log(
          `[dry run] would ${method} ${path}${body === undefined ? "" : ` ${JSON.stringify(body)}`}`,
        );
        return null;
      }
      return request(method, path, body === undefined ? {} : { body });
    },
    /** The jobs of one attempt of a run, or of every attempt it has had. */
    async jobs(id, attempt) {
      const list = attempt === undefined ? "jobs?filter=all&" : `attempts/${attempt}/jobs?`;
      const jobs = [];
      for (let page = 1; ; page++) {
        const result = await request(
          "GET",
          `/repos/${repo}/actions/runs/${id}/${list}per_page=100&page=${page}`,
        );
        jobs.push(...result.jobs);
        if (result.jobs.length < 100 || jobs.length >= result.total_count) return jobs;
      }
    },
    async manifest(ref) {
      return JSON.parse(
        await request(
          "GET",
          `/repos/${repo}/contents/package.json?ref=${encodeURIComponent(ref)}`,
          { raw: true },
        ),
      );
    },
    async listing(path, ref) {
      try {
        return await request(
          "GET",
          `/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`,
        );
      } catch (error) {
        if (error.status === 404) return [];
        throw error;
      }
    },
    log: (message) => console.log(message),
    notice: (title, message) => say("notice", title, message),
    warning: (title, message) => say("warning", title, message),
    error: (title, message) => say("error", title, message),
    output(key, value) {
      console.log(`${key}=${value}`);
      if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
    },
    summary(markdown) {
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
    },
  };
}

/** Whether the registry has this exact version: 200 or 404, and anything else is an error. */
async function onNpm(name, version) {
  const response = await fetch(
    `${REGISTRY}/${name.replace("/", "%2f")}/${encodeURIComponent(version)}`,
    {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (response.status === 200) return true;
  if (response.status === 404) return false;
  throw new Error(`the registry answered ${response.status} for ${name}@${version}`);
}

async function npmLatest(name) {
  const response = await fetch(`${REGISTRY}/${name.replace("/", "%2f")}/latest`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  return response.ok ? (await response.json()).version : null;
}

/**
 * The changesets pending at a commit, as `changesets/action` would count them: the top level
 * of `.changeset/`, plus `.changeset/pre/` unless a pre release is in progress. In pre mode,
 * `changeset version` moves the changesets it consumed into `pre/`, and the action skips them.
 */
async function pendingAt(gh, sha) {
  const entries = await gh.listing(".changeset", sha);
  const pending = changesetFiles(entries);
  if (entries.some((entry) => entry.name === "pre" && entry.type === "dir")) {
    const state = entries.some((entry) => entry.name === "pre.json")
      ? JSON.parse(
          await gh.get(`/repos/${gh.repo}/contents/.changeset/pre.json?ref=${sha}`, { raw: true }),
        )
      : null;
    if (state?.mode !== "pre")
      pending.push(...changesetFiles(await gh.listing(".changeset/pre", sha)));
  }
  return pending;
}

/**
 * The newest Release run that would publish `version`: newest first, past the runs on commits
 * whose pending changesets make them open a release PR instead, and no further back than the
 * first run on an older version.
 */
async function findCandidate(gh, branch, version) {
  const { workflow_runs: runs } = await gh.get(
    `/repos/${gh.repo}/actions/workflows/release.yml/runs?branch=${encodeURIComponent(branch)}&event=push&per_page=30`,
  );
  for (const run of runs) {
    if ((await gh.manifest(run.head_sha)).version !== version) return null;
    if ((await pendingAt(gh, run.head_sha)).length > 0) continue;
    return { run, jobs: run.status === "completed" ? await gh.jobs(run.id, run.run_attempt) : [] };
  }
  return null;
}

/** The alarm issues the watch has opened, open or closed, by version. */
async function alarmIssues(gh, name) {
  const issues = await gh.get(
    `/repos/${gh.repo}/issues?creator=${encodeURIComponent("github-actions[bot]")}&state=all&sort=created&direction=desc&per_page=100`,
  );
  return issues
    .filter((issue) => issue.pull_request === undefined)
    .map((issue) => ({
      number: issue.number,
      state: issue.state,
      version: alarmVersion(issue.title, name),
    }))
    .filter((issue) => issue.version !== null);
}

/**
 * Asks GitHub to re-run what did not pass in one attempt of a run. A no can mean the run has
 * simply moved on: another watch run, or a person, re-ran it a moment earlier. So the answer
 * is `{}` when this request started it, `{ moved }` when the run is past that attempt now,
 * and `{ refused }` with GitHub's reason when it is still where it was.
 */
async function rerunFailedJobs(gh, id, attempt) {
  try {
    await gh.change("POST", `/repos/${gh.repo}/actions/runs/${id}/rerun-failed-jobs`);
    return {};
  } catch (error) {
    const current = await gh.get(`/repos/${gh.repo}/actions/runs/${id}`);
    if (current.status === "completed" && current.run_attempt === attempt) {
      return { refused: error.message };
    }
    return { moved: current };
  }
}

/** Where a run that is past the attempt the watch judged has got to. */
function movedOn(run) {
  return `attempt ${run.run_attempt} (${run.status.replaceAll("_", " ")})`;
}

async function rerun(gh, env) {
  const id = digits(env.RUN_ID, "RUN_ID");
  const attempt = digits(env.RUN_ATTEMPT, "RUN_ATTEMPT");
  const run = await gh.get(`/repos/${gh.repo}/actions/runs/${id}/attempts/${attempt}`);
  const jobs = await gh.jobs(id, attempt);
  const decision = rerunDecision(run, jobs);
  const label = `${run.name} run #${run.run_number}, attempt ${attempt}`;
  const names = decision.open.map((job) => job.name).join(", ");

  if (!decision.rerun) {
    const listed = decision.open.map((job) => `${job.name} (${describeJob(job)})`).join(", ");
    gh.log(
      decision.kind === "no-runner"
        ? `${label}: GitHub never started ${names}, and the run has had ${attempt} attempts. Not re-running it now.`
        : `${label} ended "${decision.kind}"${listed ? `: ${listed}` : ""}. Only a run GitHub never started is re-run.`,
    );
    gh.output("rerun", "false");
    return 0;
  }

  // Someone may have re-run it already, by hand or from another event; a second request
  // would be refused, and would not be ours to make.
  const current = await gh.get(`/repos/${gh.repo}/actions/runs/${id}`);
  if (current.run_attempt !== attempt || current.status !== "completed") {
    gh.log(
      `${label}: GitHub never started ${names}, but the run has moved on to ${movedOn(current)}.`,
    );
    gh.output("rerun", "false");
    return 0;
  }

  // A CI run a newer push has replaced verifies a commit nobody will merge, and re-running it
  // would queue its macOS job beside the new run's, for the runner both are waiting on. Not
  // a Release run: an older one can be the run that publishes, while newer ones only open
  // release PRs.
  if (run.path !== ".github/workflows/release.yml") {
    const { workflow_runs: newest } = await gh.get(
      `/repos/${gh.repo}/actions/workflows/${run.workflow_id}/runs?branch=${encodeURIComponent(run.head_branch)}&per_page=1`,
    );
    if (newest[0] !== undefined && newest[0].id !== id) {
      gh.log(
        `${label}: GitHub never started ${names}, but run #${newest[0].run_number} has replaced it on ${run.head_branch}.`,
      );
      gh.output("rerun", "false");
      return 0;
    }
  }

  // A closed pull request's run decides nothing any more, and after a merge its macOS job
  // competes with the ones in `main`'s own runs. #152 was merged before its macOS job had
  // started: the watch re-ran that twice more, and it got a runner while the release of 0.27.1
  // was still waiting for one. The pull requests are asked, not the run, whose `pull_requests`
  // is empty for a closed one and for a fork's open one alike.
  if (run.event === "pull_request") {
    const head = encodeURIComponent(`${run.head_repository.owner.login}:${run.head_branch}`);
    const pulls = await gh.get(`/repos/${gh.repo}/pulls?state=open&head=${head}&per_page=1`);
    if (pulls.length === 0) {
      gh.log(
        `${label}: GitHub never started ${names}, but its pull request from ${run.head_branch} is closed.`,
      );
      gh.output("rerun", "false");
      return 0;
    }
  }

  const { moved, refused } = await rerunFailedJobs(gh, id, attempt);
  if (moved !== undefined) {
    gh.log(
      `${label}: GitHub never started ${names}, but the run has moved on to ${movedOn(moved)}.`,
    );
    gh.output("rerun", "false");
    return 0;
  }
  if (refused !== undefined) {
    // A Release run goes on to the npm job, which tries once more and raises the issue.
    gh.error(`Could not re-run ${label}`, refused);
    gh.output("rerun", "false");
    return 1;
  }
  gh.notice(
    `${gh.dryRun ? "Would re-run" : "Re-ran"} ${label}`,
    `GitHub never started ${names}. Attempt ${attempt + 1} runs them, and whatever depends on them.`,
  );
  gh.summary(`Re-ran [${label}](${run.html_url}): GitHub never started ${names}.`);
  gh.output("rerun", gh.dryRun ? "false" : "true");
  return 0;
}

/** GitHub's own note on a job it found no machine for. */
const NO_RUNNER = /was not acquired by Runner/;

/** Whether the Release run this is asked from may publish without macOS, and why. */
async function judge(gh, env) {
  const id = digits(env.GITHUB_RUN_ID, "GITHUB_RUN_ID");
  const attempt = digits(env.GITHUB_RUN_ATTEMPT, "GITHUB_RUN_ATTEMPT");
  const sha = env.GITHUB_SHA;
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("GITHUB_SHA is not a commit");
  const list = (jobs) => jobs.map((job) => `${job.name} (${describeJob(job)})`).join(", ");

  const { go, open } = withoutMacos(await gh.jobs(id, attempt));
  if (!go) return { go, why: `CI did not pass: ${list(open)}` };

  // A cancelled job can look just like one GitHub never started, so GitHub has to have said it.
  for (const job of open) {
    const notes = await gh.get(`/repos/${gh.repo}/check-runs/${job.id}/annotations`);
    if (!notes.some((note) => NO_RUNNER.test(note.message))) {
      return { go: false, why: `GitHub does not say it had no runner for ${job.name}` };
    }
  }

  // It can have run on this commit all the same: in an earlier attempt of this run, or in CI's
  // own run on the same push, whose macOS job got a runner sooner or later on all nine commits
  // whose release lost one by 2026-12-22. Having no runner now does not undo a failure there:
  // in 0.18.0's Release run a macOS test failed, and the next attempt got no runner.
  const { workflow_runs: runs } = await gh.get(
    `/repos/${gh.repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=10`,
  );
  const ran = await Promise.all([id, ...runs.map((run) => run.id)].map((each) => gh.jobs(each)));
  const verdicts = macosVerdicts(ran.flat());
  const failed = verdicts.filter((job) => job.conclusion !== "success");
  if (failed.length > 0) {
    return { go: false, why: `macOS ran on this commit and did not pass: ${list(failed)}` };
  }
  const elsewhere =
    verdicts.length > 0
      ? "macOS has passed on this commit in another run."
      : "macOS has not run on this commit yet, and CI's own run still tries it.";
  return {
    go,
    why: `GitHub had no runner for ${open.map((job) => job.name).join(", ")}, and every other job passed. ${elsewhere}`,
  };
}

/**
 * Asked from inside a Release run whose CI did not pass. The answer is the output
 * `without-macos`, and anything but `true` leaves the release waiting, as it did before there
 * was a gate. So what goes wrong here is a warning and a `false`, never a failed job: the watch
 * re-runs a run only while nothing in it failed.
 */
async function gate(gh, env) {
  let go = false;
  try {
    const answer = await judge(gh, env);
    go = answer.go;
    if (go) {
      gh.warning("Releasing without macOS", answer.why);
      gh.summary(`Releasing without macOS. ${answer.why}`);
    } else {
      gh.log(`The release waits. ${answer.why}`);
    }
  } catch (error) {
    gh.warning("Could not tell whether the release can go on without macOS", error.message);
  }
  gh.output("without-macos", String(go));
  return 0;
}

async function npm(gh, env, now) {
  const event = env.GITHUB_EVENT_NAME ?? "workflow_dispatch";
  const repository = await gh.get(`/repos/${gh.repo}`);
  const branch = repository.default_branch;
  const { name, version } = await gh.manifest(branch);
  const issues = await alarmIssues(gh, name);

  if (await onNpm(name, version)) {
    gh.log(`${name}@${version} is on npm.`);
    for (const issue of issues.filter((each) => each.state === "open")) {
      const done = issue.version === version;
      await gh.change("POST", `/repos/${gh.repo}/issues/${issue.number}/comments`, {
        body: done
          ? `\`${name}@${version}\` is on npm now.`
          : `\`${branch}\` is at ${version} now, and npm has it. ${issue.version} itself never reached npm.`,
      });
      await gh.change("PATCH", `/repos/${gh.repo}/issues/${issue.number}`, {
        state: "closed",
        state_reason: done ? "completed" : "not_planned",
      });
      gh.notice(
        `Closed #${issue.number}`,
        done ? `${name}@${version} is on npm now.` : `${branch} has moved past ${issue.version}.`,
      );
    }
    return 0;
  }

  const found = await findCandidate(gh, branch, version);
  const headDate =
    found === null
      ? (await gh.get(`/repos/${gh.repo}/commits/${encodeURIComponent(branch)}`)).commit.committer
          .date
      : null;
  const decision = publishDecision({
    event,
    now,
    candidate: found?.run ?? null,
    jobs: found?.jobs ?? [],
    headDate,
  });

  if ("wait" in decision) {
    gh.log(`${name}@${version} is not on npm yet: ${decision.wait}.`);
    return 0;
  }

  const run = found?.run ?? null;
  let refused = null;
  if (decision.retry && run !== null) {
    const result = await rerunFailedJobs(gh, run.id, run.run_attempt);
    if (result.moved !== undefined) {
      // Going again, and its end starts the watch once more.
      gh.log(`Release run #${run.run_number} has moved on to ${movedOn(result.moved)}.`);
      return 0;
    }
    refused = result.refused ?? null;
    if (refused === null) {
      gh.notice(
        `${gh.dryRun ? "Would re-run" : "Re-ran"} Release run #${run.run_number}`,
        `${name}@${version} is not on npm, and GitHub never started ${decision.open.map((job) => job.name).join(", ")} in attempt ${run.run_attempt}.`,
      );
    }
  }

  const alarm = refused === null ? decision.alarm : "refused";
  if (alarm === null) return 0;

  const existing = issues.find((issue) => issue.version === version);
  if (existing?.state === "open") {
    gh.warning(`${name}@${version} is not on npm`, `#${existing.number} is still open.`);
    return 0;
  }
  if (existing !== undefined) {
    gh.notice(
      `${name}@${version} is not on npm`,
      `#${existing.number} is closed, so the watch does not raise ${version} again.`,
    );
    return 0;
  }

  const owner = repository.owner.type === "User" ? repository.owner.login : null;
  const body = alarmBody({
    name,
    version,
    latest: await npmLatest(name).catch(() => null),
    branch,
    repo: gh.repo,
    owner,
    alarm,
    refused,
    run,
    open: decision.open,
  });
  const title = alarmTitle(name, version);
  let issue;
  try {
    issue = await gh.change("POST", `/repos/${gh.repo}/issues`, {
      title,
      body,
      ...(owner === null ? {} : { assignees: [owner] }),
    });
  } catch (error) {
    // An assignee GitHub will not take must not cost the issue itself: the mention in the
    // body still reaches the owner.
    if (error.status !== 422 || owner === null) throw error;
    gh.log(`GitHub would not assign ${owner}: ${error.message}`);
    issue = await gh.change("POST", `/repos/${gh.repo}/issues`, { title, body });
  }
  if (gh.dryRun)
    console.log(`[dry run] the issue would read:\n\n# ${alarmTitle(name, version)}\n\n${body}`);
  gh.error(
    `${name}@${version} is not on npm`,
    issue === null ? "An issue would be opened." : `Opened #${issue.number}: ${issue.html_url}`,
  );
  gh.summary(
    `${name}@${version} is not on npm. ${issue === null ? "" : `Opened [#${issue.number}](${issue.html_url}).`}`,
  );
  return 1;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const mode = argv.find((arg) => !arg.startsWith("--"));
  const gh = connect(env, argv.includes("--dry-run"));
  if (mode === "rerun") return rerun(gh, env);
  if (mode === "npm") return npm(gh, env, Date.now());
  if (mode === "gate") return gate(gh, env);
  throw new Error(
    `usage: release-watch.mjs <rerun|npm|gate> [--dry-run], not ${JSON.stringify(mode)}`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.log(`::error title=release watch::${encode(error.message)}`);
      process.exitCode = 1;
    },
  );
}
