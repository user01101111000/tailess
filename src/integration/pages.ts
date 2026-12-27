/// <reference types="node" />
import { realpath } from "node:fs/promises";
import { dirname, join, posix, sep } from "node:path";
import type { Named } from "../extract/modules.js";
import { remote } from "./entry.js";

/**
 * Which stylesheets are on a page together, and with which files, told from what the files name.
 * A page starts with a document, such as an HTML file. That names its scripts and stylesheets,
 * and those name more.
 *
 * Much is put on a page without a name for it: by SvelteKit the pages in the folder of a layout,
 * by Nuxt every component, by a server whatever its template says. So a stylesheet's pages are
 * known only when each way that leads to it starts with a document.
 */
export interface Pages {
  /** True when no page has both stylesheets, and false as well where that can't be told. */
  apart(stylesheet: string, other: string): boolean;
  /** Tells the files that lead to `stylesheet`. */
  leadingTo(stylesheet: string): (file: string) => boolean;
  /**
   * Tells the files that may be on a page with `stylesheet`: what leads to it, `own`, and all
   * that those lead to. So may a file that nothing is known of, being neither on a page of a
   * stylesheet that is apart from this one nor among `foreign`, and all that it leads to.
   */
  usedWith(
    stylesheet: string,
    own: readonly string[],
    foreign: readonly string[],
  ): (file: string) => boolean;
}

/** `path` as names are compared: without the case, which Windows and macOS don't tell apart. */
const plain = (path: string): string => path.split(sep).join("/").toLowerCase();

/** The last part of a plain path. */
const last = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The folder a plain path is in, and each one above it. */
function foldersOver(path: string): string[] {
  const folder = posix.dirname(path);
  return folder === path ? [] : [folder, ...foldersOver(folder)];
}

type Links = Map<string, Set<string>>;

function link(links: Links, from: string, to: string): void {
  const known = links.get(from);
  if (known) known.add(to);
  else links.set(from, new Set([to]));
}

/** `files`, and all that is found from them by one of `links` after another. */
function reached(files: Iterable<string>, links: Links): Set<string> {
  const found = new Set(files);
  for (const file of found) for (const next of links.get(file) ?? []) found.add(next);
  return found;
}

/** The files of a project by the names that lead to them. */
interface Modules {
  /** The module at `path`. */
  at(path: string): string[];
  /** All that is in the folder at `path`. */
  in(path: string): string[];
  /** The modules whose path ends in `tail`. */
  ending(tail: string): string[];
  /** All that is in a folder whose path ends in `tail`, or in any for an empty one. */
  inEnding(tail: string): string[];
}

function modulesOf(files: readonly string[], home: string): Modules {
  const byPath: Links = new Map();
  const byLast: Links = new Map();
  for (const file of files) {
    // A stylesheet is not imported without its extension, and nor is a page.
    const stem = /\.(?:css|html)$/.test(file) ? file : file.replace(/\.\w+$/, "");
    for (const path of new Set([file, stem, stem.replace(/\/index$/, "")])) {
      link(byPath, path, file);
      link(byLast, last(path), path);
    }
  }
  // Each file by the part of its path that the project gives it, and not whoever cloned it.
  const above = [home, ...foldersOver(home)].map((folder) => `${folder}/`);
  const given = files.map((file): [string, string] => {
    const folder = above.find((folder) => file.startsWith(folder)) ?? "/";
    return [file, file.slice(folder.length - 1)];
  });

  const named = (path: string): string[] => [...(byPath.get(path) ?? [])];
  const either = (path: string, find: (path: string) => string[]): string[] => {
    const found = find(path);
    // `./Table.js` is `Table.ts` where a project writes the extension.
    return found.length > 0 ? found : find(path.replace(/\.[cm]?jsx?$/, ""));
  };
  return {
    at: (path) => either(path, named),
    in: (path) => files.filter((file) => file.startsWith(`${path}/`)),
    ending: (tail) =>
      either(tail, (tail) =>
        [...(byLast.get(last(tail)) ?? [])]
          .filter((path) => path.endsWith(`/${tail}`))
          .flatMap(named),
      ),
    inEnding: (tail) =>
      given.flatMap(([file, path]) => (tail === "" || path.includes(`/${tail}/`) ? file : [])),
  };
}

