/// <reference types="node" />
import { realpath } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { onDisk, packageFolder, packageNameIn } from "../extract/packages.js";
import { readPackage, readText } from "../extract/read.js";
import { closing, maskLiterals } from "../extract/scan.js";
import { type ExportTarget, packageOf, targetsOf } from "../integration/stylesheet.js";
import { nonCode, resolveLocal } from "./read.js";

/**
 * What a build config takes from other modules: the files beside it, and the packages in which
 * a monorepo or a company keeps its plugin list.
 *
 * A module is read by what is taken from it. A preset can have a `base()` and a `tailwind()`,
 * and the one that calls `tailess()` does nothing for an app that calls the other. Read as a
 * whole, it passed for the wiring of both.
 */

/** An export of a module: `tailwind` of `@acme/preset`. `*` is all of them, and "" is none. */
export interface Export {
  specifier: string;
  name: string;
}

/** An export of another module that code uses, and where: `tailess` in `plugins: [tailess()]`. */
export interface Use extends Export {
  from: number;
  to: number;
  /** What it takes of that: `base` in `plugins: [preset.base()]`. */
  member?: string | undefined;
}

/** A statement at the top of a module, or a part of it: `b = 2` of `const a = 1, b = 2`. */
interface Piece {
  from: number;
  to: number;
  /** What it declares. One that declares nothing runs with the module, whatever is taken. */
  names: string[];
}

/** A module's text, taken apart. */
interface Module {
  /** Without the comments. */
  code: string;
  /** Without what is in the strings as well. */
  blank: string;
  pieces: Piece[];
  /** The names in it that stand for an export of another module, and where each is given. */
  imports: Map<string, Use>;
  /** What it exports: a name of its own, or an export of another module. */
  exports: Map<string, string | Use>;
  /** The modules it exports all of. */
  stars: string[];
  /** The modules it has run, and takes nothing from. One can add to a list of another's. */
  effects: string[];
  /** Set for one with `exports.base = …`: the default export that an `import` finds is all. */
  commonJs?: true;
}

/** What whoever takes something from a module reaches in it. */
export interface Reached {
  /** Its code with only that left in it, at the same places. */
  code: string;
  blank: string;
  uses: Use[];
  /** What it hands on of other modules, or has run. */
  passed: Array<Export & { maybe?: true }>;
}

/** How a line ends that the next one goes on with: `const plugins =`. */
const unfinished = /(?:[=,&|?:.]|=>)$/;
/** What goes on with a statement, after a line or a bracket: `.filter(Boolean)`, `as Options`. */
const goesOn = /\s*(?:[=,&|?:.([{]|(?:as|extends|from|implements|satisfies)\b)/y;

/** True where `pattern`, a sticky one, matches in `text` at `at`. */
function matchesAt(pattern: RegExp, text: string, at: number): boolean {
  pattern.lastIndex = at;
  return pattern.test(text);
}

/**
 * Where each statement at the top of `blank` starts and ends.
 *
 * A line can end one without a semicolon, and so does the body of a function or a class, with
 * the next one on the same line in minified code. Where this is wrong, it makes two statements
 * of one, and the second has no name of its own: it is read whatever is taken, as all of the
 * module would be.
 */
function* statementsIn(blank: string): Generator<[from: number, to: number]> {
  let depth = 0;
  let from = 0;
  let last = "";
  let line = false;
  for (let i = 0; i < blank.length; i += 1) {
    const c = blank[i] as string;
    if (c === "\n") line = true;
    if (c.trim() === "") continue;
    if (line && depth === 0 && !unfinished.test(last) && !matchesAt(goesOn, blank, i)) {
      yield [from, i];
      from = i;
      last = "";
    }
    line = false;
    if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c)) depth = Math.max(0, depth - 1);
    if (depth === 0 && (c === ";" || (c === "}" && !matchesAt(goesOn, blank, i + 1)))) {
      yield [from, i + 1];
      from = i + 1;
      last = "";
    } else last = (last + c).slice(-2);
  }
  yield [from, blank.length];
}

/** What follows the comma before another declaration: `b = 2`, `c: string = d`. */
const another = /\s*(?:[\w$]+|\{[^{}]*\}|\[[^[\]]*\])\s*(?::[^=;]*)?=(?![=>])/y;

/** Where the parts of a statement are, between the commas that `next` follows. */
function* partsIn(
  blank: string,
  from: number,
  to: number,
  next: RegExp,
): Generator<[from: number, to: number]> {
  let depth = 0;
  let start = from;
  for (let i = from; i < to; i += 1) {
    const c = blank[i] as string;
    if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c)) depth -= 1;
    else if (c === "," && depth === 0 && matchesAt(next, blank, i + 1)) {
      yield [start, i];
      start = i + 1;
    }
  }
  yield [start, to];
}

