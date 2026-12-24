import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearCache, collect } from "../../src/extract/collect.js";
import * as tailess from "../../src/index.js";

/**
 * A class map or a recipe's config kept in another file of the project.
 *
 * `import { box } from "./maps"; ss(box)` builds `md:p-8` in one file out of a map in the
 * other. Neither says so alone: the first has a name, the second an object no helper is
 * called with. So the scan reads the two together, and only when both are its own files.
 *
 * What the project does on the page is not guessed here. Each one is bundled as an app is
 * and run with the real helpers, and what it returns is what the scan has to have found.
 */

let dir = "";

beforeEach(async () => {
  clearCache();
  dir = await mkdtemp(join(tmpdir(), "tailess-imports-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Tree = Record<string, string>;

async function files(tree: Tree): Promise<void> {
  for (const [path, code] of Object.entries(tree)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), code);
  }
}

/** The classes `src/card.tsx` exports, built by the runtime from the bundled project. */
async function page(): Promise<string[]> {
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    entryPoints: [join(dir, "src/card.tsx")],
    bundle: true,
    write: false,
    format: "cjs",
    external: ["tailess"],
    alias: { "@": join(dir, "src") },
    logLevel: "silent",
  });
  const module: { exports: { default?: string } } = { exports: {} };
  new Function("module", "exports", "require", outputFiles[0]?.text ?? "")(
    module,
    module.exports,
    () => tailess,
  );
  return (module.exports.default ?? "").split(/\s+/).filter((cls) => cls.includes(":"));
}

/** What the scan found, and what the checks said as `file: kind`. */
async function scan(): Promise<{ classes: string[]; said: string[] }> {
  const { classes, diagnostics } = await collect({ roots: [join(dir, "src")] });
  const said = diagnostics.map(
    (d) =>
      `${d.file
        .slice(join(dir, "src").length + 1)
        .split("\\")
        .join("/")}: ${d.kind}`,
  );
  return { classes, said: said.sort() };
}

const helpers = `import { ss, variants } from "tailess";\n`;
const box = `export const box = { base: "p-4", md: "p-8" };\n`;
/** A component that takes its classes from what `from` imports and builds. */
const card = (from: string, built: string) => `${helpers}${from}\nexport default ${built};\n`;

