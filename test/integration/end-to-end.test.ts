import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import postcss, { type Result } from "postcss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCache, defaultExtensions } from "../../src/extract/collect.js";
import { configure, on, ss } from "../../src/index.js";
import { clearReported } from "../../src/integration/report.js";
import { createSidecar } from "../../src/integration/sidecar.js";
import tailess, { type TailessPostcssOptions } from "../../src/postcss/index.js";
import tailessVite, { type TailessViteOptions } from "../../src/vite/index.js";
import { missingFromBuild, missingRules } from "../helpers/css.js";
import { loadVite } from "../helpers/vite.js";

/**
 * The regression suite for the bug this package existed to have: tailess builds
 * `md:`/`hover:` prefixes at runtime, so Tailwind's scanner never sees them and
 * emits no CSS. Everything looks right in the DOM and nothing is styled.
 *
 * These tests run the real `@tailwindcss/postcss` compiler over a real fixture
 * directory and assert on generated rules — the only assertion that can actually
 * fail when the bridge breaks.
 */

/** Every prefixed class the fixture below must end up with CSS for. */
const expected = [
  "sm:block",
  "md:text-2xl",
  "2xl:tracking-wide",
  "max-md:gap-2",
  "hover:opacity-100",
  "dark:bg-black",
  "group-hover:underline",
  "focus-visible:ring-2",
  "dark:hover:bg-neutral-900",
  "lg:text-lg",
  "xl:text-3xl",
  "sm:max-lg:grid",
  "data-[state=open]:opacity-100",
  "data-[state=closed]:opacity-100",
  "data-[disabled]:pointer-events-none",
  "aria-expanded:rotate-180",
  // The value form, both branches of its ternary, and bare presence.
  "aria-[current=page]:font-semibold",
  "aria-[sort=ascending]:underline",
  "aria-[sort=descending]:underline",
  "aria-[busy]:opacity-50",
  "supports-[display:grid]:grid",
  // The escaped spelling is the whole point of the helper: written as CSS spells
  // it, this only has a rule because the space became `_` on both sides.
  "supports-[display:_grid]:gap-4",
  "supports-[gap]:gap-2",
  "not-supports-[display:_grid]:flex",
  "md:supports-[container-type:_inline-size]:block",
  // A name lands after the variant, as a modifier.
  "group-hover/row:underline",
  "peer-invalid/email:text-red-600",
  "@md/sidebar:grid-cols-2",
  "md:group-hover/card:ring-2",
  // From `composedSource` below.
  "lg:p-6",
  "sm:bg-red-500",
  "dark:focus:ring-4",
  "md:max-xl:grid-cols-2",
  "xl:hover:underline",
];

const source = `
import { aria, between, cn, container, data, group, notSupports, on, peer, responsive, ss, supports, until, withPrefix } from "tailess";

export const cls = cn(
  ss({
    base: "text-xl flex",
    sm: "block",
    md: "text-2xl",
    "2xl": "tracking-wide",
    "max-md": "gap-2",
    hover: "opacity-100",
    dark: "bg-black",
    "group-hover": "underline",
  }),
  on("focus-visible", "ring-2"),
  on(["dark", "hover"], "bg-neutral-900"),
  responsive("text-sm", { lg: "text-lg", xl: "text-3xl" }),
  until("md", "hidden"),
  between("sm", "lg", "grid"),
  data("state", open ? "open" : "closed", "opacity-100"),
  data("disabled", null, "pointer-events-none"),
  aria("expanded", "rotate-180"),
  aria("current", "page", "font-semibold"),
  aria("sort", open ? "ascending" : "descending", "underline"),
  aria("busy", null, "opacity-50"),
  withPrefix("supports-[display:grid]", "grid"),
  supports("display: grid", "gap-4"),
  supports("gap", "gap-2"),
  notSupports("display: grid", "flex"),
  ss({ md: supports("container-type: inline-size", "block") }),
  group("row", "hover", "underline"),
  peer("email", "invalid", "text-red-600"),
  container("sidebar", "@md", "grid-cols-2"),
  ss({ md: group("card", "hover", "ring-2") }),
  "px-2 px-4",
);
`;

/**
 * The same idea written the way `ss` is meant to be written now: one call, the maps
 * composed as arguments, compound variants nested. Two shapes here are the ones a
 * scanner is easiest to get wrong — a map that sits behind a condition rather than
 * starting its argument, and a prefix assembled from two nested keys. Neither
 * appears literally in the source, so if the scanner misses one the class still
 * reaches the element with no rule behind it.
 */
const composedSource = `
import { ss } from "tailess";

export const card = (isDisabled, className) =>
  ss(
    { base: "rounded-lg border", lg: "p-6" },
    isDisabled && { sm: "bg-red-500" },
    {
      dark: { focus: "ring-4" },
      md: { "max-xl": "grid-cols-2" },
      xl: { hover: "underline" },
    },
    className,
  );
`;

let dir = "";

