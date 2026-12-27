/// <reference types="node" />
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  askedIn,
  type CollectResult,
  isInside,
  isScannable,
  namesIn,
  scanReads,
  skippedEverywhere,
} from "../extract/collect.js";
import { once } from "../internal/once.js";
import { under } from "./reach.js";

/**
 * The modules that the project's imports name and that are not there yet.
 *
 * An import is often saved before the file it is for: `import { Hero } from "../widgets/Hero"`
 * in a page, and `widgets/Hero.tsx` a moment later. The bundler builds the page again for that
 * file and leaves the stylesheet as it was, so its classes have no rule until something else
 * is saved. To watch the project's folders does not always help. `widgets` is a new one, in
 * none of them. And a file that a failed import waits for is one that Parcel compares with no
 * folder's glob, wherever it is.
 *
 * So the bundler is given such a file by its name, like the ones that are there.
 */
export interface Awaited {
  /** What the module can be, once it is there: `widgets/Hero.tsx`, `widgets/Hero/index.ts`. */
  files: string[];
  /**
   * The folder that `widgets/Hero` or `@widgets/Hero` seems to name, where the project has none
   * called so. It may be none at all: a plugin of the bundler can make `~icons/mdi/home` up,
   * and hundreds like it. So this is watched, and no file in it is named.
   */
  folders: string[];
}

/** The extensions that some bundler or other lets an import leave out. */
const implied = ["tsx", "ts", "jsx", "js", "mjs", "vue"];
/** What can stand for another of these: `./Hero.js` is how TypeScript has `Hero.tsx` named. */
const moduleEnd = /\.[cm]?[jt]sx?$/;
/**
 * An alias for a folder of the project, as in `@/ui/Table`: no package can be called so. Nuxt
 * has `~~/` and `@@/` too, and Parcel and Vite a bare `/`.
 */
