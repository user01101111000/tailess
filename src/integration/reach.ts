/// <reference types="node" />
import { realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fixedPart } from "../extract/modules.js";
import { onDisk } from "../extract/packages.js";
import { readFolder } from "../extract/read.js";
import { type AtRule, atRulesIn, isReference } from "./css.js";
import { maxDepth } from "./entry.js";
import { type ImportResolver, readImport, remote } from "./stylesheet.js";

/** The files a stylesheet's Tailwind reads, as absolute paths. */
export interface Reach {
  /** Whatever it finds by itself, with nothing named for it: the whole project. */
  all: boolean;
  /** The folders and files it is told to read, each up to the first wildcard. */
  in: string[];
  /** The folders and files an `@source not` leaves out. */
  out: string[];
}

/** A Tailwind entry stylesheet, with what its imports say read as well. */
export interface Stylesheet {
  file: string;
  /** `undefined` where it cannot be told. */
  reach: Reach | undefined;
  /** The stylesheets it imports, itself or through another. */
  imports: string[];
}

/** The paths `../{admin,site}` stands for. */
function alternatives(pattern: string): string[] {
  const [list, options] = /\{([^{}]*,[^{}]*)\}/.exec(pattern) ?? [];
  if (list === undefined || options === undefined) return [pattern];
  return options.split(",").flatMap((one) => alternatives(pattern.replace(list, () => one)));
}

/**
 * The folders all that `pattern` matches is in, or the file it names. Tailwind takes a
 * `[slug]` that is on disk for a name, and not for a wildcard: its folder is in the one before.
 */