beforeEach(async () => {
  clearCache();
  // Inside node_modules so that `@import "tailwindcss"` resolves the same way it
  // would in a real project (and so the dir is already gitignored).
  // By its real path, as Tailwind names the stylesheets in it: `node_modules` can be a link.
  dir = await realpath(await mkdtemp(join(process.cwd(), "node_modules", ".tailess-e2e-")));
  await writeFile(join(dir, "app.tsx"), source);
  await writeFile(join(dir, "card.tsx"), composedSource);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Run a CSS entry through tailess' PostCSS plugin and then through Tailwind. */
async function compileWithPostcss(css: string): Promise<string> {
  const result = await postcss([
    tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
    tailwindcss({ base: dir, optimize: false }),
  ]).process(css, { from: join(dir, "app.css") });
  return result.css;
}

describe("PostCSS integration (Next.js and any PostCSS setup)", () => {
  it("generates CSS for every class tailess builds at runtime", async () => {
    const css = await compileWithPostcss(`@import "tailwindcss";`);
    expect(missingRules(css, expected)).toEqual([]);
  });

  it("is what makes the difference — without it Tailwind emits none of them", async () => {
    const result = await postcss([tailwindcss({ base: dir, optimize: false })]).process(
      `@import "tailwindcss";`,
      { from: join(dir, "app.css") },
    );
    // Unprefixed classes are literal in source, so Tailwind finds those on its own.
    expect(missingRules(result.css, ["text-xl", "flex", "px-4"])).toEqual([]);
    // The prefixed ones are exactly what this package has to supply.
    expect(missingRules(result.css, expected).sort()).toEqual([...expected].sort());
  });

  it("writes nothing for an event, which is on the list like a key of the project's", async () => {
    // `once` is no helper's name, so all that differs is what the scanner lists.
    const listening = (name: string) =>
      `stream.${name}("end", "animate-spin");\n$(el).${name}("click", "hidden");\n`;
    await writeFile(join(dir, "net.ts"), listening("once"));
    const without = await compileWithPostcss(`@import "tailwindcss";`);
    await writeFile(join(dir, "net.ts"), listening("on"));
    expect(await compileWithPostcss(`@import "tailwindcss";`)).toBe(without);
    // It was listed all the same: a variant by that name is all it takes to get a rule.
    const css = await compileWithPostcss(
      `@import "tailwindcss";\n@custom-variant end (&:is(.end *));`,
    );
    expect(missingRules(css, ["end:animate-spin", "click:hidden"])).toEqual(["click:hidden"]);
  });

  /** Compile `css`, returning what reached `console.warn`. */
  async function warningsFrom(css: string): Promise<string[]> {
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await compileWithPostcss(css);
      return warn.mock.calls.map((args) => String(args[0]));
    } finally {
      // In `finally` so a failed expectation cannot leave `console.warn` mocked for
      // the next test — which turns one failure into several unrelated ones.
      warn.mockRestore();
    }
  }

  it("reports a @theme that moves the breakpoints out from under the keys", async () => {
    // The module that decides this is unit-tested; what this pins is the wiring —
    // that the plugin actually reaches the CSS and hands the result to the reporter.
    const said = await warningsFrom(`@import "tailwindcss";\n@theme { --breakpoint-sm: initial; }`);
    expect(said.some((m) => m.includes('removes the "sm" breakpoint'))).toBe(true);
  });

  it("reports a @custom-variant the keys do not cover", async () => {
    // The other half of the CSS check, and the half that reaches the plugin through a
    // different at-rule — so the wiring is worth pinning separately.
    const said = await warningsFrom(
      `@import "tailwindcss";\n@custom-variant midnight-only (&:where([data-theme=midnight] *));`,
    );
    expect(said.some((m) => m.includes('defines the "midnight-only" variant'))).toBe(true);
  });

  it("says nothing about a breakpoint or variant the project declared a key for", async () => {
    // README "Keys your own CSS adds", followed to the letter. The notes said to declare
    // the key — on every build, to a project that had.
    await writeFile(
      join(dir, "tailess.d.ts"),
      [
        "export {};",
        `declare module "tailess" {`,
        `  interface CustomKeys { "3xl": true; "midnight-only": true }`,
        "}",
      ].join("\n"),
    );
    const said = await warningsFrom(
      [
        `@import "tailwindcss";`,
        "@theme { --breakpoint-3xl: 120rem; }",
        "@custom-variant midnight-only (&:where([data-theme=midnight] *));",
      ].join("\n"),
    );
    expect(said.filter((m) => m.includes("no built-in key"))).toEqual([]);
  });

  it("stays quiet about a stylesheet with no @theme", async () => {
    const said = await warningsFrom(`@import "tailwindcss";`);
    expect(said.filter((m) => m.includes("breakpoint"))).toEqual([]);
  });

  it("notes a theme token and a @utility the default merge misreads", async () => {
    // This plugin rebuilds the at-rules the check reads from the AST, and `@utility` was
    // not one of them: pinned here, since the unit tests hand over the text directly.
    const said = await warningsFrom(
      [
        `@import "tailwindcss";`,
        "@theme { --text-hero: 4rem; }",
        "@utility bg-grid { background-image: url(/grid.svg); }",
      ].join("\n"),
    );
    expect(said.filter((m) => m.includes("misreads classes your CSS adds"))).toEqual([
      expect.stringContaining('"text-hero" as a text color, "bg-grid" as a background color'),
    ]);
  });

  it("explains a misread token dropped in one string, rather than call it unused", async () => {
    await writeFile(
      join(dir, "hero.tsx"),
      `import { ss } from "tailess";\nexport const h = ss({ md: "text-hero text-red-500" });\n`,
    );
    const said = await warningsFrom(`@import "tailwindcss";\n@theme { --text-hero: 4rem; }`);
    expect(said.filter((m) => m.includes('"text-hero" never reaches the element'))).toEqual([
      expect.stringContaining("the default merge reads it as a text color"),
    ]);
  });

  it("injects the runtime marker so a missing integration is detectable", async () => {
    const css = await compileWithPostcss(`@import "tailwindcss";`);
    expect(css).toMatch(/--tailess:\s*1/);
  });

  it("consumes the @source directive instead of leaking it into the output", async () => {
    const css = await compileWithPostcss(`@import "tailwindcss";`);
    expect(css).not.toContain("@source");
  });

  /** What the bundler is told to watch, by paths in the project: the files, and the folders. */
  const watched = async (options: TailessPostcssOptions = {}) => {
    clearCache();
    const css = `@import "tailwindcss";\n@import "./theme.css";`;
    const { messages } = await postcss([
      tailess({ content: [dir], cacheDir: join(dir, ".cache"), ...options }),
      tailwindcss({ base: dir, optimize: false }),
    ]).process(css, { from: join(dir, "app.css") });
    const own = messages.filter((m) => m.plugin === "tailess");
    const at = (path: string) => relative(dir, path).split(sep).join("/") || ".";
    return {
      files: own.filter((m) => m.type === "dependency").map((m) => at(m.file)),
      folders: own.filter((m) => m.type === "dir-dependency").map((m) => at(m.dir)),
      globs: new Set(own.filter((m) => m.type === "dir-dependency").map((m) => m.glob)),
      /** Everyone's, Tailwind's too. It has a file twice that is a source and a stylesheet. */
      all: [...new Set(messages.filter((m) => m.type === "dependency").map((m) => at(m.file)))],
    };
  };

  it("has the bundler watch every file it read, and the folders for those to come", async () => {
    // These are what make the *bundler* rebuild the stylesheet when a source file
    // changes, which is what re-runs this plugin at all.
    await writeFile(join(dir, "theme.css"), "");
    const { files, folders, globs } = await watched();
    expect(files).toContain("app.tsx");
    expect(folders).toEqual(["."]);
    expect(globs).toEqual(new Set([`**/*.{${defaultExtensions.join(",")}}`]));
  });

  it("has it watch no folder that it writes to itself", async () => {
    // webpack, Rspack and Next.js watch all there is below a folder, whatever the glob says.
    // Given the project's own, with their cache and output in it, they built it without end.
    await writeFile(join(dir, "theme.css"), "");
    const outputs = ["node_modules/.cache/webpack/x.js", "dist/main.js", "packages/ui/dist/i.js"];
    const nextjs = ["www/build-manifest.json", "www/server/page.js", "www/static/chunk.js"];
    const sources = ["src/page.tsx", "packages/ui/package.json", "packages/ui/src/Button.tsx"];
    for (const file of [...outputs, ...nextjs, ...sources]) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), "");
    }
    const { files, folders } = await watched();
    const written = files.filter((file) => /^(?:node_modules|dist|www)\/|\/dist\//.test(file));
    expect(files).toEqual(expect.arrayContaining(["packages/ui/src/Button.tsx", "src/page.tsx"]));
    expect(written).toEqual([]);
    expect(folders).toEqual(["packages/ui/src", "src"]);
  });

  it("has it watch the file that an import waits for, by its name", async () => {
    await writeFile(join(dir, "theme.css"), "");
    await mkdir(join(dir, "node_modules"));
    const page = `import { Hero } from "./widgets/Hero";\nimport { Card } from "@cards/Card";\n`;
    await writeFile(join(dir, "app.tsx"), `${page}${source}`);
    const { files, folders } = await watched();
    expect(files).toEqual(expect.arrayContaining(["app.tsx", "widgets/Hero.tsx"]));
    expect(folders).toEqual(["cards"]);
    // But not where its classes would not be read.
    expect((await watched({ ignore: ["widgets"] })).files).not.toContain("widgets/Hero.tsx");
  });

  it("does not have it watch the list, which it wrote during that very build", async () => {
    // Tailwind reports each stylesheet it reads. The list was one, so every new class had the
    // stylesheet built twice, the second time to the same CSS.
    await writeFile(join(dir, "theme.css"), "");
    const { all } = await watched();
    expect(all).toContain("theme.css");
    expect(all.filter((file) => file.endsWith("tailess.css"))).toEqual([]);
  });

  it("does not have it watch the list by its real path, when the cache is behind a link", async () => {
    await writeFile(join(dir, "theme.css"), "");
    await mkdir(join(dir, "real"));
    await symlink(join(dir, "real"), join(dir, "linked"), "junction");
    const { all } = await watched({ cacheDir: join(dir, "linked") });
    expect(await readdir(join(dir, "real", "tailess"))).toHaveLength(1);
    expect(all).toContain("theme.css");
    expect(all.filter((file) => file.endsWith("tailess.css"))).toEqual([]);
  });

  it("loses no message of a plugin that took hold of them before", async () => {
    const later = {
      postcssPlugin: "later",
      prepare: ({ messages }: Result) => ({
        OnceExit: () => void messages.push({ type: "later" }),
      }),
    };
    const { messages } = await postcss([
      tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
      tailwindcss({ base: dir, optimize: false }),
      later,
    ]).process(`@import "tailwindcss";`, { from: join(dir, "app.css") });
    expect(messages.filter(({ type }) => type === "later")).toHaveLength(1);
  });

  it("leaves the list of another plugin's watched, which is not written here", async () => {
    // `tailess/vite` beside this one: its own dev server has the list for a dependency.
    await writeFile(join(dir, "theme.css"), `@import "./other/tailess/tailess.css";`);
    await createSidecar(join(dir, "other")).refresh(["md:flex"]);
    const { all } = await watched();
    expect(all.filter((file) => file.endsWith("tailess.css"))).toEqual([
      "other/tailess/tailess.css",
    ]);
  });

  it("imports a sidecar stylesheet holding the candidate list", async () => {
    const result = await postcss([
      tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
    ]).process(`@import "tailwindcss";`, { from: join(dir, "app.css") });

    const specifier = /@import "([^"]+tailess\.css)"/.exec(result.css)?.[1];
    expect(specifier).toBeDefined();
    const sidecar = await readFile(join(dir, specifier ?? ""), "utf8");
    expect(sidecar).toContain("@source inline(");
    expect(sidecar).toContain("md:text-2xl");
    expect(sidecar).toMatch(/--tailess:\s*1/);
  });

  it("picks up a class added after the first build, reusing one compiler", async () => {
    // The point of the sidecar: Tailwind only re-reads `@source inline(...)` when a
    // build dependency's mtime changes, and a `@import`ed file is one. Reuse a single
    // processor so Tailwind's compiler cache stays warm, exactly like a dev server.
    const processor = postcss([
      tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
      tailwindcss({ base: dir, optimize: false }),
    ]);
    const build = async () =>
      (await processor.process(`@import "tailwindcss";`, { from: join(dir, "app.css") })).css;

    expect(missingRules(await build(), ["lg:italic"])).toEqual(["lg:italic"]);

    await writeFile(join(dir, "app.tsx"), `${source}\nexport const extra = ss({ lg: "italic" });`);
    clearCache();
    expect(missingRules(await build(), ["lg:italic"])).toEqual([]);

    // And removing it takes the rule away again, rather than leaving it behind.
    await writeFile(join(dir, "app.tsx"), source);
    clearCache();
    expect(missingRules(await build(), ["lg:italic"])).toEqual(["lg:italic"]);
  });

  it("falls back to inlining when there is no file to resolve the import against", async () => {
    // PostCSS can be driven without `from`; the list still has to reach Tailwind.
    const result = await postcss([
      tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
    ]).process(`@import "tailwindcss";`, { from: undefined });
    expect(result.css).toContain("@source inline(");
    expect(result.css).toMatch(/--tailess:\s*1/);
  });

  it("loses nothing when its cache cannot be written, in dev either, so it says nothing", async () => {
    // Tailwind's plugin compiles again when a file an earlier one named has changed, and
    // this one names the sources. So the list is as good in the stylesheet itself.
    const blocked = join(dir, "blocked");
    await writeFile(blocked, "not a directory");
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const build = async () => {
        clearCache();
        const { css } = await postcss([
          tailess({ content: [dir], cacheDir: blocked }),
          tailwindcss({ base: dir, optimize: false }),
        ]).process(`@import "tailwindcss";`, { from: join(dir, "app.css") });
        return css;
      };
      expect(missingRules(await build(), expected)).toEqual([]);
      // As a dev server does it: the same process, after a save, then after a new file.
      await writeFile(
        join(dir, "app.tsx"),
        `${source}\nexport const more = ss({ lg: "italic" });\n`,
      );
      expect(missingRules(await build(), [...expected, "lg:italic"])).toEqual([]);
      await writeFile(
        join(dir, "late.tsx"),
        `import { ss } from "tailess";\nexport const late = ss({ xl: "underline" });\n`,
      );
      expect(missingRules(await build(), [...expected, "lg:italic", "xl:underline"])).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("says of each line it adds which file it is in, as other plugins expect", async () => {
    // postcss-import after it looks for a relative `@import` that names no file from the
    // working directory: "Failed to find '../node_modules/.cache/tailess/tailess.css'".
    const from = join(dir, "src", "app.css");
    await writeFile(join(dir, "blocked"), "not a directory");
    await writeFile(
      join(dir, "set.ts"),
      `import { configure } from "tailess";\nconfigure({ keys: ["tall"] });\n`,
    );
    for (const [name, added] of [
      [".cache", 1],
      ["blocked", 4],
    ] as const) {
      const seen: Array<{ css: string; file: string | undefined }> = [];
      const root = await postcss([
        tailess({ content: [dir], cacheDir: join(dir, name) }),
        {
          postcssPlugin: "after",
          Once(root) {
            root.walk((node) => {
              seen.push({ css: node.toString(), file: node.source?.input.file });
            });
          },
        },
      ]).process(`@import "tailwindcss";`, { from });
      expect(seen.length, root.css).toBeGreaterThanOrEqual(1 + added);
      expect(seen.filter(({ file }) => file !== from)).toEqual([]);
      const specifier = /@import "([^"]*tailess\.css)"/.exec(root.css)?.[1];
      expect(specifier !== undefined).toBe(name === ".cache");
      if (specifier) {
        expect(await readFile(join(dirname(from), specifier), "utf8")).toContain("@source inline(");
      }
    }
  });

  it("leaves stylesheets Tailwind does not compile untouched", async () => {
    const plain = `.a{color:red}`;
    const result = await postcss([
      tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
    ]).process(plain, {
      from: join(dir, "plain.css"),
    });
    expect(result.css).toBe(plain);
    expect(result.messages).toEqual([]);
  });

  it("keeps two differently configured instances' classes apart", async () => {
    // A monorepo root running two apps' pipelines, or a multi-compiler build: both wrote
    // one sidecar in the working directory's cache, and each app got the other's list —
    // concurrently, and again on a watcher's rebuild — with the marker present.
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
    for (const app of ["a", "b"]) {
      await mkdir(join(dir, app), { recursive: true });
      const size = app === "a" ? "p-3" : "p-7";
      await writeFile(
        join(dir, app, "x.tsx"),
        `import { ss } from "tailess";\nss({ md: "${size}" });\n`,
      );
      await writeFile(join(dir, app, "app.css"), `@import "tailwindcss";`);
    }
    const build = (app: string) =>
      postcss([
        tailess({ content: [join(dir, app)] }),
        tailwindcss({ base: join(dir, app), optimize: false }),
      ])
        .process(`@import "tailwindcss";`, { from: join(dir, app, "app.css") })
        .then((result) => result.css);
    try {
      const [a, b] = await Promise.all([build("a"), build("b")]);
      expect(missingRules(a, ["md:p-3"])).toEqual([]);
      expect(missingRules(b, ["md:p-7"])).toEqual([]);
      expect(missingRules(b, ["md:p-3"])).toEqual(["md:p-3"]);
      // One after the other in one process, as a watcher rebuilds.
      await build("b");
      expect(missingRules(await build("a"), ["md:p-3"])).toEqual([]);
    } finally {
      cwd.mockRestore();
    }
  });

  it("recognises @tailwind utilities as an entry too", async () => {
    const result = await postcss([
      tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
    ]).process(`@tailwind utilities;`, { from: join(dir, "app.css") });
    expect(result.css).toContain("tailess.css");
  });

  it("finds the entry through a relative import chain", async () => {
    // A split setup: globals.css only imports the file that imports Tailwind.
    await writeFile(join(dir, "tailwind.css"), `@import "tailwindcss";`);
    const css = await compileWithPostcss(`@import "./tailwind.css";`);
    expect(missingRules(css, expected)).toEqual([]);
    expect(css).not.toContain("@source");
  });

  it("finds the entry in a package that names its stylesheet for Tailwind alone", async () => {
    // By the `style` condition, as shadcn/ui's `tw-animate-css` is found. Tailwind compiled
    // the app's stylesheet, and none of the classes built here had a rule in it.
    const pkg = join(dir, "node_modules", "@acme", "ui");
    await mkdir(pkg, { recursive: true });
    const exports = { ".": { style: "./tw.css", default: "./index.js" } };
    await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@acme/ui", exports }));
    await writeFile(join(pkg, "index.js"), "");
    await writeFile(join(pkg, "tw.css"), `@import "tailwindcss";`);
    const css = await compileWithPostcss(`@import "@acme/ui";`);
    expect(missingRules(css, expected)).toEqual([]);
  });

  it("leaves a partial that never reaches Tailwind alone", async () => {
    await writeFile(join(dir, "reset.css"), `*{box-sizing:border-box}`);
    const input = `@import "./reset.css";\n.a{color:red}`;
    const result = await postcss([
      tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
    ]).process(input, {
      from: join(dir, "partial.css"),
    });
    expect(result.css).toBe(input);
  });

  it("leaves a @reference'd CSS module alone", async () => {
    const input = `@reference "./app.css";\n.a{@apply flex}`;
    const result = await postcss([
      tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
    ]).process(input, {
      from: join(dir, "card.module.css"),
    });
    expect(result.css).toBe(input);
  });
});