const folderAlias = /^[@~#$]{0,2}\//;
/** What is left of a path without its alias: `ui/Table` of `@/ui/Table` and of `@ui/Table`. */
const nameIn = (path: string): string => path.replace(/^[@~#$]{0,2}\/?/, "");

/** The packages found installed so far, which they stay for as long as a dev server runs. */
const installed = new Set<string>();

/** The modules of a scan, asked for by a path without the extension or with it. */
class Modules {
  readonly #paths = new Set<string>();
  readonly #named = new Map<string, string[]>();

  constructor(files: readonly string[]) {
    for (const file of files) {
      const path = file.replace(/(?:\.d)?\.[^.]+$/, "");
      const paths = basename(path) === "index" ? [file, path, dirname(path)] : [file, path];
      for (const each of paths) {
        this.#paths.add(each);
        const name = basename(each);
        const named = this.#named.get(name);
        if (named === undefined) this.#named.set(name, [each]);
        else named.push(each);
      }
    }
  }

  has(path: string): boolean {
    return this.#paths.has(path) || this.#paths.has(path.replace(moduleEnd, ""));
  }

  /** Whether the path of one ends in `tail`, somewhere below a `folder` called so when given. */
  fit(tail: string, folder = ""): boolean {
    const end = sep + tail.replace(moduleEnd, "").replaceAll("/", sep);
    const within = folder === "" ? sep : sep + folder + sep;
    const named = this.#named.get(basename(end)) ?? [];
    return named.some((path) => path.endsWith(end) && path.includes(within));
  }
}

/** An import that leads to no module of the scan. */
interface Lacking {
  /** The path it leads to, or the one written when an alias starts it. */
  path: string;
  /** The root of the scan it is in, for one with an alias. */
  root: string | undefined;
  /** The files it is in, and what is written there. */
  asked: Array<[file: string, written: string]>;
}

/** What the imports in the files of `scan` are waiting for. It was made with this `ignore`. */
export async function awaitedBy(scan: CollectResult, ignore?: Iterable<string>): Promise<Awaited> {
  const modules = new Modules(scan.files);
  // Hundreds of imports can start with the same folder, or with the same name that is none.
  const isThere = once(existsSync);

  /** Where an alias of the root's can start: there, or in a folder right in it, as `src` is. */
  const startsOf = once((root) => {
    const below = scan.folders.filter((folder) => folder !== root && under(folder, root));
    const first = below.map((folder) => relative(root, folder).split(sep, 1)[0] ?? "");
    return [root, ...[...new Set(first)].map((name) => join(root, name))];
  });

  /** Whether `path`, written in a file of the folder `from`, names an installed package. */
  const isPackage = (path: string, from: string): boolean => {
    // Yarn's Plug'n'Play has no `node_modules` to find it in, so any name can be one.
    if (process.versions.pnp) return true;
    const name = /^(?:@[^/]+\/)?[^/]+/.exec(path)?.[0] ?? path;
    for (let dir = from; !installed.has(name); dir = dirname(dir)) {
      if (isThere(join(dir, "node_modules", name))) installed.add(name);
      else if (dirname(dir) === dir) return false;
    }
    return true;
  };

  /** Whether `path`, which is no relative one, leads to a module of the scan or a package. */
  const leads = (path: string, root: string, from: string): boolean => {
    const name = nameIn(path);
    const below = sep + (sep === "/" ? name : name.replaceAll("/", sep));
    if (startsOf(root).some((dir) => modules.has(dir + below))) return true;
    // Else the alias is for some other folder, and the rest of the path says which module of
    // the scan is meant. `Hero` alone does not, with any number of modules called so.
    if (folderAlias.test(path)) return name.includes("/") && modules.fit(name);
    const at = name.indexOf("/");
    const tail = name.slice(at + 1);
    const known = modules.fit(tail, tail.includes("/") ? "" : name.slice(0, at));
    return known || isPackage(path, from);
  };

  const lacking = new Map<string, Lacking>();
  const known = new Set<string>();
  for (const [file, paths] of askedIn(scan)) {
    const from = dirname(file);
    const root = scan.roots.find((dir) => dir !== file && under(file, dir)) ?? from;
    for (const written of paths) {
      const relates = written.startsWith(".");
      const path = relates ? resolve(from, written) : written;
      const key = relates ? path : `${root}\n${path}`;
      if (known.has(key)) continue;
      const lack = lacking.get(key);
      if (lack !== undefined) lack.asked.push([file, written]);
      else if (relates ? modules.has(path) : leads(path, root, from)) known.add(key);
      else lacking.set(key, { path, root: relates ? undefined : root, asked: [[file, written]] });
    }
  }
  if (lacking.size === 0) return { files: [], folders: [] };

  // An import in a comment looks the same so far. These few files are now read as code.
  const asking = [...lacking.values()].flatMap(({ asked }) => asked.map(([file]) => file));
  const named = await namesIn({ files: [...new Set(asking)] }, []);
  const extensions = new Set(scan.extensions);
  const skipped = skippedEverywhere(ignore);
  const watched = new Set(scan.folders);
  const isWatched = (path: string): boolean => watched.has(path) || isInside(path, watched);
  /** Whether a scan would read a file in `folder`. */
  const isRead = (folder: string): boolean =>
    scanReads(join(folder, `x.${scan.extensions[0]}`), scan.roots, extensions, skipped);
  const files = new Set<string>();
  const folders = new Set<string>();

  /** Whether the package that `root` is a part of has a folder `name` outside of it. */
  const isOutside = (root: string, name: string): boolean => {
    for (let dir = root; !isThere(join(dir, "package.json")) && dirname(dir) !== dir; ) {
      dir = dirname(dir);
      if (isThere(join(dir, name))) return true;
    }
    return false;
  };

  /** Name what the module at `path` can be, unless it is there and no source. */
  const nameFiles = (path: string): void => {
    if (modules.has(path) || existsSync(`${path}.json`)) return;
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) return;
    const beside = isRead(dirname(path));
    if (beside && isScannable(path, extensions)) files.add(path);
    if (isScannable(path, extensions) && !moduleEnd.test(path)) return;
    const stem = path.replace(moduleEnd, "");
    const inside = isRead(stem);
    for (const extension of implied) {
      if (!extensions.has(extension)) continue;
      if (beside) files.add(`${stem}.${extension}`);
      if (inside) files.add(join(stem, `index.${extension}`));
    }
  };

  for (const { path: asWritten, root, asked } of lacking.values()) {
    if (!asked.some(([file, written]) => named.get(file)?.modules.includes(written))) continue;
    const path = asWritten.replace(/\?.*$/, "");
    if (root === undefined) {
      nameFiles(path);
      continue;
    }
    const name = nameIn(path);
    const first = name.split("/", 1)[0] ?? "";
    const folder = join(root, first);
    if (folderAlias.test(path)) {
      // `@/Hero` has no folder in it to tell where `@` is.
      const like = name === first ? [] : startsOf(root).filter((dir) => isThere(join(dir, first)));
      for (const dir of like) nameFiles(join(dir, name));
      if (like.length === 0 && !isOutside(root, first)) nameFiles(join(root, name));
    } else if (!isWatched(folder)) {
      if (isThere(folder)) nameFiles(join(root, name));
      else if (isRead(folder)) folders.add(folder);
    }
  }
  return { files: [...files], folders: [...folders] };
}
