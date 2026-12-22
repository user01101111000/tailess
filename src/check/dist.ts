/// <reference types="node" />
import type { Dirent, Stats } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { classesIn, hasRule } from "../internal/selector.js";

/**
 * `check --dist`: the CSS a build wrote, read back.
 *
 * Everything else `check` does is a model of the build. It scans the source, hands the
 * candidates to Tailwind and compiles the project's stylesheet itself, so it proves the
 * build *would* style every class if it did what the model does. A build that never ran
 * the plugin, or ran it after Tailwind had compiled, passed. The default Rsbuild template
 * compiles Tailwind in a webpack loader before PostCSS runs, so "tailess/postcss" there
 * saw finished CSS. `doctor`, `check --strict` and the build all said nothing was wrong,
 * and no variant class had a rule. What the build wrote is the one thing no model stands
 * in for.
 */

/** What a build wrote. */
export interface Built {
  /** Every file CSS was read from: stylesheets, and pages with `<style>` blocks. */
  files: string[];
  /** Whether `cls` has a rule in any of them, asked both ways: see {@link classesIn}. */
  has(cls: string): boolean;
}

/** A page's `<style>` blocks. Astro inlines a small stylesheet into the page itself. */
const styleBlock = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;

/** Folders that hold no build output: installed packages, and version control. */
const skipped = new Set(["node_modules", ".git"]);

/**
 * Whether `dir` is where `next dev` writes. Since Next 16 that is a `dev` folder inside
 * the build's own, `.next/dev`, which `next build` neither reads nor empties. Its
 * stylesheet has every class the dev server was asked for, so it vouched for classes the
 * production build beside it had no rule for. Told by Next's manifest as well as by the
 * name, since `distDir` can move the folder and a static site can have a page at `/dev`.
 */
async function isNextDev(dir: string): Promise<boolean> {
  if (basename(dir) !== "dev") return false;
  try {
    return (await stat(join(dir, "build-manifest.json"))).isFile();
  } catch {
    return false;
  }
}

/**
 * The CSS under `path`, or `undefined` when there is nothing at `path`. A folder is read
 * all the way down, `.css` files and the `<style>` blocks of `.html` pages; a file is read
 * as whichever of the two it is.
 */
export async function readBuilt(path: string): Promise<Built | undefined> {
  let info: Stats;
  try {
    info = await stat(path);
  } catch {
    return undefined;
  }
  const found: Array<{ file: string; css: string }> = [];

  // A file or folder that cannot be read, or went away mid-walk, has nothing to offer.
  const add = async (file: string): Promise<void> => {
    const page = /\.html?$/i.test(file);
    if (!page && !/\.css$/i.test(file)) return;
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      return;
    }
    const css = page ? [...text.matchAll(styleBlock)].map((match) => match[1]).join("\n") : text;
    if (css.trim() !== "") found.push({ file, css });
  };
  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipped.has(entry.name) && !(await isNextDev(full))) await walk(full);
      } else if (entry.isFile()) {
        await add(full);
      }
    }
  };

  if (info.isDirectory()) await walk(path);
  else await add(path);

  const css = found.map((one) => one.css).join("\n");
  // Read once, and only when a class is not found the way Tailwind spells it.
  let names: Set<string> | undefined;
  const named = (cls: string): boolean => {
    names ??= classesIn(css);
    return names.has(cls);
  };
  return {
    files: found.map((one) => one.file).sort(),
    has: (cls) => hasRule(css, cls) || named(cls),
  };
}
