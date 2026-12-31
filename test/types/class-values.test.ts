import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  containerKeys,
  maxContainerKeys,
  maxScreenKeys,
  screenKeys,
  stateKeys,
} from "../../src/constants.js";
import { diagnose as diagnoseSource } from "../../src/extract/diagnose.js";
import { helperNames } from "../../src/extract/scan.js";
import { diagnose, diagnoseLines, otherCompiler, type Reported } from "../helpers/compiler.js";

/**
 * What a helper's class argument takes, asked of the published declarations.
 *
 * To every helper but `ss` an object is a `clsx` dictionary, whose *keys* are the classes,
 * and a dictionary's type is any object at all. So `on("hover", { md: "p-4" })` compiled,
 * built `hover:md` and dropped the padding, and so did `match(size, { sm: button })` with a
 * recipe nobody called.
 *
 * Refusing those is the easy half. The types that did it first also refused working code —
 * a generic wrapper, a recursive type, `open ? { flex: true } : ["grid"]` — or made an
 * editor offer the 306 refused keys between the braces. So the calls that must compile come
 * first here as well, and what an editor offers is a test of its own.
 */

const declarations = fileURLToPath(new URL("../../dist/index.d.ts", import.meta.url));
/** See `messages.test.ts`: another compiler with nothing to compile against must fail. */
const ready = existsSync(declarations) || otherCompiler !== undefined;

const options = {
  noEmit: true,
  strict: true,
  skipLibCheck: true,
  module: "esnext",
  moduleResolution: "bundler",
  target: "es2022",
  types: [],
  paths: { tailess: [declarations] },
};

