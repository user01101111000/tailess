/// <reference types="node" />
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { withoutComments } from "../integration/css.js";
import { maxDepth } from "../integration/entry.js";

/**
 * Where CSS ignores an `@import`, and what that costs a library's list.
 *
 * A component library ships a stylesheet that imports the file `tailess emit` writes and
 * points Tailwind at its bundle with `@source`. CSS counts an `@import` only at the top
 * of a stylesheet: after `@charset` and `@layer` statements, before everything else, and
 * with nothing between it and the `@import` before it. Tailwind's own `@import` reads one
 * anywhere, so a stylesheet with the `@source` first works under `@tailwindcss/vite` and
 * looks right. Vite inlines `@import`s itself before a `postcss.config` runs, by the rule,
 * and drops that one. The README taught that order. Built with Vite 8 and
 * `@tailwindcss/postcss`, a consumer got no rule for any class the library builds, the
 * build exited 0, and the one warning pointed at the consumer's own `@import`, which was
 * right.
 */

/** A top-level statement of a stylesheet: an at-rule or a style rule. */
export interface Statement {
  /** The at-rule's name in lower case, without the `@`; `undefined` for a style rule. */
  name: string | undefined;
  /** True when it ends in a `{…}` block rather than a `;`. */
  block: boolean;
  /** Where it starts, as an offset into the stylesheet. */
  start: number;
  /** Its text up to the `;` or the `{`. */
  prelude: string;
}

/** An `@import`, and whether CSS ignores it. */
export interface Import {
  /** What it imports, as written. */
  specifier: string;
  /** Its line, counted from 1. */
  line: number;
  /**
   * The statement before it that makes CSS ignore it — `@source`, `a style rule` — or
   * `undefined` when it is where an `@import` counts.
   */
  after: string | undefined;
}

/** The offset just past the comment that opens at `at`. */
function skipComment(css: string, at: number): number {
  const end = css.indexOf("*/", at + 2);
  return end === -1 ? css.length : end + 2;
}

/** The offset just past the string that opens at `at`. CSS also ends one at a line break. */
function skipString(css: string, at: number): number {
  const quote = css[at];
  let i = at + 1;
  while (i < css.length) {
    const char = css[i];
    if (char === "\\") i += 2;
    else if (char === quote || char === "\n") return i + 1;
    else i += 1;
  }
  return css.length;
}

/** The offset just past the block whose `{` is at `at`. */
function skipBlock(css: string, at: number): number {
  let depth = 0;
  let i = at;
  while (i < css.length) {
    const char = css[i];
    if (char === "/" && css[i + 1] === "*") i = skipComment(css, i);
    else if (char === '"' || char === "'") i = skipString(css, i);
    else if (char === "\\") i += 2;
    else {
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
      i += 1;
    }
  }
  return css.length;
}

/**
 * The statements at the top level of `css`, in order. A `;` or a `{` inside a string,
 * a comment or parentheses ends nothing, so `url(data:text/css;base64,…)` stays whole.
 */
export function topLevelStatements(css: string): Statement[] {
  const statements: Statement[] = [];
  let i = 0;
  while (i < css.length) {
    const char = css[i] as string;
    if (char === "/" && css[i + 1] === "*") {
      i = skipComment(css, i);
      continue;
    }
    // Whitespace, and a stray `;` or `}`, start nothing.
    if (/[\s;}]/.test(char)) {
      i += 1;
      continue;
    }
    const start = i;
    let end = css.length;
    let block = false;
    let parens = 0;
    while (i < css.length) {
      const c = css[i];
      if (c === "/" && css[i + 1] === "*") {
        i = skipComment(css, i);
        continue;
      }
      if (c === '"' || c === "'") {
        i = skipString(css, i);
        continue;
      }
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "(") parens += 1;
      else if (c === ")") parens = Math.max(0, parens - 1);
      else if (parens === 0 && (c === ";" || c === "{" || c === "}")) {
        end = i;
        if (c === ";") i += 1;
        else if (c === "{") {
          block = true;
          i = skipBlock(css, i);
        }
        break;
      }
      i += 1;
    }
    const prelude = css.slice(start, end);
    const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase();
    statements.push({ name, block, start, prelude });
  }
  return statements;
}

