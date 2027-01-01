import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Command } from "../../src/check/result.js";
import { parse, run } from "../../src/check/run.js";
import { clearCache } from "../../src/extract/collect.js";
import { clearReported } from "../../src/integration/report.js";
import { markerProperty } from "../../src/internal/marker.js";

/**
 * What each command answers under `--json`, whole and field by field.
 *
 * Scripts nobody here can see read these. So a field that goes, or comes to hold something
 * else, takes a major, and the number in `result.ts` goes up with it. A field that is new, or a
 * new value of `error` or `warning`, takes a minor and a line here. See the README's Versioning.
 */

let dir = "";

beforeEach(async () => {
  clearCache();
  clearReported();
  // In node_modules, so that `@import "tailwindcss"` resolves as in a project.
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-answers-"));
  // A repository of its own, so that nothing of this one's is read.
  await mkdir(join(dir, ".git"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

type Files = Record<string, string>;
type Answer = Record<string, unknown>;

/** What `tailess <line> --json` prints in a project of `files`, which has to be all it prints. */
async function answer(files: Files, line: string): Promise<Answer> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((text) => void out.push(String(text)));
  const options = parse([...line.split(" "), "--json"]);
  if (typeof options === "string") throw new Error(`${line} runs nothing`);
  const code = await run({ ...options, cwd: dir });
  expect(out).toHaveLength(1);
  const said = JSON.parse(out[0] as string) as Answer;
  expect(said.code).toBe(code);
  return said;
}

/** The four fields that every answer starts with, and then its own. */
const whole = (command: Command, code: 0 | 1 | 2, own: Answer): Answer => ({
  tailess: 1,
  command,
  ok: code === 0,
  code,
  ...own,
});

const text = expect.any(String);
const tailwind = `@import "tailwindcss";\n`;
const card = `import { ss } from "tailess";\nss({ md: "p-4" });\n`;
const app = { "src/app.css": tailwind, "src/Card.tsx": card };

const vite = (...plugins: string[]) =>
  `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\n` +
  `export default { plugins: [${plugins.join(", ")}] };\n`;
const wiredVite = { "vite.config.js": vite("tailess()", "tailwindcss()") };
const bareVite = { "vite.config.js": vite("tailwindcss()") };
const postcss = (...plugins: string[]) =>
  `export default { plugins: { ${plugins.map((name) => `"${name}": {}`).join(", ")} } };\n`;
const wiredPostcss = postcss("tailess/postcss", "@tailwindcss/postcss");
const barePostcss = postcss("@tailwindcss/postcss");
const latePostcss = postcss("@tailwindcss/postcss", "tailess/postcss");
const scripts = (all: Record<string, string>) => `${JSON.stringify({ scripts: all })}\n`;
const viteScripts = scripts({ build: "vite build" });
const rsbuild =
  `import { pluginTailwindcss } from "@rsbuild/plugin-tailwindcss";\n` +
  "export default { plugins: [pluginTailwindcss()] };\n";
/** A webpack config with these loaders, the last of which runs first. */
const webpack = (...loaders: string[]) =>
  `module.exports = { module: { rules: [{ use: [${loaders.join(", ")}] }] } };\n`;
/** postcss-loader, told this. */
const loader = (postcssOptions: string) =>
  `{ loader: "postcss-loader", options: { postcssOptions: { ${postcssOptions} } } }`;
const plugins = (...names: string[]) => loader(`plugins: ${JSON.stringify(names)}`);
/** A webpack project whose config names this PostCSS config. */
const named = (config: string) => ({
  "webpack.config.js": webpack(loader(`config: "./config/postcss.config.js"`)),
  "config/postcss.config.js": config,
});
/** One that takes its plugins from a module that is not here to be read. */
const unreadable = `import { plugins } from "./plugins.js";\nexport default { plugins };\n`;

type Case = [what: string, files: Files, line: string, code: 0 | 1 | 2, own: Answer];

describe("tailess check --json", () => {
  const checked = { checked: 1, files: 1, stylesheets: ["src/app.css"] };
  const passed = { ...checked, broken: [], diagnostics: [] };
  const lacking = [{ class: "md:p-4", files: ["src/Card.tsx"] }];
  const drift = { "src/app.css": `${tailwind}@theme { --breakpoint-md: initial; }\n` };

  const cases: Case[] = [
    ["every class has CSS", { ...app, ...wiredVite }, "check --content src", 0, passed],
    [
      "a class has none",
      { ...app, ...drift, ...wiredVite },
      "check --content src",
      1,
      {
        ...checked,
        broken: [{ class: "md:p-4", utility: "p-4", files: ["src/Card.tsx"] }],
        diagnostics: [{ kind: "theme-drift", file: "src/app.css", message: text }],
      },
    ],
    [
      "a class lacks the prefix that Tailwind is imported with",
      {
        ...wiredVite,
        "src/app.css": `@import "tailwindcss" prefix(tw);\n`,
        "src/Card.tsx": `import { configure, ss } from "tailess";\nconfigure({ prefix: "tw" });\nss({ md: "p-4" });\n`,
      },
      "check --content src",
      1,
      {
        ...checked,
        broken: [{ class: "md:p-4", utility: "tw:p-4", files: ["src/Card.tsx"], prefix: "tw" }],
        diagnostics: [],
      },
    ],
    [
      "no class to check",
      { ...app, "src/Card.tsx": "export const a = 1;\n" },
      "check --content src",
      0,
      { checked: 0, files: 1, diagnostics: [] },
    ],
    [
      "nothing calls the plugin",
      { ...app, ...bareVite },
      "check --content src",
      0,
      { ...passed, warning: "plugin-unwired" },
    ],
    [
      "nothing calls the plugin, under --strict",
      { ...app, ...bareVite },
      "check --content src --strict",
      1,
      { error: "plugin-unwired", checked: 0, found: 1, diagnostics: [] },
    ],
    [
      "something compiles Tailwind first",
      { ...app, "rsbuild.config.js": rsbuild },
      "check --content src",
      0,
      { ...passed, warning: "tailwind-before-postcss" },
    ],
    [
      "something compiles Tailwind first, under --strict",
      { ...app, "rsbuild.config.js": rsbuild },
      "check --content src --strict",
      1,
      {
        error: "tailwind-before-postcss",
        file: "rsbuild.config.js",
        checked: 0,
        found: 1,
        diagnostics: [],
      },
    ],
    [
      "no configure() names the prefix",
      { ...app, ...wiredVite, "src/app.css": `@import "tailwindcss" prefix(tw);\n` },
      "check --content src",
      1,
      {
        error: "unconfigured-prefix",
        prefix: "tw",
        stylesheet: "src/app.css",
        diagnostics: [{ kind: "unconfigured-prefix", file: "src/app.css", message: text }],
      },
    ],
    [
      "a list on disk lacks the class",
      {
        "package.json": scripts({ css: "tailwindcss -i src/app.css -o dist/app.css" }),
        "src/app.css": `${tailwind}@import "./tailess.css";\n`,
        "src/tailess.css": `@source inline("md:p-2");\n`,
        "src/Card.tsx": card,
      },
      "check --content src",
      0,
      {
        ...passed,
        warning: "list-out-of-date",
        stylesheet: "src/app.css",
        list: "src/tailess.css",
        missing: lacking,
      },
    ],
    [
      "Tailwind's CLI has no list at all, under --strict",
      { ...app, "package.json": scripts({ css: "tailwindcss -i src/app.css -o dist/app.css" }) },
      "check --content src --strict",
      1,
      { ...passed, error: "no-list", stylesheet: "src/app.css", missing: lacking },
    ],
    [
      "the build wrote no rule for the class",
      { ...app, ...wiredVite, "dist/app.css": ".p-4{padding:1rem}\n" },
      "check --content src --dist dist",
      1,
      { ...passed, dist: "dist", built: ["dist/app.css"], missing: lacking },
    ],
    [
      "the build wrote no CSS",
      { ...app, ...wiredVite, "dist/app.js": "" },
      "check --content src --dist dist",
      2,
      { error: "no-dist-css", dist: "dist" },
    ],
    [
      "an import leads nowhere",
      { ...app, ...wiredVite, "src/app.css": `${tailwind}@import "@/theme.css";\n` },
      "check --content src",
      2,
      {
        error: "unresolved-import",
        unresolved: [{ import: "@/theme.css", stylesheet: "src/app.css", fits: [] }],
        diagnostics: [],
      },
    ],
    [
      "no stylesheet imports Tailwind",
      { "src/Card.tsx": card },
      "check --content src",
      2,
      { error: "no-stylesheet", roots: ["src"] },
    ],
    [
      "none does, as far as it can tell",
      { "src/app.css": `@import "@/theme.css";\n`, "src/Card.tsx": card },
      "check --content src",
      2,
      {
        error: "no-stylesheet",
        roots: ["src"],
        unresolved: [{ import: "@/theme.css", stylesheet: "src/app.css", fits: [] }],
      },
    ],
    [
      "--css names no file",
      app,
      "check --content src --css src/none.css",
      2,
      { error: "no-stylesheet", css: "src/none.css" },
    ],
    [
      "the stylesheet has no utilities",
      { ...app, "src/plain.css": "a { color: red }\n" },
      "check --content src --css src/plain.css",
      2,
      { error: "no-utilities", stylesheets: ["src/plain.css"] },
    ],
    [
      "--content has nothing to read",
      { "app.css": tailwind, "src/notes.txt": "" },
      "check --content src --css app.css",
      2,
      { error: "no-files", roots: ["src"] },
    ],
  ];

  it.each(cases)("where %s", async (_, files, line, code, own) => {
    expect(await answer(files, line)).toEqual(whole("check", code, own));
  });

  it("has the fields that the README shows", async () => {
    const readme = await readFile("README.md", "utf8");
    const [, sample = ""] = /```json\n(\{\n {2}"tailess"[^`]*)```/.exec(readme) ?? [];
    /** What `value` is made of: the names in it, and the type of each. */
    const made = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(made)
        : value !== null && typeof value === "object"
          ? Object.fromEntries(Object.entries(value).map(([name, one]) => [name, made(one)]))
          : typeof value;
    const said = await answer({ ...app, ...drift, ...wiredVite }, "check --content src");
    expect(made(JSON.parse(sample))).toEqual(made(said));
    expect(JSON.parse(sample)).toMatchObject({ tailess: said.tailess, command: "check", code: 1 });
  });

  it("names the stylesheet that lacks the class, where another one has it", async () => {
    const page = (name: string) =>
      `<html><link rel="stylesheet" href="/src/${name}/app.css"></html>\n`;
    const area = (name: string, more = "") => ({
      [`${name}.html`]: page(name),
      [`src/${name}/app.css`]: `@import "tailwindcss" source(none);\n@source "./";\n${more}`,
    });
    const said = await answer(
      {
        ...wiredVite,
        ...area("site", "@theme { --breakpoint-md: initial; }\n"),
        ...area("admin"),
        "src/site/Card.tsx": card,
        "src/admin/List.tsx": `import { ss } from "tailess";\nss({ lg: "p-4" });\n`,
      },
      "check",
    );
    expect(said.broken).toEqual([
      {
        class: "md:p-4",
        utility: "p-4",
        files: ["src/site/Card.tsx"],
        stylesheet: "src/site/app.css",
      },
    ]);
  });
});

describe("tailess emit --json", () => {
  const cases: Case[] = [
    [
      "the list is printed",
      app,
      "emit --content src",
      0,
      { files: 1, classes: [{ class: "md:p-4", files: ["src/Card.tsx"] }] },
    ],
    [
      "the list goes to a file",
      app,
      "emit --content src --out list.json",
      0,
      { files: 1, classes: 1, out: "list.json" },
    ],
    [
      "there is nothing to read",
      { "src/notes.txt": "" },
      "emit --content src",
      2,
      { error: "no-files", roots: ["src"] },
    ],
  ];

  it.each(cases)("where %s", async (_, files, line, code, own) => {
    expect(await answer(files, line)).toEqual(whole("emit", code, own));
  });
});

const emitted = {
  "package.json": scripts({
    css: "tailess emit --content src --out src/tailess.css && tailwindcss -i src/app.css -o app.css",
  }),
  "src/app.css": `${tailwind}@import "./tailess.css";\n`,
  "src/tailess.css": `@source inline("md:p-4");\n`,
};
const list = { stylesheet: "src/app.css", list: "src/tailess.css", script: "css" };
const angular = `${JSON.stringify({
  projects: { app: { root: "", architect: { build: { builder: "@angular/build:application" } } } },
})}\n`;
/** A Vite config that init cannot add a plugin to: it has no list. */
const made = `import { make } from "vite-config";\nexport default make();\n`;

describe("tailess doctor --json", () => {
  const onVite = { host: "vite", file: "vite.config.js" };
  const onPostcss = { host: "postcss", file: "postcss.config.js" };
  const onWebpack = { host: "webpack", file: "webpack.config.js" };
  const onNamed = { through: "config/postcss.config.js" };
  const preset = {
    "node_modules/@acme/preset/package.json": `{ "type": "module", "main": "./index.js", "dependencies": { "tailess": "*" } }\n`,
    "vite.config.js": `import preset from "@acme/preset";\nexport default { plugins: [preset()] };\n`,
  };
  const apart = `module.exports.module.rules.push({ use: ["@tailwindcss/webpack"] });\n`;

  const cases: Case[] = [
    ["there is no config", {}, "doctor", 2, { error: "no-config" }],
    ["the plugin is there", wiredVite, "doctor", 0, { ...onVite, wired: true }],
    [
      "it is in a module of the project's",
      {
        "plugins.js": `import tailess from "tailess/vite";\nimport tailwindcss from "@tailwindcss/vite";\nexport const plugins = [tailess(), tailwindcss()];\n`,
        "vite.config.js": `import { plugins } from "./plugins.js";\nexport default { plugins };\n`,
      },
      "doctor",
      0,
      { ...onVite, wired: true, via: "plugins.js" },
    ],
    [
      "it is in a package",
      {
        ...preset,
        "node_modules/@acme/preset/index.js": `import tailess from "tailess/vite";\nimport tailwindcss from "@tailwindcss/vite";\nexport default () => [tailess(), tailwindcss()];\n`,
      },
      "doctor",
      0,
      { ...onVite, wired: true, via: "@acme/preset" },
    ],
    ["it is not", bareVite, "doctor", 1, { ...onVite, wired: false, fixable: true }],
    [
      "nothing loads Tailwind either",
      { "vite.config.js": "export default { plugins: [] };\n" },
      "doctor",
      1,
      { ...onVite, wired: false, fixable: true, tailwind: false },
    ],
    [
      "it cannot tell",
      { "vite.config.js": unreadable },
      "doctor",
      0,
      { ...onVite, wired: null, unread: "./plugins.js" },
    ],
    [
      "it cannot tell what a package does",
      preset,
      "doctor",
      0,
      { ...onVite, wired: null, unread: "@acme/preset" },
    ],
    [
      "PostCSS has it, in a Vite project",
      {
        "package.json": viteScripts,
        "vite.config.js": "export default { plugins: [] };\n",
        "postcss.config.js": wiredPostcss,
      },
      "doctor",
      0,
      {
        ...onVite,
        wired: true,
        via: "postcss.config.js",
        through: "postcss.config.js",
        newFiles: false,
        fixable: true,
      },
    ],
    [
      "PostCSS has it, and it cannot tell whether Vite does",
      {
        "package.json": viteScripts,
        "vite.config.js": unreadable,
        "postcss.config.js": wiredPostcss,
      },
      "doctor",
      0,
      {
        ...onVite,
        wired: true,
        via: "postcss.config.js",
        through: "postcss.config.js",
        newFiles: null,
        unread: "./plugins.js",
        fixable: false,
      },
    ],
    [
      "it comes after Tailwind",
      { "postcss.config.js": latePostcss },
      "doctor",
      1,
      { ...onPostcss, wired: false, order: "tailwind-first", fixable: false },
    ],
    [
      "it comes after Tailwind, in a Vite project",
      {
        "package.json": viteScripts,
        "vite.config.js": "export default { plugins: [] };\n",
        "postcss.config.js": latePostcss,
      },
      "doctor",
      1,
      {
        ...onVite,
        wired: false,
        through: "postcss.config.js",
        order: "tailwind-first",
        fixable: true,
      },
    ],
    ["tailess emit writes the list", emitted, "doctor", 0, { wired: false, emitted: list }],
    [
      "tailess emit writes the list, beside a config without the plugin",
      { ...emitted, ...bareVite },
      "doctor",
      0,
      { ...onVite, wired: false, emitted: list },
    ],
    [
      "tailess emit wrote the list, and no script does",
      { ...emitted, "package.json": "{}\n", "src/tailess.css": `:root { ${markerProperty}:1 }\n` },
      "doctor",
      0,
      { wired: false, emitted: { stylesheet: "src/app.css", list: "src/tailess.css" } },
    ],
    [
      "Tailwind's CLI has no list",
      { ...app, "package.json": scripts({ css: "tailwindcss -i src/app.css -o app.css" }) },
      "doctor",
      1,
      {
        wired: false,
        compiles: "@tailwindcss/cli",
        script: "css",
        stylesheet: "src/app.css",
      },
    ],
    [
      "Tailwind's CLI has no list, beside a config that nothing reads",
      {
        ...app,
        "package.json": scripts({ css: "tailwindcss -i src/app.css -o app.css" }),
        "postcss.config.js": wiredPostcss,
      },
      "doctor",
      1,
      {
        ...onPostcss,
        wired: false,
        compiles: "@tailwindcss/cli",
        script: "css",
        stylesheet: "src/app.css",
      },
    ],
    [
      "Rsbuild's plugin compiles Tailwind first",
      { "rsbuild.config.js": rsbuild, "postcss.config.js": wiredPostcss },
      "doctor",
      1,
      {
        host: "rsbuild",
        file: "rsbuild.config.js",
        wired: false,
        compiles: "@rsbuild/plugin-tailwindcss",
        through: "postcss.config.js",
      },
    ],
    [
      "webpack's loader compiles Tailwind first",
      { "webpack.config.js": webpack(plugins("tailess/postcss"), `"@tailwindcss/webpack"`) },
      "doctor",
      1,
      { ...onWebpack, wired: false, compiles: "@tailwindcss/webpack" },
    ],
    [
      "webpack's loader compiles Tailwind after it",
      {
        "webpack.config.js": webpack(`"@tailwindcss/webpack"`, `"postcss-loader"`),
        "postcss.config.js": postcss("tailess/postcss"),
      },
      "doctor",
      0,
      { ...onPostcss, wired: true, compiles: "@tailwindcss/webpack" },
    ],
    [
      "webpack's own list has it",
      { "webpack.config.js": webpack(plugins("tailess/postcss", "@tailwindcss/postcss")) },
      "doctor",
      0,
      { ...onWebpack, wired: true },
    ],
    [
      "webpack's own list has it, and nothing loads Tailwind",
      { "webpack.config.js": webpack(plugins("tailess/postcss")) },
      "doctor",
      0,
      { ...onWebpack, wired: true, tailwind: false },
    ],
    [
      "webpack's own list has it, in a module of the project's",
      {
        "webpack.config.js": webpack(loader(`plugins: require("./plugins.js")`)),
        "plugins.js": `module.exports = ["tailess/postcss", "@tailwindcss/postcss"];\n`,
      },
      "doctor",
      0,
      { ...onWebpack, wired: true, via: "plugins.js" },
    ],
    [
      "webpack's own list has it, and another rule compiles Tailwind",
      { "webpack.config.js": `${webpack(plugins("tailess/postcss"))}${apart}` },
      "doctor",
      0,
      { ...onWebpack, wired: true, compiles: "@tailwindcss/webpack" },
    ],
    [
      "webpack's own list does not, and another rule compiles Tailwind",
      { "webpack.config.js": `${webpack(plugins("autoprefixer"))}${apart}` },
      "doctor",
      1,
      { ...onWebpack, wired: false, compiles: "@tailwindcss/webpack" },
    ],
    [
      "webpack's own list does not",
      { "webpack.config.js": webpack(plugins("@tailwindcss/postcss")) },
      "doctor",
      1,
      { ...onWebpack, wired: false },
    ],
    [
      "webpack's own list has it after Tailwind",
      { "webpack.config.js": webpack(plugins("@tailwindcss/postcss", "tailess/postcss")) },
      "doctor",
      1,
      { ...onWebpack, wired: false, order: "tailwind-first" },
    ],
    [
      "webpack's own list is out of sight",
      { "webpack.config.js": webpack(loader(`plugins: require("./plugins.js")`)) },
      "doctor",
      0,
      { ...onWebpack, wired: null, unread: "./plugins.js" },
    ],
    [
      "the PostCSS config that webpack's names has it",
      named(wiredPostcss),
      "doctor",
      0,
      { ...onWebpack, wired: true, ...onNamed },
    ],
    [
      "the PostCSS config that webpack's names does not",
      named(barePostcss),
      "doctor",
      1,
      { ...onWebpack, wired: false, ...onNamed },
    ],
    [
      "the PostCSS config that webpack's names has it after Tailwind",
      named(latePostcss),
      "doctor",
      1,
      { ...onWebpack, wired: false, order: "tailwind-first", ...onNamed },
    ],
    [
      "the PostCSS config that webpack's names is out of sight",
      named(unreadable),
      "doctor",
      0,
      { ...onWebpack, wired: null, unread: "./plugins.js", ...onNamed },
    ],
    [
      "Rspack's own list does not",
      { "rspack.config.js": webpack(plugins("@tailwindcss/postcss")) },
      "doctor",
      1,
      { host: "rspack", file: "rspack.config.js", wired: false },
    ],
    [
      "Next.js has no PostCSS config",
      { "next.config.js": "module.exports = {};\n" },
      "doctor",
      1,
      { host: "next", file: "next.config.js", wired: false },
    ],
    [
      "Angular has no PostCSS config",
      { "angular.json": angular },
      "doctor",
      1,
      { host: "angular", file: "angular.json", wired: false },
    ],
  ];

  it.each(cases)("where %s", async (_, files, line, code, own) => {
    expect(await answer(files, line)).toEqual(whole("doctor", code, own));
  });
});

describe("tailess init --json", () => {
  const cases: Case[] = [
    ["there is no config", {}, "init", 2, { error: "no-config" }],
    [
      "it shows the edit",
      bareVite,
      "init",
      0,
      { file: "vite.config.js", written: false, diff: text },
    ],
    [
      "it writes the edit",
      bareVite,
      "init --write",
      0,
      { file: "vite.config.js", written: true, diff: text },
    ],
    [
      "nothing loads Tailwind either",
      { "vite.config.js": "export default { plugins: [] };\n" },
      "init --write",
      0,
      { file: "vite.config.js", written: true, diff: text, tailwind: false },
    ],
    [
      "the plugin is there",
      wiredVite,
      "init --write",
      0,
      { file: "vite.config.js", wired: true, written: false },
    ],
    [
      "PostCSS has it, and the Vite config is one it cannot edit",
      {
        "package.json": viteScripts,
        "vite.config.js": made,
        "postcss.config.js": wiredPostcss,
      },
      "init --write",
      0,
      { file: "vite.config.js", wired: true, written: false },
    ],
    [
      "PostCSS has it, and it cannot tell whether Vite does",
      {
        "package.json": viteScripts,
        "vite.config.js": unreadable,
        "postcss.config.js": wiredPostcss,
      },
      "init --write",
      0,
      { file: "vite.config.js", wired: true, written: false, unread: "./plugins.js" },
    ],
    [
      "webpack's own list has it",
      { "webpack.config.js": webpack(plugins("tailess/postcss", "@tailwindcss/postcss")) },
      "init --write",
      0,
      { host: "webpack", file: "webpack.config.js", wired: true, written: false },
    ],
    [
      "tailess emit writes the list",
      emitted,
      "init --write",
      0,
      { wired: false, written: false, emitted: list },
    ],
    [
      "tailess emit writes the list, beside a config without the plugin",
      { ...emitted, ...bareVite },
      "init --write",
      0,
      { file: "vite.config.js", wired: false, written: false, emitted: list },
    ],
    [
      "something compiles Tailwind first",
      { "rsbuild.config.js": rsbuild },
      "init --write",
      1,
      {
        host: "rsbuild",
        file: "rsbuild.config.js",
        wired: false,
        compiles: "@rsbuild/plugin-tailwindcss",
        written: false,
      },
    ],
    [
      "it cannot tell",
      { "vite.config.js": unreadable },
      "init --write",
      2,
      { error: "not-editable", file: "vite.config.js", unread: "./plugins.js" },
    ],
    [
      "the config is not code",
      { ".postcssrc.json": `{ "plugins": { "@tailwindcss/postcss": {} } }\n` },
      "init --write",
      2,
      { error: "not-editable", file: ".postcssrc.json" },
    ],
    [
      "the config is a bundler's own",
      { "webpack.config.js": webpack(plugins("@tailwindcss/postcss")) },
      "init --write",
      2,
      { error: "not-editable", host: "webpack", file: "webpack.config.js" },
    ],
    [
      "Vite cannot parse what it would write",
      {
        ...bareVite,
        "node_modules/vite/package.json": `{ "main": "index.js", "type": "module" }\n`,
        "node_modules/vite/index.js":
          "export const parseSync = (_, text) =>\n" +
          `  ({ errors: text.includes("tailess()") ? [{ message: "no" }] : [] });\n`,
      },
      "init --write",
      2,
      { error: "not-editable", file: "vite.config.js", reason: "no" },
    ],
    [
      "it comes after Tailwind",
      { "postcss.config.js": latePostcss },
      "init --write",
      2,
      { error: "misordered", file: "postcss.config.js" },
    ],
  ];

  it.each(cases)("where %s", async (_, files, line, code, own) => {
    expect(await answer(files, line)).toEqual(whole("init", code, own));
  });
});