describe("markup files reach the compiler too", () => {
  /**
   * The `.tsx` fixture above is parseable as JavaScript from top to bottom. Most
   * scanned files are not: in `.vue`, `.svelte`, `.html` and `.astro` a quote is an
   * attribute delimiter or an apostrophe in prose. Reading those as JavaScript used
   * to open a string that swallowed every call after it — Vue and HTML lost all of
   * their candidates, and the failure was invisible because the class still reached
   * the element. Assert on real compiled CSS, since that is the only thing that
   * would have caught it.
   */
  it("emits CSS for calls in Vue, Svelte, HTML and Markdown, apostrophes and all", async () => {
    await writeFile(
      join(dir, "Card.vue"),
      `<template>
  <div :class="ss({ base: 'flex', md: 'grid-cols-3' })">It's here</div>
  <span :class="on('hover', 'underline')">Don't miss it</span>
</template>`,
    );
    await writeFile(
      join(dir, "Panel.svelte"),
      `<div class={ss({ base: "flex", lg: "tracking-tight" })}>Let's go</div>
<b class={on("focus", "ring-4")}>y</b>`,
    );
    await writeFile(
      join(dir, "page.html"),
      `<p>It's fine</p>\n<div class="\${ss({ xl: 'leading-loose' })}">x</div>`,
    );
    await writeFile(
      join(dir, "guide.md"),
      `# Guide\n\nHere's how you don't break it.\n\n<Demo class={ss({ sm: "font-mono" })} />`,
    );

    const css = await compileWithPostcss(`@import "tailwindcss";`);
    expect(
      missingRules(css, [
        "md:grid-cols-3",
        "hover:underline",
        "lg:tracking-tight",
        "focus:ring-4",
        "xl:leading-loose",
        "sm:font-mono",
      ]),
    ).toEqual([]);
  });
});