/**
 * The names between two braces, each with the one it goes by after `separator`. The first is ""
 * for one that is gone once the types are: `{ type Options }`.
 */
function namesIn(braces: string, separator: RegExp): Array<[name: string, as: string]> {
  return braces.split(",").map((part) => {
    // `{ a = 1 }` is `a`.
    const [name = "", as = name] = part
      .replace(/=[\s\S]*/, "")
      .split(separator)
      .map((word) => word.trim().replace(/^(["'])(.*)\1$/, "$2"));
    return /^type\s/.test(name) ? ["", as.replace(/^type\s+/, "")] : [name, as];
  });
}

const specifierIn = String.raw`["']([^"'\n]+)["']`;
/** What asks for a module in the middle of an expression. */
const asks = String.raw`\b(?:__)?(?:require|import)\s*\(\s*`;
/** `import preset, { base as b } from "@acme/preset"`, and `import "./setup.js"`. */
const importStatement = new RegExp(
  String.raw`^import\b(?!\s*[.(])(?!\s*type\s+(?!from\b)[\w$*{])([^"'=]*?)(?:\bfrom)?\s*${specifierIn}`,
);
/** TypeScript's `import preset = require("@acme/preset")`. */
const importRequire = new RegExp(
  String.raw`^import\s+([\w$]+)\s*=\s*require\s*\(\s*${specifierIn}`,
);
/** `export { base as default } from "./base.js"`, and `export * from "./base.js"`. */
const exportFrom = new RegExp(
  String.raw`^export\s*(?:\{([^{}]*)\}|\*(?:\s*as\s+([\w$]+))?)\s*from\s*${specifierIn}`,
);
/** Gone once the types are, but for its name: `export interface Options {`. */
const typeStatement =
  /^(?:import\s+type\b|(?:export\s+)?(?:(?:type|interface)\s+([\w$]+)|type\s*\{([^{}]*)\}))/;
/** What a compiler makes of `export const base = …` in CommonJS, and of `export … from`. */
const exportsMember =
  /^(?:(?:module\.)?exports\.([\w$]+)\s*=(?!=)|Object\.defineProperty\(\s*exports\s*,\s*["']([\w$]+)["'])/;
/** What has the names of all and says nothing of any: TypeScript's first line, esbuild's last. */
const exportsNone =
  /^(?:(?:exports\.[\w$]+\s*=\s*)+void 0\s*;?$|0\s*&&\s*\(\s*module\.exports\s*=)/;
/** What esbuild makes of all of them: `__export(index_exports, { base: () => base })`. */
const exportsGetters =
  /^[\w$]+\s*\(\s*[\w$]+\s*,\s*\{(?:\s*[\w$]+\s*:\s*\(\s*\)\s*=>\s*[\w$.]+\s*(?:,|(?=\})))+\s*\}\s*\)\s*;?$/;
const getterIn = /([\w$]+)\s*:\s*(\(\s*\)\s*=>\s*[\w$.]+)/g;
/** What compilers make of `export * from "./base.js"`: a call that has both, or a loop. */
const exportsStar = new RegExp(
  String.raw`^(?:[\w$]+\.)?[\w$]+\s*\(\s*(?:[\w$]+\s*,\s*)?require\s*\(\s*${specifierIn}\s*\)\s*,\s*(?:module\.)?exports\s*\)|^Object\.keys\(\s*([\w$]+)\s*\)\.forEach\([\s\S]*\bexports\b`,
);
const variable = /^(?:export\s+)?(?:const|let|var)(?:\s+(?!enum\b)|(?=[{[]))/;
const withName =
  /^(?:export\s+)?(default\s+)?(?:async\s+)?(?:abstract\s+)?(?:const\s+)?(?:class|enum|function|namespace)\b\s*\*?\s*([\w$]*)/;

/**
 * A value that is another module, or one export of it: `await import("x")`, `require("x").y`
 * and `await import("x").then((m) => m.y)`. What wraps one, as a compiler's `__toESM` does, is
 * code like any other, and asks for all of the module.
 */
const wholeModule = new RegExp(
  String.raw`^\s*(?:await\s+)?(?:require|import)\s*\(\s*${specifierIn}\s*\)(?:\s*\.\s*(?!then\b)([\w$]+)|\s*\.\s*then\s*\(\s*\(?\s*([\w$]+)\s*\)?\s*=>\s*\3\s*\.\s*([\w$]+)\s*\))?\s*;?\s*$`,
);

/** What `part` exports as compilers have it in CommonJS, and where the value of each is there. */
function givenIn(part: string): Array<[as: string, from: number, to: number]> {
  const [, assigned, as = assigned] = exportsMember.exec(part) ?? [];
  if (as !== undefined) return [[as, 0, part.length]];
  if (!exportsGetters.test(part)) return [];
  return [...part.matchAll(getterIn)].map(({ 0: getter, 1: name = "", 2: value = "", index }) => {
    const end = index + getter.length;
    return [name, end - value.length, end];
  });
}

/** The names of the only export that has none: `export default defineConfig({ … })`. */
const unnamed = "export default";

/**
 * `text` without its comments, and with quotes around each template that can be the name of a
 * module. A minifier writes its strings that way, and any other template is blank.
 */
function withPlainStrings(text: string, blank: string): string {
  const code = maskLiterals(text);
  let plain = "";
  let done = 0;
  for (const { 0: whole, index } of blank.matchAll(/`[^`]*`/g)) {
    const inside = text.slice(index + 1, index + whole.length - 1);
    if (!/^[\w@./#~:-]+$/.test(inside)) continue;
    plain += `${code.slice(done, index)}"${inside}"`;
    done = index + whole.length;
  }
  return plain + code.slice(done);
}

/** `text` taken apart as a module. */
function moduleOf(text: string): Module {
  const blank = maskLiterals(text, true);
  const code = withPlainStrings(text, blank);
  const module: Module = {
    code,
    blank,
    pieces: [],
    imports: new Map(),
    exports: new Map(),
    stars: [],
    effects: [],
  };
  const { pieces, imports, exports } = module;

  for (const [start, to] of statementsIn(blank)) {
    const own = code.slice(start, to).trimStart();
    const from = to - own.length;
    const exported = /^export\b/.test(own);
    const keep = (names: string[], at = from, end = to) => {
      pieces.push({ from: at, to: end, names });
    };
    const bind = (as: string, specifier: string, name: string) => {
      imports.set(as, { specifier, name, from, to });
    };

    const imported = importStatement.exec(own);
    if (imported) {
      const [, clause = "", specifier = ""] = imported;
      const main = /^\s*([\w$]+)/.exec(clause)?.[1];
      const namespace = /\*\s*as\s+([\w$]+)/.exec(clause)?.[1];
      const braces = /\{([^{}]*)\}/.exec(clause)?.[1] ?? "";
      if (main) bind(main, specifier, "default");
      if (namespace) bind(namespace, specifier, "*");
      for (const [name, as] of namesIn(braces, /\s+as\s+/)) if (name) bind(as, specifier, name);
      if (clause.trim() === "") module.effects.push(specifier);
      continue;
    }
    const required = importRequire.exec(own);
    if (required) {
      bind(required[1] as string, required[2] as string, "*");
      continue;
    }
    const passed = exportFrom.exec(own);
    if (passed) {
      const [, braces, namespace, specifier = ""] = passed;
      if (namespace) exports.set(namespace, { specifier, name: "*", from, to });
      else if (braces === undefined) module.stars.push(specifier);
      for (const [name, as] of namesIn(braces ?? "", /\s+as\s+/)) {
        exports.set(as, name && { specifier, name, from, to });
      }
      continue;
    }
    const typed = typeStatement.exec(own);
    if (typed) {
      const [, name = "", braces = ""] = typed;
      // A value can have the name of its type.
      for (const [, as] of [["", name], ...namesIn(braces, /\s+as\s+/)] as const) {
        if (!exports.has(as)) exports.set(as, "");
      }
      continue;
    }
    const listed = /^export\s*\{([^{}]*)\}/.exec(own);
    if (listed) {
      for (const [name, as] of namesIn(listed[1] ?? "", /\s+as\s+/)) exports.set(as, name);
      continue;
    }
    const declares = variable.exec(own);
    if (declares) {
      for (const [at, end] of partsIn(blank, from + declares[0].length, to, another)) {
        const open = end - blank.slice(at, end).trimStart().length;
        const pattern = /[{[]/.test(blank[open] ?? "");
        const close = pattern ? open + closing(blank.slice(open, end)) : open;
        const target = pattern
          ? code.slice(open + 1, close)
          : (/^[\w$]+(?:\s*,\s*[\w$]+)*/.exec(blank.slice(open, end))?.[0] ?? "");
        const names = target.match(/[\w$]+/g) ?? [];
        if (exported) for (const name of names) exports.set(name, name);
        // Past the arrow in a type: `load: () => object = require("./x")`.
        const value = /=(?![=>])/.exec(blank.slice(close, end));
        const whole = value && wholeModule.exec(code.slice(close + value.index + 1, end));
        if (whole === null) {
          keep(names, at, end);
          continue;
        }
        const [, specifier = "", property, , then] = whole;
        const name = property ?? then ?? "*";
        if (!pattern) bind(names[0] ?? "", specifier, name);
        else for (const [key, as] of namesIn(target, /\s*:\s*/)) bind(as, specifier, key);
      }
      continue;
    }
    const block = withName.exec(own);
    if (block) {
      const name = block[2] || unnamed;
      if (exported) exports.set(block[1] ? "default" : name, name);
      keep([name]);
      continue;
    }
    if (/^export\s+default\b/.test(own)) {
      exports.set("default", unnamed);
      keep([unnamed]);
      continue;
    }
    // Minified code has what would be several statements behind each other's commas.
    for (const [before, end] of partsIn(blank, from, to, /(?:)/y)) {
      const part = code.slice(before, end).trimStart();
      const at = end - part.length;
      if (exportsNone.test(part)) continue;
      const run = wholeModule.exec(part);
      const [, starred, looped = ""] = exportsStar.exec(part) ?? [];
      const star = starred ?? imports.get(looped)?.specifier;
      const given = givenIn(part);
      for (const [as, start, stop] of given) {
        exports.set(as, `exports.${as}`);
        keep([`exports.${as}`], at + start, at + stop);
      }
      if (star || given.length > 0) module.commonJs = true;
      if (star) module.stars.push(star);
      else if (run) module.effects.push(run[1] as string);
      else if (given.length === 0) keep([], at, end);
    }
  }
  return module;
}

/**
 * A name that stands for itself in code, and is not a member of something: `tailess(`, never
 * `bundler.tailess(`. A spread uses it as itself. `exports.base` is one name, being what a
 * compiler calls `base` from then on.
 */
const names = /(?<![\w$])(?<!(?<!\.\.)\.)(?:exports\.)?[\w$]+/g;
const asked = new RegExp(String.raw`${asks}${specifierIn}\s*\)`, "g");
/** The member that is taken from what is just before it: `.default`, `["default"]`. */
const memberOf = /^\s*(?:\??\.\s*([\w$]+)|(?:\?\.\s*)?\[\s*["']([\w$]+)["']\s*\])/;

/**
 * What the export `wanted` reaches in `module`: what it stands for there, and from that on all
 * that the code goes through. `member` is what is taken of a default export.
 *
 * A name inside a function goes for the one at the top as well, where a minifier has given the
 * same letter to both. So a list can pass for having the plugin, and never for being without.
 */
function reach(module: Module, wanted: string, maybe = false, member = "*"): Reached {
  const { code, blank, pieces, imports, exports, stars } = module;
  const name = wanted === "default" && module.commonJs ? member : wanted;
  // Working code takes nothing a module doesn't have. So this one has it in some way of its own,
  // and is read as a whole. One that may be behind another `export *` can be missing here.
  const whole = name !== "" && name !== "*" && !exports.has(name) && stars.length === 0 && !maybe;
  const declared = new Map<string, Piece[]>();
  for (const piece of pieces) {
    for (const as of piece.names) {
      const others = declared.get(as);
      if (others) others.push(piece);
      else declared.set(as, [piece]);
    }
  }
  const uses: Use[] = [];
  const passed: Reached["passed"] = module.effects.map((specifier) => ({ specifier, name: "" }));
  const kept: Array<[from: number, to: number]> = [];

  const queue = pieces.filter((piece) => whole || piece.names.length === 0);
  // Each name once, or two that use each other would never end.
  const queueOf = (own: string) => {
    queue.push(...(declared.get(own) ?? []));
    declared.delete(own);
  };
  const take = (as: string) => {
    const of = exports.get(as) ?? "";
    const given = typeof of === "string" ? imports.get(of) : of;
    if (given) {
      passed.push({ specifier: given.specifier, name: given.name });
      kept.push([given.from, given.to]);
    }
    if (typeof of === "string") queueOf(of);
  };
  if (name === "*") {
    for (const as of exports.keys()) take(as);
    for (const specifier of stars) passed.push({ specifier, name: "*" });
  } else if (exports.has(name)) take(name);
  else for (const specifier of stars) passed.push({ specifier, name, maybe: true });

  for (let piece = queue.pop(); piece; piece = queue.pop()) {
    const { from, to } = piece;
    kept.push([from, to]);
    for (const { 0: as, index } of blank.slice(from, to).matchAll(names)) {
      const at = from + index;
      const end = at + as.length;
      const imported = imports.get(as);
      // Most stand for nothing here, and some files have a million.
      if (imported === undefined && !declared.has(as)) continue;
      // `{ plugins: [] }` names a key, and so does a type. `{ plugins }` uses the name.
      const before = blank.slice(Math.max(from, at - 200), at);
      const after = blank.slice(end, to);
      if (/^\s*\??:/.test(after) && /[{,;]\s*$/.test(before)) continue;
      if (/\btypeof\s+$/.test(before)) continue;
      if (imported === undefined) {
        queueOf(as);
        continue;
      }
      // Nor does `tailess = __toESM(tailess)` use it, which is how rolldown has its wrapper.
      if (/^\s*=(?![=>])/.test(after)) continue;
      if (/([\w$]+)\s*=\s*[\w$]+\(\s*$/.exec(before)?.[1] === as) continue;
      kept.push([imported.from, imported.to]);
      const { specifier } = imported;
      const [text = "", dotted, member = dotted] = memberOf.exec(code.slice(end, to)) ?? [];
      if (imported.name !== "*") {
        uses.push({ specifier, name: imported.name, member, from: at, to: end });
      } else uses.push({ specifier, name: member ?? "*", from: at, to: end + text.length });
    }
    for (const { 0: call, 1: specifier = "", index } of code.slice(from, to).matchAll(asked)) {
      const at = from + index;
      // In a string it asks for nothing, and `typeof import("x")` is a type.
      if (blank[at] !== code[at]) continue;
      if (/\btypeof\s+$/.test(blank.slice(Math.max(from, at - 200), at))) continue;
      const wrapped = /^(?:\s*(?:,\s*\d+\s*)?\))*/.exec(blank.slice(at + call.length, to));
      const end = at + call.length + (wrapped?.[0].length ?? 0);
      const member = memberOf.exec(code.slice(end, to));
      const of = member?.[1] ?? member?.[2] ?? "*";
      if (/^(?:then|catch)$/.test(of)) {
        uses.push({ specifier, name: "*", from: at, to: at + call.length });
      } else uses.push({ specifier, name: of, from: at, to: end + (member?.[0].length ?? 0) });
    }
  }
  uses.sort((a, b) => a.from - b.from);

  const only = (text: string): string => {
    let left = "";
    for (const [from, to] of kept.sort(([a], [b]) => a - b)) {
      if (from >= left.length) left += " ".repeat(from - left.length) + text.slice(from, to);
    }
    return left;
  };
  return { code: only(code), blank: only(blank), uses, passed };
}

/** `text` read as a config, of which a build takes the default export. */
export const configOf = (text: string): Reached => reach(moduleOf(text), "default");

/** True where `taken` is what `specifier` exports by default, as an `import` or `require` has it. */
export const isDefault = (taken: Export, specifier: string): boolean =>
  taken.specifier === specifier && (taken.name === "default" || taken.name === "*");

/** The name `text` gives to what `specifier` exports by default, when it has one for it. */
export function nameOf(text: string, specifier: string): string | undefined {
  const { code, imports } = moduleOf(text);
  for (const [name, taken] of imports) {
    if (!isDefault(taken, specifier)) continue;
    // What `import * as tailess` names is no function, as it is after a `require`.
    if (taken.name === "default" || /\brequire\b/.test(code.slice(taken.from, taken.to)))
      return name;
  }
  return undefined;
}

/** Where the innermost bracket around `at` opens, or -1. */
export function bracketAround(blank: string, at: number): number {
  let depth = 0;
  for (let i = at - 1; i >= 0; i -= 1) {
    const c = blank[i];
    if (c === ")" || c === "]" || c === "}") depth += 1;
    else if ((c === "(" || c === "[" || c === "{") && --depth < 0) return i;
  }
  return -1;
}

/** Where the value that starts at `from` ends: at a comma, or with the object it is in. */
export function endOfValue(blank: string, from: number): number {
  let depth = 0;
  for (let i = from; i < blank.length; i += 1) {
    const c = blank[i] as string;
    if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c)) depth -= 1;
    if (depth < 0 || (c === "," && depth === 0)) return i;
  }
  return blank.length;
}

/** `key:` just before an object — the object is that property's value. `? x : {` is not. */
const propertyKey = /[{,]\s*([\w$]+|"[^"]*"|'[^']*'|\[[^\]]*\])\s*:\s*$/;

/**
 * The key of each object around `at`, from the innermost out: `undefined` for one that is
 * no property's value.
 *
 * Read from the brackets in `blank` — {@link maskLiterals} with the strings blanked too, so
 * a bracket in a string is not counted.
 */
export function* keysAround(blank: string, at: number): Generator<string | undefined> {
  let depth = 0;
  for (let i = at - 1; i >= 0; i -= 1) {
    const c = blank[i];
    if (c === ")" || c === "]" || c === "}") depth += 1;
    else if (c === "(" || c === "[" || c === "{") {
      if (depth > 0) depth -= 1;
      else if (c === "{") yield propertyKey.exec(blank.slice(Math.max(0, i - 200), i))?.[1];
    }
  }
}

/** A module that a config takes from, or that such a one does. */
export interface Found {
  /** Its file, where there is one to read. */
  file?: string | undefined;
  /** Whether it is in a package, and not beside the module that takes from it. */
  packaged: boolean;
  /** Whether nothing but its code can say that it does not add tailess. */
  open: boolean;
}

/** The conditions that Node has for an `import`. */
const forImport = ["import", "node", "node-addons", "module-sync", "default"];
/**
 * Those that a module of a package can be under. A workspace can have its sources under one of
 * its own, and what those are built to may not be there yet.
 */
const conditions: Array<(condition: string) => boolean> = [
  (condition) => forImport.includes(condition),
  (condition) => condition !== "types",
];

/** What never adds tailess to a config, and nearly every one of them imports. */
const never =
  /^(?:tailess|tailwindcss|vite|vitest|astro|nuxt|@(?:tailwindcss|vitejs|astrojs|nuxt|nuxtjs|sveltejs)\/[^/]+)(?:\/|$)/;

/** The packages that `manifest` has installed beside its own, or that whoever takes it needs. */
const dependenciesIn = (manifest: Record<string, unknown>, own: boolean): string[] =>
  [
    "dependencies",
    "peerDependencies",
    "optionalDependencies",
    // Those of a published package are not installed with it.
    ...(own ? ["devDependencies"] : []),
  ].flatMap((key) => Object.keys((manifest[key] ?? {}) as object));

/** `make`, which is asked once for each key. */
function once<T>(make: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const made = new Map<string, Promise<T>>();
  return (key) => {
    const known = made.get(key) ?? make(key);
    made.set(key, known);
    return known;
  };
}

/**
 * What finds the modules that the config `host` takes from, and reads them. `tailwind` is the
 * plugin of Tailwind's that a build with such a config has.
 *
 * Every config imports packages, and most have thousands of lines and no plugin of ours. One
 * that calls `tailess()` has to find it, so its own `package.json` names tailess, or that of a
 * package it depends on. Only such a one is followed, one that names `tailwind` in the same way,
 * and one that has either in the very file that is imported. In a monorepo the packages of the
 * project itself are followed as well, as its other files are: a package manager that puts every
 * package in one folder lets them do without naming it.
 */
export function moduleReader(host: string, tailwind: string) {
  const parsed = once(async (file) => {
    const text = await readText(file);
    return text === undefined ? undefined : moduleOf(text);
  });
  /** Behind a link, as pnpm and every workspace have it, a package finds what it depends on. */
  const behindLink = (path: string): Promise<string> => realpath(path).catch(() => path);
  /** One that is no part of a published package: the project's, or linked into it. */
  const isOwn = async (path: string): Promise<boolean> =>
    !relative(await behindLink(dirname(host)), onDisk(path))
      .split(sep)
      .includes("node_modules");

  /** What the package in a folder names, and where that is. */
  const dependsOn = once(async (folder) => {
    const names = dependenciesIn(await readPackage(folder), await isOwn(folder));
    const found = names.flatMap((name) => (never.test(name) ? [] : packageFolder(name, folder)));
    const others = await Promise.all(found.map((at) => (at ? behindLink(at) : [])));
    return { names, others: others.flat() };
  });
  /** What it depends on, itself or through another, as far as tailess if it does on that. */
  const leadsTo = once(async (folder) => {
    const all = new Set<string>();
    const seen = new Set([folder]);
    for (let level = [folder]; level.length > 0 && !all.has("tailess"); ) {
      const depends = await Promise.all(level.map(dependsOn));
      for (const { names } of depends) for (const name of names) all.add(name);
      level = [...new Set(depends.flatMap(({ others }) => others))].filter((at) => !seen.has(at));
      for (const at of level) seen.add(at);
    }
    return all;
  });

  /** The file that `path` stands for in the package in `folder`: `.`, or `./vite`. */
  const fileIn = async (folder: string, path: string): Promise<string | undefined> => {
    const { exports, main } = (await readPackage(folder)) as {
      exports?: ExportTarget;
      main?: string;
    };
    const places = exports
      ? conditions.flatMap((taken) => targetsOf(path, exports, taken))
      : path === "."
        ? [...(typeof main === "string" ? [main] : []), "index"]
        : [path];
    for (const place of places) {
      const file = await resolveLocal(join(folder, "package.json"), place);
      if (file) return file;
    }
    return undefined;
  };

  /** What `specifier` names in a package, for the module `from`. */
  const inPackage = async (specifier: string, from: string): Promise<Found | undefined> => {
    const name = packageNameIn(specifier);
    const home = await packageOf(from);
    const self = home === undefined ? {} : await readPackage(home);
    // One with `exports` can go by its own name in there.
    const found = self.name === name ? home : packageFolder(name, dirname(from));
    if (found === undefined) return undefined;
    const folder = await behindLink(found);
    const file = await fileIn(folder, `.${specifier.slice(name.length)}`);
    const text = (file && (await readText(file))) ?? "";
    const needs = await leadsTo(folder);
    // PostCSS looks for `"tailess/postcss": {}` from the project, so a package that has it in its
    // list can do without naming tailess.
    const has = (plugin: string) =>
      needs.has(packageNameIn(plugin)) || new RegExp(`["']${plugin}["']`).test(text);
    const open = has("tailess/postcss");
    const taken = open || (await isOwn(folder)) || has(tailwind);
    return taken ? { file, packaged: true, open } : undefined;
  };

  /**
   * The module that `specifier` names in the module `from`, or `undefined` where it is none to
   * read. `open` is what is known of the package that `from` is in.
   */
  const find = async (
    specifier: string,
    from: string,
    open: boolean,
  ): Promise<Found | undefined> => {
    if (nonCode.test(specifier) || never.test(specifier)) return undefined;
    if (specifier.startsWith(".")) {
      return { file: await resolveLocal(from, specifier), packaged: false, open };
    }
    if (!specifier.startsWith("#")) return inPackage(specifier, from);
    // The nearest `package.json` says what it stands for: a file, or a package.
    const home = await packageOf(from);
    if (home === undefined) return undefined;
    const { imports = {} } = (await readPackage(home)) as { imports?: ExportTarget };
    for (const taken of conditions) {
      for (const target of targetsOf(specifier, imports, taken)) {
        if (target.startsWith("#")) continue;
        const found = await find(target, join(home, "package.json"), open);
        if (found?.file) return found;
      }
    }
    return { packaged: false, open };
  };

  return {
    find,
    /**
     * What `taken` reaches in the module `file`, which may not have it where that is behind an
     * `export *`.
     */
    async read(file: string, taken: Export & Partial<Use>): Promise<Reached | undefined> {
      const module = await parsed(file);
      return module && reach(module, taken.name, "maybe" in taken, taken.member);
    },
  };
}
