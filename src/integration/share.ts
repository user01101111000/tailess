/// <reference types="node" />
import { dirname, join, relative } from "node:path";
import { type CollectResult, defaultExtensions, listFiles, namesIn } from "../extract/collect.js";
import { onDisk } from "../extract/packages.js";
import { readText } from "../extract/read.js";
import { atRulesIn } from "./css.js";
import { isTailwindEntry } from "./entry.js";
import { type Pages, pagesOf } from "./pages.js";
import {
  namesFiles,
  readerOf,
  readSheet,
  realPath,
  type Stylesheet,
  same,
  under,
} from "./reach.js";
import { type ImportResolver, packageOf } from "./stylesheet.js";

/**
 * Which of the classes tailess builds a stylesheet needs, in a project with several.
 *
 * There may be one for the site and one for its admin area, each naming the folders its Tailwind
 * reads in `source(…)` and `@source`. Tailwind keeps to those for the classes written out in the
 * source. The ones tailess builds went to every stylesheet, so the site's CSS carried the
 * admin's variants, and the admin's the site's.
 *
 * Handing out one class too many costs a few bytes. One too few leaves an element with no style,
 * and nothing says so. It even does with both stylesheets on the page: `hidden md:flex` in the
 * first loses to the `hidden` of the second, which had `md:flex` as well when it had them all.
 *
 * So a class is left out only when each file that builds it is one that this stylesheet's
 * Tailwind does not read, that nothing which may be on its pages leads to, and that only
 * stylesheets have which are seen to be on other pages. Where any of that can't be told, as in
 * most frameworks, every stylesheet has every class.
 */

/** Where a project's files are, and what is passed over on the way to them. */
export interface Project {
  roots: readonly string[];
  ignore?: readonly string[] | undefined;
  /** What tailess is told to scan. */
  extensions?: readonly string[] | undefined;
  /** What follows an alias from the stylesheet `entry`, where no bundler is there to ask. */
  aliases?: ((entry: string) => ImportResolver) | undefined;
}

/** The extensions of the files that {@link shareOf} goes by. */
export const shareExtensions = ({ extensions = [] }: Pick<Project, "extensions">): string[] => [
  ...defaultExtensions,
  ...extensions,
  "css",
];

const isStylesheet = (file: string): boolean => file.endsWith(".css");

/** The Tailwind entry stylesheets among `files`. */
async function entriesAmong(
  files: readonly string[],
  aliases: Project["aliases"],
): Promise<string[]> {
  const entries = await Promise.all(
    files.filter(isStylesheet).map(async (file) => {
      const css = (await readText(file)) ?? "";
      return (await isTailwindEntry(css, file, { resolve: aliases?.(file) })) ? file : [];
    }),
  );
  return entries.flat();
}

/**
 * Every Tailwind entry stylesheet under `roots`, skipping what `ignore` names.
 *
 * `--ignore` did not reach this search, so a stale `legacy/old-admin.css` anywhere under
 * `--content` stayed an entry — and since a class only has to work in one entry, it
 * vouched for the app's broken ones, with no way to leave it out short of `--css`.
 */
export async function entriesIn({ roots, ignore, aliases }: Project): Promise<string[]> {
  return entriesAmong(await listFiles({ roots: [...roots], ignore, extensions: ["css"] }), aliases);
}

/** A stylesheet that Tailwind compiles. */
interface Entry {
  file: string;
  imports: string[];
  /** Whether its Tailwind reads a file. Left out where that can't be told. */
  reads?: (file: string) => boolean;
}

/** What there is around the stylesheets of a package, the same for each of them. */
interface Around {
  /** The real path of a file, which the scan has by the way it came to it. */
  placeOf: (file: string) => string;
  sheets: Entry[];
  /** The source files that tailess is not told to scan, which may load a stylesheet as well. */
  unscanned: string[];
  pages: () => Promise<Pages>;
}

async function lookAround(scan: CollectResult, project: Project, home: string): Promise<Around> {
  const { roots, ignore, aliases } = project;
  const files = await listFiles({
    roots: [...roots],
    ignore,
    extensions: shareExtensions(project),
  });
  const entries: string[] = [];
  for (const file of await entriesAmong(files, aliases)) {
    // One of another package is for an app that has a build of its own.
    if ((await packageOf(file)) === home) entries.push(file);
  }
  const sheets = await Promise.all(
    entries.map(async (file): Promise<Entry> => {
      const css = (await readText(file)) ?? "";
      const { reach, imports } = await readSheet(file, atRulesIn(css), aliases?.(file));
      if (reach === undefined) return { file, imports };
      // What Tailwind finds by itself is in the package, wherever else tailess is told to look.
      const found = reach.all ? { ...reach, all: false, in: [...reach.in, home] } : reach;
      return { file, imports, reads: await readerOf(found, dirname(file)) };
    }),
  );
  const scanned = new Set(scan.files);
  const unscanned = files.filter((file) => !isStylesheet(file) && !scanned.has(file));
  let pages: Promise<Pages> | undefined;
  return {
    placeOf: await placesOf(scan),
    sheets,
    unscanned,
    pages: () => {
      pages ??= namesIn(scan, unscanned).then((named) => pagesOf(named, entries, home));
      return pages;
    },
  };
}