function foldersOf(pattern: string, bases: readonly string[]): string[] {
  const folders = alternatives(fixedPart(pattern, /[*?[]/)).map((one) => fixedPart(one, /[{}!]/));
  return bases.flatMap((base) => folders.map((folder) => resolve(base, folder)));
}

/**
 * The folders or files that `pattern` names whole, which are all an `@source not` is followed
 * for. One that leaves out only the tests of a folder, say, takes nothing out here: that is a
 * class too many.
 */
function wholeOf(pattern: string, base: string): string[] {
  const whole = pattern.replace(/\/(?:\*\*(?:\/\*)?)?$/, "");
  return alternatives(whole)
    .filter((one) => one !== "" && !/[*?[\]{}!]/.test(one))
    .map((one) => resolve(base, one));
}

const sourceOption = /(?:^|\s)source\(\s*(?:none|"([^"]*)"|'([^']*)')\s*\)/;

/**
 * The folders `source(…)` among `options` names, none for `source(none)`. `undefined` without
 * the option, and `null` where it cannot be read.
 */
function sourceIn(options: string, bases: readonly string[]): string[] | undefined | null {
  if (!/\bsource\(/.test(options)) return undefined;
  const [option, double, single] = sourceOption.exec(options) ?? [];
  const path = double ?? single;
  if (option === undefined || path?.includes("\\")) return null;
  return path === undefined ? [] : foldersOf(path, bases);
}

/** What an `@import` names, in quotes or in `url(…)`. Its options follow. */
const imported = /^(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s"');]+))\s*\)?/;

/** Tailwind itself, or a part of it. Its theme and its reset hold no utilities. */
const tailwind = /^tailwindcss(?:\/(?:index|utilities|(theme|preflight))(?:\.css)?)?$/;

/**
 * A plugin from a package. One of the project's own, by a path or an alias, may name the files
 * of the project in its `content`.
 */
const packagePlugin = /^["'](?:@[\w.-]+\/)?[\w-][\w.-]*["'/]/;

/**
 * The stylesheet `file`, whose at-rules are `rules`: what it has Tailwind read, by itself and
 * through its `@import`s. That cannot be told when a JavaScript config may name files as well,
 * or when an import is not found.
 *
 * Every line here was settled by compiling one. The first `@tailwind utilities` decides what
 * Tailwind reads by itself, and later ones are dropped. A `source(…)` on an outer `@import` wins
 * over one on an `@import` inside, and loses to one on `@tailwind`, so both count here.
 * `@source` adds to that from any file on the way, relative to that file, a referenced one
 * included.
 */
export async function readSheet(
  file: string,
  rules: readonly AtRule[],
  resolveImport?: ImportResolver,
): Promise<Stylesheet> {
  const reach: Reach = { all: false, in: [], out: [] };
  const imports = new Set<string>();
  let known = true;
  let settled = false;

  /** `given` is what `source(…)` said on the way here, and `live` is false under `reference`. */
  const follow = async (
    from: string,
    rules: readonly AtRule[],
    given: string[] | undefined,
    live: boolean,
    depth: number,
  ): Promise<void> => {
    const base = dirname(onDisk(from));
    // postcss-import may put a file in the place of its `@import` before Tailwind sees it. The
    // paths in it are then taken from the folder of the stylesheet itself.
    const bases = [...new Set([base, dirname(onDisk(file))])];
    const utilities = (told: string[] | undefined): void => {
      if (settled || !live) return;
      settled = true;
      if (told === undefined) reach.all = true;
      else reach.in.push(...told);
    };
    const source = (options: string): string[] | undefined => {
      const own = sourceIn(options, bases);
      if (own === null) known = false;
      return own && given ? [...given, ...own] : (own ?? given);
    };

    for (const { name, params } of rules) {
      if (name === "source") {
        if (/^(?:not\s+)?inline\(/.test(params)) continue;
        const [, not, double, single] = /^(not\s+)?(?:"([^"]*)"|'([^']*)')$/.exec(params) ?? [];
        const pattern = double ?? single;
        if (pattern === undefined || pattern.includes("\\")) known = false;
        else if (!not) reach.in.push(...foldersOf(pattern, bases));
        else if (bases.length === 1) reach.out.push(...wholeOf(pattern, base));
      } else if (name === "tailwind") {
        if (/^utilities\b/.test(params)) utilities(source(params));
      } else if (name === "import" || name === "reference") {
        const [all = "", double, single, bare] = imported.exec(params) ?? [];
        const specifier = double ?? single ?? bare ?? "";
        if (specifier === "" || remote.test(specifier)) continue;
        const options = params.slice(all.length);
        const part = tailwind.exec(specifier);
        const emits = live && name === "import" && !isReference(options);
        if (part) {
          if (emits && part[1] === undefined) utilities(source(options));
          continue;
        }
        const next = await readImport(specifier, from, resolveImport);
        if (next === undefined || depth === 0) {
          known = false;
        } else if (!imports.has(onDisk(next.file))) {
          imports.add(onDisk(next.file));
          await follow(next.file, atRulesIn(next.css), source(options), emits, depth - 1);
        }
      } else if (
        name === "config" ||
        (name === "plugin" && !packagePlugin.test(params)) ||
        // What postcss-import makes of an `@import … source(…)`.
        (name === "media" && /\bsource\(/.test(params))
      ) {
        known = false;
      }
    }
  };
  await follow(file, rules, undefined, true, maxDepth);

  // All of `node_modules` is more than can be looked through for links: see `located`.
  if (reach.in.some((folder) => basename(folder) === "node_modules")) known = false;
  return { file, reach: known && settled ? reach : undefined, imports: [...imports] };
}

/** Whether a stylesheet may do without a class: one that names no files never does. */
export function namesFiles({ reach }: Stylesheet): boolean {
  return reach !== undefined && !(reach.all && reach.out.length === 0);
}

/** True when both paths are one, spelled the way the file system tells them apart. */
export const same = (path: string, other: string): boolean => relative(path, other) === "";

/** True when `path` is `folder` or inside it. */
export const under = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** The real path of `path`, or none where there is nothing. */
export const realPath = (path: string): Promise<string[]> =>
  realpath(path).then(
    (real) => [real],
    (error: NodeJS.ErrnoException) =>
      error.code === "ENOENT" || error.code === "ENOTDIR" ? [] : [path],
  );

/**
 * What a stylesheet in the folder `base` has Tailwind read, with real paths.
 *
 * A folder brings the ones that links in it lead to, which Tailwind follows:
 * `node_modules/@acme` holds nothing but links to the packages of a monorepo. What is left out
 * by a path through a link is left out by that path alone, so it isn't left out here.
 */
async function located(reach: Reach, base: string): Promise<Reach> {
  const real = async (paths: readonly string[]): Promise<string[]> =>
    (await Promise.all(paths.map(realPath))).flat();
  const folders = await real(reach.in);
  const links = await Promise.all(
    folders.map(async (folder) => {
      const entries = (await readFolder(folder)) ?? [];
      return entries.flatMap((entry) => (entry.isSymbolicLink() ? join(folder, entry.name) : []));
    }),
  );
  const [home = base] = await realPath(base);
  const out = await Promise.all(
    reach.out.map(async (path) =>
      (await realPath(path)).filter((found) => same(join(home, relative(base, path)), found)),
    ),
  );
  return { all: reach.all, in: [...folders, ...(await real(links.flat()))], out: out.flat() };
}

/**
 * Tells whether Tailwind reads a file, given by its real path, for a stylesheet in the folder
 * `base` that has this `reach`.
 */
export async function readerOf(reach: Reach, base: string): Promise<(file: string) => boolean> {
  const found = await located(reach, base);
  return (file) => {
    const out = found.out.filter((folder) => under(file, folder));
    if (found.all && out.length === 0) return true;
    // One that names a part of what is left out may bring that part back. It depends on their
    // order, on the pattern and on the version of Tailwind, so it is taken to.
    return found.in.some(
      (folder) => under(file, folder) && out.every((excluded) => under(folder, excluded)),
    );
  };
}