/** What an `@import` names: `"a.css"`, `'a.css'`, `url(a.css)` or `url("a.css")`. */
const importTarget = /^@import\s*(?:url\(\s*(["']?)([^"')]*?)\1\s*\)|(["'])(.*?)\3)/i;

/**
 * Every top-level `@import` in `css`, and for each, the statement that makes CSS ignore
 * it, if one does.
 */
export function importsIn(css: string): Import[] {
  const found: Import[] = [];
  let imported = false;
  let blocker: Statement | undefined;
  for (const statement of topLevelStatements(css)) {
    if (statement.name === "import") {
      const match = importTarget.exec(withoutComments(statement.prelude));
      const specifier = match?.[2] ?? match?.[4];
      if (specifier) {
        const after = blocker && (blocker.name ? `@${blocker.name}` : "a style rule");
        const line = css.slice(0, statement.start).split("\n").length;
        found.push({ specifier, line, after });
      }
      imported = true;
      continue;
    }
    // `@charset` and an `@layer` statement may come before the first `@import`; nothing
    // may come between two.
    const allowed =
      statement.name === "charset" || (statement.name === "layer" && !statement.block);
    if (!(allowed && !imported)) blocker ??= statement;
  }
  return found;
}

/** An `@import` CSS ignores, which takes the list `tailess emit` wrote with it. */
export interface DroppedList {
  /** The stylesheet it is in. */
  file: string;
  /** Its line, counted from 1. */
  line: number;
  /** What it imports, as written: the list, or a stylesheet that imports it. */
  specifier: string;
  /** True when it imports the list itself, false when it imports a stylesheet that does. */
  direct: boolean;
  /** The statement before it that makes CSS ignore it. */
  after: string;
}

/** `https://…`, `data:…`, `C:\…`, `/…`, `//cdn…`: nothing beside a stylesheet to follow. */
const notBeside = /^(?:[a-z][a-z\d+.-]*:|\/)/i;

/** What `specifier` names beside `sheet`, or `undefined` when it names nothing there. */
function beside(sheet: string, specifier: string): string | undefined {
  return notBeside.test(specifier) ? undefined : resolve(dirname(sheet), specifier);
}

/** A path to compare by: Windows does not tell `Dist` from `dist`. */
function key(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

async function read(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** The package `file` is in: the nearest `package.json` above it that has a name. */
async function owner(
  file: string,
): Promise<{ dir: string; pkg: Record<string, unknown> } | undefined> {
  // A build can leave a nameless `{ "type": "module" }` in `dist`, which publishes nothing.
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const text = await read(join(dir, "package.json"));
    if (text !== undefined) {
      try {
        const pkg: unknown = JSON.parse(text);
        if (typeof pkg === "object" && pkg !== null && "name" in pkg) {
          return { dir, pkg: pkg as Record<string, unknown> };
        }
      } catch {
        // Not a manifest anything can read, so not the one that publishes.
      }
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * The stylesheets a package publishes: the `.css` files its `exports` and `style` name.
 * Other projects' builds read them, whatever compiles Tailwind there. Without either
 * field, nothing says which stylesheet is the published one.
 */
function published(dir: string, pkg: Record<string, unknown>): string[] {
  const targets: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "string") targets.push(value);
    else if (typeof value === "object" && value !== null) {
      for (const item of Object.values(value)) walk(item);
    }
  };
  walk(pkg.exports);
  walk(pkg.style);
  const sheets = new Map<string, string>();
  for (const target of targets) {
    if (!/\.css$/i.test(target) || target.includes("*")) continue;
    const path = resolve(dir, target);
    sheets.set(key(path), path);
  }
  return [...sheets.values()].sort();
}

/** Whether `sheet` is `list`, or imports it where CSS counts an `@import`. */
async function reaches(
  sheet: string,
  list: string,
  depth: number,
  seen: Set<string>,
): Promise<boolean> {
  if (key(sheet) === key(list)) return true;
  if (depth <= 0 || seen.has(key(sheet))) return false;
  seen.add(key(sheet));
  const css = await read(sheet);
  if (css === undefined) return false;
  for (const one of importsIn(css)) {
    const target = one.after === undefined ? beside(sheet, one.specifier) : undefined;
    if (target !== undefined && (await reaches(target, list, depth - 1, seen))) return true;
  }
  return false;
}

/**
 * Every `@import` CSS ignores that takes `list` with it, in the stylesheets published by
 * the package `list` is in, and in the stylesheets they import.
 *
 * Only a published stylesheet answers: whatever compiles another project's CSS reads it,
 * and a build that inlines `@import`s by the rule drops the list. A project's own
 * stylesheet can rely on Tailwind's `@import`, which reads one anywhere — saying so there
 * would be a warning on working code.
 */
export async function droppedLists(list: string): Promise<DroppedList[]> {
  const found = await owner(list);
  if (found === undefined) return [];
  const dropped: DroppedList[] = [];
  const seen = new Set<string>();
  const visit = async (sheet: string, depth: number): Promise<void> => {
    if (depth < 0 || seen.has(key(sheet))) return;
    seen.add(key(sheet));
    const css = await read(sheet);
    if (css === undefined) return;
    for (const one of importsIn(css)) {
      const target = beside(sheet, one.specifier);
      if (target === undefined) continue;
      if (one.after === undefined) await visit(target, depth - 1);
      else if (await reaches(target, list, maxDepth, new Set())) {
        const direct = key(target) === key(list);
        dropped.push({
          file: sheet,
          line: one.line,
          specifier: one.specifier,
          direct,
          after: one.after,
        });
      }
    }
  };
  for (const sheet of published(found.dir, found.pkg)) await visit(sheet, maxDepth);
  return dropped;
}