describe("a map imported from another file", () => {
  const projects: Record<string, Tree> = {
    "by its name": {
      "src/maps.ts": box,
      "src/card.tsx": card(`import { box } from "./maps";`, "ss(box)"),
    },
    "with the extension TypeScript's ESM output needs": {
      "src/maps.ts": box,
      "src/card.tsx": card(`import { box } from "./maps.js";`, "ss(box)"),
    },
    "from a folder's index": {
      "src/maps/index.ts": box,
      "src/card.tsx": card(`import { box } from "./maps";`, "ss(box)"),
    },
    "through an alias": {
      "src/lib/maps.ts": box,
      "src/card.tsx": card(`import { box } from "@/lib/maps";`, "ss(box)"),
    },
    "under another name": {
      "src/maps.ts": box,
      "src/card.tsx": card(`import { box as large } from "./maps";`, "ss(large)"),
    },
    "as a default": {
      "src/maps.ts": `const box = { md: "p-8" };\nexport default box;\n`,
      "src/card.tsx": card(`import box from "./maps";`, "ss(box)"),
    },
    "as a default written out, with a type": {
      "src/maps.ts": `export default { md: "p-8" } as const satisfies { md: string };\n`,
      "src/card.tsx": card(`import box from "./maps";`, "ss(box)"),
    },
    "as a default beside a name": {
      "src/maps.ts": `${box}export default { lg: "p-9" };\n`,
      "src/card.tsx": card(`import large, { type Box, box } from "./maps";`, "ss(large, box)"),
    },
    "as a member of the whole module": {
      "src/maps.ts": box,
      "src/card.tsx": card(`import * as maps from "./maps";`, "ss(maps.box)"),
    },
    "from a list with comments in it": {
      "src/maps.ts": `${box}export const other = 1;\n`,
      "src/card.tsx": card(
        `import {\n  // it's the small one\n  other,\n  /* the box, */ box,\n} from "./maps";\nvoid other;`,
        "ss(box)",
      ),
    },
    "exported in a list, under another name": {
      "src/maps.ts": `const inner = { md: "p-8" };\nexport { inner as box };\n`,
      "src/card.tsx": card(`import { box } from "./maps";`, "ss(box)"),
    },
    "through a barrel": {
      "src/maps/a.ts": box,
      "src/maps/index.ts": `export { box as large } from "./a";\n`,
      "src/card.tsx": card(`import { large } from "./maps";`, "ss(large)"),
    },
    "through a barrel that hands on everything": {
      "src/maps/a.ts": `export const other = { md: "p-1" };\n`,
      "src/maps/b.ts": box,
      "src/maps/index.ts": `export * from "./a";\nexport * from "./b";\n`,
      "src/card.tsx": card(`import { box } from "./maps";`, "ss(box)"),
    },
    "through a barrel that names the module": {
      "src/maps/a.ts": box,
      "src/maps/index.ts": `export * as maps from "./a";\n`,
      "src/card.tsx": card(`import { maps } from "./maps";`, "ss(maps.box)"),
    },
    "through two modules that import each other": {
      "src/a.ts": `export * from "./b";\n${box}`,
      "src/b.ts": `export * from "./a";\nexport const other = { md: "p-1" };\n`,
      "src/card.tsx": card(`import { box } from "./b";`, "ss(box)"),
    },
    "put together in the other file": {
      "src/a.ts": box,
      "src/maps.ts": `import { box } from "./a";\nexport const styles = { card: { ...box, lg: "p-9" } };\n`,
      "src/card.tsx": card(`import { styles } from "./maps";`, "ss(styles.card)"),
    },
    "changed in the other file": {
      "src/maps.ts": `export const box: Record<string, string> = { base: "p-4" };\nbox.md = "p-8";\n`,
      "src/card.tsx": card(`import { box } from "./maps";`, "ss(box)"),
    },
    "as a recipe's config": {
      "src/maps.ts": `export const config = { base: { md: "p-8" }, variants: { size: { lg: { lg: "p-9" } } } };\n`,
      "src/card.tsx": card(`import { config } from "./maps";`, `variants(config)({ size: "lg" })`),
    },
    "spread into a map of its own": {
      "src/maps.ts": box,
      "src/card.tsx": card(`import { box } from "./maps";`, `ss({ ...box, lg: "p-9" })`),
    },
    "under a prefix": {
      "src/maps.ts": `export const states = { hover: "p-8" };\n`,
      "src/card.tsx": card(`import { states } from "./maps";`, "ss({ md: states })"),
    },
  };

  for (const [name, tree] of Object.entries(projects)) {
    it(`is read ${name}`, async () => {
      await files(tree);
      const built = await page();
      const { classes, said } = await scan();
      expect(built.length).toBeGreaterThan(0);
      expect(built.filter((cls) => !classes.includes(cls))).toEqual([]);
      expect(said).toEqual([]);
    });
  }

  it("is read into the files that are not JavaScript all through", async () => {
    await files({
      "src/maps.ts": box,
      "src/Card.vue":
        `<script setup>\n${helpers}import { box } from "./maps";\n</script>\n` +
        `<template><p>It's a (box)</p><div :class="ss(box)" /></template>\n`,
    });
    expect((await scan()).classes).toEqual(["md:p-8"]);
  });

  it("follows the other file as it changes, without this one changing", async () => {
    await files({
      "src/maps.ts": `export { box } from "./sizes";\n`,
      "src/sizes.ts": box,
      "src/card.tsx": card(`import { box } from "./maps";`, "ss(box)"),
    });
    // Old enough that the scan trusts what it kept for them rather than reading them again.
    const old = new Date(Date.now() - 60_000);
    for (const file of ["maps.ts", "card.tsx"]) await utimes(join(dir, "src", file), old, old);
    expect((await scan()).classes).toEqual(["md:p-8"]);
    await writeFile(join(dir, "src/sizes.ts"), `export const box = { lg: "p-2" };\n`);
    expect((await scan()).classes).toEqual(["lg:p-2"]);
    // A file that starts to exist can be the one an import names.
    await rm(join(dir, "src/sizes.ts"));
    expect((await scan()).classes).toEqual([]);
    await writeFile(join(dir, "src/sizes.ts"), `export const box = { xl: "p-3" };\n`);
    expect((await scan()).classes).toEqual(["xl:p-3"]);
  });
});

