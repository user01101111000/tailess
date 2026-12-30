/// <reference types="node" />
import { readdir, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { listFiles } from "../extract/collect.js";
import { folderAlias, packageFolder, packageNameIn, withoutAlias } from "../extract/packages.js";
import { readText } from "../extract/read.js";
import {
  type ImportResolver,
  packageOf,
  readImport,
  readStylesheet,
  remote,
} from "../integration/stylesheet.js";
import { once } from "../internal/once.js";
import { inside, projectOf } from "./read.js";

/**
 * The files that the aliases in a stylesheet mean: `@import "@/theme.css"`, `@config
 * "~/tailwind.config.ts"`.
 *
 * The bundler alone knows them. To ask it, `tailess check` would have to run the project's
 * config, and what a framework adds is not even in there: `$lib` is SvelteKit's, `~` is Nuxt's.
 * So it gave up on every project that builds with one, with Tailwind's own "Can't resolve". And
 * where the alias led to Tailwind itself, it called each class broken that goes by a breakpoint
 * of the app's own.
 *
 * The path behind an alias says enough. `@/styles/theme.css` is `styles/theme.css` in the folder
 * of the package or in one right in it, such as `src`, and else the one file in the project whose
 * path ends that way. Tried on the stylesheets of 466 public projects, whose configs say what 920
 * of the imports in them mean, this found 906 and none wrong. The rest it leaves: a check that
 * compiled some other theme is worse than none.
 */
export interface Aliases {
  /** Finds what an `@import` names, in `entry` or in a stylesheet that `entry` imports. */
  from(entry: string): ImportResolver;
  /** Finds what a `@plugin` or a `@config` names there. */
  moduleFrom(entry: string): ImportResolver;
  /** What was asked for and leads nowhere, or to any of several files. */
  readonly lost: readonly LostImport[];
}

/** An import that leads nowhere this check can follow. */
export interface LostImport {
  specifier: string;
  /** The stylesheet that has it. */
  importer: string;
  /** The stylesheet it was asked for: `importer`, or one that imports that. */
  entry: string;
  /** The files it may mean, where there are several. */
  fits: string[];
}

/** What a stylesheet and a module end in. */
const extensions = { css: ["css"], js: ["js", "mjs", "cjs", "ts", "mts", "cts"] };
type Kind = keyof typeof extensions;

/** Whether `specifier` leads somewhere from the folder `base` without an alias. */
async function isKnown(specifier: string, base: string, kind: Kind): Promise<boolean> {
  if (packageFolder(packageNameIn(specifier), base) !== undefined) return true;
  const importer = join(base, "_");
  if (kind === "css") return (await readImport(specifier, importer)) !== undefined;
  try {
    return createRequire(importer).resolve(specifier) !== "";
  } catch {
    return false;
  }
}

/** The stylesheet in the folder `base` that has `specifier`, or else that folder. */
async function stylesheetWith(specifier: string, base: string, entry: string): Promise<string> {
  const names = await readdir(base).catch(() => []);
  for (const file of [entry, ...names.sort().map((name) => join(base, name))]) {
    if (dirname(file) !== base || !file.endsWith(".css")) continue;
    if ((await readText(file))?.includes(specifier)) return file;
  }
  return base;
}

/** The {@link Aliases} of the project in `cwd`. `ignore` has more names of folders to skip. */
export function aliasesIn(cwd: string, ignore?: readonly string[]): Aliases {
  const lost: LostImport[] = [];
  const answers = new Map<string, Promise<string[] | undefined>>();
  const listed = (kind: Kind) =>
    once((dir) => listFiles({ roots: [dir], ignore, extensions: extensions[kind] }));
  const files = { css: listed("css"), js: listed("js") };

  /** The home folder is no project's, whatever it holds: see `projectOf`. */
  const isHome = (dir: string): boolean => relative(homedir(), dir) === "";

  /** The folder of the package that the stylesheets in `dir` are of. */
  const homeOf = once(async (dir): Promise<string> => {
    const home = await packageOf(join(dir, "_"));
    return home === undefined || isHome(home) ? cwd : home;
  });

  /** The folder that all of the project is in, monorepo or not. */
  const topOf = once(projectOf);

  const realOf = once((dir) => realpath(dir).catch(() => dir));

  /**
   * `path`, as the project in one of `dirs` has it. Tailwind goes by real paths, and those lead
   * out of a project that is behind a link.
   */
  const named = async (path: string, dirs: string[]): Promise<string> => {
    for (const dir of dirs) {
      const real = await realOf(dir);
      if (real !== dir && inside(real, path)) return join(dir, relative(real, path));
    }
    return path;
  };

  /** The files that `specifier` in `importer` may mean, by the first of these ways to have any. */
  const fitting = async (
    specifier: string,
    importer: string,
    entry: string,
    kind: Kind,
  ): Promise<string[]> => {
    /** Those in the folder `dir` whose path ends in `tail`. */
    const among = async (dir: string, tail: string): Promise<string[]> => {
      const ends = ["", ...extensions[kind].map((extension) => `.${extension}`)];
      return (await files[kind](dir)).filter((file) => {
        const path = `/${relative(dir, file).split(sep).join("/")}`;
        return ends.some((end) => path.endsWith(`/${tail}${end}`)) && relative(file, importer);
      });
    };
    // `@/../tailwind.config.js` is right above the folder that `@` is.
    const name = withoutAlias(specifier).replace(/^(?:\.\.\/)+/, "");
    const depth = name.split("/").length;

    // A package of a monorepo has aliases of its own, or it goes by those of the app.
    for (const dir of new Set([await homeOf(dirname(importer)), await homeOf(dirname(entry))])) {
      const fits = await among(dir, name);
      const first = fits.filter((file) => relative(dir, file).split(sep).length <= depth + 1);
      if (first.length > 0) return first;
      // Any folder further down can have a `theme.css`.
      if (depth > 1 && fits.length > 0) return fits;
    }

    const top = await topOf(dirname(entry));
    // Without a `package.json` there, nothing says that all of it is one project.
    const isOne = !isHome(top) && (await packageOf(join(top, "_"))) === top;
    if (depth === 1 || !isOne) return [];
    const whole = await among(top, name);
    if (whole.length > 0 || folderAlias.test(specifier)) return whole;
    // `@ui/styles/theme.css` is in a folder `ui`, or only the alias is called so.
    const [alias = ""] = name.split("/", 1);
    const fits = await among(top, name.slice(alias.length + 1));
    const below = fits.filter((file) => relative(top, file).split(sep).includes(alias));
    return below.length > 0 || depth === 2 ? below : fits;
  };

  const resolver =
    (kind: Kind, entry: string): ImportResolver =>
    async (specifier, path) => {
      if (specifier.startsWith(".") || remote.test(specifier)) return undefined;
      const home = await homeOf(dirname(entry));
      const importer = await named(path, [home, await topOf(dirname(entry))]);
      const base = dirname(importer);
      /** The files it may mean, or `undefined` for what is no alias. */
      const search = async (): Promise<string[] | undefined> => {
        // Nuxt writes these for the app, and the stylesheet of Nuxt UI imports one.
        const [, built] = /^#build\/(.+)$/.exec(specifier) ?? [];
        const written = built && (await readStylesheet(join(home, ".nuxt", built)));
        if (written) return [written.file];
        // A package is where the real path leads to it.
        if (await isKnown(specifier, dirname(path), kind)) return undefined;
        return fitting(specifier, importer, entry, kind);
      };
      const key = [kind, home, path, specifier].join("\n");
      const answer = answers.get(key) ?? search();
      answers.set(key, answer);
      const fits = await answer;
      if (fits === undefined || fits.length === 1) return fits?.[0];

      // Tailwind asks by the folder alone, and mostly for what was asked before.
      const byFolder = basename(importer) === "_";
      const isKept = lost.some(
        (one) =>
          one.specifier === specifier &&
          one.entry === entry &&
          (byFolder ? dirname(one.importer) === base : one.importer === importer),
      );
      if (isKept) return undefined;
      const from = byFolder ? await stylesheetWith(specifier, base, entry) : importer;
      lost.push({ specifier, importer: from, entry, fits });
      return undefined;
    };

  return {
    from: (entry) => resolver("css", entry),
    moduleFrom: (entry) => resolver("js", entry),
    lost,
  };
}

/** What to say of the imports in `lost`. `where` spells a path the way the rest of a report does. */
export function lostNotes(
  lost: readonly LostImport[],
  where: (path: string) => string,
): readonly string[] {
  const isBuilt = ({ specifier }: LostImport): boolean => specifier.startsWith("#build/");
  const notes = lost.map((one) => {
    const { specifier, importer, fits } = one;
    const start = `"${specifier}" in ${where(importer)} is neither a file nor an installed package`;
    if (isBuilt(one)) return `${start}. Nuxt writes it to .nuxt: run \`nuxt prepare\` first.`;
    if (fits.length === 0) return `${start}, and no file here fits.`;
    return `${start}, and ${fits.length} files here fit: ${fits.map(where).sort().join(", ")}.`;
  });
  if (!lost.every(isBuilt)) {
    notes.push(
      "Only your bundler knows what an alias means, and this check does not read its config: it " +
        "takes the one file that fits the rest of the path. Where none does, or several do, write " +
        "a relative path instead.",
    );
  }
  return notes;
}
