/**
 * Every `with:` key in a workflow must be an input the action actually declares.
 *
 * A GitHub action that receives an input it does not declare emits a *warning*, not an
 * error, so the step runs on with that value silently dropped. That is how a Dependabot
 * major bump broke the release: `changesets/action` v2 renamed `publish` to
 * `publish-script` and `version` to `version-script`, the workflow kept passing the v1
 * names, CI stayed green — nothing here runs the release — and the publish step failed
 * with no publish script at all. Actions are pinned by SHA precisely so they cannot move
 * underneath us; this checks that when we move one deliberately, we move its inputs too.
 *
 * It resolves each action at the exact ref the workflow pins, so it describes what will
 * really run rather than what `main` declares today. That takes GitHub's answer, and a
 * release waits for this check, so a read that fails is tried again.
 */
import { realpathSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";

/**
 * Seconds to wait before each new try at a file: a minute in all. One try was all a file got,
 * and on 2026-12-26 six reads failed in the same second. The job was red with nothing wrong,
 * and the same commit passed a minute later.
 */
const WAITS = [1, 2, 5, 10, 17, 25];

const pause = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/**
 * The inputs an action declares, from the `action.yml` that `owner/repo@ref`, or
 * `owner/repo/sub/path@ref`, resolves to. Without the file, what came back instead.
 *
 * A 404 is tried again like the rest. It mostly means that the ref is wrong, which can wait a
 * minute to be said, and the run that failed kept no word of what GitHub had answered.
 *
 * @returns {Promise<{ inputs: string[] } | { answer: string }>}
 */
async function read(uses) {
  const at = uses.lastIndexOf("@");
  const [owner, repo, ...sub] = uses.slice(0, at).split("/");
  const folder = [owner, repo, uses.slice(at + 1), ...sub].join("/");
  let answer = "";
  for (const seconds of [0, ...WAITS]) {
    if (seconds > 0) await pause(seconds);
    for (const name of ["action.yml", "action.yaml"]) {
      try {
        const response = await fetch(`https://raw.githubusercontent.com/${folder}/${name}`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) {
          return { inputs: Object.keys(load(await response.text())?.inputs ?? {}) };
        }
        answer = `HTTP ${response.status}`;
      } catch (error) {
        // `fetch failed` is all the message says. The reason is one level down.
        answer = error.cause?.code ?? error.message;
      }
      // The other name is for an action that does not have this one.
      if (answer !== "HTTP 404") break;
    }
  }
  return { answer };
}

/** True when `permissions` grants a write — the jobs that can publish or push. */
function writes(permissions) {
  if (permissions === "write-all") return true;
  return Object.values(permissions ?? {}).some((level) => level === "write");
}

/**
 * Check every workflow in `dir`, say what it found, and return the exit code.
 *
 * @param {string} dir
 */
export async function main(dir = fileURLToPath(new URL("../.github/workflows/", import.meta.url))) {
  const problems = [];
  /** Every step that hands an action inputs. */
  const handed = [];
  for (const file of await readdir(dir)) {
    if (!/\.ya?ml$/.test(file)) continue;
    const doc = load(await readFile(join(dir, file), "utf8"));
    for (const [job, config] of Object.entries(doc?.jobs ?? {})) {
      const where = `${file} / ${job}`;
      // A job that can publish or push runs every action and install script with that
      // reach, so a tag someone can move and a dependency's install script are both code
      // that could publish as this package. The release job had both.
      if (writes(config.permissions ?? doc.permissions) && !config.uses) {
        for (const step of config.steps ?? []) {
          const ref = step.uses?.slice(step.uses.lastIndexOf("@") + 1);
          if (step.uses && !step.uses.startsWith("./") && !/^[0-9a-f]{40}$/.test(ref ?? "")) {
            problems.push(`${where}: ${step.uses} is not pinned to a commit`);
          }
          if (/\bnpm (?:ci|install)\b/.test(step.run ?? "") && !/--ignore-scripts/.test(step.run)) {
            problems.push(`${where}: "${step.run.trim()}" runs install scripts`);
          }
        }
      }
      for (const step of config.steps ?? []) {
        // A local action or workflow is in this repository, with no URL to fetch.
        if (!step.uses || step.uses.startsWith("./")) continue;
        const given = Object.keys(step.with ?? {});
        if (given.length > 0) handed.push({ where, step, given });
      }
    }
  }

  // Each action once, and all of them side by side. Most steps go to the same few.
  const actions = [...new Set(handed.map(({ step }) => step.uses))];
  const found = new Map(await Promise.all(actions.map(async (uses) => [uses, await read(uses)])));

  const checked = new Set();
  for (const { where, step, given } of handed) {
    const { inputs } = found.get(step.uses);
    if (inputs === undefined) continue;
    const unknown = given.filter((key) => !inputs.includes(key));
    if (unknown.length > 0) {
      problems.push(
        `${where} / "${step.name ?? step.uses}"\n` +
          `  passes ${unknown.map((k) => `\`${k}\``).join(", ")}, which ${step.uses} does not declare.\n` +
          `  It accepts: ${inputs.join(", ")}`,
      );
      continue;
    }
    checked.add(`${step.uses} — ${given.length} input${given.length === 1 ? "" : "s"}`);
  }

  if (problems.length > 0) {
    console.error("\n[tailess] workflow inputs do not match the actions they are given to:\n");
    for (const problem of problems) console.error(`${problem}\n`);
  }
  const unread = [...found].filter(([, { inputs }]) => inputs === undefined);
  if (unread.length > 0) {
    console.error(
      `\n[tailess] GitHub gave no action.yml for these, in ${WAITS.length + 1} tries over a minute:\n`,
    );
    for (const [uses, { answer }] of unread) console.error(`  ${uses} (${answer})`);
    console.error(
      "\nSo what they are given was not checked. After a 404, look at the commit or the tag. After\n" +
        "anything else the workflows may well be right: run the job again.\n",
    );
  }
  if (problems.length > 0 || unread.length > 0) return 1;

  console.log("[tailess] every workflow input is declared by the action it goes to:");
  for (const line of checked) console.log(`  ${line}`);
  return 0;
}

// Run, not imported by its test. Node gives a module's real path, and the one it was called by
// can lead through a link: compared as it is, the check would pass without having looked.
const called = process.argv[1];
if (called !== undefined && realpathSync(called) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
