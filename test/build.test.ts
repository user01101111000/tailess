import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import tailwindcss from "@tailwindcss/postcss";
import { transform } from "esbuild";
import postcss from "postcss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as build from "../src/build.js";
import { clearReported } from "../src/integration/report.js";
import tailessPostcss from "../src/postcss/index.js";
import tailessVite from "../src/vite/index.js";
import { diagnose as compile } from "./helpers/compiler.js";
import { missingRules } from "./helpers/css.js";

/**
 * `tailess/build`, the entry for builds that the plugins do not cover. What it exports is a
 * promise to callers nobody here can see, so this file holds the list of it, and holds what
 * it says to what the plugins say.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = (file: string) => join(root, "dist", file);
const built = existsSync(dist("build.js"));

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(root, "node_modules", ".tailess-build-"));
  build.clearCache();
  clearReported();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function put(files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

describe("what tailess/build exports", () => {
  it("is this list, and a name on it stays", () => {
    // Taking one off is a breaking change. Before one goes on, think of the caller it is for:
    // the entry had 29, and most were parts that tailess itself is made of.
    expect(Object.keys(build).sort()).toEqual([
      "buildPrelude",
      "clearCache",
      "collect",
      "defaultExtensions",
      "diagnose",
      "diagnoseStylesheet",
      "extractClasses",
      "hasRule",
      "isTailwindEntry",
      "reportDiagnostics",
    ]);
  });

  describe.runIf(built)("as types", () => {
    it("has a name for every type its functions take and give", async () => {
      // A wrapper around one of them gets a declaration file of its own, and TypeScript fails
      // on a type it cannot name there. `buildPrelude` took one that was not exported.
      await mkdir(join(dir, "node_modules"));
      await symlink(root, join(dir, "node_modules", "tailess"), "junction");
      const functions = Object.entries(build).filter(([, value]) => typeof value === "function");
      expect(functions).toHaveLength(9);
      await writeFile(
        join(dir, "wrap.mts"),
        `import * as build from "tailess/build";\n${functions
          .map(
            ([name]) =>
              `type ${name}Args = Required<Parameters<typeof build.${name}>>;\n` +
              // A list rather than the tuple, so that each parameter's type is written out.
              `export const ${name}Takes = (args: ${name}Args) => [...args];\n` +
              `export const ${name}Gives = (...args: Parameters<typeof build.${name}>) => build.${name}(...args);\n`,
          )
          .join("")}`,
      );
      expect(
        await compile(dir, ["wrap.mts"], {
          declaration: true,
          emitDeclarationOnly: true,
          outDir: join(dir, "out"),
          rootDir: dir,
          strict: true,
          exactOptionalPropertyTypes: true,
          skipLibCheck: false,
          module: "nodenext",
          moduleResolution: "nodenext",
          target: "es2022",
          types: [],
        }),
      ).toEqual([]);
      // And none came out as the inside of a type nobody can import.
      expect(await readFile(join(dir, "out", "wrap.d.mts"), "utf8")).not.toMatch(/dist|import\(/);
    });

    it("publishes nothing that is marked as internal", async () => {
      const types = (await readdir(join(root, "dist"))).filter((file) => /\.d\.c?ts$/.test(file));
      expect(types.length).toBeGreaterThan(4);
      for (const file of types) {
        const text = await readFile(dist(file), "utf8");
        expect(text, file).not.toContain("@internal");
        // The two there are, by name, in case the comment alone goes one day.
        expect(text, file).not.toMatch(/\blinked\?|\bdropped:/);
      }
    });
  });
});

describe("diagnoseStylesheet", () => {
  // One finding of each kind that takes the CSS to know, and two from the source: a class that
  // the merge drops because it misreads `text-hero`, and one it is right to drop.
  const css = [
    '@import "tailwindcss" prefix(tw);',
    '@import "./tokens.css";',
    "@theme { --breakpoint-sm: initial; --breakpoint-3xl: 120rem; }",
    "@custom-variant midnight-only (@media (pointer: coarse));",
    "@utility bg-grid { background-size: 1rem; }",
  ].join("\n");
  const files = {
    "tokens.css": "@theme { --text-hero: 4rem; }",
    "src/a.tsx": `import { ss } from "tailess";
ss({ md: "text-hero text-red-500" });
ss({ lg: "p-2 p-4" });
`,
  };

  /** What `work` has the console say, without the `[tailess] ` before each line. */
  async function said(work: () => Promise<unknown>): Promise<string[]> {
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await work();
      return warn.mock.calls.map(([line]) => String(line).replace("[tailess] ", "")).sort();
    } finally {
      warn.mockRestore();
    }
  }

  it("finds all that the two plugins report, and nothing else", async () => {
    await put(files);
    const entry = join(dir, "app.css");
    const src = join(dir, "src");
    const scan = await build.collect({ roots: [src] });
    const found = await build.diagnoseStylesheet(css, entry, scan);
    expect(found.map(({ kind }) => kind).sort()).toEqual([
      "dead-class",
      "dead-class",
      "merge-misread",
      "theme-drift",
      "theme-drift",
      "theme-drift",
      "unconfigured-prefix",
    ]);
    expect(new Set(found.map(({ file }) => file))).toEqual(new Set([entry, join(src, "a.tsx")]));
    // The CSS explains one of the two dropped classes. The scan alone called both unused.
    expect(
      found.filter(({ message }) => message.includes("reads it as a text color")),
    ).toHaveLength(1);
    const ours = await said(async () => build.reportDiagnostics(found, process.cwd()));
    expect(ours).toHaveLength(found.length);

    const cacheDir = join(dir, ".cache");
    const theirs = await said(() =>
      postcss([tailessPostcss({ content: [src], cacheDir })]).process(css, { from: entry }),
    );
    expect(theirs).toEqual(ours);

    const plugin = tailessVite({ content: [src] });
    plugin.configResolved({ root: process.cwd(), cacheDir });
    const vite = await said(async () => {
      await plugin.transform.handler.call({ addWatchFile() {} }, css, entry);
    });
    expect(vite).toEqual(ours);
  });

  it("has nothing to say about an ordinary stylesheet", async () => {
    await put({ "src/a.tsx": `import { ss } from "tailess";\nss({ md: "p-4", hover: "p-2" });\n` });
    const scan = await build.collect({ roots: [dir] });
    const plain = '@import "tailwindcss";\n@theme { --color-brand: #f00; }';
    expect(await build.diagnoseStylesheet(plain, join(dir, "app.css"), scan)).toEqual([]);
  });

  it("names the stylesheet by its whole path, as the scan does the files", async () => {
    await put({ "a.tsx": "" });
    const scan = await build.collect({ roots: [dir] });
    const theme = "@theme { --breakpoint-3xl: 120rem; }";
    const [found] = await build.diagnoseStylesheet(theme, "src/app.css", scan);
    expect(found?.file).toBe(join(process.cwd(), "src", "app.css"));
  });
});

