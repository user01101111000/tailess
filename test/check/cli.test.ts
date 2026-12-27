import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { builtByCli } from "../../src/check/cli.js";

/**
 * Tailwind's CLI runs no plugin and reads no PostCSS config, so a stylesheet that only the
 * CLI compiles has no variant CSS however right a `postcss.config` beside it is. `doctor` and
 * `check --strict` fail a project over that. So the half that matters here is the second one:
 * whatever else may load the stylesheet, which can have a plugin, has to be seen.
 */

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-alone-"));
  // A repository of its own, so that nothing of this one's is read.
  await mkdir(join(dir, ".git"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Files = Record<string, string>;

async function project(files: Files): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
}

const cli = "tailwindcss -i src/app.css -o dist/app.css";
const manifest = (scripts: Record<string, string>, more: object = {}) =>
  JSON.stringify({ name: "app", scripts, ...more });
const installed = (...names: string[]) => ({
  "package.json": manifest(
    { css: cli },
    { devDependencies: Object.fromEntries(names.map((name) => [name, "*"])) },
  ),
});
const wired = `export default { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };\n`;
const tailwind = `@import "tailwindcss";\n`;

/** A script that has the CLI compile `src/app.css`, and a page that says nothing of it. */
const base: Files = {
  "package.json": manifest({ css: cli }),
  "src/app.css": tailwind,
  "src/page.ts": `import { ss } from "tailess";\nss({ md: "p-4" });\n`,
};

/** Those of `sheets` that the CLI alone compiles in a project of `files`. */
async function alone(files: Files, sheets = ["src/app.css"]): Promise<Record<string, string>> {
  await project({ ...base, ...files });
  const found = await builtByCli(
    sheets.map((sheet) => join(dir, sheet)),
    dir,
    [join(dir, "src")],
  );
  const name = (file: string) => relative(dir, file).split(sep).join("/");
  return Object.fromEntries(
    [...found].map(([file, { script, stylesheet }]) => [
      name(file),
      `${script}: ${name(stylesheet)}`,
    ]),
  );
}

describe("a stylesheet that Tailwind's CLI alone compiles", () => {
  const nothingElse: Array<[beside: string, files: Files]> = [
    ["nothing at all", {}],
    ["a wired postcss.config", { "postcss.config.mjs": wired }],
    [
      "what PostCSS and webpack are given to run",
      installed(
        "postcss",
        "postcss-loader",
        "postcss-nesting",
        "autoprefixer",
        "@tailwindcss/postcss",
        "@csstools/postcss-cascade-layers",
      ),
    ],
    [
      "a page that links what the CLI writes",
      { "index.html": `<link rel="stylesheet" href="dist/app.css">\n` },
    ],
    [
      "a page that links it from the folder it is served from",
      {
        "package.json": manifest({ css: "tailwindcss -i src/app.css -o public/app.css" }),
        "public/index.html": "<link rel=stylesheet href=/app.css>\n",
      },
    ],
    [
      "a server that reads what the CLI writes",
      { "src/server.js": `readFileSync(join(process.cwd(), "dist", "app.css"));\n` },
    ],
    [
      "tools that check or format it",
      {
        ".prettierrc": `{ "tailwindStylesheet": "./src/app.css" }`,
        "eslint.config.mjs": `export default [{ files: ["**/*.css"], entryPoint: "src/app.css" }];\n`,
        "components.json": `{ "tailwind": { "css": "src/app.css" } }`,
        "tsconfig.json": `{ "include": ["src/**/*", "postcss.config.mjs"] }`,
        "package.json": manifest({ css: cli, lint: "stylelint src/app.css" }),
      },
    ],
    [
      "comments that name it",
      {
        "src/page.ts": `// src/app.css is what the CLI reads.\n/* import "./app.css"; */\n`,
        "src/more.css": `/* @import "./app.css"; */\n`,
        "index.html": `<!-- <link rel="stylesheet" href="src/app.css"> -->\n`,
      },
    ],
    ["a test that imports it", { "src/app.test.ts": `import "./app.css";\n` }],
    [
      "code that runs the CLI as well",
      {
        "dev.mjs": `spawn("tailwindcss", ["-i", "src/app.css", "--watch=always"]);\nspawn("tailwindcss --input=src/app.css");\n`,
      },
    ],
    [
      "a bundler that is given the CLI's CSS and another stylesheet",
      {
        "vite.config.ts": `import tailess from "tailess/vite";\nexport default { plugins: [tailess()] };\n`,
        "src/page.ts": `import "../dist/app.css";\nimport "./theme/app.css";\nimport "./my-app.css";\n`,
      },
    ],
    [
      "a bundle with PostCSS in it, which a script writes",
      {
        "package.json": manifest({ css: cli, js: "esbuild src/page.ts --outfile=lib/page.js" }),
        "lib/page.js": `import postcss from "postcss";\n`,
      },
    ],
    [
      "globs that take other files",
      { "build.mjs": `glob("pages/*.css");\nglob("src/**/*.ts");\nconst area = 2 * 3;\n` },
    ],
    [
      "a list that is kept up to date for a dev server",
      { "package.json": manifest({ css: cli, dev: "tailess emit --out src/list.css --watch" }) },
    ],
  ];

  it.each(nothingElse)("is known beside %s", async (_, files) => {
    expect(await alone(files)).toEqual({ "src/app.css": "css: src/app.css" });
  });

  it.each([
    "npx @tailwindcss/cli@latest --input ./src/app.css --output dist/app.css --minify",
    "tailwindcss --input=src/app.css --postcss",
    'concurrently "node server.js" "tailwindcss -i src/app.css -o dist/app.css --watch"',
  ])("is known by the script: %s", async (css) => {
    expect(await alone({ "package.json": manifest({ css }) })).toHaveProperty(["src/app.css"]);
  });

  it("is known by a script of the monorepo's, which runs in the folder above", async () => {
    const files = {
      "package.json": manifest({ css: "tailwindcss -i web/src/app.css -o web/dist/app.css" }),
      "web/package.json": manifest({}),
      "web/src/app.css": tailwind,
    };
    expect(await alone(files, ["web/src/app.css"])).toEqual({
      "web/src/app.css": "css: web/src/app.css",
    });
  });

  it("brings the ones it imports with it, and takes them along when it goes", async () => {
    const files = { "src/app.css": `@import "./base.css";\n`, "src/base.css": tailwind };
    const sheets = ["src/app.css", "src/base.css"];
    expect(await alone(files, sheets)).toEqual({
      "src/app.css": "css: src/app.css",
      "src/base.css": "css: src/app.css",
    });
    expect(await alone({ ...files, "src/page.ts": `import "./app.css";\n` }, sheets)).toEqual({});
  });

  it("is told from the others of the project", async () => {
    const files = { "mail/mail.css": tailwind, "src/page.ts": `import "../mail/mail.css";\n` };
    const sheets = ["src/app.css", "mail/mail.css"];
    expect(await alone(files, sheets)).toEqual({ "src/app.css": "css: src/app.css" });
    // Both by a script, and one of them by a page too.
    const both = manifest({ css: cli, mail: "tailwindcss -i mail/mail.css -o dist/mail.css" });
    expect(await alone({ ...files, "package.json": both }, sheets)).toEqual({
      "src/app.css": "css: src/app.css",
    });
  });
});

describe("a stylesheet that something else may load", () => {
  const another: Array<[why: string, files: Files]> = [
    ["no script gives it to the CLI", { "package.json": manifest({ css: "vite build" }) }],

    // A module, a page or another stylesheet names it.
    ["a module imports it", { "src/page.ts": `import "./app.css";\n` }],
    ["a module imports its address", { "src/page.ts": `import href from "./app.css?url";\n` }],
    ["a module loads it when it runs", { "src/page.ts": `await import("./app.css");\n` }],
    ["a module requires it", { "src/page.cjs": `require("./app.css");\n` }],
    ["a module has a URL of it", { "src/page.ts": `new URL("./app.css", import.meta.url);\n` }],
    ["a module imports it by an alias", { "src/page.ts": `import "@/app.css";\n` }],
    [
      "a module imports it by a name of a bundler's",
      { "src/page.ts": `import "styles/app.css";\n` },
    ],
    ["a component has it for its style", { "src/Page.vue": `<style src="./app.css"></style>\n` }],
    ["a page links it", { "index.html": `<link rel="stylesheet" href="/src/app.css">\n` }],
    ["a page beside it links it", { "src/index.html": `<link rel=stylesheet href=app.css>\n` }],
    ["a template links it", { "views/page.php": `<?= vite("src/app.css") ?>\n` }],
    ["another stylesheet imports it", { "src/site.scss": `@import "./app.css";\n` }],
    ["Storybook imports it", { ".storybook/preview.ts": `import "../src/app.css";\n` }],

    // A build does.
    [
      "a config names it",
      {
        "vite.config.ts": `export default { build: { rollupOptions: { input: "src/app.css" } } };\n`,
      },
    ],
    [
      "a config puts its path together",
      { "webpack.config.js": `module.exports = { entry: [join(__dirname, "src", "app.css")] };\n` },
    ],
    ["code has a path that ends in it", { "build.mjs": `build(\`\${root}/src/app.css\`);\n` }],
    [
      "another tool is given it",
      { "package.json": manifest({ css: cli, min: "lightningcss src/app.css -o min.css" }) },
    ],
    [
      "a task of the server's names it",
      { "app.csproj": `<Exec Command="bundle src/app.css" />\n` },
    ],

    // Something takes a folder of them.
    [
      "a script takes every stylesheet",
      { "package.json": manifest({ css: cli, all: "lightningcss src/*.css -d out" }) },
    ],
    [
      "a script takes every file",
      { "package.json": manifest({ css: cli, lib: "tsup src/**/* --format esm" }) },
    ],
    [
      "a config takes every file",
      { "tsup.config.ts": `export default { entry: ["src/**/*"] };\n` },
    ],
    ["code takes some kinds of file", { "build.mjs": `glob("src/**/*.{ts,css}");\n` }],
    ["Vite imports a folder", { "src/page.ts": `import.meta.glob("./*.css");\n` }],
    ["webpack imports a folder", { "src/page.js": `require.context("./", true, /\\.css$/);\n` }],
    ["a name is put together", { "src/page.ts": `import(\`./themes/\${theme}.css\`);\n` }],
    ["a name is added up", { "build.mjs": `read("src/" + name + ".css");\n` }],

    // PostCSS runs on what it finds.
    ["PostCSS's CLI is installed", installed("postcss-cli")],
    ["a task runner's PostCSS is installed", installed("gulp-postcss")],
    ["a package loads PostCSS configs", installed("postcss-load-config")],
    [
      "a script runs PostCSS",
      { "package.json": manifest({ css: cli, old: "npx postcss --config etc" }) },
    ],
    [
      "a file that a script runs has PostCSS in it",
      {
        "package.json": manifest({ css: cli, all: "node tasks/css.mjs" }),
        "tasks/css.mjs": `import postcss from "postcss";\n`,
      },
    ],
    ["a gulpfile has the plugin", { "gulpfile.js": `use(require("tailess/postcss")());\n` }],
    ["the site's generator runs PostCSS", { Gemfile: `gem "jekyll-postcss"\n` }],
    [
      "a bundler compiles Tailwind as well",
      {
        "vite.config.ts": `import tailwindcss from "@tailwindcss/vite";\nexport default { plugins: [tailwindcss()] };\n`,
      },
    ],
    [
      "a bundler's config is not all here",
      { "vite.config.ts": `import plugins from "./missing.js";\nexport default { plugins };\n` },
    ],

    // The list may be written where this cannot tell.
    [
      "a script writes a list somewhere",
      { "package.json": manifest({ css: `tailess emit --out $LIST && ${cli}` }) },
    ],
    [
      "a workflow writes a list",
      { ".github/workflows/ci.yml": "- run: npx tailess emit --out src/tailess.css\n" },
    ],

    // And another package may load it.
    [
      "the package hands it out",
      { "package.json": manifest({ css: cli }, { exports: { "./css": "./src/app.css" } }) },
    ],
    [
      "the package hands all of them out",
      { "package.json": manifest({ css: cli }, { exports: { "./*.css": "./src/*.css" } }) },
    ],
  ];

  it.each(another)("is left to what reads the configs: %s", async (_, files) => {
    expect(await alone(files)).toEqual({});
  });

  it("is one whose folder a tool takes for entries", async () => {
    // vite-plugin-ruby, Shakapacker and WXT build what is in there, and nothing names it.
    for (const folder of ["frontend/entrypoints", "javascript/packs"]) {
      const sheet = `app/${folder}/app.css`;
      const files = {
        "package.json": manifest({ css: `tailwindcss -i ${sheet} -o dist/app.css` }),
        [sheet]: tailwind,
      };
      expect(await alone(files, [sheet]), folder).toEqual({});
    }
  });
});
