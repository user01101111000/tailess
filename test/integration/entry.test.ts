import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hasUtilitiesAtRule,
  isTailwindEntry,
  isTailwindSpecifier,
} from "../../src/integration/entry.js";

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tailess-entry-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("isTailwindSpecifier", () => {
  it("recognises Tailwind's own specifiers", () => {
    expect(isTailwindSpecifier("tailwindcss")).toBe(true);
    expect(isTailwindSpecifier("tailwindcss/utilities.css")).toBe(true);
    expect(isTailwindSpecifier("tailwindcss/theme.css")).toBe(true);
  });

  it("does not match unrelated specifiers that merely contain the word", () => {
    expect(isTailwindSpecifier("./reset.css")).toBe(false);
    expect(isTailwindSpecifier("@acme/styles")).toBe(false);
    expect(isTailwindSpecifier("my-tailwindcss-theme")).toBe(false);
    expect(isTailwindSpecifier("./tailwindcss-notes.css")).toBe(false);
  });
});

describe("hasUtilitiesAtRule", () => {
  it("detects the v3-style utilities at-rule", () => {
    expect(hasUtilitiesAtRule("@tailwind utilities;")).toBe(true);
    expect(hasUtilitiesAtRule("@tailwind all;")).toBe(true);
    expect(hasUtilitiesAtRule("@tailwind base;")).toBe(false);
  });
});

