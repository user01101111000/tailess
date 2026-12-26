import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../scripts/check-actions.mjs";

/**
 * The check that a workflow hands an action only inputs it declares. What those are is
 * GitHub's to say, and a release waits for this check: so a bad minute at GitHub must not
 * fail it, and must not be told as a mistake in a workflow when it lasts.
 */
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const DECLARES = "inputs:\n  node-version:\n  cache:\n";

type Step = Record<string, unknown>;

let dir = "";
let asked: string[] = [];
let waited: number[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tailess-actions-"));
  asked = [];
  waited = [];
  // Each wait is over at once, and kept to be counted.
  vi.stubGlobal("setTimeout", (done: () => void, ms: number) => {
    waited.push(ms);
    queueMicrotask(done);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

/** GitHub's answer to each request in turn: a file's text, a status, or an error to throw. */
function github(answer: (path: string, nth: number) => string | number | Error): void {
  vi.stubGlobal("fetch", async (url: string) => {
    const path = url.replace("https://raw.githubusercontent.com/", "");
    asked.push(path);
    const given = answer(path, asked.length);
    if (given instanceof Error) throw given;
    return typeof given === "number" ? new Response("", { status: given }) : new Response(given);
  });
}

/** A workflow of one job. YAML reads JSON as it is. */
const workflow = (file: string, steps: Step[], permissions?: Record<string, string>) =>
  writeFile(join(dir, file), JSON.stringify({ permissions, jobs: { build: { steps } } }));

/** Run the check over `dir`, and return its exit code with everything it printed. */
async function check(): Promise<{ code: number; said: string }> {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line) => void lines.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line) => void lines.push(String(line)));
  return { code: await main(dir), said: lines.join("\n") };
}

const node = (given: Step = { "node-version": 20 }): Step => ({
  uses: "actions/setup-node@v7",
  with: given,
});

describe("the inputs a step hands to an action", () => {
  it("pass when the action declares them", async () => {
    github(() => DECLARES);
    await workflow("ci.yml", [node({ "node-version": 20, cache: "npm" }), { run: "npm ci" }]);
    const { code, said } = await check();
    expect(code).toBe(0);
    expect(said).toContain("actions/setup-node@v7 — 2 inputs");
  });

  it("fail when it does not, beside the ones it takes", async () => {
    github(() => DECLARES);
    await workflow("ci.yml", [node({ "node-version": 20, publish: "npm run release" })]);
    const { code, said } = await check();
    expect(code).toBe(1);
    expect(said).toContain("ci.yml / build");
    expect(said).toContain("passes `publish`, which actions/setup-node@v7 does not declare");
    expect(said).toContain("It accepts: node-version, cache");
  });

  it("are read from the folder and the file name the action has", async () => {
    github((path) => (path.endsWith("/action.yaml") ? DECLARES : 404));
    await workflow("ci.yml", [{ uses: "owner/repo/sub/path@v1", with: { cache: "npm" } }]);
    expect((await check()).code).toBe(0);
    expect(asked).toEqual([
      "owner/repo/v1/sub/path/action.yml",
      "owner/repo/v1/sub/path/action.yaml",
    ]);
    expect(waited).toEqual([]);
  });

  it("are asked for once an action, however many steps go to it", async () => {
    github(() => DECLARES);
    await workflow("ci.yml", [node(), node({ cache: "npm" }), { uses: "actions/checkout@v7" }]);
    await workflow("release.yml", [node(), { uses: "./.github/actions/own", with: { a: 1 } }]);
    expect((await check()).code).toBe(0);
    expect(asked).toEqual(["actions/setup-node/v7/action.yml"]);
  });
});

describe("a file GitHub does not give", () => {
  const refused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });

  it("is asked for again, whatever came back", async () => {
    const before = [503, refused, 429, 404, 404, "inputs: {"];
    github((_path, nth) => before[nth - 1] ?? DECLARES);
    await workflow("ci.yml", [node()]);
    const { code, said } = await check();
    expect(code).toBe(0);
    expect(said).not.toContain("GitHub");
    // The second 404 is the other file name's, in the same try.
    expect(asked).toHaveLength(before.length + 1);
    expect(waited).toHaveLength(before.length - 1);
  });

  it.each([
    ["HTTP 503", 503],
    ["ECONNRESET", refused],
  ])("fails the check after a minute as what it is: %s", async (answer, given) => {
    github(() => given);
    await workflow("ci.yml", [node()]);
    const { code, said } = await check();
    expect(code).toBe(1);
    expect(waited.reduce((sum, ms) => sum + ms, 0)).toBe(60_000);
    expect(asked).toHaveLength(waited.length + 1);
    expect(said).toContain(`in ${asked.length} tries`);
    expect(said).toContain(`actions/setup-node@v7 (${answer})`);
    expect(said).toContain("run the job again");
    expect(said).not.toContain("do not match");
  });

  it("hides no mistake in what could be read", async () => {
    github((path) => (path.startsWith("actions/setup-node/") ? DECLARES : 503));
    await workflow("ci.yml", [node({ nodes: 20 }), { uses: "owner/repo@v1", with: { a: 1 } }]);
    const { code, said } = await check();
    expect(code).toBe(1);
    expect(said).toContain("passes `nodes`, which actions/setup-node@v7 does not declare");
    expect(said).toContain("owner/repo@v1 (HTTP 503)");
  });
});

describe("a job that can write", () => {
  const steps = [{ uses: "actions/checkout@v7" }, { run: "npm ci" }];

  it("pins its actions to a commit, and runs no install script", async () => {
    github(() => DECLARES);
    await workflow("release.yml", steps, { contents: "write" });
    const { code, said } = await check();
    expect(code).toBe(1);
    expect(said).toContain("release.yml / build: actions/checkout@v7 is not pinned to a commit");
    expect(said).toContain('release.yml / build: "npm ci" runs install scripts');
  });

  it("passes once it does, and so does one that only reads", async () => {
    github(() => DECLARES);
    const pinned = [{ uses: `actions/checkout@${COMMIT}` }, { run: "npm ci --ignore-scripts" }];
    await workflow("release.yml", pinned, { contents: "write" });
    await workflow("ci.yml", steps, { contents: "read" });
    expect((await check()).code).toBe(0);
  });
});