/** What {@link lookAround} found for a scan, for the next stylesheet that asks. */
const known = new WeakMap<CollectResult, Map<string, Promise<Around>>>();

function aroundOf(scan: CollectResult, project: Project, home: string): Promise<Around> {
  const key = JSON.stringify([project, home]);
  const found = known.get(scan) ?? new Map<string, Promise<Around>>();
  known.set(scan, found);
  const around = found.get(key) ?? lookAround(scan, project, home);
  found.set(key, around);
  return around;
}

/** What {@link shareOf} finds a stylesheet to need. */
export interface Share {
  classes: string[];
  /** The files outside the scan that had a say in it: it may be another once one changes. */
  others: string[];
}

/** The classes of `scan`, one with `provenance`, that `sheet` needs. */
export async function shareOf(
  sheet: Stylesheet | undefined,
  scan: CollectResult,
  project: Project,
): Promise<Share> {
  const { classes, files, sources, linked } = scan;
  const whole: Share = { classes, others: [] };
  if (!sheet?.reach || !namesFiles(sheet) || !sources) return whole;
  const own = onDisk(sheet.file);
  const home = await packageOf(own);
  if (home === undefined) return whole;
  const around = await aroundOf(scan, project, home);
  const others = around.sheets.filter(({ file }) => !same(file, own));

  const { placeOf } = around;
  const base = dirname(own);
  const reads = await readerOf(sheet.reach, base);
  /** The files that only others read, by what those others are. */
  const left = new Map<string, Entry[]>();
  for (const file of files) {
    const place = placeOf(file);
    // One found through a link is known by one of its paths, and Tailwind may read another.
    if (linked?.has(file) || reads(place)) continue;
    const theirs = others.filter((other) => other.reads?.(place));
    if (theirs.length > 0) left.set(file, theirs);
  }
  if (left.size === 0) return whole;

  const pages = await around.pages();
  const apart = new Set(others.filter(({ file }) => pages.apart(own, file)));
  // One that may be beside this stylesheet has what it reads on the same pages.
  if (others.some((other) => !apart.has(other) && other.reads === undefined)) return whole;
  const all = [...files, ...around.unscanned];
  // That a file is not for this stylesheet, it says itself with `@source not`, and another one
  // by reading it, unless that reads the files of this one's pages as well.
  const leavesOut = await readerOf({ all: false, in: sheet.reach.out, out: [] }, base);
  const leading = all.filter(pages.leadingTo(own)).map(placeOf);
  const naming = [...apart].filter(({ reads }) => reads && !leading.some(reads));
  const isForeign = (place: string): boolean =>
    leavesOut(place) || naming.some((other) => other.reads?.(place));
  const isUsed = pages.usedWith(
    own,
    all.filter((file) => reads(placeOf(file))),
    all.filter((file) => isForeign(placeOf(file))),
  );
  const isSpare = (file: string): boolean =>
    !isUsed(file) && (left.get(file)?.every((other) => apart.has(other)) ?? false);
  const needed = classes.filter((cls) => !sources.get(cls)?.every(isSpare));
  if (needed.length === classes.length) return whole;
  return {
    classes: needed,
    others: [...others.flatMap(({ file, imports }) => [file, ...imports]), ...around.unscanned],
  };
}

async function placesOf({ roots }: CollectResult): Promise<Around["placeOf"]> {
  // The nearest root first: one inside another can be a link, and then it is a place of its own.
  const tops = await Promise.all(
    [...roots]
      .sort((a, b) => b.length - a.length)
      .map(async (root) => ({ root, real: (await realPath(root))[0] ?? root })),
  );
  const places = new Map<string, string>();
  return (file) => {
    const known = places.get(file);
    if (known !== undefined) return known;
    const top = tops.find(({ root }) => under(file, root));
    const place = top === undefined ? file : join(top.real, relative(top.root, file));
    places.set(file, place);
    return place;
  };
}
