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