async function inScratch<T>(source: string, ask: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-classes-"));
  try {
    await writeFile(join(dir, "case.ts"), source);
    return await ask(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const helpers = `aria, between, cn, container, data, group, has, inside, match, notHas, notSupports, nth, nthLast, nthLastOfType, nthOfType, on, peer, responsive, ss, supports, until, variants, withPrefix`;
const head = `import { ${helpers}, type ClassValue, type ResponsiveMap } from "tailess";
declare const open: boolean, unsure: boolean | undefined, text: string, maybe: string | undefined, size: "sm" | "lg", styles: { readonly [name: string]: string };
declare const flags: Record<string, boolean>, ours: ClassValue, face: { hidden: boolean; flex?: boolean }, user: { name: string } | null;
declare module "tailess" { interface CustomKeys { wide: true } }
const button = variants({ base: "p-1", variants: { size: { sm: "p-2", lg: "p-4" } } });
const card = variants({ slots: { root: "p-2", title: "font-bold" } });
`;

/** The calls of `calls` the compiler refuses, asked in one compile: each is on its own line. */
async function refused(calls: readonly string[], more = {}): Promise<string[]> {
  const source = `${head}${calls.join("\n")}\n`;
  const found = await inScratch(source, (dir) =>
    diagnoseLines(dir, ["case.ts"], { ...options, ...more }),
  );
  const lines = source.split("\n");
  // A mistake in the head would be reported on a line that is no call.
  return [...new Set(found.map(({ line, message }) => (line && lines[line - 1]) || message))];
}

/** Every helper that puts a variant in front, in a call with `classes` for its classes. */
const prefixing = (classes: string): string[] => [
  `on("hover", ${classes});`,
  `on(["dark", "hover"], ${classes});`,
  `until("md", ${classes});`,
  `between("sm", "lg", ${classes});`,
  `group("row", "hover", ${classes});`,
  `peer("row", "checked", ${classes});`,
  `container("side", "@md", ${classes});`,
  `data("state", "open", ${classes});`,
  `aria("expanded", ${classes});`,
  `aria("current", "page", ${classes});`,
  `has(":checked", ${classes});`,
  `notHas(":checked", ${classes});`,
  `inside(".dark", ${classes});`,
  `supports("display: grid", ${classes});`,
  `notSupports("display: grid", ${classes});`,
  `nth(2, ${classes});`,
  `nthLast(2, ${classes});`,
  `nthOfType(2, ${classes});`,
  `nthLastOfType(2, ${classes});`,
  `withPrefix("3xl", ${classes});`,
  `responsive("p-1", { md: ${classes} });`,
];

/** Every place a helper takes classes as they are, `cn` and the lists of `ss` aside. */
const unprefixing = (classes: string): string[] => [
  `responsive(${classes}, { md: "p-9" });`,
  `match(size, { sm: ${classes}, lg: "p-9" });`,
  `match(maybe as "a" | undefined, { a: "p-9" }, ${classes});`,
];

/** Where the types take any object, for the build to look at. */
const anything = (classes: string): string[] => [
  `cn("p-1", ${classes});`,
  `ss([${classes}]);`,
  `ss({ md: [${classes}] });`,
];

const everywhere = (classes: string): string[] => [
  ...prefixing(classes),
  ...unprefixing(classes),
  ...anything(classes),
];

describe("the calls asked about", () => {
  it("are of every helper that puts a variant in front", () => {
    const asked = new Set(prefixing("").map((call) => call.slice(0, call.indexOf("("))));
    // The other two take maps, whose keys are the variants.
    const mapped = new Set<string>(["ss", "variants"]);
    expect([...asked].sort()).toEqual(helperNames.filter((name) => !mapped.has(name)).sort());
  });
});

describe.runIf(ready)("a class argument that works", () => {
  const working = [
    `"p-4"`,
    `open && "p-4"`,
    `open ? "p-4" : undefined`,
    `maybe`,
    `null`,
    `["p-4", open && "m-1", ["m-2", { flex: open }]]`,
    `["p-4", "m-2"] as const`,
    `{ hidden: !open, "p-4 m-2": open, flex: user }`,
    `{ [text]: open, [styles.active ?? ""]: open }`,
    `{ ...flags, flex: open }`,
    `{}`,
    `flags`,
    `face`,
    `ours`,
    `open ? { hidden: true } : ["grid"]`,
    `open ? face : ["grid"]`,
    `button({ size })`,
    `card().root`,
    // A key the project gave ss itself, and may have named after a utility of its own.
    `{ wide: open }`,
  ];

  it("is taken by every helper", async () => {
    expect(await refused(working.flatMap(everywhere))).toEqual([]);
  });

  it("is taken without `strict`, and with `exactOptionalPropertyTypes`", async () => {
    const calls = working.flatMap(everywhere);
    const [loose, exact] = await Promise.all([
      refused(calls, { strict: false }),
      refused(calls, { exactOptionalPropertyTypes: true }),
    ]);
    expect(loose).toEqual([]);
    expect(exact).toEqual([]);
  });

  it("may name a class of the project's own that ss has a key for, with no variant", async () => {
    // Bootstrap's `.active`, and any other key as long as it holds a condition.
    const calls = [
      `{ active: open, disabled: !open }`,
      `{ dark: true, open }`,
      `{ md: open }`,
      `{ md: unsure, "group-hover": null }`,
    ].flatMap((c) => [...unprefixing(c), ...anything(c)]);
    expect(await refused(calls)).toEqual([]);
    // There, a property that may be left out may not hold `undefined` by itself.
    expect(await refused(calls, { exactOptionalPropertyTypes: true })).toEqual([]);
  });

  it("is taken from a wrapper that does not know its type yet", async () => {
    expect(
      await refused([
        `export const a = (classes: ClassValue) => on("hover", classes);`,
        `export const b = (...classes: ClassValue[]) => until("md", classes);`,
        `export const c = <T extends string | undefined>(classes: T) => on("hover", classes);`,
        `export const d = <P extends { className?: string }>(p: P) => [on("hover", p.className), match(size, { sm: p.className, lg: "" }, p.className), responsive(p.className, { md: p.className })];`,
        `export const e = (classes: Parameters<typeof on>[1]) => [on("focus", classes), cn(classes), ss(classes), match(size, { sm: "", lg: "" }, classes)];`,
        `export const f = (map?: ResponsiveMap) => responsive("p-1", map);`,
        `export const g: Record<string, (state: any, classes: ClassValue) => string> = { on, until, withPrefix };`,
        `export const h = on.bind(null, "hover"), i = ["p-1", "p-2"].map((c) => on("hover", c));`,
        `type Tree = string | readonly Tree[] | { [name: string]: boolean }; declare const tree: Tree; on("hover", tree); responsive(tree, { md: tree });`,
      ]),
    ).toEqual([]);
  });

  it("can be named in the declarations a wrapper is published with", async () => {
    const source = `${head}export const hover = (c: Parameters<typeof on>[1]) => on("hover", c);
export const lifted = { on, match, responsive };
export type Base = Parameters<typeof responsive>[0];
`;
    const { noEmit: _, ...emitting } = options;
    expect(
      await inScratch(source, (dir) =>
        diagnose(dir, ["case.ts"], {
          ...emitting,
          declaration: true,
          emitDeclarationOnly: true,
          outDir: join(dir, "out"),
          rootDir: dir,
        }),
      ),
    ).toEqual([]);
  });
});

describe.runIf(ready)("an ss map where a class goes", () => {
  it("is refused behind a variant, whatever its keys hold", async () => {
    const calls = [
      `{ md: "p-4" }`,
      `{ base: "p-2", md: "p-4" }`,
      `{ "group-hover": "p-4" }`,
      `{ hover: open && "p-4" }`,
      `{ dark: { hover: "p-4" } }`,
      `{ active: open }`,
      `open && { md: "p-4" }`,
      `open ? { hidden: true } : { md: "p-4" }`,
    ].flatMap(prefixing);
    expect(await refused(calls)).toEqual(calls);
    expect(await refused(calls, { strict: false })).toEqual(calls);
  });

  it("is refused without one, for the keys no class is named after", async () => {
    const calls = [
      `{ md: "p-4" }`,
      `{ base: "p-2", md: "p-4" }`,
      `{ "@md": "p-4" }`,
      `{ "group-hover": open && "p-4" }`,
      `{ md: { hover: "p-4" } }`,
      `open && { md: "p-4" }`,
    ].flatMap(unprefixing);
    expect(await refused(calls)).toEqual(calls);
  });

  it("is told by the same keys as in the build", async () => {
    // Which of them may be a class of the project's own stands in two places: a type here,
    // and a set in `diagnose.ts`.
    const keys = [
      "base",
      ...screenKeys,
      ...maxScreenKeys,
      ...containerKeys,
      ...maxContainerKeys,
      ...stateKeys,
    ];
    const flat = (key: string) => `match(size, { sm: { "${key}": text }, lg: "" });`;
    const behind = (key: string) => `on("hover", { "${key}": open });`;
    const calls = [...keys.map(flat), ...keys.map(behind)];
    const reported: string[] = [];
    // No more than twenty are reported of one file.
    for (let i = 0; i < calls.length; i += 20) {
      const code = `import { match, on } from "tailess";\n${calls.slice(i, i + 20).join("\n")}`;
      for (const { message } of diagnoseSource(code, "case.ts")) reported.push(message);
    }
    const keysOf = (helper: string) =>
      keys.filter((key) =>
        reported.some((message) =>
          message.startsWith(`${helper}() was given an object with the key "${key}",`),
        ),
      );
    expect(keysOf("on")).toEqual(keys);
    expect(keysOf("match")).toContain("md");
    expect(keysOf("match")).not.toContain("active");
    expect(await refused(calls)).toEqual([...keysOf("match").map(flat), ...keys.map(behind)]);
  });
});

describe.runIf(ready)("a recipe nobody called", () => {
  it("is refused wherever it would leave the element with no classes", async () => {
    const calls = [`button`, `card`, `open ? button : "p-4"`].flatMap((c) => [
      ...prefixing(c),
      ...unprefixing(c),
    ]);
    expect(await refused(calls)).toEqual(calls);
  });
});

/**
 * `match` infers its options' cases and the names of their keys, and not the options
 * themselves. What it takes for options, and what it asks of them, is therefore a type of
 * its own making, where a `Record` used to say it.
 */
describe.runIf(ready)("the options of match()", () => {
  const tables = `interface Sizes { sm: string; lg: string } declare const sizes: Sizes, table: Record<"sm" | "lg", ClassValue>, any: Record<string, string>;
declare const optional: { sm: string; lg?: string }, partial: Partial<Record<"sm" | "lg", string>>; class Table { sm = "p-1"; lg = "p-2"; } enum Status { On = "on", Off = "off" } declare const status: Status;
`;

  it("may be a table from anywhere, with every case in it", async () => {
    expect(
      await refused([
        tables,
        `match(size, sizes);`,
        `match(size, table);`,
        `match(size, any);`,
        `match(size, new Table());`,
        `match(size, { ...sizes, lg: open && "p-1" });`,
        `match(size, open ? sizes : table);`,
        `match(size, open ? { sm: "p-1", lg: "p-2" } : { sm: "p-1", lg: "p-2", xl: "p-3" });`,
        `match("sm", { sm: "p-1", lg: "p-2" });`,
        `match(size as "sm" | "lg" | undefined, sizes);`,
        `match(open, { true: "p-1", false: "p-2" });`,
        `match(2 as 1 | 2, { 1: "p-1", 2: "p-2" });`,
        `match(status, { [Status.On]: "p-1", [Status.Off]: "p-2" });`,
        `export const a = <T extends string>(key: T, all: Record<T, ClassValue>) => match(key, all);`,
        `export const b = <T extends "sm" | "lg">(key: T) => match(key, { sm: "p-1", lg: "p-2" });`,
        `export const c = <O extends Record<string, string>>(all: O, key: keyof O & string) => match(key, all);`,
        `export const d = ["sm" as const, "lg" as const].map((key) => match(key, sizes));`,
      ]),
    ).toEqual([]);
  });

  it("have to have every case, for certain", async () => {
    const calls = [
      `match(size, { sm: "p-1" });`,
      `match(size, { sm: "p-1", gl: "p-2" });`,
      `match(size, optional);`,
      `match(size, partial);`,
      `match(size, open ? { sm: "p-1", lg: "p-2" } : { sm: "p-1" });`,
      `match(open, { true: "p-1" });`,
    ];
    expect(await refused([tables, ...calls])).toEqual(calls);
  });

  it("are asked for by name when one is missing", async () => {
    const errors = await inScratch(`${head}match(size, { sm: "p-1" });\n`, (dir) =>
      diagnose(dir, ["case.ts"], options),
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Property 'lg' is missing in type");
  });
});

describe.runIf(ready)("what the error says", () => {
  const errorsFor = async (call: string): Promise<Reported[]> =>
    await inScratch(`${head}${call}\n`, (dir) => diagnoseLines(dir, ["case.ts"], options));

  it.each([
    [`on("hover", {\n  underline: open,\n  md: "p-4",\n});`],
    [`responsive({\n  underline: open,\n  md: "p-4",\n}, { lg: "p-9" });`],
    [`responsive("p-1", { lg: {\n  underline: open,\n  md: "p-4",\n} });`],
    [`match(size, { lg: "", sm: {\n  underline: open,\n  md: "p-4",\n} });`],
    [`match(size, { lg: "", sm: "" }, {\n  underline: open,\n  md: "p-4",\n});`],
  ])("names the key, at the key, in one line: %s", async (call) => {
    const errors = await errorsFor(call);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain("`md` is a key of ss(), not a class");
    expect(errors[0]?.message).not.toContain("\n");
    expect(errors[0]?.line).toBe(head.split("\n").length + 2);
  });

  it("says that a recipe wants to be called", async () => {
    for (const call of [`on("hover", button);`, `match(size, { sm: button, lg: "p-9" });`]) {
      const errors = await errorsFor(call);
      expect(errors, call).toHaveLength(1);
      expect(errors[0]?.message, call).toContain("a function is not a class: call it");
    }
  });
});

/**
 * An optional property a type refuses is still a property to an editor. Written that way,
 * `on("hover", { | })` offered `md`, `hover` and 304 more, each of them an error to pick.
 * Other forms offered them inside `match` alone, or the members of `String` after a first key.
 */
describe.runIf(ready && !otherCompiler)("what an editor offers in a dictionary", () => {
  it.each([
    [`on("hover", { | })`],
    [`on("hover", { flex: open, | })`],
    [`on("hover", [{ | }])`],
    [`responsive({ | })`],
    [`responsive({ flex: open, | })`],
    [`responsive("p-1", { md: { | } })`],
    [`responsive("p-1", { md: { flex: open, | }, lg: "" })`],
    [`match(size, { sm: { | }, lg: "" })`],
    [`match(size, { sm: { flex: open, | }, lg: "" })`],
    [`match(size, { sm: "", lg: "" }, { | })`],
    [`match(size, { sm: "", lg: "" }, { flex: open, | })`],
    [`cn({ | })`],
  ])("is none of the keys it would refuse: %s", (call) => {
    expect(offered(call)).toEqual([]);
  });

  it("is every key there is where a map goes, so that nothing offered means something", () => {
    expect(offered(`ss({ | })`)).toEqual(expect.arrayContaining(["base", "md", "hover"]));
    expect(offered(`match(size, { | })`).sort()).toEqual(["lg", "sm"]);
  });

  /** The members offered at the `|` in `call`, and none of the names in scope there. */
  function offered(call: string): string[] {
    // The compiler's own spelling of a path, on Windows too.
    const file = `${process.cwd().replaceAll("\\", "/")}/completions.ts`;
    const source = head + call.replace("|", "");
    const { options: compilerOptions } = ts.convertCompilerOptionsFromJson(
      { ...options, lib: ["es2022"] },
      process.cwd(),
    );
    const service = ts.createLanguageService({
      getCompilationSettings: () => compilerOptions,
      getScriptFileNames: () => [file],
      getScriptVersion: () => "1",
      getScriptSnapshot: (name) => {
        const code = name === file ? source : ts.sys.readFile(name);
        return code === undefined ? undefined : ts.ScriptSnapshot.fromString(code);
      },
      getCurrentDirectory: () => process.cwd(),
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      fileExists: (name) => name === file || ts.sys.fileExists(name),
      readFile: ts.sys.readFile,
    });
    const at = head.length + call.indexOf("|");
    const entries = service.getCompletionsAtPosition(file, at, {})?.entries ?? [];
    service.dispose();
    return entries
      .filter(({ kind }) => /^(?:property|method)$/.test(kind))
      .map(({ name }) => name.replace(/^"|"$/g, ""));
  }
});