const packageName = /^(?:@[\w.-]+\/)?[\w-][\w.-]*/;

/** A package in `node_modules`. */
interface Package {
  /** Its folder, by the path it is found at and by its real one. */
  folders: string[];
  /** Whether npm put it there. If not, it is a link to a folder of the project's own. */
  installed: boolean;
}

/** The packages that `names` are from, as seen from the folder `home`. */
async function packagesOf(names: Iterable<string>, home: string): Promise<Map<string, Package>> {
  const asked = new Set([...names].flatMap((name) => packageName.exec(name)?.[0] ?? []));
  const found = await Promise.all(
    [...asked].map(async (name): Promise<Array<[string, Package]>> => {
      for (let dir = home; ; dir = dirname(dir)) {
        const path = join(dir, "node_modules", name);
        const real = await realpath(path).catch(() => undefined);
        if (real !== undefined) {
          const folders = [...new Set([path, real].map(plain))];
          const installed = real.endsWith(join("node_modules", name));
          return [[name.toLowerCase(), { folders, installed }]];
        }
        if (dirname(dir) === dir) return [];
      }
    }),
  );
  return new Map(found.flat());
}

/** What a name leads to, and whether it is certain that it does. */
interface Found {
  files: readonly string[];
  sure: boolean;
}

/**
 * Finds what a module's name leads to, given the file it is written in. It asks no bundler, so
 * an alias leads to every file its path fits: `@/ui/Table` to each `ui/Table.tsx`.
 */