describe("a map imported with a part the scanner cannot read", () => {
  it("is reported where the call is, naming the file it came from", async () => {
    await files({
      "src/maps.ts": `const size = "p-8";\nexport const box = { md: size };\n`,
      "src/card.tsx": card(`import { box } from "./maps";`, "ss(box)"),
    });
    const { diagnostics } = await collect({ roots: [join(dir, "src")] });
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.kind).toBe("dynamic-value");
    expect(diagnostics[0]?.file).toBe(join(dir, "src/card.tsx"));
    expect(diagnostics[0]?.message).toContain('the "md" bucket is set to `size`');
    expect(diagnostics[0]?.message).toContain('In what this file imports from "./maps"');
  });

  it("does not say so of a mistake that is the file's own", async () => {
    await files({
      "src/maps.ts": box,
      "src/card.tsx": card(`import { box } from "./maps";`, "ss(box, { lg: props.size })"),
    });
    const { diagnostics } = await collect({ roots: [join(dir, "src")] });
    expect(diagnostics.map((d) => d.kind)).toEqual(["dynamic-value"]);
    expect(diagnostics[0]?.message).not.toContain("./maps");
  });

  it("is reported through the project's own barrel too", async () => {
    await files({
      "src/lib/utils.ts": `export { ss } from "tailess";\n`,
      "src/maps.ts": `const size = "p-8";\nexport const box = { md: size };\n`,
      "src/card.tsx": `import { ss } from "@/lib/utils";\nimport { box } from "./maps";\nexport default ss(box);\n`,
    });
    expect((await scan()).said).toEqual(["card.tsx: dynamic-value"]);
  });

  it("is reported under a prefix when it is no map at all", async () => {
    await files({
      "src/maps.ts": `export const size = "p-8";\n`,
      "src/card.tsx": card(`import { size } from "./maps";`, "ss({ md: size })"),
    });
    expect((await scan()).said).toEqual(["card.tsx: dynamic-value"]);
  });
});

describe("staying quiet about a name from another file", () => {
  /** No class is found, and nothing is said. */
  async function quiet(tree: Tree): Promise<void> {
    await files(tree);
    expect(await scan()).toEqual({ classes: [], said: [] });
  }

  it("that holds plain classes, which Tailwind finds by itself", async () => {
    await quiet({
      "src/maps.ts": `export const sizes = { sm: "p-2", md: "p-8" };\nexport const pad = "p-4";\n`,
      "src/card.tsx": card(
        `import { pad, sizes } from "./maps";`,
        "ss(pad, sizes[size], { base: sizes.md })",
      ),
    });
  });

  it("that a parameter of the same name stands in front of", async () => {
    await quiet({
      "src/maps.ts": `export const box = { primary: "bg-blue-600" };\n`,
      "src/card.tsx": card(`import { box } from "./maps";`, "(box) => ss(box)"),
    });
  });

  it("that only names a type, a function or a recipe there", async () => {
    await quiet({
      "src/maps.ts": `${helpers}export interface Box { md: string }\nexport function make() { return { md: "p-8" }; }\nexport const recipe = variants({ base: "p-1" });\n`,
      "src/card.tsx": card(
        `import { type Box, make, recipe } from "./maps";`,
        "(props: Box) => ss(props, make(), recipe())",
      ),
    });
  });

  it("that no file of the project holds, or two could", async () => {
    // A package, a CSS module, a file that is not there, and an alias with two answers.
    await quiet({
      "src/a/maps.ts": box,
      "src/b/maps.ts": box,
      "src/card.module.css": ".root { color: red }",
      "src/card.tsx": card(
        `import { box } from "@scope/maps";\nimport styles from "./card.module.css";\n` +
          `import { gone } from "./gone";\nimport { box as either } from "@/maps";`,
        "ss(box, styles.root, gone, either)",
      ),
    });
  });

  it("that a file outside what is scanned holds", async () => {
    await quiet({
      "shared/maps.ts": box,
      "src/card.tsx": card(`import { box } from "../shared/maps";`, "ss(box)"),
    });
  });
});
