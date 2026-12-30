import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../src/check/run.js";
import { clearCache } from "../../src/extract/collect.js";
import { clearReported } from "../../src/integration/report.js";

/**
 * A build that runs no plugin has the list in a file, and `check` used to compile the
 * stylesheet with the list it had just read from the source instead. So a file written
 * before the last class was, or an empty one, passed `--strict` while Tailwind's CLI gave
 * the class no rule. The answers come from such projects, built for real with Tailwind's
 * CLI, Vite and webpack.
 */

let dir = "";

beforeEach(async () => {
  clearCache();
  clearReported();
  // Inside node_modules so `@import "tailwindcss"` resolves the way it would in a real
  // project. A repository of its own, as a real one is: git ignores the folder, and with it
  // Tailwind's own scan would, and this repository has workflows that run `tailess emit`.
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-list-"));
  await mkdir(join(dir, ".git"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Files by path. `undefined` leaves one out of a project that has it. */
type Files = Record<string, string | undefined>;

async function project(files: Files): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    if (text === undefined) continue;
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
}

/** Run `check` in the project, returning its exit code and what it printed. */
async function check(extra: Partial<Parameters<typeof run>[0]> = {}) {
  const out: string[] = [];
  for (const level of ["log", "error", "warn"] as const) {
    vi.spyOn(console, level).mockImplementation((m) => void out.push(String(m)));
  }
  const code = await run({
    command: "check",
    content: ["src"],
    css: undefined,
    dist: undefined,
    cwd: dir,
    strict: false,
    extensions: [],
    ignore: [],
    json: false,
    max: 20,
    out: undefined,
    watch: false,
    write: false,
    ...extra,
  });
  vi.restoreAllMocks();
  return { code, output: out.join("\n") };
}

const cli = "tailwindcss -i src/app.css -o dist/app.css";
const emit = "tailess emit --content src --out src/tailess.css";
const scripts = (commands: Record<string, string>, more: object = {}) =>
  JSON.stringify({ name: "app", scripts: commands, ...more });

/** What `tailess emit` writes for `classes`. */
const list = (...classes: string[]) =>
  `:root{--tailess:1}\n${classes.map((cls) => `@source inline("${cls}");\n`).join("")}`;

const bare = `@import "tailwindcss";\n`;
const withList = `${bare}@import "./tailess.css";\n`;

/** The README's setup for Tailwind's CLI, with a list from before `lg:p-8` was written. */
const stale: Files = {
  "package.json": scripts({ css: cli }),
  "src/app.css": withList,
  "src/tailess.css": list("md:p-4"),
  "src/page.ts": `import { ss } from "tailess";\nss({ md: "p-4", lg: "p-8" });\n`,
};

const vite = (plugins: string) =>
  `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\nexport default { plugins: [${plugins}] };\n`;
const postcss = (...plugins: string[]) =>
  `export default { plugins: { ${plugins.map((name) => `"${name}": {}`).join(", ")} } };\n`;

describe("a list on disk that lacks a class", () => {
  const lacking: Array<[what: string, files: Files, of2?: number]> = [
    ["written before the class was", stale],
    ["that is empty", { ...stale, "src/tailess.css": "" }, 2],
    [
      "that a script only keeps up to date beside a dev server",
      { ...stale, "package.json": scripts({ css: cli, list: `${emit} --watch` }) },
    ],
    [
      "that a Procfile only keeps up to date beside a dev server",
      { ...stale, "Procfile.dev": `css: npx ${emit} --watch\nweb: npx ${cli} --watch=always\n` },
    ],
    [
      "that no script writes, though one writes another file",
      {
        ...stale,
        "package.json": scripts({
          css: `${emit.replace("src/tailess", "src/gen/list")} && ${cli}`,
        }),
      },
    ],
    [
      "imported by a stylesheet the entry imports",
      {
        ...stale,
        "src/app.css": `${bare}@import "./styles/index.css";\n`,
        "src/styles/index.css": `@import "../tailess.css";\n`,
      },
    ],
    ["imported with no extension", { ...stale, "src/app.css": `${bare}@import "./tailess";\n` }],
    [
      "imported with no extension by a name that has a dot",
      {
        ...stale,
        "src/app.css": `${bare}@import "./ui.theme";\n`,
        "src/ui.theme.css": `@import "./tailess.css";\n`,
      },
    ],
    [
      "in a Vite project that does not call tailess()",
      { ...stale, "package.json": undefined, "vite.config.ts": vite("tailwindcss()") },
    ],
    [
      "imported by an alias, in a Vite project that does not call tailess()",
      {
        ...stale,
        "package.json": "{}",
        "vite.config.ts": vite("tailwindcss()"),
        "src/app.css": `${bare}@import "@/tailess.css";\n`,
      },
    ],
    [
      "beside a tailess/postcss that runs after a bundler's plugin has compiled Tailwind",
      {
        ...stale,
        "package.json": undefined,
        "postcss.config.mjs": postcss("tailess/postcss", "@tailwindcss/postcss"),
        "rsbuild.config.ts": `import { pluginTailwindcss } from "@rsbuild/plugin-tailwindcss";\nexport default { plugins: [pluginTailwindcss()] };\n`,
      },
    ],
    [
      "beside a PostCSS config, which Tailwind's CLI never reads",
      { ...stale, "postcss.config.mjs": postcss("tailess/postcss", "@tailwindcss/postcss") },
    ],
    [
      "beside a webpack config that no module gives the stylesheet to",
      {
        ...stale,
        "webpack.config.js": `module.exports = { module: { rules: [{ use: [{ loader: "postcss-loader", options: { postcssOptions: { plugins: ["tailess/postcss", "@tailwindcss/postcss"] } } }] }] } };\n`,
      },
    ],
    [
      "that is written in full where the stylesheet keeps Tailwind from looking",
      {
        ...stale,
        "src/app.css": withList.replace(`"tailwindcss"`, `"tailwindcss" source(none)`),
        "index.html": `<p class="lg:p-8"></p>`,
      },
    ],
  ];

  it.each(lacking)("is reported, and fails --strict: one %s", async (_, files, missing = 1) => {
    await project(files);
    const strict = await check({ strict: true });
    const found = `${missing} of 2 classes that compile here are not in src/tailess.css`;
    expect(strict.output).toContain(`${found}, the list src/app.css imports:`);
    expect(strict.output).toContain("  lg:p-8\n    src/page.ts");
    expect(strict.output).toContain(`\n  ${emit}\n`);
    expect(strict.output).not.toContain("every one has CSS");
    expect(strict.code).toBe(1);

    // Without --strict, what this reads out of the project's files is printed and no more,
    // as the guess that no config calls the plugin is.
    const loose = await check();
    expect(loose.output).toContain(found);
    expect(loose.output).not.toContain("every one has CSS");
    expect(loose.code).toBe(0);
  });

  const none: Array<[what: string, files: Files]> = [
    ["that imports none", { ...stale, "src/app.css": bare, "src/tailess.css": undefined }],
    [
      "whose script writes one that nothing imports",
      {
        ...stale,
        "package.json": scripts({ css: `${emit} && ${cli}` }),
        "src/app.css": bare,
      },
    ],
  ];

  it.each(none)("is reported for a stylesheet Tailwind's CLI compiles %s", async (_, files) => {
    await project(files);
    const { code, output } = await check({ strict: true });
    expect(output).toContain(
      "2 of 2 classes that compile here have no rule in what src/app.css compiles to on its own",
    );
    expect(output).toContain(`The "css" script compiles it with Tailwind's CLI`);
    expect(output).toContain(`\n  ${emit}\n`);
    expect(output).toContain(`@import "./tailess.css";`);
    expect(code).toBe(1);
  });

  it("names the stylesheet the script does, and not one it imports", async () => {
    await project({
      ...stale,
      "src/app.css": `@import "./base.css";\n`,
      "src/base.css": bare,
      "postcss.config.mjs": postcss("tailess/postcss", "@tailwindcss/postcss"),
    });
    const { code, output } = await check({ strict: true });
    expect(output).toContain("have no rule in what src/app.css compiles to on its own");
    expect(output).not.toContain("src/base.css");
    expect(code).toBe(1);
  });

  it("names the script that writes the list with --watch, which no build runs", async () => {
    await project({ ...stale, "package.json": scripts({ css: cli, dev: `${emit} --watch` }) });
    const { output } = await check({ strict: true });
    expect(output).toContain(`("dev" does, with --watch, beside a dev server)`);
    await project(stale);
    expect((await check({ strict: true })).output).not.toContain("--watch");
  });

  it.each([
    [1, "npx @tailwindcss/cli@latest --input ./src/app.css --output dist/app.css --minify"],
    [1, "tailwindcss --input=src/app.css > dist/app.css"],
    [1, "NODE_ENV=production ./node_modules/.bin/tailwindcss build -i 'src/app.css'"],
    [1, "./tailwindcss-linux-x64 -i src/app.css -o dist/app.css"],
    [1, 'run-p "tailwindcss -i src/app.css -o dist/app.css" "esbuild src/page.ts"'],
    // Another entry, one read from stdin, one from a folder the script goes to, a tool
    // whose name starts the same way: nothing here says how src/app.css is built.
    [0, "tailwindcss -i src/admin.css -o dist/admin.css"],
    [0, "tailwindcss -i - -o dist/app.css"],
    [0, "cd web && tailwindcss -i app.css -o dist/app.css"],
    [0, "tailwindcss --cwd web -i src/app.css"],
    [0, "tailwindcss-language-server -i src/app.css"],
    [0, "postcss src/app.css -o dist/app.css"],
  ])("knows Tailwind's CLI by its name and its entry, and returns %i: %s", async (code, css) => {
    await project({ ...stale, "src/app.css": bare, "package.json": scripts({ css }) });
    expect((await check({ strict: true })).code).toBe(code);
  });

  it("answers --json with the list, and each class with its files", async () => {
    await project(stale);
    const strict = await check({ strict: true, json: true });
    expect(strict.code).toBe(1);
    expect(JSON.parse(strict.output)).toMatchObject({
      ok: false,
      code: 1,
      error: "list-out-of-date",
      stylesheet: "src/app.css",
      list: "src/tailess.css",
      checked: 2,
      broken: [],
      missing: [{ class: "lg:p-8", files: ["src/page.ts"] }],
    });
    const loose = await check({ json: true });
    expect(loose.code).toBe(0);
    const told = JSON.parse(loose.output);
    expect(told).toMatchObject({ ok: true, warning: "list-out-of-date", list: "src/tailess.css" });
    expect(told).not.toHaveProperty("error");

    await project({ "src/app.css": bare });
    const bareEntry = JSON.parse((await check({ strict: true, json: true })).output);
    expect(bareEntry).toMatchObject({ code: 1, error: "no-list", stylesheet: "src/app.css" });
    expect(bareEntry).not.toHaveProperty("list");
  });

  it("names the classes --max allows, and spells the command the way the check was run", async () => {
    await project({
      ...stale,
      "src/app.css": undefined,
      "src/tailess.css": undefined,
      "package.json": scripts({ css: "tailwindcss -i app.css -o dist/app.css" }),
      "app.css": bare,
    });
    const { code, output } = await check({
      strict: true,
      max: 1,
      css: "app.css",
      content: ["src", "my pages"],
      extensions: ["ts"],
      ignore: ["old"],
    });
    expect(code).toBe(1);
    expect(output).toContain("…and 1 more. Pass --max 0 to list them all.");
    expect(output).toContain(
      `\n  tailess emit --content "src,my pages" --extensions ts --ignore old --out tailess.css\n`,
    );
  });

  it("names the list of the app the class is in", async () => {
    const app = (name: string, cls: string): Files => ({
      [`apps/${name}/package.json`]: scripts({ css: cli }),
      [`apps/${name}/src/app.css`]: withList,
      [`apps/${name}/src/tailess.css`]: list("md:p-4"),
      [`apps/${name}/src/page.ts`]: `import { ss } from "tailess";\nss({ md: "${cls}" });\n`,
    });
    await project({ ...app("admin", "p-4"), ...app("web", "p-8") });
    const { code, output } = await check({ strict: true, content: ["apps"] });
    expect(code).toBe(1);
    expect(output).toContain("are not in apps/web/src/tailess.css, the list apps/web/src/app.css");
  });

  it("is told apart from a class whose rule Tailwind cannot write at all", async () => {
    await project({
      ...stale,
      "src/page.ts": `import { ss } from "tailess";\nss({ md: "p-4", lg: "p-8", on: { "nope": "p-2" } });\n`,
    });
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("nope:p-2");
    expect(output).toContain("are not in src/tailess.css");
  });
});

describe("a class that is not on the list, and has its CSS all the same", () => {
  /** What finds the class, or writes the list again, on top of {@link stale}. */
  const styled: Array<[why: string, files: Files]> = [
    ["the list has it after all", { "src/tailess.css": list("md:p-4", "lg:p-8") }],

    // Whatever the file holds now, the build starts by writing it.
    ["the script writes the list first", { "package.json": scripts({ css: `${emit} && ${cli}` }) }],
    [
      "the script writes a list that is empty until then",
      { "package.json": scripts({ css: `${emit} && ${cli}` }), "src/tailess.css": "" },
    ],
    [
      "another script writes it",
      { "package.json": scripts({ css: `npm run list && ${cli}`, list: `npx ${emit}` }) },
    ],
    [
      "a script writes it with a pinned version",
      {
        "package.json": scripts({ css: cli, precss: emit.replace("tailess", "npx tailess@0.28") }),
      },
    ],
    [
      "a script writes it by the path of the binary",
      {
        "package.json": scripts({
          css: cli,
          precss: emit.replace("tailess", "node ./node_modules/tailess/dist/cli.js"),
        }),
      },
    ],
    [
      "a script writes it in a quoted command",
      { "package.json": scripts({ css: `concurrently "${emit}" "${cli}"` }) },
    ],
    [
      "a script pipes it there",
      {
        "package.json": scripts({ css: `tailess emit --content src > src/tailess.css && ${cli}` }),
      },
    ],
    [
      "a script writes it where a variable says",
      { "package.json": scripts({ css: `tailess emit --content src --out $LIST && ${cli}` }) },
    ],
    [
      "a file that a script runs writes it",
      {
        "package.json": scripts({ css: cli, build: "node scripts/build.mjs" }),
        "scripts/build.mjs": `import "./list.mjs";\n`,
        "scripts/list.mjs": `import { execFileSync } from "node:child_process";\nexecFileSync("npx", ["tailess", "emit", "--content", "src", "--out", "src/tailess.css"]);\n`,
      },
    ],
    [
      "a task runner's key in package.json writes it",
      { "package.json": scripts({ css: cli }, { wireit: { list: { command: emit } } }) },
    ],
    [
      "a task writes it, and another watches the stylesheet",
      {
        "tasks.json": JSON.stringify([{ command: `npx ${emit}` }, { command: `${cli} --watch` }]),
      },
    ],
    ["CircleCI writes it", { ".circleci/config.yml": `jobs:\n  css:\n    - run: npx ${emit}\n` }],
    [
      "a script writes it that only a workflow calls",
      {
        ".github/workflows/ci.yml": "jobs:\n  css:\n    steps:\n      - run: ./scripts/css.sh\n",
        "scripts/css.sh": `${emit}\nnpm run css\n`,
      },
    ],
    ["a Makefile writes it", { Makefile: `css:\n\t${emit}\n\tnpm run css\n` }],
    [
      "the server's own project file writes it",
      { "app.csproj": `<Target Name="Css"><Exec Command="npx tailess@latest emit" /></Target>\n` },
    ],
    [
      "a list of arguments writes it",
      { "tasks.yml": `css:\n  command: npx\n  args:\n    - tailess\n    - emit\n` },
    ],
    [
      "a workflow of the repository's writes it",
      { ".github/workflows/ci.yml": `jobs:\n  css:\n    steps:\n      - run: npx ${emit}\n` },
    ],

    // Tailwind finds a class written in full by itself.
    ["a page has it in full", { "index.html": `<p class="lg:p-8"></p>` }],
    ["a safelist has it in full", { "safelist.txt": "lg:p-8\n" }],
    ["the stylesheet lists it itself", { "src/app.css": `${withList}@source inline("lg:p-8");\n` }],

    // And a plugin hands Tailwind every class.
    ["Vite runs tailess()", { "vite.config.ts": vite("tailess(), tailwindcss()") }],
    [
      "Vite may run it, in a module this cannot read",
      { "vite.config.ts": `import plugins from "./missing.js";\nexport default { plugins };\n` },
    ],
    [
      "PostCSS runs tailess/postcss",
      {
        "package.json": scripts({ css: cli, build: "postcss src/app.css -o dist/app.css" }),
        "postcss.config.mjs": postcss("tailess/postcss", "@tailwindcss/postcss"),
      },
    ],
    [
      "webpack runs it from its own config, for a module that imports the stylesheet",
      {
        "src/main.js": `import "./app.css";\n`,
        "webpack.config.js": `module.exports = { module: { rules: [{ use: [{ loader: "postcss-loader", options: { postcssOptions: { plugins: ["tailess/postcss", "@tailwindcss/postcss"] } } }] }] } };\n`,
      },
    ],
    [
      "Vite runs it from a config in a folder of its own",
      {
        "package.json": scripts({ css: cli, build: "vite build --config=config/vite.config.ts" }),
        "config/vite.config.ts": vite("tailess(), tailwindcss()"),
      },
    ],
    [
      "a gulpfile runs it",
      {
        "gulpfile.js": `const plugins = [require("tailess/postcss")(), require("@tailwindcss/postcss")()];\n`,
      },
    ],
  ];

  it.each(styled)("passes: %s", async (_, files) => {
    await project({ ...stale, ...files });
    const { code, output } = await check({ strict: true });
    expect(output).toContain("every one has CSS");
    expect(code).toBe(0);
  });

  it("passes an app whose list a script of the monorepo's writes", async () => {
    for (const command of [
      "tailess emit --content apps/web/src --out apps/web/src/tailess.css",
      "cd apps/web && tailess emit --content src --out src/tailess.css",
    ]) {
      await project({
        "package.json": scripts({ prebuild: command }),
        ...Object.fromEntries(
          Object.entries(stale).map(([name, text]) => [`apps/web/${name}`, text]),
        ),
      });
      const { code } = await check({ strict: true, cwd: join(dir, "apps", "web") });
      expect(code, command).toBe(0);
    }
  });

  it("passes an app that finds a PostCSS config above it, and not one beside another's config", async () => {
    const web = Object.fromEntries(
      Object.entries(stale).map(([name, text]) => [`apps/web/${name}`, text]),
    );
    const cwd = join(dir, "apps", "web");
    await project({
      ...web,
      "apps/web/src/main.js": `import "./app.css";\n`,
      "postcss.config.mjs": postcss("tailess/postcss", "@tailwindcss/postcss"),
    });
    expect((await check({ strict: true, cwd })).code).toBe(0);
    // Tailwind's CLI looks for none, above it or beside it.
    await rm(join(dir, "apps", "web", "src", "main.js"));
    expect((await check({ strict: true, cwd })).code).toBe(1);
    // What a Vite config at the root builds is not this app.
    await rm(join(dir, "postcss.config.mjs"));
    await project({ "vite.config.ts": vite("tailess(), tailwindcss()") });
    expect((await check({ strict: true, cwd })).code).toBe(1);
  });

  it("finds the config above --content, where the stylesheet is in a folder beside it", async () => {
    await project({
      ...stale,
      "src/page.ts": undefined,
      "apps/web/page.ts": stale["src/page.ts"],
      "apps/web/vite.config.ts": vite("tailess(), tailwindcss()"),
    });
    const answered = (content: string[]) => check({ strict: true, css: "src/app.css", content });
    expect((await answered(["apps/web"])).code).toBe(0);
    await rm(join(dir, "apps", "web", "vite.config.ts"));
    expect((await answered(["apps/web"])).code).toBe(1);
  });

  it("does not take a project's own code or notes for what builds it", async () => {
    // `emit` is every Vue component's, and a README says how the list is written.
    await project({
      ...stale,
      "README.md": `Run \`${emit}\` first.\n`,
      "src/panel.vue": `<script setup>\nimport { ss } from "tailess"\n\nemit("open")\n</script>\n`,
    });
    expect((await check({ strict: true })).code).toBe(1);
  });

  it("does not ask a component library's list for the app's classes", async () => {
    // The app's own classes come from its plugin, or from nowhere: `doctor` answers that.
    await project({
      ...stale,
      "package.json": scripts({ build: "bun run build.ts" }),
      "src/app.css": `${bare}@import "../packages/ui/tailess.css";\n`,
      "src/tailess.css": undefined,
      "packages/ui/package.json": `{ "name": "ui" }`,
      "packages/ui/tailess.css": list("md:p-4"),
    });
    expect((await check({ strict: true })).code).toBe(0);
  });

  it("passes a class that another entry may have the plugin add", async () => {
    // Nothing says how the second one is built, so the class may well be on its page.
    await project({ ...stale, "src/admin.css": bare });
    expect((await check({ strict: true })).code).toBe(0);
  });

  it("does not report what only another library's call builds, or a comment names", async () => {
    await project({
      ...stale,
      "src/page.ts": `import { ss } from "tailess";\nimport { cn } from "./cn";\nss({ md: "p-4" });\n// ss({ lg: "p-8" })\ncn("lg:p-8");\n`,
      "src/cn.ts": "export const cn = (...all: string[]) => all.join(' ');\n",
    });
    expect((await check({ strict: true })).code).toBe(0);
  });

  it("leaves the question to what the build wrote, under --dist", async () => {
    await project({
      ...stale,
      "dist/app.css": ".md\\:p-4{padding:1rem}.lg\\:p-8{padding:2rem}",
    });
    const { code, output } = await check({ strict: true, dist: "dist" });
    expect(code).toBe(0);
    expect(output).toContain("and the CSS your build wrote to dist");
  });

  it("reads the source itself where Tailwind's own scanner cannot be loaded", async () => {
    // Bun brings its own Tailwind, and a platform may have no binary.
    await project({
      ...stale,
      "node_modules/@tailwindcss/oxide/package.json": `{ "name": "@tailwindcss/oxide", "main": "index.js" }`,
      "node_modules/@tailwindcss/oxide/index.js": `throw new Error("no binary for this platform");\n`,
    });
    expect((await check({ strict: true })).code).toBe(1);
    await project({ "index.html": `<p class="lg:p-8"></p>` });
    expect((await check({ strict: true })).code).toBe(0);
  });
});