function finder(
  modules: Modules,
  packages: ReadonlyMap<string, Package>,
): (name: string, from: string) => Found {
  const none: Found = { files: [], sure: false };
  const aliases = new Map<string, Found>();

  const behind = (name: string, folder: boolean): Found => {
    const known = packages.get(packageName.exec(name)?.[0] ?? "");
    if (known) {
      const files = known.folders.flatMap(modules.in);
      if (files.length > 0 || known.installed) return { files, sure: false };
    }
    const parts = name.replace(/^[@~#$/]+/, "").split("/");
    // `@/**` is all of the project.
    if (parts[0] === "") return folder ? { files: modules.inEnding(""), sure: false } : none;
    for (let i = 0; i < parts.length; i += 1) {
      const tail = parts.slice(i).join("/");
      if (i > 0 && /^index\b/.test(tail)) break;
      const found = folder ? [] : modules.ending(tail);
      if (found.length > 0) return { files: found, sure: i === 0 && found.length === 1 };
      // `@acme/ui` is the folder `packages/ui`, whichever file its `exports` name.
      const files = modules.inEnding(tail);
      if (files.length > 0) return { files, sure: false };
    }
    return none;
  };

  return (written, from) => {
    if (remote.test(written)) return none;
    const asked = written.replace(/\?.*$/, "").toLowerCase();
    // `./pages/*` is any file in the folder.
    const folder = asked.endsWith("/*");
    const name = asked.slice(0, folder ? -1 : undefined).replace(/(?<=[^/])\/$/, "");
    const seenFrom = (base: string): string[] => {
      const path = posix.join(base, name).replace(/\/$/, "");
      return folder ? modules.in(path) : modules.at(path);
    };
    const here = posix.dirname(from);
    if (/^\.\.?(?:\/|$)/.test(name)) return { files: seenFrom(here), sure: !folder };
    if (name.startsWith("/")) {
      // From the root of the site, which is one of the folders above.
      const files = [...new Set(foldersOver(from).flatMap(seenFrom))];
      if (files.length > 0) return { files, sure: !folder && files.length === 1 };
    } else if (from.endsWith(".html")) {
      // `<script src="main.js">` is the file beside.
      const files = seenFrom(here);
      if (files.length > 0) return { files, sure: !folder };
    }
    const key = `${name}${folder ? "/*" : ""}`;
    const found = aliases.get(key) ?? behind(name, folder);
    aliases.set(key, found);
    return found;
  };
}

/** A file that puts nothing on a page: a test, or a declaration of types. */
export const aside = /\/__(?:tests|mocks)__\/|\.(?:test|spec|cy)\.\w+$|\.d\.\w+$/;
/**
 * A file that names modules for a tool. One that is to be loaded has its extension there, and a
 * folder, as in `alias: { "@": "./src" }`, has none.
 */
const config = /\.config\.\w+$/;
const toLoad = /^[^*{]+\.\w+$/;

/**
 * {@link Pages} of a project, given what each of its files says, its stylesheets and the folder
 * of its package.
 */
export async function pagesOf(
  named: ReadonlyMap<string, Named>,
  stylesheets: readonly string[],
  home: string,
): Promise<Pages> {
  const says = new Map<string, Named>();
  for (const [file, { modules, document, mixes }] of named) {
    const path = plain(file);
    if (aside.test(path)) continue;
    // On Linux two files can differ in the case alone. They count as one that says all of it.
    const twin = says.get(path);
    says.set(path, {
      modules: [...(twin?.modules ?? []), ...modules],
      document: document && twin?.document !== false,
      mixes: mixes || twin?.mixes === true,
    });
  }
  const mixed = [...says.values()].some(({ mixes }) => mixes);
  const starts = (file: string): boolean => says.get(file)?.document === true;
  const names = new Set([...says.values()].flatMap(({ modules }) => modules));
  const files = [...new Set([...says.keys(), ...stylesheets.map(plain)])];
  const find = finder(modulesOf(files, plain(home)), await packagesOf(names, home));

  const above: Links = new Map();
  const below: Links = new Map();
  /** Those of `below` that are certain. */
  const certain: Links = new Map();
  for (const [file, { modules }] of says) {
    for (const name of modules) {
      if (config.test(file) && !toLoad.test(name)) continue;
      const { files, sure } = find(name, file);
      for (const module of files) {
        // An HTML document that is named is a page of its own.
        if (module === file || (module.endsWith(".html") && starts(module))) continue;
        link(above, module, file);
        link(below, file, module);
        if (sure) link(certain, file, module);
      }
    }
  }

  const waysTo = (file: string): Set<string> => reached([plain(file)], above);
  /** The files that a document is seen to load. */
  const shown = reached([...says.keys()].filter(starts), certain);
  /** Whether each way that leads to `file` starts with a document. */
  const isTold = (file: string): boolean => {
    const ways = new Set([plain(file)]);
    for (const way of ways) {
      if (!shown.has(way)) return false;
      if (!starts(way)) for (const next of above.get(way) ?? []) ways.add(next);
    }
    return true;
  };
  const apart = (stylesheet: string, other: string): boolean => {
    if (mixed || !isTold(stylesheet) || !isTold(other)) return false;
    const ways = waysTo(other);
    return ![...waysTo(stylesheet)].some((file) => ways.has(file));
  };

  return {
    apart,
    leadingTo: (stylesheet) => {
      const ways = waysTo(stylesheet);
      return (file) => ways.has(plain(file));
    },
    usedWith: (stylesheet, own, foreign) => {
      // What leads to a stylesheet that is apart from this one is on none of its pages.
      const away = new Set(
        stylesheets.flatMap((other) => (apart(stylesheet, other) ? [...waysTo(other)] : [])),
      );
      const elsewhere = reached([...away, ...foreign.map(plain)], below);
      const used = reached(
        [
          ...waysTo(stylesheet),
          ...own.map(plain).filter((file) => !away.has(file)),
          ...[...says.keys()].filter((file) => !elsewhere.has(file)),
        ],
        below,
      );
      return (file) => used.has(plain(file));
    },
  };
}
