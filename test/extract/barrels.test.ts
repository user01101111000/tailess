import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearCache, collect } from "../../src/extract/collect.js";

/**
 * The build-time checks for a project that reaches the helpers through a barrel of its own,
 * the way a shadcn/ui project keeps `cn` in `@/lib/utils`.
 *
 * The checks speak only about a call that is really tailess's, and a file that took `ss`
 * from `@/lib/utils` never names the package — so every one of them was off there, the
 * unreadable-bucket check included, while enumeration found every class. As everywhere in
 * the checks, the quiet half matters most: a name that only looks like a helper must not be
 * read as one.
 */

let dir = "";

beforeEach(async () => {
  clearCache();
  dir = await mkdtemp(join(tmpdir(), "tailess-barrels-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function files(tree: Record<string, string>): Promise<void> {
  for (const [path, code] of Object.entries(tree)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), code);
  }
}

/** What the checks said, as `file: kind` with the file relative to the project. */
async function said(): Promise<string[]> {
  const { diagnostics } = await collect({ roots: [dir] });
  return diagnostics
    .map(
      (d) =>
        `${d.file
          .slice(dir.length + 1)
          .split("\\")
          .join("/")}: ${d.kind}`,
    )
    .sort();
}

const barrel = `export { cn, ss } from "tailess";\n`;
const unreadable = (from: string) =>
  `import { ss } from "${from}";\nexport const card = (size: string) => ss({ md: size });\n`;

describe("a call through the project's own barrel", () => {
  it("is checked when an alias names the barrel", async () => {
    await files({ "src/lib/utils.ts": barrel, "src/Card.tsx": unreadable("@/lib/utils") });
    expect(await said()).toEqual(["src/Card.tsx: dynamic-value"]);
  });

  it("is checked when a relative path does, with or without an extension", async () => {
    await files({
      "src/lib/utils.ts": barrel,
      "src/ui/Card.tsx": unreadable("../lib/utils"),
      "src/ui/Row.tsx": unreadable("../lib/utils.js"),
    });
    expect(await said()).toEqual([
      "src/ui/Card.tsx: dynamic-value",
      "src/ui/Row.tsx: dynamic-value",
    ]);
  });

  it("is checked through a barrel that hands on another, as an index over it does", async () => {
    await files({
      "src/lib/utils.ts": barrel,
      "src/lib/index.ts": `export * from "./utils";\n`,
      "src/Card.tsx": unreadable("@/lib"),
    });
    expect(await said()).toEqual(["src/Card.tsx: dynamic-value"]);
  });

  it("is checked when the barrel imports the helpers and exports them on", async () => {
    await files({
      "src/lib/utils.ts": `import { cn, ss } from "tailess";\nexport { cn, ss };\n`,
      "src/Card.tsx": unreadable("@/lib/utils"),
    });
    expect(await said()).toEqual(["src/Card.tsx: dynamic-value"]);
  });

  it("follows the barrel as it changes, without the file that uses it changing", async () => {
    // The file's checks are kept between scans, so they have to be thrown away when what
    // it takes through the barrel changes, even though the file itself did not.
    await files({
      "src/lib/utils.ts": `export { on } from "tailess";\n`,
      "src/Card.tsx": `import { ss, on } from "@/lib/utils";\nexport const card = (size: string) => ss({ md: size });\n`,
    });
    // Old enough that the scan trusts what it kept for the file rather than reading it again.
    const old = new Date(Date.now() - 60_000);
    await utimes(join(dir, "src/Card.tsx"), old, old);
    expect(await said()).toEqual([]);
    await writeFile(join(dir, "src/lib/utils.ts"), `export { on, ss } from "tailess";\n`);
    expect(await said()).toEqual(["src/Card.tsx: dynamic-value"]);
  });

  it("reports a helper renamed on its way in from a barrel", async () => {
    // As unstyled as a rename on the way in from the package, and nothing else says so.
    await files({
      "src/lib/utils.ts": barrel,
      "src/Card.tsx": `import { ss as tw } from "@/lib/utils";\nexport const c = tw({ md: "p-4" });\n`,
    });
    const { diagnostics } = await collect({ roots: [dir] });
    expect(diagnostics.map((d) => d.kind)).toEqual(["renamed-import"]);
    expect(diagnostics[0]?.message).toContain(`imported as "tw" from "@/lib/utils"`);
  });
});

describe("staying quiet", () => {
  it("leaves a helper's name alone when the module it came from is not a barrel", async () => {
    // `on` is an ordinary name: a project's own event helper is not tailess's.
    await files({
      "src/lib/utils.ts": barrel,
      "src/lib/events.ts": `export const on = (name: string, options: object) => {};\n`,
      "src/App.tsx": `import { on } from "./lib/events";\non("click", { first: true, last: false });\n`,
    });
    expect(await said()).toEqual([]);
  });

  it("checks nothing through an alias two barrels could answer to", async () => {
    // Without the alias config, `@/lib/utils` could be either; a wrong guess would check
    // someone else's file as tailess's, a missed one only leaves it unchecked.
    await files({
      "apps/a/src/lib/utils.ts": barrel,
      "apps/b/src/lib/utils.ts": barrel,
      "apps/a/src/Card.tsx": unreadable("@/lib/utils"),
    });
    expect(await said()).toEqual([]);
  });

  it("checks nothing through an alias a module that is no barrel could answer to", async () => {
    // Only one of the two hands anything on, but the alias config may point at the other —
    // whose `on` is the project's own.
    await files({
      "apps/a/src/lib/utils.ts": `export { on, ss } from "tailess";\n`,
      "apps/b/src/lib/utils.ts": `export const on = (name: string, options: object) => {};\n`,
      "apps/b/src/App.tsx": `import { on } from "@/lib/utils";\non("click", { first: true, last: false });\n`,
    });
    expect(await said()).toEqual([]);
  });

  it("resolves a relative path to the file a bundler would, barrel or not", async () => {
    // `./lib/utils` is `utils.ts` before `utils/index.ts`, and here only the second is one.
    await files({
      "src/lib/utils.ts": `export const on = (name: string, options: object) => {};\n`,
      "src/lib/utils/index.ts": `export { on } from "tailess";\n`,
      "src/App.tsx": `import { on } from "./lib/utils";\non("click", { first: true, last: false });\n`,
    });
    expect(await said()).toEqual([]);
  });

  it("says nothing about renaming what builds no prefix on its way in from a barrel", async () => {
    // `match`'s options are literals Tailwind finds itself, so a rename costs nothing — as
    // it costs nothing on the way in from the package.
    await files({
      "src/lib/utils.ts": `export { configure, match, ss } from "tailess";\n`,
      "src/Card.tsx": `import { match as pick, configure as setup } from "@/lib/utils";\nexport const c = (t: "a" | "b") => pick(t, { a: "md:p-2", b: "md:p-4" });\n`,
    });
    expect(await said()).toEqual([]);
  });

  it("does not count a barrel's `configure` as anything to check", async () => {
    await files({
      "src/lib/utils.ts": `export { cn, configure } from "tailess";\n`,
      "src/setup.ts": `import { configure } from "@/lib/utils";\nconfigure({ keys: ["3xl"] });\n`,
    });
    expect(await said()).toEqual([]);
  });

  it("takes a merge configured through a barrel as the project's own", async () => {
    // The dead-class check judges with the default merge, which a project's own can
    // disagree with — so with one, it says nothing. Reached through the barrel, it was
    // invisible, and the check called a class the project's merge keeps dead.
    await files({
      "src/lib/utils.ts": `export { ss, configure } from "tailess";\n`,
      "src/setup.ts": `import { configure } from "@/lib/utils";\nconfigure({ merge: (...classes) => classes.join(" ") });\n`,
      "src/Card.tsx": `import { ss } from "@/lib/utils";\nexport const c = ss("p-4 p-2");\n`,
    });
    expect(await said()).toEqual([]);
  });

  it("takes a merge handed over shorthand through a barrel as the project's own", async () => {
    await files({
      "src/lib/utils.ts": `export { ss, configure } from "tailess";\n`,
      "src/setup.ts": `import { configure } from "@/lib/utils";\nconst merge = (...classes) => classes.join(" ");\nconfigure({ merge });\n`,
      "src/Card.tsx": `import { ss } from "@/lib/utils";\nexport const c = ss("p-4 p-2");\n`,
    });
    expect(await said()).toEqual([]);
  });

  it("still calls such a class dead when nothing configures a merge", async () => {
    await files({
      "src/lib/utils.ts": `export { ss } from "tailess";\n`,
      "src/Card.tsx": `import { ss } from "@/lib/utils";\nexport const c = ss("p-4 p-2");\n`,
    });
    expect(await said()).toEqual(["src/Card.tsx: dead-class"]);
  });

  it("puts first a Tailwind prefix configured through a barrel", async () => {
    await files({
      "src/lib/utils.ts": `export { ss, configure } from "tailess";\n`,
      "src/setup.ts": `import { configure } from "@/lib/utils";\nconfigure({ prefix: "tw" });\n`,
      "src/Card.tsx": `import { ss } from "@/lib/utils";\nexport const c = ss({ md: "tw:p-4" });\n`,
    });
    const { classes, prefixes } = await collect({ roots: [dir] });
    expect(prefixes).toEqual(["tw"]);
    expect(classes).toEqual(["tw:md:p-4"]);
  });

  it("puts first no prefix handed to a configure that is not tailess's", async () => {
    await files({
      "src/log.ts": `import { configure } from "./logger";\nconfigure({ prefix: "tw" });\n`,
      "src/logger.ts": `export function configure(options: object) {}\n`,
      "src/Card.tsx": `import { ss } from "tailess";\nexport const c = ss({ md: "tw:p-4" });\n`,
    });
    const { classes, prefixes } = await collect({ roots: [dir] });
    expect(prefixes).toEqual([]);
    expect(classes).toEqual(["md:tw:p-4"]);
  });
});
