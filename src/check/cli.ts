/// <reference types="node" />
import { basename, dirname, join, relative, resolve } from "node:path";
import { defaultExtensions, listFiles } from "../extract/collect.js";
import { runningCode } from "../extract/language.js";
import { readText } from "../extract/read.js";
import { withoutComments } from "../integration/css.js";
import { aside } from "../integration/pages.js";
import { packageOf } from "../integration/stylesheet.js";
import { buildFiles, buildFolders, namesPlugin, runsEmit } from "./buildfiles.js";
import {
  type Command,
  cliRun,
  commandsOf,
  emitsIn,
  importedBy,
  type Manifest,
  manifestsAbove,
  tailessBinary,
} from "./list.js";
import { inside, localModules, resolveLocal } from "./read.js";

/**
 * The stylesheets that Tailwind's CLI compiles and nothing else does.
 *
 * v4's CLI runs no plugin and reads no config, not even with the `--postcss` that v3's took.
 * So a `postcss.config` that lists tailess is no sign of a build that works, and `doctor` and
 * `check --strict` took it for one. That the CLI compiles a stylesheet is in a script. That
 * nothing else does can't be told by the tools a project has: every bundler may read such a
 * config, and so may any script. But whatever compiles a stylesheet is told which, by an
 * import, a page, a config or a path in its code. So a stylesheet is the CLI's alone where
 * nothing else names it, and nothing runs PostCSS on what it finds by itself.
 *
 * A gate fails a project over this, so whatever may be such a name counts as one.
 */

/** How a script has Tailwind's CLI compile a stylesheet. */
export interface CliBuild {
  script: string;
  /** The folder it runs in. */
  dir: string;
  /** The stylesheet it names, which may import the one in question. */
  stylesheet: string;
}

/** A file that checks or formats code, or lists files for another reason, and builds nothing. */
const buildsNothing =
  /^\.?(?:prettier|eslint|stylelint|oxlint|biome|knip|cspell|renovate|lint-?staged|tailwind\.config|[tj]sconfig|components\.json$)|ignore$|^\.(?:gitattributes|editorconfig)$|(?:^|[-.])lock(?:\.|b?$)|shrinkwrap/i;
const checks = /(?:^|[\\/])(?:prettier|eslint|stylelint|oxlint|biome)$/;

/** What runs PostCSS, or Tailwind where a plugin can reach it, as a script or code names it. */
const compiles = /postcss|@tailwindcss\/(?:vite|webpack|node)\b|plugin-tailwind/i;
/** A PostCSS config is what this is asked about, and says nothing of who reads it. */
const postcssConfig = /^(?:postcss\.config\.|\.postcssrc(?:\.|$))/;
/** The same, in a file that is no code: it copies one, or watches it. */
const namesConfig = /postcss\.config\b|\.postcssrc\b/g;
/**
 * The config of a bundler. It compiles what a page or a module names, so with a plugin of
 * tailess's or postcss-loader in it, it still says nothing of a stylesheet that none does.
 */
const bundlerConfig =
  /^(?:vite|astro|nuxt|app|svelte|webpack|rspack|rsbuild|next)\.config\.[cm]?[jt]s$/;
const compilesAll = /@tailwindcss\/(?:vite|webpack)\b|plugin-tailwind/;
const isCode = (file: string): boolean => /\.[cm]?[jt]sx?$/.test(file);

/** Where vite-plugin-ruby, Shakapacker and WXT take every file for an entry, unnamed. */
const byFolder = /\/(?:entrypoints|packs)\//;

/**
 * True for a package that runs PostCSS on files it is given or finds: `postcss-cli`,
 * `gulp-postcss`, `@metalsmith/postcss`. One that PostCSS runs has its name first:
 * `postcss-nesting`, `@csstools/postcss-cascade-layers`. postcss-loader is webpack's to run.
 */
