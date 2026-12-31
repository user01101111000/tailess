import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { builtByTailess, clearCache, collect } from "../../src/extract/collect.js";
import { withPnp } from "../helpers/pnp.js";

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

  it("checks a `cn` taken together with another helper, and not one taken alone", async () => {
    // Alone it says nothing about whose it is until the barrel is read, and nearly every
    // component of a shadcn/ui project takes one that is its own.
    const row = (names: string) =>
      `import { ${names} } from "@/lib/utils";\nexport const row = cn("p-1", { md: "p-4" });\n`;
    await files({
      "src/lib/utils.ts": barrel,
      "src/Both.tsx": row("cn, ss"),
      "src/Alone.tsx": row("cn"),
      "src/own/utils.ts": `export { ss } from "tailess";\nexport const cn = (...c) => c.join(" ");\n`,
      "src/own/Row.tsx": row("cn, ss").replace("@/lib/utils", "./utils"),
      // A rename costs it nothing either.
      "src/Renamed.tsx": `import { cn as cx, ss } from "@/lib/utils";\nexport const c = cx(ss("p-1"));\n`,
    });
    expect(await said()).toEqual(["src/Both.tsx: bucket-as-dictionary"]);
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

/**
 * The gate asks a second question, about a class it found no rule for: was it tailess that
 * built it? The checks above say nothing unless they can pin the barrel down. Here saying
 * nothing lets an unstyled class through, so a module that may well be a barrel is enough.
 */
describe("whose a class without a rule is, by the module its helper came from", () => {
  /** The files where a call known to be tailess's builds `mdd:p-4`, among those that seem to. */
  async function ours(tree: Record<string, string>, cls = "mdd:p-4"): Promise<string[]> {
    await files(tree);
    const scan = await collect({ roots: [dir], provenance: true });
    expect(scan.classes).toContain(cls);
    const built = await builtByTailess(scan, new Set([cls]));
    return (built.get(cls) ?? []).map((file) => file.slice(dir.length + 1).replaceAll("\\", "/"));
  }
  const uses = (from: string) => `import { ss } from "${from}";\nss({ mdd: "p-4" });\n`;
  const wrapper = "export const ss = (...args) => args;\n";
  const manifest = (name: string, dependencies: object) => JSON.stringify({ name, dependencies });

  it("takes an alias for a barrel when one of the modules that fit it is", async () => {
    const tree = {
      "web/lib/utils.ts": barrel,
      "api/lib/utils.ts": wrapper,
      "web/Card.tsx": uses("@/lib/utils"),
    };
    expect(await ours(tree)).toEqual(["web/Card.tsx"]);
  });

  it("does not when none of them is", async () => {
    const tree = {
      "lib/ui.ts": barrel,
      "web/lib/utils.ts": wrapper,
      "api/lib/utils.ts": wrapper,
      "web/Card.tsx": uses("@/lib/utils"),
    };
    expect(await ours(tree)).toEqual([]);
  });

  it("takes a package for one when it depends on tailess, as a monorepo's own does", async () => {
    // `@acme/ui/lib/utils` is `packages/ui/src/lib/utils.ts`, which no path says.
    const tree = {
      "packages/ui/src/lib/utils.ts": barrel,
      "apps/web/node_modules/@acme/ui/package.json": manifest("@acme/ui", { tailess: "^0.27.0" }),
      "apps/web/src/Card.tsx": uses("@acme/ui/lib/utils"),
    };
    expect(await ours(tree)).toEqual(["apps/web/src/Card.tsx"]);
  });

  it("takes it for one when its source is not in the scan", async () => {
    const tree = {
      "node_modules/@acme/ui/package.json": manifest("@acme/ui", { tailess: "^0.27.0" }),
      "src/Card.tsx": uses("@acme/ui"),
    };
    expect(await ours(tree)).toEqual(["src/Card.tsx"]);
  });

  it("takes the package over a folder of the app's own that ends the same way", async () => {
    const tree = {
      "packages/ui/src/index.ts": barrel,
      "apps/web/node_modules/@acme/ui/package.json": manifest("@acme/ui", { tailess: "^0.27.0" }),
      "apps/web/src/components/ui/index.ts": "export const Button = () => null;\n",
      "apps/web/src/Card.tsx": uses("@acme/ui"),
    };
    expect(await ours(tree)).toEqual(["apps/web/src/Card.tsx"]);
  });

  it("does not take another module of that package for one", async () => {
    const tree = {
      "packages/ui/src/lib/utils.ts": barrel,
      "packages/ui/src/lib/dom.ts": wrapper,
      "apps/web/node_modules/@acme/ui/package.json": manifest("@acme/ui", { tailess: "^0.27.0" }),
      "apps/web/src/Card.tsx": uses("@acme/ui/lib/dom"),
    };
    expect(await ours(tree)).toEqual([]);
  });

  it("does not when it depends on something else, whatever the project's barrels hand on", async () => {
    const tree = {
      "lib/ui.ts": barrel,
      "node_modules/simple-ss/package.json": manifest("simple-ss", { "tailess-like": "1.0.0" }),
      "src/Card.tsx": uses("simple-ss"),
    };
    expect(await ours(tree)).toEqual([]);
  });

  it("tells the two apart where Yarn's Plug'n'Play has them", async () => {
    const tree = {
      "cache/ui/package.json": manifest("@acme/ui", { tailess: "^0.27.0" }),
      "cache/simple-ss/package.json": manifest("simple-ss", {}),
      "src/Card.tsx": uses("@acme/ui"),
      "src/Row.tsx": uses("simple-ss"),
    };
    withPnp(dir, { "@acme/ui": "cache/ui/", "simple-ss": "cache/simple-ss/" });
    expect(await ours(tree)).toEqual(["src/Card.tsx"]);
    expect(await ours({ ...tree, "lib/ui.ts": barrel })).toEqual(["src/Card.tsx"]);
  });

  it("takes a folder's index for one by the folder alone", async () => {
    const tree = {
      "ui/index.ts": barrel,
      "ui/Card.tsx": uses("."),
      "ui/parts/Row.tsx": uses(".."),
      "ui/dom/index.ts": wrapper,
      "ui/dom/Menu.tsx": uses("."),
    };
    expect(await ours(tree)).toEqual(["ui/Card.tsx", "ui/parts/Row.tsx"]);
  });

  it("takes an alias that fits nothing for the project's own barrel, if there is one", async () => {
    // Nuxt's explicit spelling of an auto-import, and a `paths` entry of one segment.
    const tree = { "utils/ui.ts": barrel, "a.ts": uses("#imports"), "b.ts": uses("@ui") };
    expect(await ours(tree)).toEqual(["a.ts", "b.ts"]);
    await rm(join(dir, "utils"), { recursive: true });
    expect(await ours({})).toEqual([]);
  });

  it("does not take a barrel's name for a helper the barrel got elsewhere", async () => {
    const tree = {
      "lib/ui.ts": `export { on } from "tailess";\nexport { ss } from "./ss";\n`,
      "lib/ss.ts": wrapper,
      "Card.tsx": uses("./lib/ui"),
      "Row.tsx": `import * as ui from "./lib/ui";\nui.ss({ mdd: "p-4" });\n`,
    };
    expect(await ours(tree)).toEqual([]);
  });

  it("does not take a file outside the scan for one, though the project uses tailess", async () => {
    const tree = {
      "package.json": manifest("app", { tailess: "^0.27.0" }),
      "lib/ui.ts": barrel,
      "Card.tsx": uses("../../elsewhere/ss"),
    };
    expect(await ours(tree)).toEqual([]);
  });

  it("reads a file with a byte order mark, and a class behind a Tailwind prefix", async () => {
    const tree = {
      "setup.ts": `import { configure } from "tailess";\nconfigure({ prefix: "tw" });\n`,
      "Card.tsx": `\uFEFFimport { ss } from "tailess";\nss({ mdd: "tw:p-4" });\n`,
      "theirs.ts": `crypto.ss({ mdd: "tw:p-4" });\n`,
    };
    expect(await ours(tree, "tw:mdd:p-4")).toEqual(["Card.tsx"]);
  });
});
