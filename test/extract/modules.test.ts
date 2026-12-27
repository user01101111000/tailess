import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { listFiles } from "../../src/extract/collect.js";
import { namedIn, pathsAsked } from "../../src/extract/modules.js";

const modules = (code: string, file = "a.tsx"): string[] => namedIn(code, file).modules;
const document = (code: string, file = "a.tsx"): boolean => namedIn(code, file).document;

describe("the modules a file names", () => {
  it.each([
    ["an import", `import Table from "../admin/Table";`],
    ["an import without a name", `import "../admin/Table";`],
    ["an import on lines of its own", `import {\n  Table,\n} from\n  '../admin/Table';`],
    ["export from", `export * from "../admin/Table";`],
    ["require()", `const Table = require("../admin/Table");`],
    ["import()", `const Table = lazy(() => import("../admin/Table"));`],
    [
      "import() with a comment",
      `lazy(() => import(/* webpackChunkName: "t" */ "../admin/Table"));`,
    ],
    ["import.meta.resolve()", `import.meta.resolve("../admin/Table");`],
    ["a path in a list", `require(["../admin/Table"], resolve);`],
    ["a default import called type", `import type from "../admin/Table";`],
    ["a type and a value", `import { type Row, Table } from "../admin/Table";`],
    ["a type next to an import", `import type { A } from "./a";\nimport T from "../admin/Table";`],
  ])("in %s", (_how, code) => {
    expect(modules(code)).toEqual(["../admin/Table"]);
  });

  it("by an alias or a package's name, in an import", () => {
    const code = `import a from "@/ui/a"; import b from "$lib/b"; import c from "react";`;
    expect(modules(code)).toEqual(["@/ui/a", "$lib/b", "react"]);
  });

  it("with a space or a quote in it", () => {
    const code = `import "../Admin Area/Table"; import B from './B "2"'; import("./it's.tsx");`;
    expect(modules(code)).toEqual(["../Admin Area/Table", './B "2"', "./it's.tsx"]);
    expect(modules(`<script src="/src/Admin Area/main.tsx"></script>`, "index.html")).toEqual([
      "/src/Admin Area/main.tsx",
    ]);
  });

  it("by the folder, for one that may be any file in it", () => {
    for (const code of [
      `import.meta.glob("../admin/*.tsx");`,
      `import.meta.glob("../admin/**/*.tsx", { eager: true, import: "default", query: "?raw" });`,
      `import.meta.glob('../admin/[ab].tsx');`,
      `import.meta.glob("../admin/T?ble.tsx");`,
      `import.meta.glob("../admin/(a|b).tsx");`,
      `import.meta.glob("../admin/{a,b}.tsx");`,
      `import.meta.glob(["!./a.tsx"], { base: "../admin" });`,
      `import.meta.glob<{ default: () => Node }>("../admin/*.tsx");`,
      `import.meta.glob<true, "raw", Record<string, string>>(\n  \`../admin/*.tsx\`,\n);`,
      `import.meta.webpackContext("../admin", { recursive: true });`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
      "import(`../admin/${name}.tsx`);",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
      "import(`../admin/T${ name }`);",
      `import("../admin/" + name + ".tsx");`,
      `import("../admin/T" + name);`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
      "new URL(`../admin/${name}.css`, import.meta.url);",
      `require.context("../admin", true, /tsx$/);`,
      `require.context("../admin/", true, /tsx$/);`,
    ]) {
      const folders = modules(code).filter((name) => name.endsWith("*"));
      expect([code, folders]).toEqual([code, ["../admin/*"]]);
    }
    const list = `import.meta.glob<Page>(["!./b/*","./a/*.tsx",'/src/admin/*', "!**/*.test.tsx"])`;
    expect(modules(list)).toEqual(["./a/*", "/src/admin/*"]);
    // From the root, wherever the file is.
    expect(modules(`import.meta.glob("**/*.tsx");`)).toEqual(["/*"]);
    expect(modules(`require.context(".", true, /tsx$/);`)).toEqual(["./*"]);
    // What the rest of the file says of a folder is no pattern.
    expect(modules(`route("/users/*"); $("[data-a]"); const glob = "./admin/*";`)).toEqual([]);
    // One that starts with what is made on the spot names none, and no bundler can follow it.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
    expect(modules("import(`${folder}/Table.tsx`);")).toEqual([]);
  });

  it("by an extension only a module or a stylesheet has, wherever it stands", () => {
    const routes = `[route("tables", "admin/Table.tsx"), { css: "admin.css?url" }]`;
    expect(modules(routes)).toEqual(["admin/Table.tsx", "admin.css?url"]);
    const page = `<!doctype html>
      <link rel="stylesheet" href="/src/site.css" />
      <script type="module" src="/src/main.tsx"></script>`;
    expect(modules(page, "index.html")).toEqual(["/src/site.css", "/src/main.tsx"]);
  });

  it("not in a style, which is a stylesheet of its own with all it imports", () => {
    const page = `<style>@import "./a.css"; @import url(./b.css);</style><style src="./c.css"></style>`;
    expect(modules(page, "a.vue")).toEqual(["./c.css"]);
  });

  it("without quotes, in HTML", () => {
    const page = `<!doctype html><LINK HREF=/src/site.css rel=stylesheet>
      <script type=module src=./main.tsx></script><script data-a="b > c" src = it's.js></script>
      <a href=/help.html>src=/src/old.js</a>`;
    expect(modules(page, "index.html")).toEqual(["/src/site.css", "./main.tsx", "it's.js"]);
  });

  it("after a quote that opens nothing", () => {
    for (const before of [
      "const re = /[\"']/g,a=()=>",
      `"it's".split("'").map(()=>`,
      `'a"b'.split('"').map(()=>`,
      `<p title='a "b"'>Don't{1}"</p>,a=()=>`,
      `e("import"),a=()=>`,
      `e("made from"+b+"by"),a=()=>`,
      `e("made from " + b + " by "), a = () => `,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
      "`it's ${n}\"`.length>0?",
    ]) {
      expect([before, modules(`${before}import("@/ui/a")`)]).toEqual([before, ["@/ui/a"]]);
      expect([before, modules(`${before}lazy('./a')`)]).toEqual([before, ["./a"]]);
    }
  });

  it("as the layout of a Markdown page", () => {
    const page = (front: string, rest = "") => `---\n${front}\n---\n${rest}`;
    expect(modules(page("title: A\nlayout: ../layouts/Post.astro"), "a.md")).toEqual([
      "../layouts/Post.astro",
    ]);
    expect(modules(page("layout: ../Post.astro # it\r\ntitle: A"), "a.mdx")).toEqual([
      "../Post.astro",
    ]);
    expect(modules(page('layout: "@/layouts/Post.astro"'), "a.md")).toEqual([
      "@/layouts/Post.astro",
    ]);
    // The name of one, as VitePress and Jekyll have it, and a word in the text.
    expect(modules(page("layout: home"), "a.md")).toEqual([]);
    expect(modules(page("title: A", "layout: ../layouts/Post.astro\n"), "a.md")).toEqual([]);
    expect(modules("# A\n\n---\nlayout: ../layouts/Post.astro\n", "a.md")).toEqual([]);
  });

  it("not in a comment, or in what a README says of them", () => {
    const code = `// see "./A"\n/** {@link "./B"} */\nimport C from "./C"; // was "./D"`;
    expect(modules(code)).toEqual(["./C"]);
    expect(modules(`<!-- <script src="/old.js"></script> -->`, "index.html")).toEqual([]);
    expect(modules('Start with `src/main.tsx`.\n\n```ts\nimport "./a";\n```\n', "a.md")).toEqual(
      [],
    );
  });

  it("in a time that grows with the file and no faster", () => {
    // As many spaces are left of a comment, or of a README's code block.
    const blank = " ".repeat(200_000);
    const started = performance.now();
    for (const code of [`import${blank}x`, `import(${blank}x`, `a from${blank}x`]) modules(code);
    modules(`glob("${"x".repeat(200_000)}")`);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("not for a type, which is no import once the types are gone", () => {
    expect(modules(`import type { Row } from "../admin/Table";`)).toEqual([]);
    expect(modules(`export type { Row } from "../admin/Table";`)).toEqual([]);
    expect(modules(`import type Row from "../admin/Table";`)).toEqual([]);
    expect(modules(`import type * as Admin from "../admin/Table";`)).toEqual([]);
    expect(modules(`export type * from "../admin/Table"\nimport type{Row}from"./Row"`)).toEqual([]);
    // A type of the file's own, before one that is an import, in code without semicolons.
    expect(modules(`export type Row = { id: number }\nexport { Table } from "./Table"`)).toEqual([
      "./Table",
    ]);
    expect(modules(`import type from "./type"`)).toEqual(["./type"]);
  });

  it("not for a link, a class or a word", () => {
    const code = `<a href="/admin/users" className="p-4 md:p-8">{t("admin.title")} it's "tables"</a>`;
    expect(modules(code)).toEqual([]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
    expect(modules('"a.b".split("."); go(`./${slug}`); go(`../`);')).toEqual([]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
    expect(modules("go(`./tables/${slug}`);")).toEqual([]);
    expect(modules(`({ base: "./", files: ["./src/**/*.tsx"] })`)).toEqual([]);
  });
});

describe("the paths a file asks for, read without telling a comment from code", () => {
  it("are those of its imports, each once", () => {
    const code = [
      `import { Hero } from "../widgets/Hero";`,
      `export * from '@/ui/Table';`,
      `const lazy = import(/* webpackChunkName: "t" */ /* webpackPrefetch: true */ "./Admin Area/T");`,
      `const again = require( "../widgets/Hero" );`,
      `const plain = import(\`./plain\`), built = import(\`./\${name}/page\`);`,
      `import {\n  A,\n} from\n  "./a";`,
    ];
    expect(pathsAsked(code.join("\n"))).toEqual([
      "../widgets/Hero",
      "@/ui/Table",
      "./Admin Area/T",
      "./plain",
      "./a",
    ]);
  });

  it("are no package's name, no address and nothing without classes", () => {
    const names = ["react", "node:fs/promises", "https://esm.sh/react", "//cdn.example/x.js"];
    names.push("raw-loader!./Hero", "virtual:pwa/client", "./a.css", "./logo.svg?url", "./b.json");
    expect(pathsAsked(names.map((name) => `import "${name}";`).join("\n"))).toEqual([]);
    expect(pathsAsked(`import "./Hero?as=a:b";`)).toEqual(["./Hero?as=a:b"]);
  });

  it("are found in a time that grows with the file and no faster", () => {
    for (const text of [`import${" ".repeat(2e5)}x`, `import("${"a/b".repeat(2e5)}'`]) {
      const before = performance.now();
      expect(pathsAsked(text)).toEqual([]);
      expect(performance.now() - before).toBeLessThan(1000);
    }
  });
});

describe("the modules TypeScript's own parser finds", () => {
  /** What `code` imports, types aside. */
  function imported(code: string, file: string): string[] {
    const names: string[] = [];
    const add = (node: ts.Node | undefined): void => {
      // One that a tool makes up, such as `<kit:generated>/server`, is no file's.
      if (node && ts.isStringLiteralLike(node) && !/^[<\0]/.test(node.text)) names.push(node.text);
    };
    const loads = (called: ts.Node): boolean =>
      called.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(called) && called.text === "require");
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) add(node.moduleSpecifier);
      else if (ts.isExportDeclaration(node) && !node.isTypeOnly) add(node.moduleSpecifier);
      else if (ts.isCallExpression(node) && loads(node.expression)) add(node.arguments[0]);
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest));
    return names;
  }

  it.each([
    ["this repository", ["src", "test", "scripts"], 600],
    // Minified code and all that a bundler makes of one's own.
    ["Vite", ["node_modules/vite/dist"], 100],
  ])("are all found, in the code of %s", async (_whose, folders, least) => {
    const paths = await listFiles({ roots: folders.map((folder) => resolve(folder)) });
    let count = 0;
    for (const path of paths.filter((path) => /\.[cm]?[jt]s$/.test(path))) {
      const code = await readFile(path, "utf8");
      const { modules } = namedIn(code, path);
      const names = imported(code, path);
      count += names.length;
      expect([path, names.filter((name) => !modules.includes(name))]).toEqual([path, []]);
      // The quick reader has the paths among them, but for those of files without classes.
      const asked = pathsAsked(code);
      const missed = names.filter((name) => /^\.\.?\//.test(name) && !asked.includes(name));
      expect([path, missed.filter((name) => !/\.(?:css|json|svg|png)$/.test(name))]).toEqual([
        path,
        [],
      ]);
    }
    expect(count).toBeGreaterThan(least);
  });
});

describe("what has a page keep the stylesheets of another", () => {
  const mixes = (code: string, file = "a.ts"): boolean => namedIn(code, file).mixes;

  it.each([
    ["Turbo", `import "@hotwired/turbo";`],
    ["Turbo in Rails", `import { Turbo } from "@hotwired/turbo-rails";`],
    ["Turbolinks", `require("turbolinks").start();`],
    ["swup, told to", `new SwupHeadPlugin({ persistAssets: true });`],
    ["one CSS file for all pages", "export default { build: { cssCodeSplit: false } };"],
  ])("is %s", (_what, code) => {
    expect(mixes(code)).toBe(true);
  });

  it.each([
    ["Turborepo", `import { eslint } from "eslint-config-turbo";`],
    ["Stimulus", `import { Application } from "@hotwired/stimulus";`],
    ["swup by itself", "new SwupHeadPlugin({ awaitAssets: true, persistAssets: false });"],
    ["a CSS file for each page", "export default { build: { cssCodeSplit: true } };"],
    ["what a comment says", `// import "@hotwired/turbo";\n/* cssCodeSplit: false */`],
  ])("is not %s", (_what, code) => {
    expect(mixes(code)).toBe(false);
  });
});

describe("a document", () => {
  it("is what a page starts with", () => {
    expect(document(`<!doctype html><title>x</title>`, "index.html")).toBe(true);
    expect(document(`<html lang="en"><head></head></html>`, "index.html")).toBe(true);
    const layout = `export default ({ children }) => <html lang="en"><body>{children}</body></html>;`;
    expect(document(layout, "app/layout.tsx")).toBe(true);
    expect(document(`---\n---\n<html>\n<slot />\n</html>`, "Base.astro")).toBe(true);
  });

  it("is no part of one, and no mention of one", () => {
    expect(document(`<template><Html lang="en"><slot /></Html></template>`, "layouts/a.vue")).toBe(
      false,
    );
    expect(document(`<nav><a href="/">Home</a></nav>`, "nav.html")).toBe(false);
    expect(document(`// inside <html>\nexport const A = () => <main />;`)).toBe(false);
    expect(document("The `<html>` tag.\n\n```html\n<html></html>\n```\n", "a.md")).toBe(false);
  });
});
