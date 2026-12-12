import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { droppedLists, importsIn, topLevelStatements } from "../../src/check/imports.js";

/**
 * Where CSS ignores an `@import`. Vite inlines `@import`s by that rule before a
 * `postcss.config` runs, so a library stylesheet with its `@source` above the list
 * `tailess emit` wrote lost the list in such a consumer, and nothing failed.
 */

describe("the statements at the top of a stylesheet", () => {
  it("are its at-rules and style rules, each block kept whole", () => {
    const css = [
      `@import "a.css";`,
      ":root { --x: 1; }",
      "@media (min-width: 1px) { a { b: c; } }",
      `@source "./dist";`,
    ].join("\n");
    expect(topLevelStatements(css).map((one) => [one.name, one.block])).toEqual([
      ["import", false],
      [undefined, true],
      ["media", true],
      ["source", false],
    ]);
  });

  it("end at no ; or { inside a string, a comment or parentheses", () => {
    const css = [
      "@import url(data:text/css;base64,e30=);",
      `@source inline("a;b{c}");`,
      "/* ; { } */",
      `@import 'x;{.css';`,
      `a[title="}"] { content: "{"; }`,
      "@media print { a { b: c; } }",
    ].join("\n");
    expect(topLevelStatements(css).map((one) => one.name)).toEqual([
      "import",
      "source",
      "import",
      undefined,
      "media",
    ]);
  });

  it("read an at-rule's name in any case, and skip a stray ; or }", () => {
    expect(topLevelStatements(`;}\n@IMPORT "a.css";`).map((one) => one.name)).toEqual(["import"]);
  });

  it("end at no escaped ; or { in a selector, the way Tailwind writes one", () => {
    const css = `.a\\;b, .md\\:p-4\\{ { c: d; }\n@import "a.css";`;
    expect(topLevelStatements(css).map((one) => [one.name, one.block])).toEqual([
      [undefined, true],
      ["import", false],
    ]);
    expect(importsIn(css)[0]?.after).toBe("a style rule");
  });

  it("end where the stylesheet does, however it was left open", () => {
    expect(topLevelStatements("@media print { a { b: c;").map((one) => one.block)).toEqual([true]);
    expect(topLevelStatements(`@import "a.css`).map((one) => one.name)).toEqual(["import"]);
    expect(topLevelStatements("@import url(a.css").map((one) => one.name)).toEqual(["import"]);
    expect(topLevelStatements("/* never closed").map((one) => one.name)).toEqual([]);
    expect(topLevelStatements(`@source "a\\"b"; a { b: "c\\"d" }`)).toHaveLength(2);
  });
});

describe("which @imports CSS ignores", () => {
  it("none of those at the top", () => {
    const css = `@import "tailwindcss";\n@import "./dist/tailess.css";\n@source "./dist";\n`;
    expect(importsIn(css)).toEqual([
      { specifier: "tailwindcss", line: 1, after: undefined },
      { specifier: "./dist/tailess.css", line: 2, after: undefined },
    ]);
  });

  it("one after any other statement, naming that statement", () => {
    expect(importsIn(`@source "./dist";\n@import "./dist/tailess.css";\n`)).toEqual([
      { specifier: "./dist/tailess.css", line: 2, after: "@source" },
    ]);
    expect(importsIn(":root { --x: 1 }\n@import url(./list.css);")).toEqual([
      { specifier: "./list.css", line: 2, after: "a style rule" },
    ]);
    // Every one after it, too: the first statement that does not belong is the reason.
    const css = `@import "a.css";\n@theme { --c: red; }\n@source "x";\n@import "b.css";`;
    expect(importsIn(css).map((one) => one.after)).toEqual([undefined, "@theme"]);
  });

  it("lets @charset and @layer statements come first, and nothing between two", () => {
    const first = `@charset "utf-8";\n@layer base, components;\n@import "a.css";`;
    expect(importsIn(first)).toEqual([{ specifier: "a.css", line: 3, after: undefined }]);
    const between = `@import "a.css";\n@layer base;\n@import "b.css";`;
    expect(importsIn(between).map((one) => one.after)).toEqual([undefined, "@layer"]);
    // An `@layer` with a block is a rule like any other.
    expect(importsIn(`@layer base { a { b: c } }\n@import "a.css";`)[0]?.after).toBe("@layer");
  });

  it("skips comments, wherever they are", () => {
    const css = `/* @source "x"; */\n@import /* the list */ "a.css" layer(x) supports(display: grid);`;
    expect(importsIn(css)).toEqual([{ specifier: "a.css", line: 2, after: undefined }]);
  });

  it("reads every way to name the file", () => {
    const css = [
      `@import "a.css";`,
      `@import 'b.css';`,
      "@import url(c.css);",
      `@import url( "d.css" );`,
    ];
    expect(importsIn(css.join("\n")).map((one) => one.specifier)).toEqual([
      "a.css",
      "b.css",
      "c.css",
      "d.css",
    ]);
    // An `@import` that names nothing is not one to report.
    expect(importsIn(`@source "x";\n@import url();\n@import ;`)).toEqual([]);
  });
});