describe("Vite integration", () => {
  const entryId = () => join(dir, "index.css");

  /** A plugin instance wired up the way Vite would wire it. */
  function makePlugin() {
    const plugin = tailessVite({ content: [dir] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    const watched: string[] = [];
    const run = (code: string, id: string) =>
      plugin.transform.handler.call({ addWatchFile: (f: string) => watched.push(f) }, code, id);
    return { plugin, watched, run };
  }

  const sidecarOf = async (code: string): Promise<string> => {
    const specifier = /@import "([^"]*tailess\.css)"/.exec(code)?.[1] ?? "";
    return readFile(join(dir, specifier), "utf8");
  };

  it("imports a sidecar stylesheet holding the candidate list", async () => {
    const { run } = makePlugin();
    const result = await run(`@import "tailwindcss";`, entryId());

    // After the file's own `@import`: a rule ahead of an `@import` voids it in CSS.
    expect(result?.code).toMatch(/^@import "tailwindcss";\n@import "[^"]*tailess\.css";\n$/);

    const sidecar = await sidecarOf(result?.code ?? "");
    expect(sidecar).toContain("@source inline(");
    expect(sidecar).toContain("md:text-2xl");
    // The shapes only a variadic, nesting-aware scanner produces — asserted on this
    // path too, since Vite reaches the compiler through a transform rather than a
    // PostCSS plugin and could regress on its own. The sidecar lists candidates, not
    // selectors, so these are matched as the plain class names they are written as.
    expect(sidecar).toContain("sm:bg-red-500");
    expect(sidecar).toContain("md:max-xl:grid-cols-2");
    expect(sidecar).toMatch(/--tailess:\s*1/);
  });

  it("produces CSS Tailwind then compiles into every expected rule", async () => {
    const { run } = makePlugin();
    const result = await run(`@import "tailwindcss";`, entryId());
    const compiled = await postcss([tailwindcss({ base: dir, optimize: false })]).process(
      result?.code ?? "",
      { from: entryId() },
    );
    expect(missingRules(compiled.css, expected)).toEqual([]);
  });

  it("rewrites the sidecar when a class is added, so Tailwind rebuilds", async () => {
    const { run } = makePlugin();
    const first = await run(`@import "tailwindcss";`, entryId());
    expect(await sidecarOf(first?.code ?? "")).not.toContain("lg:italic");

    await writeFile(join(dir, "app.tsx"), `${source}\nexport const extra = ss({ lg: "italic" });`);

    const second = await run(`@import "tailwindcss";`, entryId());
    expect(await sidecarOf(second?.code ?? "")).toContain("lg:italic");
  });

  it("declares the scanned files and the sidecar as watch dependencies", async () => {
    const { watched, run } = makePlugin();
    const result = await run(`@import "tailwindcss";`, entryId());
    expect(watched).toContain(join(dir, "app.tsx"));
    expect(watched.some((f) => f.endsWith("tailess.css"))).toBe(true);
    expect(result).not.toBeNull();
  });

  it("runs before @tailwindcss/vite regardless of plugin order", () => {
    const plugin = tailessVite();
    // `enforce: "pre"` puts us in Tailwind's bucket; `order: "pre"` wins inside it.
    expect(plugin.enforce).toBe("pre");
    expect(plugin.transform.order).toBe("pre");
  });

  it("invalidates the entry stylesheet when a scanned file changes", async () => {
    const { plugin, run } = makePlugin();
    const emitted: Array<[string, string]> = [];
    const listeners: Array<(file: string) => void> = [];
    plugin.configureServer({
      watcher: {
        on: (event, listener) => {
          if (event === "change") listeners.push(listener);
        },
        emit: (event, file) => emitted.push([event, file]),
      },
    });
    await run(`@import "tailwindcss";`, entryId());

    await writeFile(
      join(dir, "app.tsx"),
      `${source}\nexport const extra = ss({ xl: "uppercase" });`,
    );
    for (const listener of listeners) listener(join(dir, "app.tsx"));

    // However long the rescan takes. It had 200 ms here, and a slow Mac in CI needed more.
    const told = () => expect(emitted).toEqual([["change", entryId()]]);
    await vi.waitFor(told, { timeout: 10_000 });
  });

  it("ignores changes to files it does not scan", async () => {
    const { plugin, run } = makePlugin();
    const emitted: string[] = [];
    const listeners: Array<(file: string) => void> = [];
    plugin.configureServer({
      watcher: {
        on: (event, listener) => {
          if (event === "change") listeners.push(listener);
        },
        emit: (_event, file) => emitted.push(file),
      },
    });
    await run(`@import "tailwindcss";`, entryId());

    for (const listener of listeners) {
      listener(join(dir, "notes.txt"));
      listener(join(dir, "..", "outside.tsx"));
    }
    await new Promise((r) => setTimeout(r, 200));

    expect(emitted).toEqual([]);
  });

  it("ignores non-CSS ids, ?raw/?url requests, and non-Tailwind stylesheets", async () => {
    const { run } = makePlugin();
    expect(await run(`@import "tailwindcss";`, join(dir, "main.tsx"))).toBeNull();
    expect(await run(`@import "tailwindcss";`, `${entryId()}?raw`)).toBeNull();
    expect(await run(`@import "tailwindcss";`, `${entryId()}?url`)).toBeNull();
    expect(await run(`.a{color:red}`, join(dir, "other.css"))).toBeNull();
    expect(await run(`@reference "./app.css";\n.a{@apply flex}`, join(dir, "c.module.css"))).toBe(
      null,
    );
  });

  it("finds the entry through a relative import chain", async () => {
    await writeFile(join(dir, "tailwind.css"), `@import "tailwindcss";`);
    const { run } = makePlugin();
    const result = await run(`@import "./tailwind.css";`, entryId());
    expect(result?.code).toContain("tailess.css");

    const compiled = await postcss([tailwindcss({ base: dir, optimize: false })]).process(
      result?.code ?? "",
      { from: entryId() },
    );
    expect(missingRules(compiled.css, expected)).toEqual([]);
  });

  it("rewrites the sidecar if it was deleted behind our back", async () => {
    // `vite --force` and cleanup scripts wipe the cache directory; a stale
    // "already written" flag would leave the entry importing a missing file.
    const { run } = makePlugin();
    const first = await run(`@import "tailwindcss";`, entryId());
    const specifier = /@import "([^"]*tailess\.css)"/.exec(first?.code ?? "")?.[1] ?? "";
    await rm(join(dir, specifier));

    const second = await run(`@import "tailwindcss";`, entryId());
    expect(await sidecarOf(second?.code ?? "")).toContain("@source inline(");
  });

  describe("whose cache folder cannot be written", () => {
    // A locked or read-only cache directory — transient on Windows, permanent in a
    // container whose `node_modules` another user installed. Throwing would take down the
    // whole CSS transform over something inlining handles, so this path has to degrade.
    const compiler = [
      { name: "@tailwindcss/vite:scan" },
      { name: "@tailwindcss/vite:generate:serve" },
    ];
    type Config = Parameters<ReturnType<typeof tailessVite>["configResolved"]>[0];

    /** Tailwind's PostCSS plugin in this project: CI runs these tests with the oldest one too. */
    async function installed(version: string | undefined) {
      const folder = join(dir, "node_modules/@tailwindcss/postcss");
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "package.json"), JSON.stringify({ version }));
    }

    /** The entry's code under `config`, transformed `times` over, and what was printed. */
    async function inlined(config: Config, options: TailessViteOptions = {}, times = 1) {
      const blocked = join(dir, "blocked");
      await writeFile(blocked, "not a directory");
      const plugin = tailessVite({ content: [dir], ...options });
      plugin.configResolved({ root: dir, cacheDir: blocked, ...config });
      const watched: string[] = [];
      const call = { addWatchFile: (file: string) => watched.push(file) };
      clearReported();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        let code = "";
        for (let n = 0; n < times; n += 1) {
          const result = await plugin.transform.handler.call(
            call,
            `@import "tailwindcss";`,
            entryId(),
          );
          code = result?.code ?? "";
        }
        return { code, watched, said: warn.mock.calls };
      } finally {
        warn.mockRestore();
      }
    }

    it("puts the list in the stylesheet, which gives a build every class, and says nothing", async () => {
      const { code, watched, said } = await inlined({ command: "build", plugins: compiler });
      // No `@import` of a sidecar that does not exist.
      expect(code).not.toMatch(/@import "[^"]*tailess\.css"/);
      expect(code).toContain("@source inline(");
      expect(code).toMatch(/--tailess:\s*1/);
      expect(code.startsWith(`@import "tailwindcss";\n`)).toBe(true);
      expect(watched.some((file) => file.endsWith("tailess.css"))).toBe(false);
      expect(said).toEqual([]);

      const compiled = await postcss([tailwindcss({ base: dir, optimize: false })]).process(code, {
        from: entryId(),
      });
      expect(missingRules(compiled.css, expected)).toEqual([]);
    });

    it.each<[string, Config]>([
      ["a dev server", { command: "serve", plugins: compiler }],
      [
        "a dev server with options for its watcher",
        { command: "serve", server: { watch: {} }, plugins: compiler },
      ],
      ["build --watch", { command: "build", build: { watch: {} }, plugins: compiler }],
    ])("says once, in %s, what a class added later will miss, and why", async (_, config) => {
      // `@tailwindcss/vite` compiles again when a file the stylesheet imports changes, not
      // when its text does: every class added while the server ran went without CSS.
      const { said } = await inlined(config, {}, 2);
      expect(said).toHaveLength(1);
      // One line: the error it came from has a stack trace, which tells the reader nothing.
      expect(said[0]).toHaveLength(1);
      const text = String(said[0]?.[0]);
      expect(text).not.toContain("\n");
      expect(text).toMatch(/cannot hold the class list \(E[A-Z]+: .*mkdir .*blocked/);
      expect(text).toContain("has no CSS until you save the stylesheet or restart");
      expect(text).toMatch(/Make that folder writable, or set `cacheDir` in the Vite config/);
    });

    it.each<[string, Config, TailessViteOptions?]>([
      [
        "a server that follows no files",
        { command: "serve", server: { watch: null }, plugins: compiler },
      ],
      [
        "a build that is told not to watch",
        { command: "build", build: { watch: null }, plugins: compiler },
      ],
      ["Tailwind compiled through PostCSS", { command: "serve", plugins: [{ name: "vite:css" }] }],
      ["a host that names no plugins", { command: "serve" }],
      ['diagnostics: "off"', { command: "serve", plugins: compiler }, { diagnostics: "off" }],
    ])("says nothing with %s", async (_, config, options) => {
      await installed("4.3.3");
      const { code, said } = await inlined(config, options);
      expect(code).toContain("@source inline(");
      expect(said).toEqual([]);
    });

    it.each<[string | undefined, number]>([
      // The first to compile a stylesheet again when its text has changed is 4.3.3.
      ["4.1.0", 1],
      ["4.2.2", 1],
      ["4.3.2", 1],
      ["4.3.3", 0],
      ["4.3.20", 0],
      ["4.10.0", 0],
      ["5.0.0", 0],
      ["0.0.0-insiders.d8c4df8", 0],
      [undefined, 0],
    ])("goes by the version of @tailwindcss/postcss: %s, %i time(s)", async (version, times) => {
      await installed(version);
      const plugins = [{ name: "vite:css" }];
      expect((await inlined({ command: "serve", plugins })).said).toHaveLength(times);
      expect((await inlined({ command: "build", plugins })).said).toEqual([]);
    });

    it.runIf(process.platform === "win32")("says so of a folder no import leads to", async () => {
      // As on a network share: a path that begins with `//` once it is written in CSS.
      const cacheDir = `\\\\?\\${join(dir, "fine")}`;
      const { code, said } = await inlined({ command: "serve", plugins: compiler, cacheDir });
      expect(code).toContain("@source inline(");
      expect(said).toHaveLength(1);
      const text = String(said[0]?.[0]);
      expect(text).toContain("(a stylesheet cannot import from a network share, ");
      // It can be written, so that is no advice.
      expect(text).toMatch(/way\. Set `cacheDir` in the Vite config to a folder on a drive\.$/);
      // Written there all the same: it is the import that leads nowhere.
      const written = await readdir(join(dir, "fine", "tailess"), { recursive: true });
      expect(written.filter((file) => file.endsWith("tailess.css"))).toHaveLength(1);
    });

    it("says it of each folder, and nothing of one that can be written", async () => {
      const config = { command: "serve", plugins: compiler };
      const folders = [join(dir, "one"), join(dir, "two"), join(dir, "fine")];
      for (const path of folders.slice(0, 2)) await writeFile(path, "not a directory");
      clearReported();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        for (const cacheDir of folders) {
          const plugin = tailessVite({ content: [dir] });
          plugin.configResolved({ root: dir, cacheDir, ...config });
          const call = { addWatchFile: () => {} };
          await plugin.transform.handler.call(call, `@import "tailwindcss";`, entryId());
        }
        const said = warn.mock.calls.map(([text]) => String(text));
        expect(said).toHaveLength(2);
        expect(said[0]).toContain(folders[0]);
        expect(said[1]).toContain(folders[1]);
      } finally {
        warn.mockRestore();
      }
    });
  });

  it("says nothing about a breakpoint the project declared a key for", async () => {
    // The theme check runs after the scan, which is what knows the declared keys.
    await writeFile(
      join(dir, "setup.ts"),
      [`import { configure } from "tailess";`, `configure({ keys: ["3xl"] });`].join("\n"),
    );
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { run } = makePlugin();
      const css = [
        `@import "tailwindcss";`,
        "@theme { --breakpoint-3xl: 120rem; --breakpoint-4xl: 140rem; }",
      ].join("\n");
      await run(css, entryId());
      const said = warn.mock.calls.map((args) => String(args[0]));
      expect(said.some((m) => m.includes('"4xl" breakpoint'))).toBe(true);
      expect(said.some((m) => m.includes('"3xl" breakpoint'))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("explains a misread token dropped in one string, having read the theme first", async () => {
    // The scan reports its findings before this plugin reached the CSS, so a dead class
    // the theme explains has to wait for the theme: read first, reported after.
    await writeFile(
      join(dir, "hero.tsx"),
      `import { ss } from "tailess";\nexport const h = ss({ md: "text-hero text-red-500" });\n`,
    );
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { run } = makePlugin();
      await run(`@import "tailwindcss";\n@theme { --text-hero: 4rem; }`, entryId());
      const said = warn.mock.calls.map((args) => String(args[0]));
      expect(said.filter((m) => m.includes('"text-hero" never reaches the element'))).toEqual([
        expect.stringContaining("the default merge reads it as a text color"),
      ]);
      expect(said.some((m) => m.includes('misreads a class your CSS adds: "text-hero"'))).toBe(
        true,
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("handles the query-suffixed ids Vite actually passes", async () => {
    const { run } = makePlugin();
    for (const suffix of ["?direct", "?used", ""]) {
      const result = await run(`@import "tailwindcss";`, `${entryId()}${suffix}`);
      expect(result?.code, suffix).toContain("@import");
    }
  });
});

describe("plugin ordering", () => {
  it("says so when it runs after Tailwind instead of failing silently", async () => {
    // Getting the order wrong is the one setup mistake with no other signal: the
    // build succeeds and every runtime-built class quietly loses its CSS.
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await postcss([
      tailwindcss({ base: dir, optimize: false }),
      tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
    ]).process(`@import "tailwindcss";`, { from: join(dir, "app.css") });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("ran after");
    // And it still leaves Tailwind's output alone rather than corrupting it.
    expect(result.css).not.toContain("@source");
    expect(missingRules(result.css, expected).sort()).toEqual([...expected].sort());
    warn.mockRestore();
  });

  it("stays quiet in the correct order", async () => {
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await compileWithPostcss(`@import "tailwindcss";`);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  /** Tailwind's output for `css`: what a bundler plugin hands PostCSS when it compiles first. */
  const precompiled = async (css = `@import "tailwindcss";`) =>
    (
      await postcss([tailwindcss({ base: dir, optimize: false })]).process(css, {
        from: join(dir, "app.css"),
      })
    ).css;

  it("does not send a stylesheet compiled before PostCSS ran back to a config that is right", async () => {
    // Rsbuild's pluginTailwindcss compiles in a webpack loader ahead of postcss-loader, and
    // @tailwindcss/vite ahead of Vite's PostCSS. "tailess/postcss" was first in the config,
    // and the warning said to list it first.
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await postcss([
        tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
        tailwindcss({ base: dir, optimize: false }),
      ]).process(await precompiled(), { from: join(dir, "app.css") });
      expect(warn).toHaveBeenCalledTimes(1);
      const said = String(warn.mock.calls[0]?.[0]);
      expect(said).toContain("Tailwind compiled this stylesheet before PostCSS ran");
      expect(said).toContain("Your postcss config is not the problem");
      expect(said).toContain("pluginTailwindcss");
      expect(said).toContain('With @tailwindcss/vite, add tailess() from "tailess/vite"');
      expect(said).not.toContain('List "tailess/postcss" first');
    } finally {
      warn.mockRestore();
    }
  });

  it("says the same when nothing in the chain compiles Tailwind", async () => {
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await postcss([tailess({ content: [dir], cacheDir: join(dir, ".cache") })]).process(
        await precompiled(),
        { from: join(dir, "app.css") },
      );
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("compiled this stylesheet before PostCSS");
    } finally {
      warn.mockRestore();
    }
  });

  it("stays quiet on CSS Tailwind compiled with the list tailess emit writes", async () => {
    // The emitted stylesheet carries the list into the compile, so every class has its
    // rule whatever compiled Tailwind: a warning there fires on working code.
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const css = await precompiled(`@import "tailwindcss";\n:root{--tailess:1}`);
      expect(css).toMatch(/--tailess:\s*1/);
      await postcss([
        tailess({ content: [dir], cacheDir: join(dir, ".cache") }),
        tailwindcss({ base: dir, optimize: false }),
      ]).process(css, { from: join(dir, "app.css") });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("a stylesheet the Vite plugin got to first, through PostCSS", () => {
  // A Vite project whose `postcss.config` is shared with Next.js — Storybook's
  // nextjs-vite — runs both plugins, and Vite runs PostCSS after every `pre` transform.
  // The PostCSS one finds the Vite one's injection in the text it is handed. It still adds
  // its own list, which its options may make wider, and stops warning about what the Vite
  // plugin covers.
  const entry = () => join(dir, "index.css");
  const viteCode = async (given: { cacheDir?: string; content?: string[] } = {}) => {
    const plugin = tailessVite({ content: given.content ?? [dir] });
    plugin.configResolved({ root: dir, cacheDir: given.cacheDir ?? join(dir, ".vite") });
    const call = { addWatchFile: () => {} };
    const result = await plugin.transform.handler.call(call, `@import "tailwindcss";`, entry());
    return result?.code ?? "";
  };
  const postcssPlugin = () => tailess({ content: [dir], cacheDir: join(dir, ".cache") });
  const compiler = () => tailwindcss({ base: dir, optimize: false });

  /**
   * The CSS a real Vite build of `entry()` emits, with Tailwind compiled through PostCSS.
   * What Vite warns about goes to `said`.
   */
  const viteBuild = async (
    plugins: { vite: unknown[]; postcss: unknown[] },
    said: string[] = [],
  ) => {
    const { build, createLogger } = await loadVite();
    const customLogger = createLogger("silent");
    customLogger.warn = (text) => said.push(text);
    customLogger.warnOnce = (text) => said.push(text);
    const output = await build({
      root: dir,
      configFile: false,
      logLevel: "silent",
      customLogger,
      css: { postcss: { plugins: plugins.postcss as never[] } },
      plugins: plugins.vite as never[],
      build: { write: false, rollupOptions: { input: entry() } },
    });
    const bundle = (Array.isArray(output) ? output : [output]) as Array<{
      output: Array<{ type: string; fileName: string; source?: string | Uint8Array }>;
    }>;
    const asset = bundle[0]?.output.find((file) => file.fileName.endsWith(".css"));
    return String(asset?.source ?? "");
  };

  /** shadcn/ui's `globals.css`, in the part that matters: a statement after the import. */
  const shadcn = [
    `@import "tailwindcss";`,
    "@custom-variant dark (&:is(.dark *));",
    ":root { --radius: 0.625rem; }",
  ].join("\n");

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("adds its own list beside it, and Tailwind has every class", async () => {
    const result = await postcss([postcssPlugin(), compiler()]).process(await viteCode(), {
      from: entry(),
    });
    expect(result.messages.some((message) => message.plugin === "tailess")).toBe(true);
    expect(missingRules(result.css, expected)).toEqual([]);
  });

  it("keeps the classes only its own options reach", async () => {
    // A `postcss.config` shared with Next.js can scan a package the Vite plugin does not.
    // Deferring to the narrower list leaves every class only the wider one has with no CSS,
    // and nothing printed.
    const narrow = await viteCode({ content: [join(dir, "app.tsx")] });
    const alone = await postcss([compiler()]).process(narrow, { from: entry() });
    expect(missingRules(alone.css, ["lg:p-6", "xl:hover:underline"])).toHaveLength(2);
    const both = await postcss([postcssPlugin(), compiler()]).process(narrow, { from: entry() });
    expect(missingRules(both.css, expected)).toEqual([]);
  });

  it("gives Vite no reason to report a broken plugin when its cache cannot be written", async () => {
    // Vite prints that "a PostCSS plugin did not pass the `from` option" for a declaration
    // that does not say which file it is in: the marker, once the list went in with it.
    await writeFile(join(dir, "blocked"), "not a directory");
    await writeFile(entry(), `@import "tailwindcss";\n`);
    const said: string[] = [];
    const css = await viteBuild(
      {
        vite: [],
        postcss: [tailess({ content: [dir], cacheDir: join(dir, "blocked") }), compiler()],
      },
      said,
    );
    expect(missingFromBuild(css, expected)).toEqual([]);
    expect(said).toEqual([]);
  });

  it("says nothing about the order when listed after Tailwind's", async () => {
    // Tailwind compiled with the Vite plugin's list, so "no variant class will have any
    // CSS" would be false — and Tailwind's output attributes the list's rules to the entry.
    clearReported();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await postcss([compiler(), postcssPlugin()]).process(await viteCode(), {
      from: entry(),
    });
    expect(warn).not.toHaveBeenCalled();
    expect(missingRules(result.css, expected)).toEqual([]);
  });

  it("knows the list the Vite plugin inlined when it could not write a file", async () => {
    const blocked = join(dir, "blocked");
    await writeFile(blocked, "not a directory");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const code = await viteCode({ cacheDir: blocked });
    expect(code).toContain("@source inline(");
    clearReported();
    warn.mockClear();
    const result = await postcss([compiler(), postcssPlugin()]).process(code, { from: entry() });
    expect(warn).not.toHaveBeenCalled();
    expect(missingRules(result.css, expected)).toEqual([]);
  });

  it("keeps every class in a real Vite build, where Vite's own postcss-import ran first", async () => {
    // Vite hands PostCSS a `from` with forward slashes on Windows, and has inlined the
    // sidecar by the time the plugin runs: the case the tests above stand in for.
    await writeFile(entry(), `${shadcn}\n`);
    const css = await viteBuild({
      vite: [tailessVite({ content: [dir] })],
      postcss: [postcssPlugin(), compiler()],
    });
    expect(missingFromBuild(css, expected)).toEqual([]);
  });

  it("has every class from the Vite plugin alone, after a statement like shadcn/ui's", async () => {
    // Injected after `@custom-variant`, the sidecar's import was one Vite's postcss-import
    // deletes, and with Tailwind compiled through PostCSS every runtime-built class went.
    await writeFile(entry(), `${shadcn}\n`);
    const css = await viteBuild({ vite: [tailessVite({ content: [dir] })], postcss: [compiler()] });
    expect(missingFromBuild(css, expected)).toEqual([]);
  });

  it("has every class where the entry names the file beside without a dot", async () => {
    // `@import "base.css"` is that file to Vite, and was no file at all to the plugin.
    await writeFile(join(dir, "base.css"), `${shadcn}\n`);
    await writeFile(entry(), `@import "base.css";\n`);
    const css = await viteBuild({ vite: [tailessVite({ content: [dir] })], postcss: [compiler()] });
    expect(missingFromBuild(css, expected)).toEqual([]);
  });

  it("still injects into a stylesheet that imports a tailess.css of its own", async () => {
    // Only a sidecar an integration in this process writes, and so keeps fresh, counts.
    await mkdir(join(dir, "tailess"));
    await writeFile(join(dir, "tailess", "tailess.css"), ".brand{color:red}");
    const css = `@import "tailwindcss";\n@import "./tailess/tailess.css";`;
    const result = await postcss([postcssPlugin(), compiler()]).process(css, { from: entry() });
    expect(result.messages.some((message) => message.plugin === "tailess")).toBe(true);
    expect(missingRules(result.css, expected)).toEqual([]);
  });
});

describe("tailess/postcss in Vite's dev server", () => {
  // Vite rebuilds a stylesheet only for files it already depends on, and expands a
  // dir-dependency once, so a class in a file created while it runs waits for another
  // save. The plugin says so once, in dev, and names the plugin that follows new files.
  const viteUrlRewrite = { postcssPlugin: "vite-url-rewrite", Once() {} };
  const from = () => join(dir, "app.css");
  const plugin = (options: Parameters<typeof tailess>[0] = {}) =>
    tailess({ content: [dir], cacheDir: join(dir, ".cache"), ...options });
  let env: string | undefined;

  beforeEach(() => {
    env = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    clearReported();
  });

  afterEach(() => {
    if (env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = env;
    vi.restoreAllMocks();
  });

  it("says once that the Vite plugin follows new files, and keeps working", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const chain = () => [plugin(), tailwindcss({ base: dir, optimize: false }), viteUrlRewrite];
    await postcss(chain()).process(`@import "tailwindcss";`, { from: from() });
    const again = await postcss(chain()).process(`@import "tailwindcss";`, { from: from() });

    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain("a file created after it was built");
    expect(message).toContain('tailess() from "tailess/vite"');
    expect(message).toContain("viteFinal");
    expect(missingRules(again.css, expected)).toEqual([]);
  });

  it.each([
    ["in a production build", { env: "production" }],
    ["under Vitest", { env: "test" }],
    ["outside Vite", { vite: false }],
    ['with diagnostics: "off"', { options: { diagnostics: "off" as const } }],
    ["for a stylesheet Tailwind does not compile", { css: ".card { color: red; }" }],
  ])(
    "stays quiet %s",
    async (_, given: {
      env?: string;
      vite?: boolean;
      options?: Parameters<typeof tailess>[0];
      css?: string;
    }) => {
      if (given.env) process.env.NODE_ENV = given.env;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const chain = [
        plugin(given.options),
        tailwindcss({ base: dir, optimize: false }),
        ...(given.vite === false ? [] : [viteUrlRewrite]),
      ];
      await postcss(chain).process(given.css ?? `@import "tailwindcss";`, { from: from() });
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it("stays quiet in a build that keeps the project's NODE_ENV=development", async () => {
    // A `.env` or the shell can hold it through `vite build`, and `astro build --devOutput`
    // sets it on purpose: only the command line tells such a build from the dev server.
    const argv = process.argv;
    process.argv = [argv[0] as string, argv[1] as string, "build"];
    try {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const chain = [plugin(), tailwindcss({ base: dir, optimize: false }), viteUrlRewrite];
      await postcss(chain).process(`@import "tailwindcss";`, { from: from() });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      process.argv = argv;
    }
  });

  it("stays quiet once the Vite plugin is there", async () => {
    const vite = tailessVite({ content: [dir] });
    vite.configResolved({ root: dir, cacheDir: join(dir, ".vite") });
    const call = { addWatchFile: () => {} };
    const code = await vite.transform.handler.call(call, `@import "tailwindcss";`, from());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const chain = [plugin(), tailwindcss({ base: dir, optimize: false }), viteUrlRewrite];
    await postcss(chain).process(code?.code ?? "", { from: from() });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("Vite: content paths and server lifecycle", () => {
  const entryId = () => join(dir, "index.css");

  it("resolves a relative content path against Vite's root, not the cwd", async () => {
    // `vite build apps/web`, a monorepo task run from the workspace root, or a
    // `--config` elsewhere all leave cwd !== root. Resolving against cwd then walks a
    // directory that does not exist: the scan finds nothing, the sidecar still gets
    // its marker so the runtime check reports success, and every class silently
    // loses its CSS. The README documents these paths as root-relative.
    const nested = join(dir, "app");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "page.tsx"), source);
    // Nothing named "app" exists under the real cwd, so a cwd-relative read finds none.
    expect(process.cwd()).not.toBe(dir);

    const plugin = tailessVite({ content: ["app"] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    const result = await plugin.transform.handler.call(
      { addWatchFile: () => {} },
      `@import "tailwindcss";`,
      entryId(),
    );

    const specifier = /@import "([^"]+tailess\.css)"/.exec(result?.code ?? "")?.[1] ?? "";
    expect(await readFile(join(dir, specifier), "utf8")).toContain("md:text-2xl");
  });

  it("leaves an absolute content path alone", async () => {
    const plugin = tailessVite({ content: [dir] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    const result = await plugin.transform.handler.call(
      { addWatchFile: () => {} },
      `@import "tailwindcss";`,
      entryId(),
    );
    const specifier = /@import "([^"]+tailess\.css)"/.exec(result?.code ?? "")?.[1] ?? "";
    expect(await readFile(join(dir, specifier), "utf8")).toContain("md:text-2xl");
  });

  it("warns when an explicit content option matches nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const plugin = tailessVite({ content: ["does-not-exist"] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    await plugin.transform.handler.call(
      { addWatchFile: () => {} },
      `@import "tailwindcss";`,
      entryId(),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("matched no files");
    warn.mockRestore();
  });

  it("warns the same way through the PostCSS plugin, naming the glob case", async () => {
    // Only the Vite plugin had the warning, while the README promised both did — and a
    // v3-style glob is what a Next.js or PostCSS CLI user reaches for first. Every
    // prefixed class went unstyled with the marker present and nothing said.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await writeFile(join(dir, "app.css"), `@import "tailwindcss";`);
    for (const content of [[join(dir, "src", "**", "*.tsx")], [join(dir, "nope")]]) {
      clearReported();
      warn.mockClear();
      await postcss([
        tailess({ content, cacheDir: join(dir, ".cache") }),
        tailwindcss({ base: dir, optimize: false }),
      ]).process(`@import "tailwindcss";`, { from: join(dir, "app.css") });
      const said = warn.mock.calls.map((call) => String(call[0]));
      expect(said.filter((m) => m.includes("matched no files"))).toHaveLength(1);
      expect(said.some((m) => m.includes("Wildcards are not expanded"))).toBe(
        content[0]?.includes("*") === true,
      );
    }
    warn.mockRestore();
  });

  it("warns when an extensions list matches nothing, with content left at its default", async () => {
    // `extensions: ["*.tsx"]` unstyled every prefixed class with the marker present and no
    // warning, because the check only ran for an explicit `content`.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const extensions of [["*.tsx"], [], ["mjs"]]) {
      clearReported();
      warn.mockClear();
      const plugin = tailessVite({ extensions });
      plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
      await plugin.transform.handler.call(
        { addWatchFile: () => {} },
        `@import "tailwindcss";`,
        entryId(),
      );
      const said = warn.mock.calls.map((call) => String(call[0]));
      expect(
        said.filter((m) => m.includes("matched no files")),
        String(extensions),
      ).toHaveLength(1);
      expect(said.some((m) => m.includes(`with an extension in [${extensions.join(", ")}]`))).toBe(
        true,
      );
      expect(said.some((m) => m.includes("not globs"))).toBe(extensions[0] === "*.tsx");
    }

    clearReported();
    warn.mockClear();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
    await writeFile(join(dir, "app.css"), `@import "tailwindcss";`);
    await postcss([
      tailess({ extensions: ["*.tsx"], cacheDir: join(dir, ".cache") }),
      tailwindcss({ base: dir, optimize: false }),
    ]).process(`@import "tailwindcss";`, { from: join(dir, "app.css") });
    cwd.mockRestore();
    expect(warn.mock.calls.some((call) => String(call[0]).includes("matched no files"))).toBe(true);
    warn.mockRestore();
  });

  it("stays quiet when an extensions list matches the project's files", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    clearReported();
    const plugin = tailessVite({ extensions: ["tsx"] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    await plugin.transform.handler.call(
      { addWatchFile: () => {} },
      `@import "tailwindcss";`,
      entryId(),
    );
    expect(warn.mock.calls.some((call) => String(call[0]).includes("matched no files"))).toBe(
      false,
    );
    warn.mockRestore();
  });

  it("registers listeners again on a restarted server", async () => {
    // Vite calls configureServer once per server, and reuses a plugin instance
    // supplied through inlineConfig across a restart. A latch on the instance would
    // leave the new watcher with no tailess listeners, and new classes would stop
    // reaching Tailwind with nothing logged.
    const plugin = tailessVite({ content: [dir] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });

    const makeServer = () => {
      const events: string[] = [];
      return {
        events,
        server: { watcher: { on: (event: string) => events.push(event), emit: () => true } },
      };
    };

    const first = makeServer();
    plugin.configureServer(first.server);
    expect(first.events).toEqual(["change", "add", "unlink"]);

    const second = makeServer();
    plugin.configureServer(second.server);
    expect(second.events).toEqual(["change", "add", "unlink"]);

    // ...but the same watcher twice must not double-register.
    plugin.configureServer(second.server);
    expect(second.events).toEqual(["change", "add", "unlink"]);
  });
});

describe("two apps that share a cache directory, built at once", () => {
  // Vite gives every root under one package.json `<package>/node_modules/.vite`, and a
  // monorepo can point every app's PostCSS plugin at one `cacheDir`. Both put two apps'
  // lists in one file, and in a parallel build (turbo, nx) one app's stylesheet could
  // compile the other's. The hooks below hold app A between its tailess step and its CSS
  // until B has written: the window a parallel build can hit, every time.
  const css = `@import "tailwindcss";\n`;
  const sizes = { a: "p-3", b: "p-7" } as const;

  beforeEach(async () => {
    for (const [app, size] of Object.entries(sizes)) {
      await mkdir(join(dir, app), { recursive: true });
      await writeFile(
        join(dir, app, "x.tsx"),
        `import { ss } from "tailess";\nss({ md: "${size}" });\n`,
      );
      await writeFile(join(dir, app, "app.css"), css);
      await writeFile(join(dir, app, "main.js"), `import "./app.css";\n`);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A promise that settles when `open` is called. */
  const latch = () => {
    let open = (): void => undefined;
    const shut = new Promise<void>((settle) => {
      open = () => settle();
    });
    return { open: () => open(), shut };
  };

  /** A Vite plugin that runs `step` on each app's stylesheet. */
  const onCss = (name: string, step: () => unknown, order?: "pre") => ({
    name,
    enforce: "pre" as const,
    transform: {
      ...(order ? { order } : {}),
      async handler(_code: string, id: string) {
        if (id.split("?")[0]?.endsWith("app.css")) await step();
        return null;
      },
    },
  });

  /** The CSS a real Vite build of `app` emits, with Tailwind compiled through PostCSS. */
  const viteBuild = async (app: string, plugins: unknown[]) => {
    const { build } = await loadVite();
    const output = await build({
      root: join(dir, app),
      configFile: false,
      logLevel: "silent",
      css: {
        postcss: {
          plugins: [tailwindcss({ base: join(dir, app), optimize: false })] as never[],
        },
      },
      plugins: plugins as never[],
      build: { write: false, rollupOptions: { input: join(dir, app, "main.js") } },
    });
    const bundle = (Array.isArray(output) ? output : [output]) as Array<{
      output: Array<{ fileName: string; source?: string | Uint8Array }>;
    }>;
    return String(bundle[0]?.output.find((file) => file.fileName.endsWith(".css"))?.source ?? "");
  };

  it("keeps each Vite root's own list when they sit under one package.json", async () => {
    await writeFile(join(dir, "package.json"), `{ "name": "workspace", "private": true }\n`);
    const aWrote = latch();
    const bWrote = latch();
    const [a, b] = await Promise.all([
      viteBuild("a", [
        tailessVite(),
        onCss("a-wrote", async () => {
          aWrote.open();
          await bWrote.shut;
        }),
      ]),
      viteBuild("b", [
        onCss("b-waits", () => aWrote.shut, "pre"),
        tailessVite(),
        onCss("b-wrote", () => bWrote.open()),
      ]),
    ]);
    expect(missingRules(a, ["md:p-3"])).toEqual([]);
    expect(missingRules(a, ["md:p-7"])).toEqual(["md:p-7"]);
    expect(missingRules(b, ["md:p-7"])).toEqual([]);
    expect(missingRules(b, ["md:p-3"])).toEqual(["md:p-3"]);
  });

  it("keeps the path it had for a root with a package.json of its own", async () => {
    // Its cache is its own, so only an instance scanning the same root writes there.
    await writeFile(join(dir, "a", "package.json"), `{ "name": "a", "private": true }\n`);
    expect(missingRules(await viteBuild("a", [tailessVite()]), ["md:p-3"])).toEqual([]);
    const plain = join(dir, "a", "node_modules", ".vite", "tailess", "tailess.css");
    expect(await readFile(plain, "utf8")).toContain("md:p-3");
  });

  it("keeps each PostCSS app's own list when they share one cacheDir", async () => {
    // `content` left to the working directory, which used to give the file no scope.
    const cwd = vi.spyOn(process, "cwd");
    const cacheDir = join(dir, "shared-cache");
    const listed = (app: string) => {
      cwd.mockReturnValue(join(dir, app));
      return postcss([tailess({ cacheDir })]).process(css, { from: join(dir, app, "app.css") });
    };
    const a = await listed("a");
    await listed("b");
    cwd.mockReturnValue(join(dir, "a"));
    const out = await postcss([tailwindcss({ base: join(dir, "a"), optimize: false })]).process(
      a.css,
      { from: join(dir, "a", "app.css") },
    );
    expect(missingRules(out.css, ["md:p-3"])).toEqual([]);
    expect(missingRules(out.css, ["md:p-7"])).toEqual(["md:p-7"]);
  });

  it("keeps the path it had in the working directory's own cache", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(join(dir, "a"));
    const result = await postcss([tailess()]).process(css, { from: join(dir, "a", "app.css") });
    expect(result.css).toContain(`@import "./node_modules/.cache/tailess/tailess.css"`);
  });
});

describe('diagnostics: "error" and a theme that adds rather than removes', () => {
  // README "Keys your own CSS adds" declares `3xl` and a custom variant, and README
  // "Plugin options" recommends `diagnostics: "error"` for CI. The two together failed
  // the build on a note that itself said the class works.
  async function build(theme: string): Promise<string> {
    const project = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-drift-"));
    try {
      await writeFile(join(project, "a.tsx"), `ss({ md: "p-4" })`);
      const css = `@import "tailwindcss";\n${theme}\n`;
      const result = await postcss([
        tailess({ content: [project], cacheDir: join(project, ".cache"), diagnostics: "error" }),
        tailwindcss({ base: project, optimize: false }),
      ]).process(css, { from: join(project, "app.css") });
      return result.css;
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  }

  it("builds a project that adds a breakpoint, a variant or moves a width", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(build(`@theme { --breakpoint-3xl: 120rem; }`)).resolves.toContain("--tailess");
    await expect(
      build(`@custom-variant sidebar-open (&:is(.sidebar-open *));`),
    ).resolves.toBeTruthy();
    await expect(build(`@theme { --breakpoint-md: 50rem; }`)).resolves.toBeTruthy();
    warn.mockRestore();
  });

  it("builds a project whose theme token the default merge misreads: that is a note", async () => {
    // The token works on its own, and in every call that never pairs it with a color.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(build(`@theme { --text-hero: 4rem; }`)).resolves.toContain("--tailess");
    warn.mockRestore();
  });

  it("still fails a project whose theme removes a breakpoint a key needs", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(build(`@theme { --breakpoint-md: initial; }`)).rejects.toThrow(
      /build-time diagnostic/,
    );
    warn.mockRestore();
  });
});

describe("a Tailwind prefix written in the entry stylesheet, through PostCSS", () => {
  // With prefix(tw) and nothing handing tailess the same prefix, every class it builds
  // puts its variants in front of the prefix. The PostCSS plugin rebuilt each @import as
  // its bare specifier before the theme check read it, so the prefix on the entry's own
  // import was dropped and never reported — only one nested a file deeper was. The Vite
  // plugin passes the full CSS.
  async function build(css: string, diagnostics: "warn" | "error", source?: string) {
    const project = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-prefix-"));
    try {
      await writeFile(join(project, "a.tsx"), source ?? `ss({ hover: "tw:skew-y-3" })`);
      return await postcss([
        tailess({ content: [project], cacheDir: join(project, ".cache"), diagnostics }),
        tailwindcss({ base: project, optimize: false }),
      ]).process(css, { from: join(project, "app.css") });
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  }

  it("reports it when nothing configures it, and fails the build under diagnostics: error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    clearReported();
    await build(`@import "tailwindcss" prefix(tw);`, "warn");
    expect(
      warn.mock.calls
        .map((c) => String(c[0]))
        .some((m) => m.includes("prefix(tw)") && m.includes('configure({ prefix: "tw" })')),
    ).toBe(true);
    clearReported();
    await expect(build(`@import "tailwindcss" prefix(tw) layer(base);`, "error")).rejects.toThrow(
      /build-time diagnostic/,
    );
    warn.mockRestore();
  });

  it("says nothing once the source configures it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    clearReported();
    const source = `import { configure, ss } from "tailess";\nconfigure({ prefix: "tw" });\nss({ hover: "tw:skew-y-3" })`;
    await expect(build(`@import "tailwindcss" prefix(tw);`, "error", source)).resolves.toBeTruthy();
    warn.mockRestore();
  });
});

describe("a project that imports Tailwind with a prefix", () => {
  // The whole loop: the classes the runtime builds once configured, the candidates the
  // plugin hands Tailwind, and the rules Tailwind generates for them.
  const source =
    `import { configure, on, ss } from "tailess";\nconfigure({ prefix: "tw" });\n` +
    `export const a = ss({ base: "tw:flex", md: "tw:p-4", lg: on("hover", "tw:underline") });`;
  const entry = `@import "tailwindcss" prefix(tw);\n`;

  /** What the runtime puts on the element, with the same prefix configured. */
  function built(): string[] {
    configure({ prefix: "tw" });
    try {
      return ss({ base: "tw:flex", md: "tw:p-4", lg: on("hover", "tw:underline") }).split(" ");
    } finally {
      configure({ prefix: "" });
    }
  }

  /** The ones only the plugin can hand Tailwind: not literal in the source. */
  const runtimeBuilt = (): string[] => built().filter((cls) => !source.includes(`"${cls}"`));

  /** A folder of its own, away from the fixture the rest of this file shares. */
  async function project(): Promise<string> {
    const root = join(dir, "prefixed");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "a.tsx"), source);
    return root;
  }

  it("builds every class with the prefix first", () => {
    expect(built()).toEqual(["tw:flex", "tw:md:p-4", "tw:lg:hover:underline"]);
    expect(runtimeBuilt()).toEqual(["tw:md:p-4", "tw:lg:hover:underline"]);
  });

  it("gets a rule for each through the PostCSS plugin", async () => {
    const root = await project();
    const result = await postcss([
      tailess({ content: [root], cacheDir: join(root, ".cache"), diagnostics: "error" }),
      tailwindcss({ base: root, optimize: false }),
    ]).process(entry, { from: join(root, "index.css") });
    expect(missingRules(result.css, runtimeBuilt())).toEqual([]);
  });

  it("gets a rule for each through the Vite plugin", async () => {
    const root = await project();
    const plugin = tailessVite({ content: [root], diagnostics: "error" });
    plugin.configResolved({ root, cacheDir: join(root, ".cache") });
    const from = join(root, "index.css");
    const result = await plugin.transform.handler.call({ addWatchFile: () => {} }, entry, from);
    const compiled = await postcss([tailwindcss({ base: root, optimize: false })]).process(
      result?.code ?? "",
      { from },
    );
    expect(missingRules(compiled.css, runtimeBuilt())).toEqual([]);
  });
});

describe("a runtime-built class with a double quote in it", () => {
  it("reaches the stylesheet through the PostCSS plugin", async () => {
    // `@source inline("…")` cannot carry a `"`, so the class used to be dropped from the
    // candidate list — unstyled, with `check` passing. It goes in a single-quoted
    // directive now.
    const project = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-dq-"));
    try {
      await writeFile(join(project, "a.tsx"), `ss({ md: 'after:content-["x"]', lg: "p-4" })`);
      const result = await postcss([
        tailess({ content: [project], cacheDir: join(project, ".cache") }),
        tailwindcss({ base: project, optimize: false }),
      ]).process(`@import "tailwindcss";`, { from: join(project, "app.css") });
      expect(missingRules(result.css, ['md:after:content-["x"]', "lg:p-4"])).toEqual([]);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});

describe("a runtime-built class with a semicolon in it, or past 255 characters", () => {
  // Both were dropped from the candidate list — the `;` on the reading that it would end
  // the directive, the length for no reason Tailwind has — so an inlined image and a
  // layered gradient were unstyled while `check` passed. CI's floors job runs this on
  // Tailwind 4.1.0, the first release that reads `@source inline(…)`.
  const image = "bg-[url(data:image/svg+xml;base64,PHN2Zz4=)]";
  const layer = "radial-gradient(at_40%_20%,hsla(28,100%,74%,1)_0px,transparent_50%)";
  const gradient = `bg-[${Array(5).fill(layer).join(",")}]`;
  // Classes after the `;` in the same directive, which a `;` that ended it would take.
  const source = `ss({ md: "${image} p-4", lg: "${gradient}", xl: "p-6" })`;
  const classes = [`md:${image}`, "md:p-4", `lg:${gradient}`, "xl:p-6"];

  async function project(): Promise<string> {
    const root = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-semi-"));
    await writeFile(join(root, "a.tsx"), source);
    return root;
  }

  it("reaches the stylesheet through the PostCSS plugin", async () => {
    const root = await project();
    try {
      const result = await postcss([
        tailess({ content: [root], cacheDir: join(root, ".cache"), diagnostics: "error" }),
        tailwindcss({ base: root, optimize: false }),
      ]).process(`@import "tailwindcss";`, { from: join(root, "app.css") });
      expect(gradient.length).toBeGreaterThan(255);
      expect(missingRules(result.css, classes)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reaches the stylesheet through the Vite plugin", async () => {
    const root = await project();
    try {
      const plugin = tailessVite({ content: [root], diagnostics: "error" });
      plugin.configResolved({ root, cacheDir: join(root, ".cache") });
      const from = join(root, "app.css");
      const result = await plugin.transform.handler.call(
        { addWatchFile: () => {} },
        `@import "tailwindcss";`,
        from,
      );
      const compiled = await postcss([tailwindcss({ base: root, optimize: false })]).process(
        result?.code ?? "",
        { from },
      );
      expect(missingRules(compiled.css, classes)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("a remote @import ahead of Tailwind's", () => {
  // Google Fonts' own snippet. CSS ignores an `@import` that follows a rule, and the
  // injection carries one — the marker — so prepending it dropped the font from dev and
  // production CSS alike, with nothing but a minifier warning about `--tailess`.
  const font = `@import url("https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap");`;
  const entry = `${font}\n@import "tailwindcss";\n`;

  /**
   * The font import survived, and tailess put nothing ahead of it.
   *
   * Tailwind 4.1.0 — the floor — hoists a `@supports` fallback above the import itself,
   * with no tailess anywhere (compiled below), a bug of its own it has since fixed. So
   * "no rule ahead of it" holds wherever Tailwind alone gets it right, and the marker must
   * never be ahead of it on any version.
   */
  async function keptFirst(css: string): Promise<void> {
    const at = css.indexOf("@import url(");
    expect(at).toBeGreaterThanOrEqual(0);
    const head = css.slice(0, at);
    expect(head).not.toContain("--tailess");
    const alone = (
      await postcss([tailwindcss({ base: dir, optimize: false })]).process(entry, {
        from: join(dir, "index.css"),
      })
    ).css;
    if (!alone.slice(0, alone.indexOf("@import url(")).includes("{")) {
      expect(head).not.toContain("{");
    }
    expect(missingRules(css, expected)).toEqual([]);
  }

  it("keeps the font through the PostCSS plugin", async () => {
    await keptFirst(await compileWithPostcss(entry));
  });

  it("keeps the font through the Vite plugin", async () => {
    const plugin = tailessVite({ content: [dir] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    const from = join(dir, "index.css");
    const result = await plugin.transform.handler.call({ addWatchFile: () => {} }, entry, from);
    expect(result?.code.startsWith(`${font}\n@import "tailwindcss";\n@import "`)).toBe(true);
    const compiled = await postcss([tailwindcss({ base: dir, optimize: false })]).process(
      result?.code ?? "",
      { from },
    );
    await keptFirst(compiled.css);
  });

  it("puts the Vite plugin's import with the stylesheet's own, not after other statements", async () => {
    // Vite's postcss-import deletes an `@import` that follows `@custom-variant`, `@plugin`
    // or `@source`; with Tailwind compiled through PostCSS, the list went with it.
    const plugin = tailessVite({ content: [dir] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    const from = join(dir, "index.css");
    const css = `${entry}@custom-variant dark (&:is(.dark *));\n@source "./";\n`;
    const result = await plugin.transform.handler.call({ addWatchFile: () => {} }, css, from);
    expect(result?.code).toMatch(
      /^@import url\([^\n]*\n@import "tailwindcss";\n@import "[^"]*tailess\.css";\s*@custom-variant dark/,
    );
  });
});

describe("Tailwind imported inside a component's <style> block, through Vite", () => {
  // Vue and Svelte hand a `<style>` block over as `App.vue?vue&type=style&index=0&lang.css`,
  // and Tailwind compiles an `@import "tailwindcss"` written there. The plugin read only
  // the path before `?`, saw `.vue`, and skipped it: every runtime-built class unstyled.
  it.each([
    ["a Vue block", "App.vue?vue&type=style&index=0&lang.css"],
    // `<style lang="postcss">`, the spelling Vue's own docs give for Tailwind.
    ['a Vue block with lang="postcss"', "App.vue?vue&type=style&index=0&lang.postcss"],
    ['a Vue block with lang="pcss"', "App.vue?vue&type=style&index=0&lang.pcss"],
    ["a Svelte block", "App.svelte?svelte&type=style&lang.css"],
    ["an inline <style> in index.html", "index.html?html-proxy&index=0.css"],
  ])("injects into %s", async (_, query) => {
    const plugin = tailessVite({ content: [dir] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    const [name] = query.split("?") as [string];
    const id = join(dir, query);
    const result = await plugin.transform.handler.call(
      { addWatchFile: () => {} },
      `@import "tailwindcss";`,
      id,
    );
    expect(result?.code).toMatch(/@import "[^"]*tailess\.css"/);
    const compiled = await postcss([tailwindcss({ base: dir, optimize: false })]).process(
      result?.code ?? "",
      { from: join(dir, name) },
    );
    expect(missingRules(compiled.css, expected)).toEqual([]);
  });

  it("still leaves a block handed over raw alone", async () => {
    const plugin = tailessVite({ content: [dir] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    const id = join(dir, "App.vue?vue&type=style&index=0&lang.css&raw");
    const call = { addWatchFile: () => {} };
    expect(await plugin.transform.handler.call(call, `@import "tailwindcss";`, id)).toBeNull();
  });
});

describe("Tailwind reached through a workspace package, through PostCSS", () => {
  // The shadcn/ui monorepo template: the app's globals.css holds only
  // `@import "@workspace/ui/globals.css"`, and that file imports Tailwind. The entry test
  // followed relative imports only, so the app's stylesheet got no injection.
  it("injects into the app's stylesheet", async () => {
    const pkg = join(dir, "node_modules", "@workspace", "ui");
    await mkdir(join(pkg, "src"), { recursive: true });
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify({ name: "@workspace/ui", exports: { "./globals.css": "./src/globals.css" } }),
    );
    await writeFile(join(pkg, "src", "globals.css"), `@import "tailwindcss";\n`);
    const css = await compileWithPostcss(`@import "@workspace/ui/globals.css";\n`);
    expect(css).toMatch(/--tailess:\s*1/);
    expect(missingRules(css, expected)).toEqual([]);
  });
});

describe("Tailwind reached through an import that says less than the file it means", () => {
  // Tailwind followed each of these and tailess did not: a build that passed, and no CSS for
  // any class with a variant.
  const store = "node_modules/.pnpm/ui@1.0.0/node_modules/@acme";
  const tree = {
    "styles/index.css": '@import "tailwindcss";',
    "theme/package.json": '{ "style": "./tw.css" }',
    "theme/tw.css": '@import "tailwindcss";',
    [`${store}/ui/package.json`]: '{ "name": "@acme/ui", "style": "./app.css" }',
    [`${store}/ui/app.css`]: '@import "@acme/base/tw.css";',
    [`${store}/base/package.json`]: '{ "name": "@acme/base" }',
    [`${store}/base/tw.css`]: '@import "tailwindcss";',
  };
  beforeEach(async () => {
    for (const [file, text] of Object.entries(tree)) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), text);
    }
    await mkdir(join(dir, "node_modules", "@acme"), { recursive: true });
    await symlink(join(dir, store, "ui"), join(dir, "node_modules", "@acme", "ui"), "junction");
  });

  it.each([
    ["a folder", "./styles"],
    ["a folder whose package.json names the stylesheet", "./theme"],
    ["a package behind a link, with what it needs beside its real folder", "@acme/ui"],
  ])("follows it to %s", async (_, specifier) => {
    const css = `@import "${specifier}";\n`;
    expect(missingRules(await compileWithPostcss(css), expected)).toEqual([]);

    const plugin = tailessVite({ content: [dir] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    const call = { addWatchFile: () => {} };
    const result = await plugin.transform.handler.call(call, css, join(dir, "app.css"));
    expect(result?.code).toMatch(/@import "[^"]*tailess\.css"/);
  });
});

describe("Tailwind reached through an import only a resolver can follow, through Vite", () => {
  // `@import "@/styles/tailwind.css"` is an alias only Vite knows, and a workspace package
  // is one Node finds. Either way the entry test used to see a bare specifier it could not
  // follow, and the app's stylesheet got no injection.
  const transform = (resolve: (source: string) => Promise<{ id: string } | null>) => {
    const plugin = tailessVite({ content: [dir] });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    return (code: string) =>
      plugin.transform.handler.call(
        { addWatchFile: () => {}, resolve },
        code,
        join(dir, "app.css"),
      );
  };

  it("follows an alias through Vite's own resolver", async () => {
    await mkdir(join(dir, "styles"), { recursive: true });
    const target = join(dir, "styles", "tailwind.css");
    await writeFile(target, `@import "tailwindcss";\n`);
    const run = transform(async (source) =>
      source === "@/styles/tailwind.css" ? { id: `${target}?inline` } : null,
    );
    const result = await run(`@import "@/styles/tailwind.css";\n`);
    expect(result?.code).toMatch(/@import "[^"]*tailess\.css"/);
  });

  it("asks it for the stylesheet, where the name has no ending", async () => {
    // It resolves modules, so `@/tw` is the `tw.ts` beside to it. By an alias that is the whole
    // name it knows `@tw` alone, and it throws for a name that a package doesn't export.
    for (const file of ["tw.css", "tw.ts"]) {
      await writeFile(join(dir, file), `@import "tailwindcss";\n`);
    }
    for (const known of [
      { "@/tw": "tw.ts", "@/tw.css": "tw.css" },
      { "@/tw": "tw.css" },
      { "@/tw": "tw.css", "@/tw.css": undefined },
    ]) {
      const run = transform(async (source) => {
        const file = known[source as keyof typeof known];
        if (source in known && file === undefined) throw new Error("not exported");
        return file === undefined ? null : { id: join(dir, file) };
      });
      const result = await run(`@import "@/tw";\n`);
      expect(result?.code, JSON.stringify(known)).toMatch(/@import "[^"]*tailess\.css"/);
    }
  });

  it("falls back to Node's resolution when Vite's resolver fails", async () => {
    const pkg = join(dir, "node_modules", "@workspace", "ui");
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, "globals.css"), `@import "tailwindcss";\n`);
    const run = transform(() => Promise.reject(new Error("resolver down")));
    const result = await run(`@import "@workspace/ui/globals.css";\n`);
    expect(result?.code).toMatch(/@import "[^"]*tailess\.css"/);
  });

  it("leaves a stylesheet alone when no resolver finds the import", async () => {
    const run = transform(async () => null);
    expect(await run(`@import "@nowhere/missing.css";\n`)).toBeNull();
  });
});

describe("a theme that removes a breakpoint, through Vite", () => {
  // The PostCSS plugin's theme check has its own tests; the Vite one runs the same check
  // in its transform, and nothing exercised it there.
  const removed = "@theme { --breakpoint-md: initial; }\n";
  const run = (diagnostics: "warn" | "error", theme = removed) => {
    const plugin = tailessVite({ content: [dir], diagnostics });
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".cache") });
    const resolve = async (source: string) => ({ id: join(dir, source.slice(2)) });
    return plugin.transform.handler.call(
      { addWatchFile: () => {}, resolve },
      `@import "tailwindcss";\n${theme}`,
      join(dir, "index.css"),
    );
  };

  // Each finding prints once per process, so each case starts from a clean slate.
  beforeEach(clearReported);

  const said = (warn: { mock: { calls: unknown[][] } }) =>
    warn.mock.calls.map((call) => String(call[0])).join("\n");

  it('fails the build under diagnostics: "error", naming the key', async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(run("error")).rejects.toThrow(/1 build-time diagnostic/);
    expect(said(warn)).toMatch(/removes the "md" breakpoint/);
    warn.mockRestore();
  });

  it("reads it behind an alias, too", async () => {
    // By `./theme.css` the build said so, and by `@/theme.css` it said nothing.
    await writeFile(join(dir, "theme.css"), removed);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await run("warn", '@import "@/theme.css";\n');
    expect(said(warn)).toMatch(/removes the "md" breakpoint/);
    warn.mockRestore();
  });

  it("warns and still injects by default", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await run("warn");
    expect(said(warn)).toMatch(/removes the "md" breakpoint/);
    warn.mockRestore();
    expect(result?.code).toMatch(/@import "[^"]*tailess\.css"/);
  });
});

describe("a quoted value in a helper's selector or query", () => {
  it("builds a class Tailwind generates a rule for, so nothing warns about it", async () => {
    // `has('[data-state="open"]', …)` is the usual spelling. Since the plugin carries a
    // lone `"` in a single-quoted `@source inline`, it works — and the unusable-value
    // check still called it unusable, failing `--strict` and `diagnostics: "error"`.
    const project = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-hq-"));
    try {
      await writeFile(
        join(project, "a.tsx"),
        `import { has, supports } from "tailess";\n` +
          `has('[data-state="open"]', "p-2");\nsupports('font-family: "Inter"', "grid");\n`,
      );
      const result = await postcss([
        tailess({ content: [project], cacheDir: join(project, ".cache"), diagnostics: "error" }),
        tailwindcss({ base: project, optimize: false }),
      ]).process(`@import "tailwindcss";`, { from: join(project, "app.css") });
      expect(
        missingRules(result.css, [
          'has-[[data-state="open"]]:p-2',
          'supports-[font-family:_"Inter"]:grid',
        ]),
      ).toEqual([]);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});
