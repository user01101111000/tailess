import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build as bundle, type Plugin, transform } from "esbuild";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Reading, readWiring, wiring } from "../../src/check/setup.js";

let dir = "";

beforeAll(async () => {
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-modules-"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/**
 * A preset is published as some compiler has it, and each has its own way to export a name in
 * CommonJS. A preset can also have a list with tailess and one without, and the app takes one.
 */
describe("a package's exports, whatever compiled it", () => {
  type Compiler = (code: string) => Promise<string>;

  const typescript =
    (module: ModuleKind, target = ScriptTarget.ES2022, importHelpers = false): Compiler =>
    async (code) =>
      transpileModule(code, {
        compilerOptions: { module, target, importHelpers, esModuleInterop: true },
      }).outputText;
  const esbuild =
    (format: "cjs" | "esm", minify = false): Compiler =>
    async (code) =>
      (await transform(code, { loader: "ts", format, minify, platform: "node" })).code;
  const vite =
    (format: "cjs" | "es", minify = false): Compiler =>
    async (code) => {
      const entry = join(await mkdtemp(join(dir, "entry-")), "index.ts");
      await writeFile(entry, code);
      const built = await build({
        configFile: false,
        logLevel: "silent",
        root: dir,
        build: {
          write: false,
          minify,
          lib: { entry, formats: [format] },
          rollupOptions: { external: /^(?:@acme|@tailwindcss|tailess)\// },
        },
      });
      const [output] = (Array.isArray(built) ? built : [built]) as Array<{
        output: Array<{ code: string }>;
      }>;
      return output?.output[0]?.code ?? "";
    };

  const compilers: Array<[name: string, type: "commonjs" | "module", compile: Compiler]> = [
    ["nothing", "module", async (code) => code],
    ["TypeScript, to ES modules", "module", typescript(ModuleKind.ESNext)],
    ["TypeScript, to CommonJS", "commonjs", typescript(ModuleKind.CommonJS)],
    [
      "TypeScript, to CommonJS with tslib",
      "commonjs",
      typescript(ModuleKind.CommonJS, ScriptTarget.ES2015, true),
    ],
    ["esbuild, to ES modules", "module", esbuild("esm")],
    ["esbuild, to minified ES modules", "module", esbuild("esm", true)],
    ["esbuild, to CommonJS", "commonjs", esbuild("cjs")],
    ["esbuild, to minified CommonJS", "commonjs", esbuild("cjs", true)],
    ["Vite, to ES modules", "module", vite("es")],
    ["Vite, to CommonJS", "commonjs", vite("cjs")],
    ["Vite, to minified CommonJS", "commonjs", vite("cjs", true)],
  ];

  const imports = `import tailwindcss from "@tailwindcss/vite";\nimport tailess, { type Options } from "tailess/vite";\n`;
  const has = "wired";
  const none = "unwired";
  /** Each with what an app is told that takes one of its exports. */
  const presets: Array<[code: string, wanted: Record<string, Reading["state"]>]> = [
    [
      `${imports}
export const base = () => [tailwindcss()];
export function styled(options?: Options) {
  return [...base(), tailess(options)];
}
export class Preset {
  plugins = () => styled();
}
export default styled;
`,
      { base: none, styled: has, Preset: has, default: has },
    ],
    [
      `${imports}
const common = [tailwindcss()];
export const plain = { plugins: common };
export const full = { plugins: [...common, tailess()] };
export default plain;
`,
      { plain: none, full: has, default: none },
    ],
    [
      `export { default as tailwindcss } from "@tailwindcss/vite";
export { default as tailess, default as styles } from "tailess/vite";
export const version = "1.0.0";
`,
      { tailwindcss: none, tailess: has, styles: has, version: none },
    ],
    [
      `export * from "@acme/base";\nexport const own = () => [];\n`,
      { plain: none, styled: has, own: none },
    ],
    [
      `export * as presets from "@acme/base";\nexport const own = () => [];\n`,
      { presets: has, own: none },
    ],
    [`export * from "@acme/base";\n`, { plain: none, styled: has }],
    [
      `import { plain, styled } from "@acme/base";
export const one = () => [...plain()];
export const other = () => [...styled()];
`,
      { one: none, other: has },
    ],
    [
      `export async function late() {
  const { default: tailess } = await import("tailess/vite");
  return [tailess()];
}
export const other = async () => [(await import("@tailwindcss/vite")).default()];
export const inline = async () => [(await import("tailess/vite")).default()];
export const chained = async () => [await import("tailess/vite").then((m) => m.default())];
`,
      { late: has, other: none, inline: has, chained: has },
    ],
  ];
  const base = `${imports}
export const plain = () => [tailwindcss()];
export const styled = (options?: Options) => [tailess(options)];
`;

  it.each(compilers)("reads what %s makes of it", async (compiler, type, compile) => {
    for (const [code, wanted] of presets) {
      const home = await mkdtemp(join(dir, "project-"));
      for (const [name, text] of [
        ["@acme/preset", code],
        ["@acme/base", base],
      ] as const) {
        const folder = join(home, "node_modules", name);
        await mkdir(folder, { recursive: true });
        const main = compiler === "nothing" ? "index.ts" : "index.js";
        await writeFile(join(folder, main), await compile(text));
        const manifest = { name, type, main, dependencies: { tailess: "*" } };
        await writeFile(join(folder, "package.json"), JSON.stringify(manifest));
      }
      // A minifier gives one letter to a module and to a variable in some function, and either
      // stands for both here. So a list without the plugin can pass, and never the reverse.
      const asked = Object.entries(wanted).filter(
        ([, state]) => state === has || !compiler.includes("minified"),
      );
      const file = join(home, "vite.config.js");
      for (const [name, state] of asked) {
        const ways = [[`{ ${name} as taken }`, "taken"]];
        // An `import` finds all that a CommonJS module exports as its default.
        if (type === "commonjs") ways[name === "default" ? 0 : 1] = ["all", `all.${name}`];
        for (const [taken, use] of ways) {
          const source = `import ${taken} from "@acme/preset";\nexport default { plugins: [${use}()] };\n`;
          const reading = await readWiring({ kind: "vite", file, source });
          expect(reading.state, `${source}${code}`).toBe(state);
        }
      }
    }
  });
});

/**
 * Each of these is run as well, with a `tailess()` that says its name, so what the reader says
 * of a config is held against the plugins that it has.
 */
describe("a config, by what a build takes of it", () => {
  const packages: Record<string, string> = {
    "tailess/vite": `module.exports = () => ({ name: "tailess" });\n`,
    "@tailwindcss/vite": `export default () => ({ name: "tailwindcss" });\n`,
    vite: `export const defineConfig = (config) => config;\n`,
  };
  const inPlace: Plugin = {
    name: "packages",
    setup({ onResolve, onLoad }) {
      onResolve({ filter: /^[\w@]/ }, ({ path }) => ({ path, namespace: "package" }));
      onLoad({ filter: /./, namespace: "package" }, ({ path }) => ({
        contents: packages[path] ?? "",
      }));
    },
  };
  /** Whether the config that `source` gives Vite for a build has the plugin. */
  async function hasPlugin(source: string): Promise<boolean> {
    const { outputFiles } = await bundle({
      stdin: { contents: source, loader: "ts", resolveDir: dir },
      bundle: true,
      write: false,
      format: "esm",
      logLevel: "silent",
      plugins: [inPlace],
    });
    const file = join(await mkdtemp(join(dir, "config-")), "vite.config.mjs");
    await writeFile(file, outputFiles[0]?.text ?? "");
    const { default: config } = (await import(/* @vite-ignore */ `file:///${file}`)) as {
      default: unknown;
    };
    const { plugins = [] } = (await (typeof config === "function"
      ? config({ command: "build", mode: "production" })
      : config)) as { plugins?: unknown[] };
    const all = await Promise.all(plugins.flat(Number.POSITIVE_INFINITY));
    return all.flat().some((own) => {
      if (own === null || typeof own !== "object") return false;
      const { name, apply } = own as { name?: string; apply?: string };
      return name === "tailess" && apply !== "serve";
    });
  }

  const tailess = `import tailess from "tailess/vite";\n`;
  const both = `import tailwindcss from "@tailwindcss/vite";\n${tailess}`;

  it.each([
    // The ways to have it.
    `import { default as tw } from "tailess/vite";\nexport default { plugins: [tw()] };`,
    `import tw\n  from "tailess/vite";\nexport default { plugins: [tw()] };`,
    `import * as tw from "tailess/vite";\nexport default { plugins: [tw.default()] };`,
    `import tw, { type Options } from "tailess/vite";\nexport default { plugins: [tw({} as Options)] };`,
    `import tw = require("tailess/vite");\nexport default { plugins: [tw()] };`,
    `const tw = require("tailess/vite");\nmodule.exports = { plugins: [tw()] };`,
    `const { default: tw } = await import("tailess/vite");\nexport default { plugins: [tw()] };`,
    `const tw = (await import("tailess/vite")).default;\nexport default { plugins: [tw()] };`,
    `const tw = await import("tailess/vite").then((m) => m.default);\nexport default { plugins: [tw()] };`,
    `export default async () => ({ plugins: [(await import("tailess/vite")).default()] });`,
    `export default async () => ({ plugins: [import("tailess/vite").then((m) => m.default())] });`,
    `export default { plugins: [import("tailess/vite").catch(() => ({ default: () => [] })).then((m) => m.default())] };`,
    `module.exports = { plugins: [require("tailess/vite")()] };`,
    // The ways to put it in the list.
    `${both}const a = tailwindcss(), b = tailess();\nexport default { plugins: [a, b] };`,
    `${tailess}export default { plugins: [tailess(), { name: "own", apply: "serve" }] };`,
    `${tailess}const plugins: unknown[] = [];\nplugins.push(tailess());\nexport default { plugins };`,
    `${tailess}const plugins: unknown[] = [];\nif (plugins.length === 0) {\n  plugins.push(tailess());\n}\nexport default { plugins };`,
    `${tailess}const plugins: Array<{ name: string }> = [tailess()];\nexport default { plugins };`,
    `${tailess}const { list } = { list: [tailess()] };\nexport default { plugins: list };`,
    `${tailess}const [first] = [tailess()];\nexport default { plugins: [first] };`,
    `${tailess}const list = [tailess()];\nexport default ({ command }) => ({ plugins: command === "build" ? list : [] });`,
    `${tailess}const styles = tailess;\nexport default { plugins: [styles()] };`,
    `${tailess}const add = (plugin: () => object) => plugin();\nexport default { plugins: [add(tailess)] };`,
    `${tailess}export default { plugins: list() };\nfunction list() {\n  return [tailess()];\n}`,
    `${tailess}class Preset {\n  plugins = [tailess()];\n}\nexport default new Preset();`,
    // The ways to export it.
    `${tailess}let config;\nconfig = { plugins: [tailess()] };\nexport default config;`,
    `${tailess}const config = { plugins: [tailess()] };\nexport { config as default };`,
    `${tailess}export default { plugins: [tailess()] } satisfies object;`,
    `${tailess}export default (() => ({ plugins: [tailess()] })) as () => object;`,
    `${tailess}export default function config() {\n  return { plugins: [tailess()] };\n}`,
    `${tailess}export default async function () {\n  return { plugins: [tailess()] };\n}`,
    `${tailess}export default ({ command }) => {\n  switch (command) {\n    case "build": {\n      return { plugins: [tailess()] };\n    }\n  }\n};`,
    // Without a semicolon, and with nothing else.
    `import tailess from "tailess/vite"\n\nconst tests = /\\.test\\.ts$/\nconst plugins = [tailess()]\n\nexport default { plugins, tests }\n`,
    `import tailess from "tailess/vite"\nconst plugins = [\n  tailess(),\n]\n  .flat()\n  .filter(Boolean)\nconst config = { plugins }\nexport default config\n`,
    `import t from"tailess/vite";var p=[],c={plugins:p};p.push(1),p.push(t());export{c as default};`,
  ])("has the plugin with\n%s", async (source) => {
    expect(await hasPlugin(source)).toBe(true);
    expect(wiring(source, "vite")).toBe("wired");
  });

  it.each([
    `${tailess}export default { plugins: [] };`,
    `${tailess}const plugins = [tailess()];\nexport default { plugins: [] };`,
    `${both}const styled = () => [tailess()];\nconst base = () => [tailwindcss()];\nexport default { plugins: base() };`,
    `${tailess}export const dev = { plugins: [tailess()] };\nexport default { plugins: [] };`,
    `${tailess}export const dev = () => [tailess()];\nObject.assign({}, { port: () => 3000 });\nexport default { plugins: [] };`,
    `${tailess}export default { plugins: [tailess] };`,
    `${tailess}export default { plugins: [{ name: "own" }, tailess] };`,
    `${tailess}export default { plugins: [{ resolveId: [], ...tailess(), apply: "serve" }] };`,
    `${tailess}export default { "worker": { plugins: () => [tailess()] } };`,
    `${tailess}export default { 'worker': { plugins: () => [tailess()] } };`,
    `${tailess}export default { ["worker"]: { plugins: () => [tailess()] } };`,
    `${tailess}const own = (options: object) => options;\nexport default { plugins: [own({ tailess: true })] };`,
    `${tailess}const own = (options: { port: number; tailess?: boolean }) => options;\nexport default { plugins: [own({ port: 1 })] };`,
    `${tailess}interface Options {\n  port: number;\n  tailess: boolean;\n}\nexport default { plugins: [] as Options[] };`,
    `${tailess}export const dev = () => [tailess()];\nexport default function config() {\n  return { plugins: [] };\n}`,
    `${tailess}const options: Parameters<typeof tailess>[0] = {};\nexport default { plugins: [options] };`,
    `${tailess}import type { tailess as Options } from "./options";\nexport default { plugins: [] as Options[] };`,
    `${tailess}type Plugin = ReturnType<typeof tailess>;\nconst plugins: Plugin[] = [];\nexport default { plugins };`,
    `const tw: () => object = require("tailess/vite");\nexport default { plugins: [tw] };`,
    `const load: (() => typeof import("tailess/vite")) | undefined = undefined;\nexport default { plugins: [load] };`,
    `const note = 'import("tailess/vite")';\nexport default { plugins: [note], ssr: { external: ["tailess/vite"] } };`,
  ])("has no plugin with\n%s", async (source) => {
    expect(await hasPlugin(source)).toBe(false);
    expect(wiring(source, "vite")).toBe("unwired");
  });

  /**
   * A list that is declared over more than one line, or on the same one behind another
   * statement. All of it counts when the config uses it, and none of it when not.
   */
  const declared: Array<[code: string, use?: string]> = [
    ["const list =\n  tailess();"],
    ["const list = // All of them.\n  tailess();"],
    ["const list\n  = tailess();"],
    ["const none = 1,\n  list = tailess();"],
    ["const none = 1\n  , list = tailess();"],
    ["const none = 1, { list } = { list: tailess() };"],
    ["const none = 1, [list] = [tailess()];"],
    ["const none = {} as object, list = tailess();"],
    ["const none = {} satisfies object, list = tailess();"],
    ["const list: Record<string, object> = { a: tailess() };", "list.a"],
    ["const{list}={list:tailess()};"],
    ["const list = 1 &&\n  tailess();"],
    ["const list = 1\n  && tailess();"],
    ["const list = 0 ||\n  tailess();"],
    ["const list = 0\n  || tailess();"],
    ["const list = 1 ?\n  tailess() : 0;"],
    ["const list = 1\n  ? tailess() : 0;"],
    ["const list = 0 ? 0 :\n  tailess();"],
    ["const list = 0 ? 0\n  : tailess();"],
    ["const list = [].\n  concat(tailess());"],
    ["const list = []\n  .concat(tailess());"],
    ["const list = Array.of\n  (tailess());"],
    ["const list = { tailess: tailess() }\n  [tailess().name];"],
    ["const list = () =>\n  tailess();", "list()"],
    ["function list()\n{\n  return tailess();\n}", "list()"],
    ["function list() {\n  const all = [];\n  all.push(tailess());\n  return all;\n}", "list()"],
    ["function list() {\n  return tailess();\n}\nnamespace list {}", "list()"],
    ["class List\n  extends Object {\n  all = [tailess()];\n}", "new List().all"],
    ["class List extends Object\n  implements Object {\n  all = [tailess()];\n}", "new List().all"],
    ["class Other {} const list = tailess();"],
    ["export function other() {} const list = tailess();"],
    ["async function other() {} const list = tailess();"],
    ["for (const none of []) {} const list = tailess();"],
    ["while (0) {} const list = tailess();"],
    ["if (0) {} const list = tailess();"],
    ["if (0) {} else {} const list = tailess();"],
    ["switch (0) {} const list = tailess();"],
    ["try {} catch {} const list = tailess();"],
    ["try {} finally {} const list = tailess();"],
  ];
  it.each(declared)("knows where this ends:\n%s", async (code, use = "list") => {
    for (const [plugins, state] of [
      [use, "wired"],
      ["", "unwired"],
    ] as const) {
      const source = `${tailess}${code}\nexport default { plugins: [${plugins}] };`;
      expect(await hasPlugin(source)).toBe(state === "wired");
      expect(wiring(source, "vite")).toBe(state);
    }
  });

  /** In a module that has the plugin in another export, which a config that takes this one lacks. */
  it.each([
    "export const taken = 1;",
    "export let other, taken;",
    "export var other = 1, taken = 2;",
    "export const { taken } = {};",
    "export const { other: taken } = {};",
    "export const { taken = 1 } = {};",
    "export const [taken] = [];",
    "export function taken() {}",
    "export function* taken() {}",
    "export async function taken() {}",
    "export class taken {}",
    "export abstract class taken {}",
    "export enum taken {}",
    "export const enum taken {}",
    "export namespace taken {}",
    "export type taken = string;",
    "export type taken<T> = T;",
    "export interface taken {}",
    "export interface taken<T> {}",
    "export interface taken extends Object {}",
    "const taken = 1;\nexport { taken };",
    "const other = 1;\nexport { other as taken };",
    'const other = 1;\nexport { other as "taken" };',
    "type other = string;\nexport type { other as taken };",
    "type other = string;\nexport { type other as taken };",
    "type taken = string;\nexport { type taken };",
    'export { taken } from "./other";',
    'export { other as taken } from "./other";',
    'export type { other as taken } from "./other";',
    'export { type taken } from "./types-that-are-not-there";',
    'export * as taken from "./other";',
    'import { other } from "./other";\nexport { other as taken };',
  ])("finds what this exports:\n%s", async (code) => {
    const folder = await mkdtemp(join(dir, "exports-"));
    await writeFile(join(folder, "other.ts"), "export const taken = 1, other = 1;\n");
    const others = `${tailess}export const list = [tailess()];\nexport type list = string;\nexport default function () {\n  return list;\n}\n`;
    await writeFile(join(folder, "plugins.ts"), `${others}${code}\n`);
    for (const [name, state] of [
      ["list", "wired"],
      ["taken", "unwired"],
    ] as const) {
      const source = `import { ${name} } from "./plugins";\nexport default { plugins: [${name}] };\n`;
      const file = join(folder, "vite.config.ts");
      expect((await readWiring({ kind: "vite", file, source })).state).toBe(state);
    }
  });

  /** `NAME` is the export with the plugin once, and the one without it once. */
  it.each([
    'import { NAME as taken } from "./plugins";',
    'import * as all from "./plugins";\nconst taken = all.NAME;',
    'import * as all from "./plugins";\nconst taken = all["NAME"];',
    'import all = require("./plugins");\nconst taken = all.NAME;',
    'const { NAME: taken } = require("./plugins");',
    'const taken = require("./plugins").NAME;',
    'const { NAME: taken } = await import("./plugins");',
    'const taken = (await import("./plugins")).NAME;',
    'const taken = await import("./plugins").then((all) => all.NAME);',
    'const taken = [(await import("./plugins")).NAME];',
    'const taken = [(await import("./plugins"))["NAME"]];',
  ])("takes one export of a module with:\n%s", async (code) => {
    const folder = await mkdtemp(join(dir, "taken-"));
    const file = join(folder, "vite.config.ts");
    const list = `${tailess}export const list = [tailess()];\n`;
    await writeFile(join(folder, "plugins.ts"), `${list}export const base = [];\n`);
    for (const [name, state] of [
      ["list", "wired"],
      ["base", "unwired"],
    ] as const) {
      const source = `${code.replace("NAME", name)}\nexport default { plugins: [taken] };\n`;
      expect((await readWiring({ kind: "vite", file, source })).state).toBe(state);
    }
  });

  const loaded =
    'import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\n';
  /** What a project's own file has by the name of tailess, and it is no plugin. */
  const own = 'export function tailess() {\n  return { name: "own" };\n}\n';

  it.each<[state: string, source: string]>([
    [
      "wired",
      `import tailess from "npm:tailess@^0.34.0/vite";\nexport default { plugins: [tailess()] };`,
    ],
    ["wired", `import tailess from "tailess-next/vite";\nexport default { plugins: [tailess()] };`],
    [
      "wired",
      `${loaded}const tailess = load("tailess/vite");\nexport default { plugins: [tailess()] };`,
    ],
    ["wired", `${loaded}const tw = load("tailess/vite");\nexport default { plugins: [tw()] };`],
    [
      "wired",
      'import{createRequire as e}from"node:module";var n=e(import.meta.url),r=n(`tailess/vite`),t={plugins:[r()]};export{t as default};',
    ],
    ["unwired", `import { tailess } from "./own";\nexport default { plugins: [tailess()] };`],
    ["unwired", `import { tailess } from "#own";\nexport default { plugins: [tailess()] };`],
    [
      "unwired",
      `import tailess from "tailess-next/vite";\nexport default { worker: { plugins: () => [tailess()] } };`,
    ],
    [
      "unwired",
      `import tailess from "tailess-next/vite";\nexport default { plugins: [{ ...tailess(), apply: "serve" }] };`,
    ],
    ["unwired", `import tailess from "tailess-next/vite";\nexport default { plugins: [tailess] };`],
    [
      "unwired",
      `import tailess from "tailess/postcss";\nconst styles = tailess();\nexport default { css: { postcss: { plugins: [styles] } } };`,
    ],
    ["unwired", `const plugins = [require("tailess/vite")];\nmodule.exports = { plugins };`],
    ["unwired", `export default { ssr: { external: ["tailess/vite"] } };`],
  ])("is %s, by the name of the plugin alone, with\n%s", async (state, source) => {
    const folder = await mkdtemp(join(dir, "named-"));
    await writeFile(join(folder, "own.js"), own);
    await writeFile(join(folder, "package.json"), '{ "imports": { "#own": "./own.js" } }\n');
    const file = join(folder, "vite.config.js");
    expect((await readWiring({ kind: "vite", file, source })).state).toBe(state);
  });

  it("goes by no name alone in a PostCSS config, where the order counts", async () => {
    const source = `import tailess from "tailess-next/postcss";\nimport tailwindcss from "@tailwindcss/postcss";\nexport default { plugins: [tailwindcss(), tailess()] };`;
    const file = join(dir, "postcss.config.mjs");
    expect((await readWiring({ kind: "postcss", file, source })).state).toBe("unwired");
  });

  it("comes to an end with a list of exports that has none", () => {
    // Each space between two of them could go with either, which made this take for ever.
    expect(wiring(`x(y, { ${"a : () => a  ".repeat(200)}`, "vite")).toBe("unwired");
  });
});