describe("isTailwindEntry", () => {
  it("accepts a direct import", async () => {
    expect(await isTailwindEntry(`@import "tailwindcss";`)).toBe(true);
    expect(await isTailwindEntry(`@import "tailwindcss/utilities.css" layer(utilities);`)).toBe(
      true,
    );
    expect(await isTailwindEntry(`@tailwind utilities;`)).toBe(true);
  });

  it("rejects stylesheets Tailwind emits no utilities into", async () => {
    expect(await isTailwindEntry(`.a{color:red}`)).toBe(false);
    expect(await isTailwindEntry(`@reference "../app.css";\n.a{@apply flex}`)).toBe(false);
  });

  it("follows a relative import chain to find the real entry", async () => {
    // The common split setup: the entry only imports a file that imports Tailwind.
    await writeFile(join(dir, "tailwind.css"), `@import "tailwindcss";`);
    await writeFile(join(dir, "app.css"), `@import "./tailwind.css";`);

    expect(await isTailwindEntry(`@import "./tailwind.css";`, join(dir, "app.css"))).toBe(true);
  });

  it("follows several hops and a subdirectory", async () => {
    await mkdir(join(dir, "styles", "deep"), { recursive: true });
    await writeFile(join(dir, "styles", "deep", "tw.css"), `@import "tailwindcss";`);
    await writeFile(join(dir, "styles", "mid.css"), `@import "./deep/tw.css";`);

    expect(await isTailwindEntry(`@import "./styles/mid.css";`, join(dir, "app.css"))).toBe(true);
  });

  it("resolves an import written without its extension", async () => {
    await writeFile(join(dir, "tw.css"), `@import "tailwindcss";`);
    expect(await isTailwindEntry(`@import "./tw";`, join(dir, "app.css"))).toBe(true);
  });

  it("returns false when the chain never reaches Tailwind", async () => {
    await writeFile(join(dir, "reset.css"), `*{box-sizing:border-box}`);
    expect(await isTailwindEntry(`@import "./reset.css";`, join(dir, "app.css"))).toBe(false);
  });

  it("survives a circular import chain", async () => {
    await writeFile(join(dir, "a.css"), `@import "./b.css";`);
    await writeFile(join(dir, "b.css"), `@import "./a.css";`);
    expect(await isTailwindEntry(`@import "./a.css";`, join(dir, "entry.css"))).toBe(false);
  });

  /** `app.css` → l1 → … → l<hops>.css, the last of which imports Tailwind. */
  async function chain(hops: number): Promise<boolean> {
    await writeFile(join(dir, `l${hops}.css`), `@import "tailwindcss";`);
    for (let i = hops - 1; i >= 1; i -= 1) {
      await writeFile(join(dir, `l${i}.css`), `@import "./l${i + 1}.css";`);
    }
    return isTailwindEntry(`@import "./l1.css";`, join(dir, "app.css"));
  }

  it("follows a real layout's five hops", async () => {
    // app → base → theme → tokens → Tailwind was one hop past the old limit of three,
    // and got no injection and no warning.
    expect(await chain(5)).toBe(true);
  });

  it("stops after a bounded number of hops", async () => {
    // Beyond the limit — better to under-inject than to walk forever.
    expect(await chain(12)).toBe(false);
  });

  it("does not take a comment or a string for an import", async () => {
    // Each names Tailwind's import, and does nothing. The first was written beside a real one
    // in another file, and brought the whole class list into the CSS of the site.
    for (const css of [
      `.a::before { content: "@import 'tailwindcss';" }`,
      `.a::before { content: '@import "tailwindcss";' }`,
      '.a::before { content: "@tailwind utilities;" }',
      `/* Loaded beside app.css, which has the @import "tailwindcss" line. */\n.a { color: red }`,
      `/* @import "tailwindcss"; */`,
      "/* @tailwind utilities; */",
      `/* @import "tailwindcss";`,
      `.a::before { content: "/*"; }\n/* @import "tailwindcss"; */`,
    ]) {
      expect(await isTailwindEntry(css), css).toBe(false);
    }
    // Nor one in a file it imports.
    await writeFile(join(dir, "base.css"), `/* not the place for @import "tailwindcss" */`);
    expect(await isTailwindEntry(`@import "./base.css";`, join(dir, "app.css"))).toBe(false);
    // And one that is commented out is not followed, whatever is in it.
    await writeFile(join(dir, "old.css"), `@import "tailwindcss";`);
    expect(await isTailwindEntry(`/* @import "./old.css"; */`, join(dir, "app.css"))).toBe(false);
  });

  it("reads on past a comment, and past a wildcard that looks like one", async () => {
    for (const css of [
      `/* The site's styles. */ @import "tailwindcss";`,
      `@import /* v4 */ "tailwindcss";`,
      // The `/*` in the string opens no comment, so the `*/` after it closes none.
      `@source "../ui/*.tsx";\n@import "tailwindcss";\n/* end */`,
      `@source '../ui/*.tsx';\n@tailwind utilities;\n/* end */`,
      // What a minifier makes of it, in the stylesheet a package ships.
      `@charset "utf-8";@import"tailwindcss";`,
    ]) {
      expect(await isTailwindEntry(css), css).toBe(true);
    }
  });

  it("leaves out a stylesheet that takes the theme alone, by reference", async () => {
    // Tailwind writes no utilities there: it is `@reference` by its older name. Handed the
    // list, a CSS module ended a Next.js build on webpack: 'Selector ":root" is not pure'.
    await writeFile(join(dir, "tw.css"), `@import "tailwindcss";`);
    const app = join(dir, "card.module.css");
    for (const css of [
      '@import "tailwindcss" reference;',
      '@import "./tw.css" reference;',
      '@import "tailwindcss" layer(tw) reference;',
      '@reference "tailwindcss";',
    ]) {
      expect(await isTailwindEntry(css, app), css).toBe(false);
    }
    // And one with a layer of that name is an ordinary import.
    expect(await isTailwindEntry('@import "tailwindcss" layer(reference);', app)).toBe(true);
  });

  it("ignores missing files and unresolvable bare specifiers", async () => {
    expect(await isTailwindEntry(`@import "./nope.css";`, join(dir, "app.css"))).toBe(false);
    expect(await isTailwindEntry(`@import "@acme/styles";`, join(dir, "app.css"))).toBe(false);
  });

  it("follows a bare or aliased import through the resolver it is given", async () => {
    // A Vite alias (`@/styles/tw.css`) or a workspace package (`@acme/ui/styles.css`)
    // between the app's stylesheet and Tailwind: never followed, so no injection.
    await mkdir(join(dir, "styles"));
    await writeFile(join(dir, "styles", "tw.css"), `@import "tailwindcss";`);
    const resolveImport = async (specifier: string) =>
      specifier.startsWith("@/") ? join(dir, specifier.slice(2)) : undefined;
    const css = `@import "@/styles/tw.css";`;
    const app = join(dir, "app.css");
    expect(await isTailwindEntry(css, app)).toBe(false);
    expect(await isTailwindEntry(css, app, { resolve: resolveImport })).toBe(true);
    // A resolver need not be asynchronous.
    const atOnce = (specifier: string) => join(dir, specifier.slice(2));
    expect(await isTailwindEntry(css, app, { resolve: atOnce })).toBe(true);
  });

  it("tells the resolver which file has the import", async () => {
    // An alias can mean another folder in each package of a monorepo.
    await writeFile(join(dir, "base.css"), `@import "#tw";`);
    const asked: string[][] = [];
    const resolveImport = (...args: string[]) => {
      asked.push(args);
      return undefined;
    };
    const app = join(dir, "app.css");
    await isTailwindEntry(`@import "@/a.css";\n@import "./base.css";`, app, {
      resolve: resolveImport,
    });
    expect(asked).toEqual([
      ["@/a.css", app],
      ["#tw", join(dir, "base.css")],
    ]);
  });

  it("treats a resolver that throws as one that found nothing", async () => {
    // A plugin resolver can reject; the transform must not fail the stylesheet over it.
    await writeFile(join(dir, "tw.css"), `@import "tailwindcss";`);
    const failing = () => Promise.reject(new Error("resolver down"));
    const css = `@import "@acme/ui/styles.css";\n@import "./tw.css";`;
    const app = join(dir, "app.css");
    expect(await isTailwindEntry(css, app, { resolve: failing })).toBe(true);
    const alone = `@import "@acme/ui/styles.css";`;
    expect(await isTailwindEntry(alone, app, { resolve: failing })).toBe(false);
    const throwing = () => {
      throw new Error("resolver down");
    };
    expect(await isTailwindEntry(alone, app, { resolve: throwing })).toBe(false);
  });

  it("follows a workspace package's exports through Node's resolution", async () => {
    // The shadcn/ui monorepo template: `@import "@workspace/ui/globals.css"`.
    const pkg = join(dir, "node_modules", "@workspace", "ui");
    await mkdir(join(pkg, "src"), { recursive: true });
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify({ name: "@workspace/ui", exports: { "./globals.css": "./src/globals.css" } }),
    );
    await writeFile(join(pkg, "src", "globals.css"), `@import "tailwindcss";`);
    const css = `@import "@workspace/ui/globals.css";`;
    expect(await isTailwindEntry(css, join(dir, "app.css"))).toBe(true);
    // Also where the build's own resolver is asked first, and has no answer.
    const declining = () => undefined;
    expect(await isTailwindEntry(css, join(dir, "app.css"), { resolve: declining })).toBe(true);
  });

  it("finds the stylesheet of a package as Tailwind does", async () => {
    // Node's own resolution finds none of these, or the JavaScript that the package has under
    // the same name. An app with Tailwind from such a package had no CSS for any class that
    // tailess builds, and a build that passed.
    const js = "./index.js";
    for (const [name, specifier, manifest, file] of [
      ["root", "@acme/root", { exports: { ".": { style: "./tw.css", default: js } } }, "tw.css"],
      ["sub", "@acme/sub/tw", { exports: { "./tw": { style: "./css/tw.css" } } }, "css/tw.css"],
      ["field", "@acme/field", { main: js, style: "./tw.css" }, "tw.css"],
      ["short", "@acme/short/css/tw", {}, "css/tw.css"],
      ["index", "@acme/index", {}, "index.css"],
    ] as const) {
      const pkg = join(dir, "node_modules", "@acme", name);
      await mkdir(join(pkg, "css"), { recursive: true });
      await writeFile(join(pkg, "package.json"), JSON.stringify({ name, ...manifest }));
      await writeFile(join(pkg, js), "");
      await writeFile(join(pkg, file), `@import "tailwindcss";`);
      const css = `@import "${specifier}";`;
      const app = join(dir, "app.css");
      expect(await isTailwindEntry(css, app), specifier).toBe(true);
      // A bundler answers with that JavaScript as well: `import "@acme/ui"` is what it knows.
      const script = () => join(pkg, js);
      expect(await isTailwindEntry(css, app, { resolve: script }), specifier).toBe(true);
    }
  });

  it("believes the resolver it is given, and looks by itself only after it", async () => {
    // `resolve.alias` can put a file of the app in the place of a package that is installed.
    const pkg = join(dir, "node_modules", "@acme", "ui");
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, "package.json"), '{ "name": "@acme/ui" }');
    const own = join(dir, "own.css");
    for (const [ours, theirs, entry] of [
      ['@import "tailwindcss";', "* { margin: 0 }", true],
      ["* { margin: 0 }", '@import "tailwindcss";', false],
    ] as const) {
      await writeFile(own, ours);
      await writeFile(join(pkg, "tw.css"), theirs);
      const css = '@import "@acme/ui/tw.css";';
      expect(await isTailwindEntry(css, join(dir, "app.css"), { resolve: () => own })).toBe(entry);
    }
  });

  it("takes a name that is no package's for the file beside, as Vite does", async () => {
    await mkdir(join(dir, "styles"));
    for (const file of ["base.css", "styles/tw.css"]) {
      await writeFile(join(dir, file), '@import "tailwindcss";');
    }
    const whole = join(dir, "base.css").replaceAll("\\", "/");
    for (const name of ["base.css", "base", "styles/tw.css", whole]) {
      expect(await isTailwindEntry(`@import "${name}";`, join(dir, "app.css")), name).toBe(true);
    }
  });

  it("never tries to follow a remote import", async () => {
    let asked = 0;
    const resolveImport = async () => {
      asked += 1;
      return undefined;
    };
    const css = `@import url("https://fonts.googleapis.com/css2?family=Inter");`;
    await isTailwindEntry(css, join(dir, "app.css"), { resolve: resolveImport });
    expect(asked).toBe(0);
  });

  it("cannot follow imports without knowing the file, but still sees direct ones", async () => {
    expect(await isTailwindEntry(`@import "./tailwind.css";`)).toBe(false);
    expect(await isTailwindEntry(`@import "tailwindcss";`)).toBe(true);
  });
});