describe("hasRule", () => {
  const classes = [
    "md:p-4",
    "2xl:flex",
    "max-2xl:hidden",
    "3xl:accent-red-500",
    "w-[var(--w)]",
    "md:w-1/2",
    "data-[state=geöffnet]:p-4",
    "md:content-['→']",
    "hover:bg-red-500/50",
  ];
  const compiled = async (): Promise<string> => {
    const css = `@import "tailwindcss" source(none);\n@theme { --breakpoint-3xl: 120rem; }`;
    const { css: out } = await postcss([tailwindcss({ base: dir, optimize: false })]).process(
      `${css}\n${build.buildPrelude(classes)}`,
      { from: join(dir, "app.css") },
    );
    return out;
  };

  it("finds a class in the CSS that Tailwind writes, and in what a minifier makes of it", async () => {
    const css = await compiled();
    expect(missingRules(css, classes)).toEqual([]);
    const { code } = await transform(css, { loader: "css", minify: true });
    // esbuild leaves out the space after `\32` and writes `→` as `\2192`. Asked for the way
    // Tailwind spells them, five of these were missing from a build that has them all.
    expect(missingRules(code, classes)).not.toEqual([]);
    for (const text of [css, code]) {
      expect(classes.filter((cls) => !build.hasRule(text, cls))).toEqual([]);
      for (const absent of ["md:p-5", "md:p", "p-4", "2xl", "flex", "md:state"]) {
        expect(build.hasRule(text, absent), absent).toBe(false);
      }
    }
  });

  it("answers for each of many stylesheets, in whatever order they are asked about", () => {
    const sheets = Array.from({ length: 40 }, (_, n) => `.\\32xl\\:p-${n}{padding:0}`);
    for (const round of [1, 2]) {
      for (const [n, css] of sheets.entries()) {
        expect(build.hasRule(css, `2xl:p-${n}`), `round ${round}`).toBe(true);
        expect(build.hasRule(css, `2xl:p-${n + 1}`), `round ${round}`).toBe(false);
      }
    }
  });
});

