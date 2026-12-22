import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import postcss from "postcss";
import { describe, expect, it } from "vitest";
import { builds } from "../scripts/expected-css.mjs";
import { collect } from "../src/extract/collect.js";
import { hasRule } from "./helpers/css.js";

/**
 * CI builds the apps in `examples/` and looks in the stylesheet for the classes tailess
 * builds. That proves something only for a class Tailwind would not have found by itself,
 * and Tailwind reads every text file under an app's folder: a script, a README, a comment,
 * package.json. The scripts that listed those classes were in that folder, so they supplied
 * what they looked for. The consumer's passed with the design system's stylesheet not
 * imported at all.
 *
 * So each folder is compiled here with Tailwind alone. What it styles by itself, no check
 * in CI may count as tailess's work.
 */
const root = join(import.meta.dirname, "..");

/** What Tailwind writes for a folder with no tailess: every class it finds there itself. */
async function tailwindAlone(app: string): Promise<string> {
  const base = join(root, app);
  const { css } = await postcss([tailwindcss({ base, optimize: false })]).process(
    '@import "tailwindcss";',
    { from: join(base, "tailwind-alone.css") },
  );
  return css;
}

const folders = (dir: string): string[] =>
  existsSync(join(root, dir))
    ? readdirSync(join(root, dir), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${dir}/${entry.name}`)
    : [];

/** Every app and package under `examples/`, a monorepo's workspaces included. */
const apps = folders("examples")
  .flatMap((dir) => [dir, ...folders(`${dir}/apps`), ...folders(`${dir}/packages`)])
  .filter((dir) => existsSync(join(root, dir, "package.json")));

/** The ones that run `tailess check`, with what the command says. */
const gates = apps.flatMap((app) => {
  const { scripts } = JSON.parse(readFileSync(join(root, app, "package.json"), "utf8"));
  const command = /tailess check [^&]*/.exec(scripts?.check ?? "")?.[0];
  if (command === undefined) return [];
  return {
    app,
    command,
    content: (/--content (\S+)/.exec(command)?.[1] ?? ".").split(","),
    // The dev server probe names one class the app builds, and so hands it to Tailwind.
    named: /--expect (\S+)/.exec(scripts.smoke ?? "")?.[1],
  };
});

describe("the classes CI looks for in a build", () => {
  const listed = Object.entries(builds).flatMap(([name, { app, built, shared = [] }]) =>
    app === undefined ? [] : [{ name, app, classes: [...built, ...shared] }],
  );

  it.each(listed)("$name: Tailwind finds none of them by itself", async ({ app, classes }) => {
    const css = await tailwindAlone(app);
    expect(classes.filter((cls) => hasRule(css, cls))).toEqual([]);
  });
});

describe("an example's own gate", () => {
  it("is there to look at", () => {
    expect(gates.length).toBeGreaterThan(5);
  });

  it.each(gates)("$app: reads what the build wrote", ({ command }) => {
    // Without --dist it compiles the stylesheet itself, and passes a build that lost the list.
    expect(command).toMatch(/ --dist \S/);
  });

  it.each(gates)("$app: asks for classes only tailess brings", async ({ app, content, named }) => {
    const { classes } = await collect({ roots: content.map((path) => join(root, app, path)) });
    const css = await tailwindAlone(app);
    const alone = classes.filter((cls) => hasRule(css, cls));
    // The one the probe names, which also shows that a class written down there is found.
    expect(alone).toEqual(named === undefined ? [] : [named]);
    expect(classes.length).toBeGreaterThan(alone.length);
  });
});