describe("at-rule names are case-insensitive", () => {
  // CSS folds an at-rule's *name* to lower case, so `@Import "tailwindcss"` is the
  // same rule as `@import "tailwindcss"`. Reading it case-sensitively meant such a
  // stylesheet was not recognised as an entry, and every runtime-built class in the
  // project lost its CSS with nothing said about it.
  it("recognises an entry written with an upper-case @IMPORT", async () => {
    expect(await isTailwindEntry(`@IMPORT "tailwindcss";`)).toBe(true);
    expect(await isTailwindEntry(`@Import "tailwindcss";`)).toBe(true);
  });

  it("recognises an upper-case @TAILWIND utilities", async () => {
    expect(hasUtilitiesAtRule(`@TAILWIND UTILITIES;`)).toBe(true);
    expect(await isTailwindEntry(`@Tailwind Utilities;`)).toBe(true);
  });

  it("still follows a relative import written in upper case", async () => {
    await writeFile(join(dir, "base.css"), `@import "tailwindcss";`);
    await writeFile(join(dir, "app.css"), `@IMPORT "./base.css";`);
    expect(await isTailwindEntry(`@IMPORT "./base.css";`, join(dir, "app.css"))).toBe(true);
  });

  it("leaves a stylesheet with no Tailwind in it alone", async () => {
    expect(await isTailwindEntry(`@IMPORT "./other.css";`)).toBe(false);
  });
});