describe("buildPrelude", () => {
  it("goes at the end, after a font that a rule before it would cost the site", async () => {
    await put({ "src/a.tsx": `import { ss } from "tailess";\nss({ md: "p-8" });\n` });
    const font = '@import url("https://fonts.example.com/css2?family=Inter:wght@400;700");';
    const css = `${font}\n@import "tailwindcss" source(none);\n.after { color: red }\n`;
    const scan = await build.collect({ roots: [dir] });
    const { css: out } = await postcss([tailwindcss({ base: dir, optimize: false })]).process(
      `${css}\n${build.buildPrelude(scan.classes, scan)}`,
      { from: join(dir, "app.css") },
    );
    expect(missingRules(out, ["md:p-8"])).toEqual([]);
    expect(out).toMatch(/--tailess:\s*1/);
    expect(out).not.toContain("@source");
    // Nothing but a comment or a layer statement before it, or a browser drops the import.
    const before = out.slice(0, out.indexOf("@import url("));
    expect(before).not.toContain("{");
  });

  it("marks a project that calls configure(), when it is given the scan", async () => {
    await put({
      "src/app.ts": `import { configure } from "tailess";\nconfigure({ prefix: "tw" });`,
    });
    const scan = await build.collect({ roots: [dir] });
    expect(scan.configures).toBe(true);
    expect(build.buildPrelude(scan.classes, scan)).not.toBe(build.buildPrelude(scan.classes));
  });
});

/**
 * The loader in the README, taken out of it and run as webpack would run it, from the built
 * package. It has been through webpack itself, with `@tailwindcss/webpack` and with
 * `postcss-loader`; nothing here installs those.
 */
describe.runIf(built)("the loader in the README", () => {
  /** Run it over the file at `path`, and say what it asked webpack for. */
  async function load(path: string) {
    const readme = await readFile(join(root, "README.md"), "utf8");
    const source = /```js\n\/\/ (tailess-loader\.mjs)\n([\s\S]*?)```/.exec(readme);
    if (!source) throw new Error("README.md has no tailess-loader.mjs any more");
    const [, name = "", code = ""] = source;
    await mkdir(join(dir, "node_modules"), { recursive: true });
    if (!existsSync(join(dir, "node_modules", "tailess"))) {
      await symlink(root, join(dir, "node_modules", "tailess"), "junction");
    }
    await writeFile(join(dir, name), code);
    const { default: loader } = await import(pathToFileURL(join(dir, name)).href);
    const files: string[] = [];
    const folders: string[] = [];
    const warnings: string[] = [];
    const css: string = await loader.call(
      {
        resourcePath: join(dir, path),
        rootContext: dir,
        addDependency: (file: string) => files.push(file),
        addContextDependency: (folder: string) => folders.push(folder),
        emitWarning: (warning: Error) => warnings.push(warning.message),
      },
      await readFile(join(dir, path), "utf8"),
    );
    return { css, files, folders, warnings };
  }

  it("gives every class its CSS, and webpack what to watch", async () => {
    const font = '@import url("https://fonts.example.com/css2?family=Inter");';
    await put({
      "src/app.css": `${font}\n@import "tailwindcss" source(none);\n@theme { --breakpoint-3xl: 120rem; }`,
      "src/a.tsx": `import { ss } from "tailess";\nss({ md: "p-8", hover: "underline" });\n`,
    });
    const { css, files, folders, warnings } = await load("src/app.css");
    const { css: out } = await postcss([tailwindcss({ base: dir, optimize: false })]).process(css, {
      from: join(dir, "src", "app.css"),
    });
    expect(missingRules(out, ["md:p-8", "hover:underline"])).toEqual([]);
    // The font is still imported before any rule, where a browser takes it.
    expect(out.slice(0, out.indexOf(font))).not.toContain("{");
    expect(out).toContain(font);
    expect(files).toContain(join(dir, "src", "a.tsx"));
    expect(folders).toEqual([join(dir, "src")]);
    expect(warnings).toEqual([expect.stringContaining('adds the "3xl" breakpoint')]);
    expect(warnings[0]?.startsWith(join(dir, "src", "app.css"))).toBe(true);
  });

  it("leaves any other stylesheet as it is, one that only speaks of Tailwind too", async () => {
    const text = `/* Loaded beside app.css, which has the @import "tailwindcss" line. */\nnav { top: 0 }`;
    await put({ "src/print.css": text, "src/a.tsx": "" });
    expect(await load("src/print.css")).toEqual({
      css: text,
      files: [],
      folders: [],
      warnings: [],
    });
  });
});
