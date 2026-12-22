import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

const release = load(
  readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"),
) as Record<
  string,
  // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow file
  any
>;

describe("when it publishes", () => {
  type Need = { result: string; outputs?: Record<string, string> };

  /**
   * Whether GitHub runs a job, by its `if:`. Only what the two conditions below use: `needs`,
   * `cancelled()`, and the `success()` GitHub adds to an `if:` with no such function in it.
   */
  function runs(name: string, needs: Record<string, Need>, cancelled: boolean): boolean {
    const written = String(release.jobs[name].if).replace(/^\$\{\{|\}\}$/g, "");
    if (!/\b(success|failure|cancelled|always)\(\)/.test(written)) {
      if (Object.values(needs).some((need) => need.result !== "success")) return false;
    }
    const js = written
      .replace(/([!=])=/g, "$1==")
      .replace(/\.([A-Za-z_][\w-]*)/g, (_, key: string) => `?.[${JSON.stringify(key)}]`);
    return Boolean(new Function("needs", "cancelled", `return ${js}`)(needs, () => cancelled));
  }

  const passed = { result: "success" };
  const skipped = { result: "skipped" };
  const said = (answer: string) => ({ ...passed, outputs: { "without-macos": answer } });

  // GitHub's word for the result of a CI whose macOS job never got a runner. Its documentation
  // lists only success, failure, cancelled and skipped.
  const dropped = { result: "abandoned" };
  const failed = { result: "failure" };

  it("asks the gate only when CI did not pass", () => {
    expect(runs("gate", { ci: passed }, false)).toBe(false);
    for (const ci of [dropped, failed, { result: "cancelled" }]) {
      expect(runs("gate", { ci }, false)).toBe(true);
    }
  });

  it.each<[string, Need, Need, boolean]>([
    ["CI passed, and nothing asked the gate", passed, skipped, true],
    ["GitHub had no Mac, and the gate said so", dropped, said("true"), true],
    ["the gate said to wait", dropped, said("false"), false],
    ["a CI job failed", failed, said("false"), false],
    ["the gate itself failed", dropped, failed, false],
    ["the gate never ran", dropped, skipped, false],
  ])("%s", (_, ci, gate, publishes) => {
    expect(runs("release", { ci, gate }, false)).toBe(publishes);
  });

  it("never does in a run someone cancelled", () => {
    expect(runs("gate", { ci: dropped }, true)).toBe(false);
    expect(runs("release", { ci: passed, gate: skipped }, true)).toBe(false);
    expect(runs("release", { ci: dropped, gate: said("true") }, true)).toBe(false);
  });

  it("waits for CI and for the gate's answer", () => {
    expect(release.jobs.gate.needs).toBe("ci");
    expect(release.jobs.release.needs).toEqual(["ci", "gate"]);
  });

  it("gets that answer from the step that asks", () => {
    const { gate } = release.jobs;
    const step = gate.steps.find((each: { run?: string }) => each.run !== undefined);
    expect(step.run).toBe("node scripts/release-watch.mjs gate");
    expect(gate.outputs).toEqual({
      "without-macos": `\${{ steps.${step.id}.outputs.without-macos }}`,
    });
  });

  // The workflow's own permissions are what the publish needs, and a job without any of its
  // own would get all of them.
  it("lets the gate read, and nothing else", () => {
    expect(release.jobs.gate.permissions).toEqual({
      actions: "read",
      checks: "read",
      contents: "read",
    });
  });
});

describe("the job that publishes to npm", () => {
  const job = release.jobs.release;

  // npm trades the job's OIDC token for one that can publish, and needs this to ask for it.
  it("can ask for an OIDC token", () => {
    expect((job.permissions ?? release.permissions)["id-token"]).toBe("write");
  });

  // A stored npm token beside the OIDC exchange is what every version up to 0.23.0 went out
  // on: npm falls back to it without a word when the exchange fails, so a trusted publisher
  // that matched nothing looked like one that worked. With no token, it fails the publish.
  it("has no npm token to fall back on", () => {
    const secrets = [...JSON.stringify(release).matchAll(/\$\{\{\s*secrets\.(\w+)/g)].map(
      ([, name]) => name,
    );
    expect(new Set(secrets)).toEqual(new Set(["GITHUB_TOKEN"]));
    for (const step of job.steps) {
      expect(Object.keys(step.env ?? {})).not.toContain("NODE_AUTH_TOKEN");
      expect(Object.keys(step.env ?? {})).not.toContain("NPM_TOKEN");
    }
  });
});
