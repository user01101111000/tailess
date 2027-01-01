import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * What the runtime needs of a browser, held to the oldest ones the README promises.
 *
 * One that lacks something fails far from the cause: the app's bundle is a syntax error, or a
 * render ends in "is not a function". And what the runtime asks of the page itself is nearly
 * all in the checks that run in development, where the one browser to show a lack is the
 * developer's own, which is seldom an old one.
 */

const root = fileURLToPath(new URL("../", import.meta.url));

const readme = await readFile(`${root}README.md`, "utf8");
const row = /^\| \*\*Browsers\*\* \|.*$/m.exec(readme)?.[0] ?? "";

/** `chrome111`, `safari16.4`, `firefox128`: as the README names them, in esbuild's spelling. */
const promised = [...row.matchAll(/(Chrome|Safari|Firefox) ([\d.]+)/g)].map(
  ([, name, version]) => `${name?.toLowerCase()}${version}`,
);

/** Every built-in the runtime names, with the file of TypeScript's own that declares it. */
function builtins(): Array<{ name: string; library: string }> {
  const { config } = ts.readConfigFile(`${root}tsconfig.json`, ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, root);
  const program = ts.createProgram([`${root}src/index.ts`], { ...options, types: [] });
  const checker = program.getTypeChecker();
  const found = new Map<string, { name: string; library: string }>();
  const visit = (node: ts.Node): void => {
    // A type is gone by the time this runs anywhere.
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node)) return;
    if (ts.isIdentifier(node)) {
      // The first is the oldest: each year's file adds to what the ones before it declare.
      const file = checker.getSymbolAtLocation(node)?.declarations?.[0]?.getSourceFile().fileName;
      const library = /[\\/]lib\.(\w+)[\w.]*\.d\.ts$/.exec(file ?? "")?.[1];
      if (library) found.set(`${library} ${node.text}`, { name: node.text, library });
    }
    ts.forEachChild(node, visit);
  };
  for (const file of program.getSourceFiles()) if (!file.isDeclarationFile) visit(file);
  return [...found.values()];
}

describe("in the oldest browsers the README names, the runtime", () => {
  const named = builtins();

  it("is syntax that each of them reads", async () => {
    expect(promised).toHaveLength(3);
    const { outputFiles } = await build({
      entryPoints: [`${root}src/index.ts`],
      bundle: true,
      splitting: true,
      format: "esm",
      target: "esnext",
      outdir: "out",
      write: false,
      define: { "process.env.NODE_ENV": '"development"' },
    });
    // tailwind-merge is in here, and what an `import()` fetches in development.
    const code = outputFiles.map((file) => file.text).join("\n");
    // esbuild rewrites what a target cannot read, so nothing to rewrite is the proof. It says
    // that of `\p{…}` in every browser, since each Unicode adds to what the braces can hold.
    // `ASCII` is as old as the syntax itself, and has to be all that is in them here.
    const supported = { "regexp-unicode-property-escapes": true };
    expect(code.match(/\\p\{(?!ASCII\})[^}]*\}/gi)).toBeNull();
    const written = async (target: string | string[]) =>
      (await transform(code, { target, supported })).code;
    expect(await written(promised)).toBe(await written("esnext"));
    // And the comparison does tell: `??=` is a year younger than this one.
    expect(await written("es2020")).not.toBe(await written("esnext"));
  });

  it("calls nothing of JavaScript's own library that came after ES2022", () => {
    // `Object.hasOwn` is of that year: Chrome 93, Safari 15.4, Firefox 92.
    expect(named).toContainEqual({ name: "Object", library: "es5" });
    const newer = named.filter(
      ({ library }) => library === "esnext" || Number(library.replace("es", "")) > 2022,
    );
    expect(newer).toEqual([]);
  });

  it("asks a page for nothing but these", () => {
    // Look a new one up on MDN before it goes on the list. `replaceSync` is the newest here,
    // and Safari has it from 16.4, with nothing to spare.
    const names = named.filter(({ library }) => library === "dom").map(({ name }) => name);
    expect(names.sort()).toEqual([
      "CSS",
      "CSSStyleSheet",
      "MutationObserver",
      "addEventListener",
      "addedNodes",
      "classList",
      "console",
      "cssRules",
      "document",
      "documentElement",
      "escape",
      "fetch",
      "getComputedStyle",
      "getPropertyValue",
      "href",
      "length",
      "observe",
      "ok",
      "querySelectorAll",
      "readyState",
      "replaceSync",
      "selectorText",
      "setTimeout",
      "style",
      "styleSheet",
      "styleSheets",
      "text",
      "type",
      "warn",
      "window",
    ]);
  });
});