function postcssRunner(name: string): boolean {
  const own = name.replace(/^@[^/]+\//, "");
  if (own === "postcss") return own !== name && name !== "@tailwindcss/postcss";
  return own.startsWith("postcss-")
    ? /^postcss-(?:cli|load-config|brunch|middleware)$/.test(own)
    : own.includes("postcss");
}

/** True where a package of the project's is for running PostCSS, or a script of it does. */
function hasPostcssRunner(manifests: readonly Manifest[]): boolean {
  const packages = manifests.flatMap(({ manifest: { dependencies, devDependencies } }) =>
    [dependencies, devDependencies].flatMap((names) => Object.keys(names ?? {})),
  );
  if (packages.some(postcssRunner)) return true;
  return manifests
    .flatMap(commandsOf)
    .some((command) => cliRun(command) === undefined && /postcss/i.test(command.words.join(" ")));
}

/** PostCSS itself, what loads a config for it, or that config, as code names them. */
const loadsPostcss =
  /["'`](?:tailess\/|@tailwindcss\/)?postcss(?:-load-config)?["'`]|\bpostcss\.config\b|\.postcssrc\b/;
/** Its CLI where a command starts, and not one of the packages that another installs. */
const postcssCommand =
  /(?:^|[;&|("'`]|\.bin[\\/]|\b(?:npx|bunx|exec|dlx|yarn|run:))[ \t]*(?:-\S+[ \t]+)*postcss(?:-cli)?[ \t]+\S/m;

/**
 * True where the project in `cwd` runs PostCSS by itself, whatever bundler it has: with a
 * package of its own for that, in a script, or in the code or the Makefile one leads to. A
 * `postcss.config` that the bundler never reads is read then.
 */
export async function runsPostcss(cwd: string): Promise<boolean> {
  if (hasPostcssRunner(await manifestsAbove(cwd))) return true;
  for (const dir of await buildFolders(cwd, [], [join(cwd, "postcss.config")])) {
    for await (const { file, text } of buildFiles(dir)) {
      const name = basename(file);
      if (buildsNothing.test(name) || postcssConfig.test(name) || bundlerConfig.test(name))
        continue;
      if (aside.test(plain(file))) continue;
      const code = isCode(file) ? running(text, file) : text.replace(namesConfig, "");
      if (postcssCommand.test(code) || (isCode(file) && loadsPostcss.test(code))) return true;
    }
  }
  return false;
}

/** Where a package says which of its files another may load. */
const handedOut = ["exports", "main", "module", "browser", "style", "source", "sass", "svelte"];

/** Every string in `value`: the files an `exports` map leads to, and not the names it has. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value !== null && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
}

/** `path` as names are compared: without the case, which Windows and macOS don't tell apart. */
const plain = (path: string): string => path.replace(/[\\/]+/g, "/").toLowerCase();
const last = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
/** True when `path` is `tail`, or ends in it from some folder on. */
const endsIn = (path: string, tail: string): boolean => `/${path}`.endsWith(`/${tail}`);

/** Stands before the file that a command, or the arguments of one, has the CLI read. */
const forCli = /(?:^|[\s"'`,[(])(?:-i|--input|--css)(?:["'`]\s*,\s*["'`]|[\s=]+["'`]?)$/;
/** Stands before a module's name, which is never a page's address for a file. */
const forModule = /(?:\b(?:from|import)|\b(?:import|require|URL)\s*\()\s*["'`]$/;
/** A stylesheet whose name is put together: `${theme}.css`, `name + ".css"`. */
const puts = /\}[\w.-]*\.css(?![\w.-])|\+\s*["'`][^"'`\s]*\.css["'`]/i;
/** Every stylesheet of a folder: `src/**\/*.css`, `src/*.{ts,css}`. */
const globs = /[^\s"'`()<>,;=:|&]*\*[^\s"'`]*(?:\.|[{,|(])css\b/gi;
/** Every file of a folder, as code and a script have it: `"src/**\/*"`. */
const allFiles = /[^\s"'`()<>,;=:|&]*[\\/]\*(?=["'`\s]|$)/g;
/** A folder's stylesheets by a pattern that has no such name in it. */
const folders = /\brequire\.context\(|\bimport\.meta\.glob\w*\([^)]*(?:css|\*["'`])/;

/** What else than the code tailess scans imports a stylesheet, or has a link to one. */
const alsoRead = (
  "css pcss postcss scss sass less styl gjs gts marko civet imba riot res coffee " +
  "php erb twig liquid hbs ejs pug njk edge heex cshtml razor"
).split(" ");

/** `text` without its comments, which load nothing. Other languages' are left in. */
const running = (text: string, file: string): string =>
  /\.(?:[ps]?css|less)$/.test(file)
    ? withoutComments(text)
    : /\.(?:[cm]?[jt]sx?|mdx|html|vue|svelte|astro)$/.test(file)
      ? runningCode(text, file)
      : text;

/** A text that may name a stylesheet, and where its names may start from. */
interface Place {
  text: string;
  /** The file it is in. */
  file: string;
  /** The folders of the project that a path with no dot in front may start from. */
  tops: readonly string[];
  /** Set for a command of a `package.json` script, which is run in the only one of `tops`. */
  command?: boolean;
}

/**
 * Whether `text` names `stylesheet`, or may. `outputs` is what Tailwind's CLI writes: a page
 * that loads `/app.css` means that, and not the `src/app.css` it is made of.
 */
function names(place: Place, stylesheet: string, outputs: readonly string[]): boolean {
  const { text, file, tops, command = false } = place;
  const target = plain(stylesheet);
  const own = dirname(file);
  const is = (base: string, path: string): boolean => plain(resolve(base, path)) === target;
  // A page's names start from the page, or from the folder it is served from, which may be the
  // same. Those in code start from wherever it is run.
  const markup = !command && !isCode(file);
  const config = /\.config\.\w+$|\.json$/.test(file);

  const name = last(target).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const named = new RegExp(`[^\\s"'\`()<>,;=:|&]*${name}(?![\\w-]|\\.\\w)`, "gi");
  for (const { 0: found, index } of text.matchAll(named)) {
    const path = plain(found);
    const before = text.slice(Math.max(0, index - 40), index);
    if (last(path) !== last(target) || found.startsWith("//") || forCli.test(before)) continue;
    if (/^\.\.?\//.test(path)) {
      if ([own, ...tops].some((base) => is(base, path))) return true;
      continue;
    }
    const loaded = forModule.test(before);
    // `@/app.css`, `~/styles/app.css`, `#app.css`, and `styles/app.css` or `@acme/ui/app.css`
    // where a bundler has a name for a folder: the first of it says nothing of the path.
    if (loaded || /^[@~#$](?!\{)/.test(path)) return true;
    // What a `${dir}` or a `{{ root }}` in front stands for can't be told.
    const tail = path.replace(/^.*\}/, "").replace(/^\//, "");
    if ([...(markup ? [own] : []), ...tops].some((dir) => is(dir, tail))) return true;
    if (!config && outputs.some((output) => endsIn(plain(output), tail))) continue;
    if (endsIn(target, tail)) return true;
  }

  for (const [glob] of [...text.matchAll(globs), ...(markup ? [] : text.matchAll(allFiles))]) {
    const folder = glob.replace(/[*?{[!].*$/, "");
    if (/^[@~#$]/.test(folder)) return true;
    if ([own, ...tops].some((base) => inside(resolve(base, folder), stylesheet))) return true;
  }
  return false;
}

/**
 * Those of `stylesheets` that Tailwind's CLI compiles and nothing else seems to, with the
 * script that does it. The project's other files are looked for in `cwd` and `roots`.
 */
export async function builtByCli(
  stylesheets: readonly string[],
  cwd: string,
  roots: readonly string[],
): Promise<Map<string, CliBuild>> {
  const builds = new Map<string, CliBuild>();
  const none = new Map<string, CliBuild>();

  const above = new Map<string, Manifest>();
  for (const stylesheet of stylesheets) {
    for (const found of await manifestsAbove(dirname(stylesheet))) above.set(found.dir, found);
  }
  const manifests = [...above.values()];
  const outputs: string[] = [];
  const others: Command[] = [];
  for (const command of manifests.flatMap(commandsOf)) {
    const run = cliRun(command);
    if (run === undefined) others.push(command);
    if (run?.output !== undefined) outputs.push(run.output);
    const { script, dir } = command;
    for (const stylesheet of stylesheets) {
      if (run === undefined || relative(run.input, stylesheet) !== "") continue;
      if (!builds.has(stylesheet)) builds.set(stylesheet, { script, dir, stylesheet });
    }
  }
  if (builds.size === 0 || hasPostcssRunner(manifests)) return none;
  // What one of them imports is compiled with it, and is an entry too where it has Tailwind.
  for (const [stylesheet, build] of [...builds]) {
    for (const { file } of await importedBy(stylesheet)) {
      const entry = stylesheets.find((other) => relative(other, file) === "");
      if (entry !== undefined && !builds.has(entry)) builds.set(entry, build);
    }
  }

  // The folders above each from its package on, where a build of it may run.
  const tops = new Map<string, string[]>();
  for (const stylesheet of builds.keys()) {
    const home = (await packageOf(stylesheet)) ?? cwd;
    const over = [...above.keys()].filter((dir) => inside(dir, home));
    tops.set(stylesheet, [...new Set([cwd, ...over])]);
    if (byFolder.test(plain(stylesheet))) builds.delete(stylesheet);
  }
  /** Takes out what `text` may name: a file's, or a command's that is run in `only`. */
  const read = (text: string, file: string, only?: string): void => {
    if (puts.test(text) || folders.test(text)) builds.clear();
    for (const stylesheet of [...builds.keys()]) {
      const place = only
        ? { text, file, tops: [only], command: true }
        : { text, file, tops: tops.get(stylesheet) ?? [] };
      if (names(place, stylesheet, outputs)) builds.delete(stylesheet);
    }
  };

  // Where a list ends up that is piped somewhere is not in the script.
  if (emitsIn(others).some(({ out, watch }) => out === undefined && !watch)) return none;
  for (const { dir, words } of others) {
    if (words.some((word) => tailessBinary.test(word) || checks.test(word))) continue;
    const text = words.join(" ");
    if (compiles.test(text)) return none;
    read(text, join(dir, "script"), dir);
  }
  for (const { dir, manifest } of manifests) {
    const { scripts, ...rest } = manifest;
    if (runsEmit.test(JSON.stringify(rest))) return none;
    for (const path of handedOut.flatMap((key) => strings(manifest[key]))) {
      const folder = path.includes("*") ? resolve(dir, path.replace(/\*.*$/, "")) : undefined;
      for (const stylesheet of [...builds.keys()]) {
        if (folder ? inside(folder, stylesheet) : relative(resolve(dir, path), stylesheet) === "") {
          builds.delete(stylesheet);
        }
      }
    }
  }

  for (const dir of await buildFolders(cwd, roots, [...builds.keys()])) {
    for await (const { file, text } of buildFiles(dir)) {
      const name = basename(file);
      if (buildsNothing.test(name) || postcssConfig.test(name) || aside.test(plain(file))) continue;
      const code = isCode(file) ? running(text, file) : text.replace(namesConfig, "");
      if (runsEmit.test(code)) return none;
      const bundler = bundlerConfig.test(name);
      if ((bundler ? compilesAll : compiles).test(code)) return none;
      if (!bundler && namesPlugin.test(code)) return none;
      // A module that isn't here may name any.
      for (const specifier of bundler ? localModules(code) : []) {
        if ((await resolveLocal(file, specifier)) === undefined) return none;
      }
      read(code, file);
    }
  }

  const homes = await Promise.all([...builds.keys()].map(packageOf));
  const files = await listFiles({
    roots: [cwd, ...roots, ...homes.flatMap((home) => home ?? [])],
    extensions: [...defaultExtensions.filter((extension) => extension !== "md"), ...alsoRead],
  });
  await Promise.all(
    files.map(async (file) => {
      if (aside.test(plain(file)) || buildsNothing.test(basename(file))) return;
      if ([...builds.keys()].some((stylesheet) => relative(stylesheet, file) === "")) return;
      const text = (await readText(file)) ?? "";
      // Few files say anything of a stylesheet, and only those are worth reading as code.
      if (/css\b|\*["'`]|\.context\(/i.test(text)) read(running(text, file), file);
    }),
  );
  // One that is there for the sake of another goes with it.
  for (const [entry, { stylesheet }] of builds) if (!builds.has(stylesheet)) builds.delete(entry);
  return builds;
}