describe("a published stylesheet that drops the list", () => {
  let dir = "";
  const list = () => join(dir, "dist", "tailess.css");
  const write = async (file: string, text: string): Promise<void> => {
    await mkdir(join(dir, file, ".."), { recursive: true });
    await writeFile(join(dir, file), text);
  };
  const manifest = (fields: Record<string, unknown>) =>
    write("package.json", JSON.stringify({ name: "@acme/ui", ...fields }));
  const exportsStyles = { ".": "./dist/index.js", "./styles.css": "./styles.css" };

  beforeEach(async () => {
    dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-imports-"));
    await write("dist/tailess.css", `:root{--tailess:1}\n@source inline("md:p-4");\n`);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("is found in the README's old order", async () => {
    await manifest({ exports: exportsStyles });
    await write("styles.css", `@source "./dist";\n@import "./dist/tailess.css";\n`);
    expect(await droppedLists(list())).toEqual([
      {
        file: join(dir, "styles.css"),
        line: 2,
        specifier: "./dist/tailess.css",
        direct: true,
        after: "@source",
      },
    ]);
  });

  it("is not there when the @import comes first", async () => {
    await manifest({ exports: exportsStyles });
    await write("styles.css", `@import "./dist/tailess.css";\n@source "./dist";\n`);
    expect(await droppedLists(list())).toEqual([]);
  });

  it("is looked for only in what the package publishes", async () => {
    // A stylesheet the package does not export is read by its own build alone, and
    // Tailwind's own `@import` reads one anywhere.
    await manifest({ exports: { ".": "./dist/index.js" } });
    await write("styles.css", `@source "./dist";\n@import "./dist/tailess.css";\n`);
    expect(await droppedLists(list())).toEqual([]);
  });

  it("is not looked for in an app, whose own Tailwind compiles its stylesheet", async () => {
    // The emit route for Tailwind's CLI: the import after `@theme` works there.
    await write("package.json", JSON.stringify({ name: "app", private: true }));
    await write("src/tailess.css", `:root{--tailess:1}\n`);
    await write(
      "src/app.css",
      `@import "tailwindcss";\n@theme { --c: red; }\n@import "./tailess.css";`,
    );
    expect(await droppedLists(join(dir, "src", "tailess.css"))).toEqual([]);
  });

  it("reads the style field and conditional exports", async () => {
    await manifest({
      style: "styles.css",
      exports: { "./theme.css": { style: "./theme.css", default: ["./theme.css"] }, "./x": null },
    });
    await write("styles.css", `:root { --x: 1 }\n@import "./dist/tailess.css";\n`);
    await write("theme.css", `@theme { --c: red; }\n@import url("./dist/tailess.css");\n`);
    const found = await droppedLists(list());
    expect(found.map((one) => [one.file, one.after])).toEqual([
      [join(dir, "styles.css"), "a style rule"],
      [join(dir, "theme.css"), "@theme"],
    ]);
  });

  it("is followed into the stylesheets a published one imports", async () => {
    await manifest({ exports: exportsStyles });
    await write("styles.css", `@import "./css/parts.css";\n`);
    await write("css/parts.css", `@source "../dist";\n@import "../dist/tailess.css";\n`);
    const found = await droppedLists(list());
    expect(found.map((one) => [one.file, one.line, one.direct])).toEqual([
      [join(dir, "css", "parts.css"), 2, true],
    ]);
  });

  it("names a stylesheet that brings the list with it", async () => {
    await manifest({ exports: exportsStyles });
    await write("styles.css", `@source "./dist";\n@import "./parts.css";\n`);
    await write("parts.css", `@import "./dist/tailess.css";\n`);
    const found = await droppedLists(list());
    expect(found.map((one) => [one.specifier, one.direct])).toEqual([["./parts.css", false]]);
  });

  it("is only the list's: another @import out of place is not this check's business", async () => {
    await manifest({ exports: exportsStyles });
    await write(
      "styles.css",
      `@import "./dist/tailess.css";\n@source "./dist";\n@import "./fonts.css";\n`,
    );
    await write("fonts.css", `@source "./x";\n@import "./other.css";\n`);
    expect(await droppedLists(list())).toEqual([]);
  });

  it("looks past a nameless package.json a build left in dist", async () => {
    await manifest({ exports: exportsStyles });
    await write("dist/package.json", `{ "type": "module" }`);
    await write("styles.css", `@source "./dist";\n@import "./dist/tailess.css";\n`);
    expect(await droppedLists(list())).toHaveLength(1);
  });

  it("stops at a cycle, a missing file and a URL", async () => {
    await manifest({ exports: { "./a.css": "./a.css", "./gone.css": "./gone.css", "./*": "./*" } });
    await write("a.css", `@import "./b.css";\n@import "https://cdn.example/x.css";\n`);
    await write("b.css", `@import "./a.css";\n@import "./missing.css";\n`);
    expect(await droppedLists(list())).toEqual([]);
  });

  it("reads past a package.json that is not JSON", async () => {
    await manifest({ exports: exportsStyles });
    await write("dist/package.json", "{ not json");
    await write("styles.css", `@source "./dist";\n@import "./dist/tailess.css";\n`);
    expect(await droppedLists(list())).toHaveLength(1);
  });
});
