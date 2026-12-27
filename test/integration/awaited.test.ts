import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CollectOptions, clearCache, collect } from "../../src/extract/collect.js";
import { awaitedBy } from "../../src/integration/awaited.js";

/**
 * What a stylesheet waits for: the modules that an import names before they are saved. The
 * bundler is given each by its name, so one too many costs it a look at the disk per build,
 * and one too few leaves the file's classes without a rule until something else is saved.
 */

let dir = "";

beforeEach(async () => {
  clearCache();
  dir = await mkdtemp(join(tmpdir(), "tailess-awaited-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const put = async (files: Record<string, string>): Promise<void> => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
};

const named = (paths: string[]): string[] =>
  paths.map((path) => relative(dir, path).split(sep).join("/")).sort();

/** What a project of these files waits for, by paths in it. */
async function awaited(
  files: Record<string, string>,
  { roots = ["."], ...options }: Partial<CollectOptions> = {},
): Promise<{ files: string[]; folders: string[] }> {
  await put({ "package.json": "{}", "node_modules/react/index.js": "", ...files });
  const scan = await collect({ roots: roots.map((root) => join(dir, root)), ...options });
  const found = await awaitedBy(scan, options.ignore);
  return { files: named(found.files), folders: named(found.folders) };
}

/** The files that a module asked for as `path`, with no extension, can be. */
const any = (path: string, extensions = ["tsx", "ts", "jsx", "js", "mjs", "vue"]): string[] =>
  extensions.flatMap((name) => [`${path}.${name}`, `${path}/index.${name}`]).sort();

const nothing = { files: [], folders: [] };

describe("an import of a file that is not there yet", () => {
  it("has the stylesheet wait for all that it can be", async () => {
    expect(await awaited({ "src/page.tsx": `import { Hero } from "../widgets/Hero";` })).toEqual({
      files: any("widgets/Hero"),
      folders: [],
    });
  });

  it.each([
    ["export from", `export * from "./Hero";`],
    ["require()", `const Hero = require("./Hero");`],
    [
      "import() with comments",
      `import(/* webpackChunkName: "h" */ /* webpackPrefetch: 1 */ "./Hero")`,
    ],
    ["an import on lines of its own", `import {\n  Hero,\n} from\n  './Hero';`],
  ])("whatever asks for it: %s", async (_what, code) => {
    expect((await awaited({ "src/page.tsx": code })).files).toEqual(any("src/Hero"));
  });

  it("in a component file of any framework", async () => {
    const found = await awaited({
      "src/A.vue": `<script setup>\nimport One from "./One";\n</script>`,
      "src/B.svelte": `<script>\nimport Two from "./Two";\n</script>`,
      "src/C.astro": `---\nimport Three from "./Three";\n---\n<Three />`,
      "src/D.mdx": `import Four from "./Four";\n\n# Four\n`,
    });
    expect(found.files).toEqual(
      ["src/One", "src/Two", "src/Three", "src/Four"].flatMap((path) => any(path)).sort(),
    );
  });

  it("by an extension it may or may not have", async () => {
    // TypeScript has `Hero.tsx` asked for as `./Hero.js`, and `.styles` is no extension.
    const page = `import "./Hero.js";\nimport "./Card.styles";\nimport "./Menu.vue?inline";`;
    expect((await awaited({ "src/page.ts": page })).files).toEqual(
      [...any("src/Hero"), ...any("src/Card.styles"), "src/Menu.vue"].sort(),
    );
  });

  it("only as far as the scan would read it", async () => {
    const page = [
      `import "./Hero";`,
      `import "../../outside/Hero";`,
      `import "../dist/Hero";`,
      `import "../node_modules/x/Hero";`,
      `import "./old/Hero";`,
    ];
    const options = { ignore: ["old"], extensions: ["tsx"] };
    expect(await awaited({ "src/page.tsx": page.join("\n") }, options)).toEqual({
      files: any("src/Hero", ["tsx"]),
      folders: [],
    });
  });

  it("is waited for when only one of the files that name it does so in code", async () => {
    const found = await awaited({
      "src/a.tsx": `// import { Hero } from "@/widgets/Hero";\n// import "./Card";`,
      "src/b.tsx": `import { Hero } from "@/widgets/Hero";\nimport "../src/Card";`,
    });
    expect(found.files).toEqual([...any("src/Card"), ...any("widgets/Hero")].sort());
  });
});

describe("an import with nothing to wait for", () => {
  it("is one that leads to a module of the scan", async () => {
    const page = [
      `import "./Hero";`,
      `import "./Hero.js";`,
      `import "./Hero.tsx";`,
      `import "./parts";`,
      `import type { A } from "./types";`,
      `import { b } from "./types";`,
      `import "./Admin Area/Table";`,
      `import "./Menu.vue?inline";`,
      `import "./load.mjs";`,
    ];
    const found = await awaited({
      "src/page.tsx": page.join("\n"),
      "src/Hero.tsx": "",
      "src/load.mts": "",
      "src/parts/index.ts": "",
      "src/types.d.ts": "",
      "src/Admin Area/Table.tsx": "",
      "src/Menu.vue": "",
    });
    expect(found).toEqual(nothing);
  });

  it("is one of a file with no classes in it, there or not", async () => {
    const page = [
      `import "./page.css";`,
      `import logo from "./logo.svg?url";`,
      `import "./data";`,
      `import "./query.graphql";`,
    ];
    const files = {
      "src/page.tsx": page.join("\n"),
      "src/data.json": "{}",
      "src/query.graphql": "",
    };
    expect(await awaited(files)).toEqual(nothing);
  });

  it("is one that never runs: in a comment, in a README, or of types alone", async () => {
    const page = [
      `// import "./One";`,
      `/** @example import { Two } from "@/widgets/Two"; */`,
      `import type { Three } from "./Three";`,
    ];
    expect(await awaited({ "src/page.tsx": page.join("\n") })).toEqual(nothing);
    const readme = `# Use\n\n\`\`\`tsx\nimport { Hero } from "./Hero";\n\`\`\`\n`;
    expect(await awaited({ "src/README.md": readme })).toEqual(nothing);
  });

  it("is one of a package, in this project's node_modules or in one above", async () => {
    await put({ "node_modules/up/x.js": "", "node_modules/@scope/pkg/x.js": "" });
    const page = [
      `import "react/jsx-runtime";`,
      `import "up/server";`,
      `import "@scope/pkg/button";`,
      `import "node:fs/promises";`,
      `import "https://esm.sh/react/index.js";`,
      `import "//cdn.example/x.js";`,
      `import "raw-loader!./Hero";`,
      `import "virtual:pwa/client";`,
    ];
    const files = {
      "app/package.json": "{}",
      "app/node_modules/x/index.js": "",
      "app/src/page.tsx": page.join("\n"),
    };
    expect(await awaited(files, { roots: ["app"] })).toEqual(nothing);
  });

  it("is any name at all where Yarn's Plug'n'Play has the packages", async () => {
    // It has no node_modules, so nothing on disk tells `lodash/get` from a folder's alias.
    Object.defineProperty(process.versions, "pnp", { value: "3", configurable: true });
    try {
      const page = `import "lodash-not-here/get";\nimport "@/widgets/Hero";`;
      expect(await awaited({ "src/page.tsx": page })).toEqual({
        files: any("widgets/Hero"),
        folders: [],
      });
    } finally {
      delete (process.versions as Record<string, unknown>).pnp;
    }
  });
});

describe("an import by an alias", () => {
  const known = { "src/ui/Table.tsx": "", "src/lib/date.ts": "", "src/Hero.tsx": "" };

  it("leads to a module below the project, or below a folder right in it", async () => {
    const page = [
      `import "@/ui/Table";`,
      `import "~/src/ui/Table.tsx";`,
      `import "/src/ui/Table";`,
      `import "$lib/date";`,
      `import "#src/ui/Table";`,
      `import "@/Hero";`,
    ];
    expect(await awaited({ ...known, "src/page.tsx": page.join("\n") })).toEqual(nothing);
  });

  it("leads to a module further down, as each app of a monorepo has its own", async () => {
    const page = `import "@/ui/Table";\nimport "components/Card";`;
    const files = {
      "apps/web/src/page.tsx": page,
      "apps/web/src/ui/Table.tsx": "",
      "apps/web/src/components/Card.tsx": "",
    };
    expect(await awaited(files)).toEqual(nothing);
  });

  it("is waited for in each folder that has the one it starts with", async () => {
    const files = { ...known, "app/ui/a.tsx": "", "src/page.tsx": `import "@/ui/New";` };
    expect(await awaited(files)).toEqual({
      files: [...any("app/ui/New"), ...any("src/ui/New")].sort(),
      folders: [],
    });
  });

  it("is waited for in the project when that folder is new, or it names none", async () => {
    // The `Card` there is, in a folder of its own, is not the one that `@/Card` asks for.
    const files = { ...known, "src/ui/Card.tsx": "" };
    for (const alias of ["@/", "~/", "#/", "$/", "/", "~~/", "@@/"]) {
      clearCache();
      const page = `import "${alias}widgets/Hero";\nimport "${alias}Card";`;
      expect(await awaited({ ...files, "src/page.tsx": page })).toEqual({
        files: [...any("Card"), ...any("widgets/Hero")].sort(),
        folders: [],
      });
    }
  });

  it("is not waited for when the folder is there, outside of what is scanned", async () => {
    // `content: ["app"]`, with `@/` for the project: each import of a component leads out.
    const files = {
      "app/page.tsx": `import "@/components/Button";\nimport "@/widgets/Hero";`,
      "components/Button.tsx": "",
    };
    expect(await awaited(files, { roots: ["app"] })).toEqual({
      files: any("app/widgets/Hero"),
      folders: [],
    });
  });

  it("leads to a module of one name only below a folder called as the alias is", async () => {
    // `@ui/Card` for `packages/ui/src/Card.tsx`. The `Hero` there is is none of `@widgets`.
    const files = { ...known, "packages/ui/src/Card.tsx": "", "packages/ui/package.json": "{}" };
    const page = `import "@ui/Card";\nimport "@widgets/Hero";`;
    expect(await awaited({ ...files, "src/page.tsx": page })).toEqual({
      files: [],
      folders: ["widgets"],
    });
  });

  it("has the folder watched that it seems to name, once for all in it", async () => {
    // `@widgets/Hero` can be a file to come. `~icons/mdi/home` is one a plugin makes up, and
    // a page can have hundreds: named, each would be twelve files to look for.
    const icons = Array.from({ length: 200 }, (_, i) => `import I${i} from "~icons/mdi/i${i}";`);
    const page = [`import "@widgets/Hero";`, `import "gadgets/Thing";`, ...icons];
    expect(await awaited({ ...known, "src/page.tsx": page.join("\n") })).toEqual({
      files: [],
      folders: ["gadgets", "icons", "widgets"],
    });
  });

  it("has nothing more watched when that folder is, and names the file when it is not", async () => {
    // `packages` has a build's output in it, so it is not watched as a whole.
    const files = {
      ...known,
      "packages/ui/package.json": "{}",
      "packages/ui/dist/index.js": "",
      "packages/ui/src/a.ts": "",
      "src/page.tsx": `import "src/ui/New";\nimport "packages/new/Hero";`,
    };
    expect(await awaited(files)).toEqual({ files: any("packages/new/Hero"), folders: [] });
  });
});
