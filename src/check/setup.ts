/// <reference types="node" />
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { asRunHere } from "../extract/packages.js";
import { readPackage, readText } from "../extract/read.js";
import { closing, maskLiterals } from "../extract/scan.js";
import { packageOf } from "../integration/stylesheet.js";
import { aliasesIn } from "./aliases.js";
import { builtByCli, type CliBuild, runsPostcss } from "./cli.js";
import {
  cliRun,
  commandsOf,
  type EmittedList,
  emittedList,
  entriesOf,
  manifestsAbove,
} from "./list.js";
import {
  bracketAround,
  configOf,
  type Export,
  endOfValue,
  type Found,
  isDefault,
  keysAround,
  moduleReader,
  nameOf,
  type Reached,
} from "./modules.js";
import { loadedByNuxt, type Named, nuxtConfig } from "./nuxt.js";
import { inside, projectOf } from "./read.js";
import { jsonResult } from "./result.js";

/**
 * `tailess init` and `tailess doctor` — the two commands that exist because setup is
 * the one failure nothing else can catch.
 *
 * Wiring the plugin is four hand-edited variants across two config shapes, ordering
 * matters in one of them, and getting it wrong produces no build error at all: the
 * classes reach the element and no rule is generated, which is discovered in a browser
 * rather than in CI. `doctor` reads the project and says which one it needs and whether
 * it has it; `init` writes that edit, after showing it.
 */

/**
 * How this project gets Tailwind, which decides which plugin it needs.
 *
 * `framework` is set for a config that runs Vite itself — `astro.config`, `nuxt.config`,
 * SolidStart's `app.config` — with the Vite plugins under its `vite` key. `postcss` is set
 * for a Vite project that compiles Tailwind through PostCSS rather than `@tailwindcss/vite`:
 * the PostCSS config that does it, which is the Vite config itself when its own
 * `css.postcss` lists the plugins. `data` is set for a PostCSS config that is JSON or YAML
 * rather than code (`.postcssrc`, the `package.json` key), whose `source` is then that
 * config as JSON: something to read, never to edit. `idle` is a PostCSS config in the
 * project's folder that its build never reads.
 */
export type Host =
  | {
      kind: "vite";
      file: string;
      source: string;
      framework?: string;
      postcss?: PostcssHost;
      idle?: Idle;
    }
  | PostcssHost
  | { kind: "unknown"; idle?: Idle };

/** A PostCSS config; see {@link Host}. */
export type PostcssHost = {
  kind: "postcss";
  file: string;
  source: string;
  data?: "json" | "yaml" | "package.json";
};

/** A PostCSS config that no build reads, and why not, as the rest of a sentence naming it. */
export interface Idle {
  file: string;
  why: string;
}

const viteConfig = /^vite\.config\.[cm]?[jt]s$/;
/** Configs that run Vite themselves, read like a Vite config for the plugin they need. */
const frameworkConfig = /^(?:astro|nuxt|app)\.config\.[cm]?[jt]s$/;
const postcssConfig = /^(?:postcss\.config|\.postcssrc)\.[cm]?[jt]s$/;
/** A `postcss.config.json` or a `.postcssrc`, which are data rather than code. */
const postcssData = /^(?:\.postcssrc(?:\.json|\.ya?ml)?|postcss\.config\.json)$/;

/** Vite's own lookup order, so the file read is the one Vite loads. */
const viteNames = ["js", "mjs", "ts", "cjs", "mts", "cts"].map((ext) => `vite.config.${ext}`);
/** The frameworks whose own config holds `vite.plugins`, and the file each one reads. */
const frameworks: [framework: string, stem: string][] = [
  ["Astro", "astro.config"],
  ["Nuxt", "nuxt.config"],
  ["SolidStart", "app.config"],
];
/**
 * postcss-load-config's lookup order, which Vite, Rsbuild and the PostCSS CLI go by, and
 * postcss-loader and Next.js in the main. `package.json` is read for its `postcss` key.
 */
const postcssNames = [
  "package.json",
  ".postcssrc",
  ".postcssrc.json",
  ".postcssrc.yaml",
  ".postcssrc.yml",
  ...["ts", "cts", "mts", "js", "cjs", "mjs"].map((ext) => `.postcssrc.${ext}`),
  ...["ts", "cts", "mts", "js", "cjs", "mjs"].map((ext) => `postcss.config.${ext}`),
];
/** A `postcss.config.json` is Next.js's and Angular's alone: none of the others look for it. */
const nextNames = [...postcssNames, "postcss.config.json"];
/** And Angular takes nothing but data. */
const angularNames = ["postcss.config.json", ".postcssrc.json"];

/**
 * The part of a YAML `.postcssrc` this reads: its `plugins:` block, as `name: value` or
 * `- name` lines, into the object postcss-load-config would build. Anything else in the
 * file is left out; a flow-style `plugins: { … }` is read as JSON.
 */
function readYaml(text: string): unknown {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/(?:^|\s)#.*$/, ""))
    .filter((line) => line.trim() !== "");
  const at = lines.findIndex((line) => /^plugins\s*:/.test(line));
  if (at === -1) return {};
  const inline = (lines[at] as string).replace(/^plugins\s*:\s*/, "");
  if (inline) return { plugins: JSON.parse(inline) as unknown };
  const body: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!/^\s/.test(line)) break;
    body.push(line);
  }
  const depth = (line: string) => (/^\s*/.exec(line) as RegExpExecArray)[0].length;
  const indent = Math.min(...body.map(depth));
  const entries = body.filter((line) => depth(line) === indent).map((line) => line.trim());
  const unquote = (text: string) => text.trim().replace(/^(["'])(.*)\1$/, "$2");
  if (entries.every((line) => line.startsWith("-"))) {
    return { plugins: entries.map((line) => unquote(line.slice(1))) };
  }
  const plugins: Record<string, unknown> = {};
  for (const line of entries) {
    const entry = /^("[^"]*"|'[^']*'|[^:]+?)\s*:\s*(.*)$/.exec(line);
    if (entry) plugins[unquote(entry[1] as string)] = entry[2] === "false" ? false : {};
  }
  return { plugins };
}

/** True when `text` names `specifier` as a module, outside comments. */
function mentions(text: string, specifier: string): boolean {
  return new RegExp(`["']${specifier}["']`).test(maskLiterals(text));
}

/**
 * Goes before a name in a pattern, to find it used as itself and not as something's member:
 * `tailess(`, never `bundler.tailess(`.
 */
const itself = "(?<![\\w$])(?<!(?<!\\.\\.)\\.)";

/**
 * The code `source` has for the option `key` of its `parent`: `"./config"` for `postcss` of
 * `css: { postcss: "./config" }`. `undefined` where it sets none.
 */
function optionOf(source: string, parent: string, key: string): string | undefined {
  const blank = maskLiterals(source, true);
  for (const match of blank.matchAll(new RegExp(`(?<![\\w$.])${key}\\s*:\\s*`, "g"))) {
    if (keysAround(blank, match.index).next().value !== parent) continue;
    const start = match.index + match[0].length;
    return source.slice(start, endOfValue(blank, start)).trim();
  }
  return undefined;
}

/**
 * The path that the code of an option spells out, from `dir`: `"./config"`,
 * `path.resolve(__dirname, "config")`, `\`${__dirname}/config\``. A name for one tells nothing.
 */
function pathIn(value: string, dir: string): string | undefined {
  const parts = [...value.matchAll(/(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g)].map(([, , text = ""]) =>
    text.replace(/\$\{[^}]*\}/g, ""),
  );
  if (parts.length === 0) return undefined;
  return /^["']/.test(value) ? resolve(dir, ...parts) : join(dir, ...parts);
}

/**
 * True when `at` lies inside an object that is some option's value, rather than in the
 * config object itself: `build.rollupOptions.plugins`, `css.postcss.plugins`,
 * `optimizeDeps.esbuildOptions.plugins`.
 *
 * An object that is a property's value is an option; one passed to `defineConfig(`,
 * returned, or assigned is the config. `vite: {` is where Astro, Nuxt and SolidStart keep
 * the Vite config, so the `plugins` inside it are that config's own. So are those that one of
 * Astro's or Nuxt's `hooks: {` adds to it.
 *
 * A tailess plugin in `rollupOptions.plugins` builds, but Vite ignores its dev-server hooks,
 * so every variant class is unstyled in dev with nothing printed.
 */
function insideOption(blank: string, at: number): boolean {
  for (const key of keysAround(blank, at)) {
    if (key !== undefined && key !== "vite" && key !== "hooks") return true;
  }
  return false;
}

/** The options that have a list of plugins which Vite doesn't run, or not in a build. */
const otherPlugins =
  /^(?:rollupOptions|rolldownOptions|esbuildOptions|postcss|worker|test|\$development)$/;

/**
 * True when the call at `at` is spread into an object that Vite leaves out of a build:
 * `{ ...tailess(), apply: "serve" }`. In dev that styles every class, and in the build none.
 */
function devOnly({ code, blank }: Reached, at: number): boolean {
  const open = bracketAround(blank, at);
  if (blank[open] !== "{") return false;
  const object = code.slice(open, open + closing(blank.slice(open)));
  return /[{,]\s*apply\s*:\s*["'`]serve["'`]/.test(object);
}

/**
 * Where the Vite plugin is put to use: `tailess()` by whatever name it was imported as,
 * `require("tailess/vite")()` inline, and one handed on, as in `addVitePlugin(tailess)`.
 *
 * Not where its name alone is in a list. Up to Vite 7, what nobody called is a plugin without
 * hooks, so no class has CSS and nothing says so. Vite 8 ends the build over it.
 */
const viteUses = ({ blank, uses }: Reached): number[] =>
  uses
    .filter((use) => isDefault(use, "tailess/vite"))
    .filter(
      ({ from, to }) =>
        /^\s*\)*\s*(?:\?\.\s*)?\(/.test(blank.slice(to, to + 200)) ||
        blank.startsWith("import", from) ||
        blank[bracketAround(blank, from)] !== "[",
    )
    .map(({ from }) => from);

/** True when that is in the config itself, and not in an option nested inside it. */
const viteCalls = (reached: Reached): boolean =>
  viteUses(reached).some((at) => !insideOption(reached.blank, at));

/** True when the config calls the Vite plugin for a build. */
const viteWired = (reached: Reached): boolean =>
  viteUses(reached).some((at) => !insideOption(reached.blank, at) && !devOnly(reached, at));

/**
 * True where the Vite plugin is called and no import says that it is ours: `tailess()` with the
 * name from Deno's `npm:tailess/vite` or from an alias of the package, or `jiti("tailess/vite")`.
 */
function calledByName(reached: Reached): boolean {
  const { code, blank, uses } = reached;
  // What a file of the project's has by that name has been read, and says what it is.
  const known = uses.filter(({ specifier }) => /^(?:[.#]|tailess\/)/.test(specifier));
  return [
    ...blank.matchAll(new RegExp(`${itself}tailess\\s*\\(`, "g")),
    ...code.matchAll(/\(\s*["']tailess\/vite["']/g),
  ].some(
    ({ index }) =>
      // `function tailess()` calls nothing, and what a `require` asks for has been read too.
      !/(?:function|require)\s*$/.test(blank.slice(Math.max(0, index - 200), index)) &&
      !known.some(({ from }) => from === index) &&
      !insideOption(blank, index) &&
      !devOnly(reached, index),
  );
}

/**
 * Where a PostCSS config puts `specifier` in its plugin list, as an offset — or -1.
 *
 * A string key or element counts unless its value is `false`, which is how both
 * postcss-load-config and Next.js switch a plugin off. `require(…)` inline counts. An
 * import or a `require` into a name does not by itself — the name has to be used, which
 * is the Vite rule too: an import a deleted `tailess()` left behind is not wiring, and
 * reading it as wiring passed `doctor` and `check --strict` on a build with no variant CSS.
 */
function postcssUse({ code, uses }: Reached, specifier: string): number {
  const at = uses.filter((use) => isDefault(use, specifier)).map(({ from }) => from);
  for (const { 0: text, index } of code.matchAll(new RegExp(`["']${specifier}["']`, "g"))) {
    const before = code.slice(Math.max(0, index - 200), index);
    // One that is imported or required is used where its name is.
    if (/\b(?:from|import\s*\(?|require\s*\()\s*$/.test(before)) continue;
    if (!/^\s*:\s*false\b/.test(code.slice(index + text.length))) at.push(index);
  }
  return at.length === 0 ? -1 : Math.min(...at);
}

/** How a config stands: wired, not wired, or — PostCSS — wired after Tailwind's plugin. */
export type Wiring = "wired" | "unwired" | "misordered";

/**
 * How `text` wires tailess in, read as a config of `kind` — or, with none, as either.
 *
 * The Vite plugin has to be *called*: deleting `tailess()` from the `plugins` array and
 * leaving the import behind is exactly the shape this exists to catch, and reading for
 * the word alone would have called that wired. The import is read only to learn what the
 * plugin was bound to, so an aliased one is not a false alarm. The PostCSS plugin has to
 * be in the list, and ahead of `@tailwindcss/postcss`: it writes the candidate list that
 * plugin reads, so second is the same as absent — and the build prints no error either way.
 *
 * Read against {@link maskLiterals} rather than the raw text, because the same deletion
 * that leaves an import behind leaves a comment behind — `// we removed tailess()` — and
 * matching that reports a genuinely unwired project as wired. This is the one failure
 * that unstyles a whole application with no build error, so the check that catches it
 * must not be readable by prose.
 */
export const wiring = (text: string, kind?: "vite" | "postcss"): Wiring =>
  wiringIn(configOf(text), kind);

/** {@link wiring} for what has been read of a config or a module already. */
function wiringIn(reached: Reached, kind?: "vite" | "postcss"): Wiring {
  if (kind !== "postcss" && viteWired(reached)) return "wired";
  if (kind === "vite") return "unwired";
  const tailess = postcssUse(reached, "tailess/postcss");
  if (tailess === -1) return "unwired";
  const tailwind = postcssUse(reached, "@tailwindcss/postcss");
  return tailwind !== -1 && tailwind < tailess ? "misordered" : "wired";
}

/**
 * {@link wiringIn} for a module that a config takes from. It can hand the plugin itself on, and
 * what it calls that for can be under any key, which the config then looks up.
 */
function wiringFrom(reached: Reached, kind: "vite" | "postcss"): Wiring | "unknown" {
  if (reached.passed.some((taken) => isDefault(taken, `tailess/${kind}`))) return "wired";
  const state = wiringIn(reached, kind);
  if (state !== "unwired" || kind === "postcss") return state;
  const { blank } = reached;
  const open = viteUses(reached).some((at) => {
    if (devOnly(reached, at)) return false;
    for (const key of keysAround(blank, at)) if (otherPlugins.test(key ?? "")) return false;
    return true;
  });
  return open ? "unknown" : "unwired";
}

/** True when {@link wiring} says `text` is wired. */
export function wired(text: string, kind?: "vite" | "postcss"): boolean {
  return wiring(text, kind) === "wired";
}

/**
 * Which plugin a config file called `name` has to wire, or `undefined` for a name that
 * is neither kind.
 *
 * A Vite config needs the Vite plugin however Tailwind is compiled. With
 * `@tailwindcss/vite`, `tailess/postcss` in its `css.postcss` cannot work at all — the
 * README's own warning, which reading either plugin as wiring passed. With
 * `@tailwindcss/postcss`, it builds every class but misses a file created while the dev
 * server runs; {@link readWiring} reports that as a state of its own.
 */
export function pluginFor(name: string): "vite" | "postcss" | undefined {
  if (viteConfig.test(name) || frameworkConfig.test(name)) return "vite";
  if (postcssConfig.test(name) || postcssData.test(name) || name === "package.json") {
    return "postcss";
  }
  return undefined;
}

/**
 * The PostCSS config a Vite project compiles Tailwind through, or `undefined` when it
 * uses `@tailwindcss/vite` — or nothing this can see.
 *
 * `postcss` is the PostCSS config Vite loads, when there is one. A Vite config that lists the
 * plugins in its own `css.postcss` answers for itself; Vite then reads no other. Each can have
 * its list from another module: shadcn/ui's monorepo keeps one for all of its apps, and with
 * the `postcss.config` of an app read alone, every one of them passed for having no Tailwind.
 */
async function tailwindThroughPostcss(
  host: { file: string; source: string },
  postcss: PostcssHost | undefined,
): Promise<PostcssHost | undefined> {
  // Most have it themselves, and then there is no need to read what they import.
  if (mentions(configOf(host.source).code, "@tailwindcss/vite")) return undefined;
  const itself: PostcssHost = { kind: "postcss", file: host.file, source: host.source };
  const own = await readAs(itself, "postcss");
  if (own.sources.some((text) => mentions(text, "@tailwindcss/vite"))) return undefined;
  if (own.sources.some((text) => mentions(text, "@tailwindcss/postcss"))) return itself;
  if (postcss === undefined) return undefined;
  const { state, sources } = await readAs(postcss, "postcss");
  const compiles = sources.some((text) => mentions(text, "@tailwindcss/postcss"));
  // What could not be read may have it too.
  return compiles || state === "unknown" ? postcss : undefined;
}

/** A Next.js config, whose presence means Next builds the app. */
const nextConfig = /^next\.config\.[cm]?[jt]s$/;

/**
 * A `package.json` script that runs Vite: `vite`, `vite build`, `tsc && vite`,
 * `react-router dev`, `remix vite:build`. Not `vitest`, and not a `vite.config.ts` passed
 * to one.
 */
const runsVite = /(?:^|[\s;&|(/])(?:vite|react-router)(?=$|[\s;&|)])|(?:^|[\s;&|(/])remix\s+vite:/;

/** The keys of `value` when it is an object: a `dependencies` map's names. */
function keysOf(value: unknown): string[] {
  return value !== null && typeof value === "object" ? Object.keys(value) : [];
}

/**
 * Which integration this project needs.
 *
 * A `vite.config` means the Vite plugin, and a `postcss.config` the PostCSS one —
 * including Next.js, which is the most common case of all and has no Vite config to find.
 * When both exist, Vite wins: a Vite project with a `postcss.config` still compiles its
 * CSS through Vite, and only the Vite plugin follows a file created while its dev server
 * runs. When that `postcss.config` is where Tailwind comes from, it rides along as
 * `postcss`, so a `tailess/postcss` already wired there is read as what it is. It is the one
 * Vite loads: see {@link viteReads}.
 *
 * What a `postcss.config` says counts only where the build reads it. Angular takes two names
 * and Nuxt none, and a project that lists tailess in any other passed `doctor` and `check
 * --strict` with no variant CSS. That one is `idle`.
 *
 * Unless the `vite.config` only configures Vitest, which a Next.js app has often enough.
 * Next reads the `postcss.config` and never the `vite.config`, and reading such an app as
 * a Vite one had `init` wire the Vitest config, after which `doctor` and `check --strict`
 * passed a build with no variant CSS. So Next means the `postcss.config`, and so does a
 * `postcss.config` Tailwind comes from beside a `vite.config` nothing says Vite builds:
 * no script runs it, and it does not call `tailess()`. `tailess/postcss` builds every
 * class whichever tool runs it, so a project misread that way loses only new files in dev.
 */
export async function findHost(cwd: string): Promise<Host> {
  const present = new Set(await readdir(cwd).catch(() => [] as string[]));
  const read = async (name: string) => ({
    file: join(cwd, name),
    source: await readFile(join(cwd, name), "utf8").catch(() => ""),
  });
  const pkg = await readPackage(cwd);
  const next =
    [...present].some((name) => nextConfig.test(name)) ||
    [...keysOf(pkg.dependencies), ...keysOf(pkg.devDependencies)].includes("next");
  const angular = await angularProject(cwd);
  const postcss = await postcssIn(cwd, next || angular?.custom ? nextNames : postcssNames);
  /** That one after all, where the build passes it over and the project runs PostCSS itself. */
  const byItself = async (): Promise<PostcssHost | undefined> =>
    postcss !== undefined && (await runsPostcss(cwd)) ? postcss : undefined;
  /** What Vite reads for a config with `source`. `none` is why it looks for no file at all. */
  const viteTakes = async (source: string, none?: string): ReturnType<typeof viteReads> => {
    const read = none === undefined ? await viteReads(source, cwd, postcss) : { why: none };
    const own = read.postcss === postcss ? undefined : await byItself();
    return own ? { postcss: own, why: jsonAlone } : read;
  };
  /** A config that is here and was not taken, with what makes the build pass it over. */
  const idle = async (why: string, taken?: PostcssHost, dir = cwd): Promise<{ idle?: Idle }> => {
    const file = (await postcssIn(dir, nextNames))?.file;
    return file === undefined || file === taken?.file ? {} : { idle: { file, why } };
  };
  if (angular && !angular.custom) {
    const why =
      "Angular takes PostCSS plugins from a postcss.config.json or a .postcssrc.json alone";
    const own = (await postcssIn(cwd, angularNames)) ?? (await byItself());
    if (own) return own;
    const { workspace } = angular;
    const above = await postcssIn(workspace, angularNames);
    return { kind: "unknown", ...(await idle(why, above, workspace)), ...(await idle(why)) };
  }

  // Vite's order, not the directory's: with a stale `vite.config.cjs` beside the
  // `vite.config.ts` Vite loads, reading the first name `readdir` returned answered for
  // the wrong file.
  const vite = viteNames.find((name) => present.has(name));
  if (vite) {
    if (next && postcss !== undefined) return postcss;
    const config = { kind: "vite" as const, ...(await read(vite)) };
    const reads = await viteTakes(config.source);
    const through = await tailwindThroughPostcss(config, reads.postcss);
    const host: Extract<Host, { kind: "vite" }> = {
      ...config,
      ...(through ? { postcss: through } : {}),
      ...(await idle(reads.why, reads.postcss)),
    };
    // Tailwind from `@tailwindcss/vite`, from the Vite config's own `css.postcss`, or from
    // a PostCSS config of another folder, which nothing here would build with alone.
    if (postcss === undefined || through !== postcss) return host;
    const scripts = Object.values(pkg.scripts ?? {});
    if (scripts.some((script) => typeof script === "string" && runsVite.test(script))) {
      return host;
    }
    // A config that calls `tailess()` — or may, through a module this cannot read — is
    // one somebody runs Vite with.
    return (await readAs(host, "vite")).state === "unwired" ? postcss : host;
  }

  for (const [framework, stem] of frameworks) {
    const name = viteNames
      .map((file) => file.replace("vite.config", stem))
      .find((file) => present.has(file));
    if (!name) continue;
    const host = { kind: "vite" as const, framework, ...(await read(name)) };
    // `app.config` is SolidStart's only when it says so; Nuxt uses the name for something else.
    if (framework === "SolidStart" && !/@solidjs\/start|vinxi/.test(host.source)) continue;
    // Nuxt hands Vite the plugins of its own `postcss` key, always, so Vite looks for no config
    // unless `vite.css.postcss` names one. With webpack or Rspack to build it, postcss-loader does.
    const nuxt =
      framework === "Nuxt" &&
      !/["'](?:@nuxt\/)?(?:webpack|rspack)/.test(host.source) &&
      optionOf(host.source, "css", "postcss") === undefined;
    const none = "Nuxt takes PostCSS plugins from the `postcss` key of its own config";
    const reads = await viteTakes(host.source, nuxt ? none : undefined);
    const through = await tailwindThroughPostcss(host, reads.postcss);
    return {
      ...host,
      ...(through ? { postcss: through } : {}),
      ...(await idle(reads.why, reads.postcss)),
    };
  }

  return postcss ?? { kind: "unknown", ...(await idle(jsonAlone)) };
}

/** Why a `postcss.config.json` is idle where neither of the two builds. */
const jsonAlone = "only Next.js and Angular look for a file of that name";

/**
 * The PostCSS config Vite loads for the project in `cwd`, whose own is `postcss`, and why it
 * passes over any other.
 *
 * It loads none where `css.postcss` lists the plugins. Otherwise it starts at the folder that
 * `css.postcss` names, or at the project's, and goes up to the workspace's root. A monorepo
 * that keeps one config there had every app of its own told that nothing calls the plugin.
 */
async function viteReads(
  source: string,
  cwd: string,
  postcss: PostcssHost | undefined,
): Promise<{ postcss?: PostcssHost; why: string }> {
  const option = optionOf(source, "css", "postcss");
  if (option?.startsWith("{")) return { why: "`css.postcss` lists Vite's PostCSS plugins itself" };
  const named = option === undefined ? undefined : pathIn(option, cwd);
  const found =
    named === undefined && postcss !== undefined
      ? postcss
      : await postcssFrom(named ?? dirname(resolve(cwd)), await workspaceOf(cwd));
  const why = named === undefined ? jsonAlone : "`css.postcss` has Vite look in another place";
  return { ...(found ? { postcss: found } : {}), why };
}

/** The first PostCSS config of `from` and the folders above it, as far as `top`. */
async function postcssFrom(from: string, top: string): Promise<PostcssHost | undefined> {
  for (let dir = resolve(from); inside(top, dir); dir = dirname(dir)) {
    const found = await postcssIn(dir);
    if (found || dirname(dir) === dir) return found;
  }
  return undefined;
}

/** True where `dir`, which holds `names`, is the root of a workspace of packages. */
async function isWorkspace(dir: string, names: ReadonlySet<string>): Promise<boolean> {
  if (names.has("pnpm-workspace.yaml") || names.has("lerna.json")) return true;
  return names.has("package.json") && Boolean((await readPackage(dir)).workspaces);
}

/** The root of the workspace `cwd` is in, as Vite finds it: the package's own outside one. */
async function workspaceOf(cwd: string): Promise<string> {
  let own: string | undefined;
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const names = new Set(await readdir(dir).catch(() => [] as string[]));
    if (await isWorkspace(dir, names)) return dir;
    if (names.has("package.json")) own ??= dir;
    if (dirname(dir) === dir) return own ?? resolve(cwd);
  }
}

/** A builder of Angular's, or one that hands the stylesheets to it. */
const angularBuilder =
  /^(?:@angular\/build|@angular-devkit\/build-angular|@angular-builders\/[\w-]+|@nx\/angular):/;
/** What gives such a build loaders or plugins of the project's own. */
const customBuild = /"@angular-builders\/|"(?:customWebpackConfig|plugins)":/;

/** What an `angular.json` or Nx's `project.json` says of the project in a folder. */
interface AngularProject {
  file: string;
  /** The root of its workspace, where Angular looks for a PostCSS config last. */
  workspace: string;
  /** Set where the build has loaders of the project's own, which may read any config. */
  custom: boolean;
}

/**
 * Where it says that Angular builds the project in `cwd`: an `angular.json` here or above, or
 * Nx's `project.json`. An `angular.json` is also there for a project that Vite builds, as
 * Analog's are. At the root of an Angular workspace that keeps its projects in folders, it is
 * all of them that are asked about, where none has a PostCSS config of its own. One at the
 * root of a workspace of packages may be there for any of those.
 */
async function angularProject(cwd: string): Promise<AngularProject | undefined> {
  type Target = { builder?: unknown; executor?: unknown };
  type Project = { root?: string } & Partial<Record<"architect" | "targets", object>>;
  const parsed = async (file: string): Promise<Record<string, unknown> | undefined> => {
    try {
      return JSON.parse((await readText(file)) ?? "") as Record<string, unknown>;
    } catch {
      return undefined;
    }
  };
  // An Analog project has Angular's builder for some targets, and Vite for this one.
  const build = ({ architect, targets }: Project): Target | undefined =>
    ((architect ?? targets ?? {}) as { build?: Target }).build;
  const isAngular = (target?: Target): boolean =>
    angularBuilder.test(String(target?.builder ?? target?.executor));
  const found = (file: string, workspace: string, targets: readonly unknown[]) => ({
    file,
    workspace,
    custom: customBuild.test(JSON.stringify(targets)),
  });

  const top = await projectOf(cwd);
  const nx = build((await parsed(join(cwd, "project.json"))) ?? {});
  for (let dir = resolve(cwd); inside(top, dir); dir = dirname(dir)) {
    const names = new Set(await readdir(dir).catch(() => [] as string[]));
    if (isAngular(nx) && (names.has("nx.json") || dir === top)) {
      return found(join(cwd, "project.json"), dir, [nx]);
    }
    if (names.has("angular.json")) {
      const file = join(dir, "angular.json");
      const projects = Object.values(((await parsed(file))?.projects ?? {}) as object) as Project[];
      const folder = ({ root = "" }: Project): string => resolve(dir, root);
      const here = projects.filter((project) => relative(folder(project), cwd) === "");
      const above = here.length === 0 && relative(dir, cwd) === "";
      const all = above && !(await isWorkspace(dir, names)) ? projects : here;
      const targets = all.flatMap((project) => build(project) ?? []);
      if (targets.length === 0 || !targets.every(isAngular)) return undefined;
      for (const project of here.length > 0 ? [] : all) {
        if (await postcssIn(folder(project), angularNames)) return undefined;
      }
      return found(file, dir, targets);
    }
    if (dirname(dir) === dir) break;
  }
  return undefined;
}

/**
 * The PostCSS config in `dir`: the first of `names` that is there.
 *
 * `package.json`'s `postcss` key and the `.postcssrc` family were missed, so `doctor`
 * exited 2 on wired, working projects — "no postcss.config here" — and blamed the
 * directory for it. Those are read as data; only a code config is one `init` edits.
 */
async function postcssIn(
  dir: string,
  names: readonly string[] = postcssNames,
): Promise<PostcssHost | undefined> {
  const present = new Set(await readdir(dir).catch(() => [] as string[]));
  for (const name of names) {
    const found = present.has(name) ? await postcssAt(join(dir, name)) : undefined;
    if (found) return found;
  }
  return undefined;
}

/** The PostCSS config `file` holds, or `undefined` for a `package.json` with none in it. */
async function postcssAt(file: string): Promise<PostcssHost | undefined> {
  const name = basename(file);
  const text = await readFile(file, "utf8").catch(() => "");
  if (name === "package.json") {
    let postcss: unknown;
    try {
      postcss = (JSON.parse(text) as { postcss?: unknown }).postcss;
    } catch {
      postcss = undefined;
    }
    if (postcss === undefined) return undefined;
    const source = JSON.stringify(postcss, null, 2);
    return { kind: "postcss", file, source, data: "package.json" };
  }
  if (!postcssData.test(name)) return { kind: "postcss", file, source: text };
  const yaml = /\.ya?ml$/.test(name);
  try {
    // A bare `.postcssrc` is JSON or YAML, whichever parses.
    const parsed = yaml ? readYaml(text) : JSON.parse(text);
    return {
      kind: "postcss",
      file,
      source: JSON.stringify(parsed, null, 2),
      data: yaml ? "yaml" : "json",
    };
  } catch {
    try {
      if (!yaml && name === ".postcssrc") {
        return {
          kind: "postcss",
          file,
          source: JSON.stringify(readYaml(text), null, 2),
          data: "yaml",
        };
      }
    } catch {
      // Falls through to the raw text, which reads as unwired rather than crashing.
    }
    return { kind: "postcss", file, source: text, data: yaml ? "yaml" : "json" };
  }
}

/** Rsbuild's config, in the order Rsbuild looks for it. */
const rsbuildNames = ["ts", "mts", "cts", "js", "mjs", "cjs"].map((ext) => `rsbuild.config.${ext}`);

/** `text`, safe to put in a regular expression as itself. */
const literally = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What compiles Tailwind before PostCSS runs, and the config that has it do so. */
export interface TailwindFirst {
  /** The config: `rsbuild.config.ts`. */
  file: string;
  /** The package: `@rsbuild/plugin-tailwindcss`. */
  plugin: string;
  /**
   * What the config calls: `pluginTailwindcss`, or the name it was imported as. None for a
   * loader, which is in the wrong place of a list.
   */
  call?: string;
}

/**
 * The name `code` gives the export `name` of `specifier`: `pluginTailwindcss` for
 * `import { pluginTailwindcss } from …`, `tw` for `{ pluginTailwindcss as tw }` or
 * `const { pluginTailwindcss: tw } = require(…)`, and `ns.pluginTailwindcss` for a
 * namespace import.
 */
function exportBinding(code: string, specifier: string, name: string): string | undefined {
  const quoted = `["']${literally(specifier)}["']`;
  const lists: Array<[list: string | undefined, separator: RegExp]> = [
    [
      new RegExp(`import\\s*(?:[\\w$]+\\s*,\\s*)?\\{([^}]*)\\}\\s*from\\s*${quoted}`).exec(
        code,
      )?.[1],
      /\s+as\s+/,
    ],
    [
      new RegExp(`(?:const|let|var)\\s*\\{([^}]*)\\}\\s*=\\s*require\\(\\s*${quoted}\\s*\\)`).exec(
        code,
      )?.[1],
      /\s*:\s*/,
    ],
  ];
  for (const [list, separator] of lists) {
    for (const part of list?.split(",") ?? []) {
      const [imported, local] = part.split(separator).map((word) => word.trim());
      if (imported === name) return local || imported;
    }
  }
  const namespace =
    new RegExp(`import\\s*\\*\\s*as\\s+([\\w$]+)\\s*from\\s*${quoted}`).exec(code) ??
    new RegExp(`(?:const|let|var)\\s+([\\w$]+)\\s*=\\s*require\\(\\s*${quoted}\\s*\\)`).exec(code);
  return namespace ? `${namespace[1]}.${name}` : undefined;
}

/**
 * Which runs first where a `use` in `source` lists both postcss-loader and
 * `@tailwindcss/webpack`: webpack runs a list of loaders from its end. `undefined` where no
 * list has both, where two of them differ, and where one is put together from a condition,
 * which can hold the two without ever running both.
 */
function firstLoader(source: string): "postcss" | "tailwind" | undefined {
  const code = maskLiterals(source);
  const blank = maskLiterals(source, true);
  const found = new Set<"postcss" | "tailwind" | undefined>();
  for (const { 0: use, index } of blank.matchAll(/\buse\s*:\s*(?=\[)/g)) {
    const from = index + use.length;
    const to = from + closing(blank.slice(from));
    const list = code.slice(from, to);
    const postcss = list.search(/["']postcss-loader["']/);
    const tailwind = list.search(/["']@tailwindcss\/webpack["']/);
    if (postcss === -1 || tailwind === -1) continue;
    const told = !/[?]|&&|\|\|/.test(blank.slice(from, to));
    found.add(told ? (tailwind > postcss ? "tailwind" : "postcss") : undefined);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/**
 * What compiles Tailwind before PostCSS runs, where the config in `cwd` has one do that:
 * Rsbuild's `pluginTailwindcss()`, which `create-rsbuild --tools tailwindcss` writes, or the
 * `@tailwindcss/webpack` loader in the wrong place of a webpack or Rspack rule.
 *
 * Rsbuild's adds that loader too, and postcss-loader runs after it. So "tailess/postcss" in a
 * `postcss.config` only ever saw finished CSS: the build had no variant rule, while `doctor`
 * read the config as wired and `check --strict` passed. Loaders in several rules run in an
 * order that is not in any one place, which `check --dist` settles. A config that names a
 * tailess module itself is left alone, as it may hand Tailwind the list some other way.
 */
export async function tailwindFirst(cwd: string): Promise<TailwindFirst | undefined> {
  const present = new Set(await readdir(cwd).catch(() => [] as string[]));
  const name = rsbuildNames.find((file) => present.has(file));
  if (name === undefined) {
    const bundler = await bundlerConfig(cwd);
    if (bundler?.host !== "webpack" && bundler?.host !== "rspack") return undefined;
    const { file, source } = bundler;
    if (/["']tailess(?!\/postcss["'])/.test(maskLiterals(source))) return undefined;
    return firstLoader(source) === "tailwind"
      ? { file, plugin: "@tailwindcss/webpack" }
      : undefined;
  }
  const file = join(cwd, name);
  const source = (await readText(file)) ?? "";
  const code = maskLiterals(source);
  if (/["']tailess(?:\/[\w-]+)?["']/.test(code)) return undefined;
  const plugin = "@rsbuild/plugin-tailwindcss";
  const call = exportBinding(code, plugin, "pluginTailwindcss");
  if (call === undefined) return undefined;
  // Called, not only imported: an import nothing uses compiles nothing.
  const called = new RegExp(`${itself}${literally(call)}\\s*\\(`);
  return called.test(maskLiterals(source, true)) ? { file, plugin, call } : undefined;
}

/** `emitted` with its paths as `doctor` and `init` print them. */
function emittedBody({ stylesheet, list, script }: EmittedList, where: (file: string) => string) {
  return {
    stylesheet: where(stylesheet),
    list: where(list),
    ...(script === undefined ? {} : { script }),
  };
}

/**
 * What `doctor` says about a project on the emit route, which runs no plugin.
 *
 * It read none. With no `vite.config` or PostCSS config — Tailwind's own CLI, the route
 * the README gives it — `doctor` exited 2 and said to run it from the app's directory,
 * and beside a config that does not call the plugin it exited 1 and said no variant
 * class had CSS. So did `check --strict`. No project on the route could pass either.
 *
 * With a script that writes the list there is nothing left to do, whether or not the file
 * is there yet: a fresh clone of a project that leaves it out of git was still told that.
 */
function emitNote(emitted: EmittedList, where: (file: string) => string): string {
  const { stylesheet, list, script } = emitted;
  const reads = "Tailwind reads the class list from that file and no plugin has to hand it over.";
  if (script !== undefined) {
    return (
      `[tailess] ${where(stylesheet)} imports ${where(list)}, which \`tailess emit\` writes in ` +
      `the "${script}" script, so ${reads} Nothing to do.`
    );
  }
  return (
    `[tailess] ${where(stylesheet)} imports ${where(list)}, which \`tailess emit\` wrote, so ` +
    `${reads} It holds what the last \`tailess emit\` found: run it in the script that builds ` +
    "your CSS, and with --watch beside the dev server."
  );
}

/**
 * What the stylesheets in `cwd` say of the build, for `doctor` and `init`. Each is read once,
 * and only when the answer turns on it: finding the entries reads every stylesheet here.
 */
function stylesheetsOf(cwd: string) {
  const aliases = aliasesIn(cwd).from;
  let found: Promise<string[]> | undefined;
  const entries = (): Promise<string[]> => {
    found ??= entriesOf(cwd, aliases);
    return found;
  };
  let list: Promise<EmittedList | undefined> | undefined;
  return {
    /** The file `tailess emit` writes, where an entry imports it. */
    emitted(): Promise<EmittedList | undefined> {
      list ??= entries().then((all) => emittedList(all, aliases));
      return list;
    },
    /** An entry, and the script that compiles it, where Tailwind's CLI alone compiles all. */
    async onlyCli(): Promise<CliBuild | undefined> {
      const scripts = (await manifestsAbove(cwd)).flatMap(commandsOf);
      if (!scripts.some((command) => cliRun(command) !== undefined)) return undefined;
      const all = await entries();
      const builds = await builtByCli(all, cwd, []);
      const [first] = builds.values();
      return builds.size < all.length ? undefined : first;
    },
  };
}

/** A build tool's config `doctor` reads where there is no Vite or PostCSS config. */
interface BundlerConfig {
  /** What `--json` calls it. */
  host: "webpack" | "rspack" | "rsbuild" | "next" | "angular";
  /** What a sentence calls it. */
  tool: string;
  /** Where it lists PostCSS plugins, for a sentence. Next.js and Angular list none. */
  lists: string;
  file: string;
  source: string;
  /** The root of its workspace, where Angular looks last. */
  workspace?: string;
}

/** Those configs, in the order they are looked for. */
const bundlers: Array<Omit<BundlerConfig, "file" | "source"> & { stem: string }> = [
  {
    host: "webpack",
    tool: "webpack",
    lists: "the postcssOptions.plugins of its postcss-loader",
    stem: "webpack.config",
  },
  {
    host: "rspack",
    tool: "Rspack",
    lists: "the postcssOptions.plugins of its postcss-loader",
    stem: "rspack.config",
  },
  { host: "rsbuild", tool: "Rsbuild", lists: "tools.postcss", stem: "rsbuild.config" },
  { host: "next", tool: "Next.js", lists: "", stem: "next.config" },
];

/**
 * The webpack, Rspack, Rsbuild or Next.js config in `cwd`, or the `angular.json` that builds
 * it, for a project with no Vite or PostCSS config. The first three can list PostCSS plugins
 * themselves — postcss-loader's options, Rsbuild's `tools.postcss`. Next.js and Angular read
 * them from a PostCSS config alone, so without one they run no `tailess/postcss` at all.
 *
 * `doctor` read none of them. Every such project, wired or not, was told there was no
 * config here and to run `doctor` from the directory that holds it — where it was run.
 */
async function bundlerConfig(cwd: string): Promise<BundlerConfig | undefined> {
  const angular = await angularProject(cwd);
  if (angular && !angular.custom) {
    const { file, workspace } = angular;
    return { host: "angular", tool: "Angular", lists: "", source: "", file, workspace };
  }
  const present = new Set(await readdir(cwd).catch(() => [] as string[]));
  for (const { stem, ...bundler } of bundlers) {
    const name = ["ts", "mts", "cts", "js", "mjs", "cjs"]
      .map((ext) => `${stem}.${ext}`)
      .find((file) => present.has(file));
    if (name === undefined) continue;
    const file = join(cwd, name);
    return { ...bundler, file, source: (await readText(file)) ?? "" };
  }
  return undefined;
}

/**
 * The PostCSS config the build of a {@link BundlerConfig} reads, and how it comes to it: one
 * `beside` it, one it `named`, one found `above`, or `none` at all.
 */
interface PostcssRead {
  postcss?: PostcssHost;
  how: "beside" | "named" | "above" | "none";
  /** Why it passes over one beside it, as {@link Idle} says it. */
  why?: string;
}

/**
 * What the build of `config` reads of PostCSS configs, for the project in `cwd`. `beside` is
 * the one in `cwd` itself, where it has one the bundler looks for.
 *
 * webpack and Rspack read one only through postcss-loader. Without it, `@tailwindcss/webpack`
 * compiles the stylesheet by itself and a `tailess/postcss` in a `postcss.config` never runs.
 * And postcss-loader can be told which config to load, or to load none.
 */
async function postcssRead(
  config: BundlerConfig,
  cwd: string,
  beside?: PostcssHost,
): Promise<PostcssRead> {
  const told = await loaderReads(config, cwd);
  if (told && !(await runsPostcss(cwd))) return told;
  if (beside) return { postcss: beside, how: "beside" };
  const postcss =
    config.workspace !== undefined
      ? await postcssIn(config.workspace, angularNames)
      : await parentPostcss(cwd, config.host === "next" ? nextNames : postcssNames);
  return { ...(postcss ? { postcss } : {}), how: "above" };
}

/** What a webpack or Rspack `config` has its postcss-loader read, where it says so itself. */
async function loaderReads(config: BundlerConfig, cwd: string): Promise<PostcssRead | undefined> {
  if (config.host !== "webpack" && config.host !== "rspack") return undefined;
  const option = optionOf(config.source, "postcssOptions", "config");
  if (option === "false") return { how: "none", why: "`postcssOptions.config` is false" };
  if (await loadsNoPostcss(config)) return { how: "none", why: "no postcss-loader runs here" };
  const path = option === undefined ? undefined : pathIn(option, cwd);
  if (path === undefined) return undefined;
  const isFile = (await stat(path).catch(() => undefined))?.isFile();
  const postcss = isFile ? await postcssAt(path) : await postcssFrom(path, dirname(path));
  return postcss && { postcss, how: "named", why: "`postcssOptions.config` names another" };
}

/**
 * True where webpack or Rspack compiles Tailwind in a loader and has no postcss-loader: its
 * config says so as far as it goes, and no package here, or one of theirs, brings one in.
 */
async function loadsNoPostcss({ file, source }: BundlerConfig): Promise<boolean> {
  const { state, sources } = await readAs({ kind: "postcss", file, source }, "postcss");
  if (state !== "unwired") return false;
  if (!sources.some((text) => mentions(text, "@tailwindcss/webpack"))) return false;
  if (sources.some((text) => /postcss/i.test(maskLiterals(text)))) return false;
  for (const { dir, manifest } of await manifestsAbove(dirname(file))) {
    const installed = JSON.stringify([manifest.dependencies, manifest.devDependencies]);
    if (installed.includes("postcss-loader")) return false;
    for (const name of lockfiles) {
      if ((await readText(join(dir, name)))?.includes("postcss-loader")) return false;
    }
  }
  return true;
}

/** Where a package manager keeps the names of all it installed. */
const lockfiles = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
];

/** What `doctor` says about a {@link BundlerConfig}. */
interface BundlerVerdict {
  code: 0 | 1;
  message: string;
  /** The lines to add by hand. */
  edit?: string;
  /** Said ahead of the verdict, and leaves its exit code alone. */
  note?: string;
  body: Record<string, unknown>;
}

/** The lines that put the list `tailess emit` writes beside Tailwind. */
const emitEdit =
  '  @import "tailwindcss";\n  @import "./tailess.css";\n\n' +
  "with the file written by `npx tailess emit --content src --out src/tailess.css`, in the " +
  "script that builds your CSS.";

/**
 * The PostCSS config a build finds above `cwd`, or `undefined`.
 *
 * postcss-loader searches up from the stylesheet to the home directory, Rsbuild up to the
 * workspace root, and Next.js to the file system's: a monorepo keeps one config at its
 * root, and every app's build runs it. Read only beside a bundler's config, when the
 * project has none of its own.
 */
export async function parentPostcss(
  cwd: string,
  names: readonly string[] = postcssNames,
): Promise<PostcssHost | undefined> {
  const home = resolve(homedir());
  for (let dir = dirname(resolve(cwd)); dir !== home; dir = dirname(dir)) {
    if (dirname(dir) === dir) return undefined;
    const found = await postcssIn(dir, names);
    if (found) return found;
  }
  return undefined;
}

/** The loader or plugin that compiles Tailwind itself among the `sources` of a config. */
const compilerIn = (sources: readonly string[]): string | undefined =>
  ["@tailwindcss/webpack", "@rsbuild/plugin-tailwindcss"].find((name) =>
    sources.some((source) => mentions(source, name)),
  );

/**
 * What to say beside a `tailess/postcss` that runs, where the bundler's config `file` loads
 * the `compiler` of {@link compilerIn} too. That runs where the order of the loaders puts it,
 * which only what the build wrote settles where no one list has both.
 */
const loaderNote = (file: string, compiler: string, source: string): string | undefined =>
  firstLoader(source) === "postcss"
    ? undefined
    : `[tailess] note: ${file} also loads ${compiler}, which compiles Tailwind itself: if ` +
      'it runs before postcss-loader, "tailess/postcss" is handed finished CSS and no ' +
      "variant class has a rule. `npx tailess check --dist` settles it from what the " +
      "build wrote.";

/**
 * How a {@link BundlerConfig} runs `tailess/postcss`, read the way a PostCSS config is:
 * ahead of `@tailwindcss/postcss`, after it, not at all, or through a local module this
 * could not read.
 *
 * `read` has the PostCSS config the build finds above the project, or is told to load. Its
 * plugins run first, ahead of any the bundler's config lists itself, so it decides unless it
 * leaves Tailwind to those: without reading it, an app in a monorepo wired at the root was
 * told that nothing here runs the plugin. One beside the bundler's config has been judged
 * by the caller. `idle` is one in the project's folder that the build never reads.
 */
async function bundlerVerdict(
  config: BundlerConfig,
  where: (file: string) => string,
  read: PostcssRead,
  idle: string,
): Promise<BundlerVerdict> {
  const file = where(config.file);
  const own = { host: config.host, file };
  const host: PostcssHost = { kind: "postcss", file: config.file, source: config.source };
  const parent = read.how === "beside" ? undefined : read.postcss;
  // Next.js and Angular list no PostCSS plugins of their own: only a config gives them any.
  const reading = config.lists === "" ? undefined : await readAs(host, "postcss");
  const compiler = compilerIn(reading?.sources ?? []);
  const compiles = compiler ? { compiles: compiler } : {};
  const loader = compiler ? loaderNote(file, compiler, config.source) : undefined;

  if (parent) {
    const above = await readAs(parent, "postcss");
    const at = where(parent.file);
    const found =
      read.how === "named"
        ? `${at}, the PostCSS config ${file} names,`
        : `${at}, the PostCSS config ${config.tool} finds above this directory,`;
    const through = { through: at };
    if (above.state === "wired") {
      return {
        code: 0,
        message: `[tailess] ${found} lists "tailess/postcss". Nothing to do.`,
        ...(loader ? { note: loader } : {}),
        body: { ...own, wired: true, ...through, ...compiles },
      };
    }
    if (above.state === "unknown") {
      return {
        code: 0,
        message:
          `[tailess] ${found} does not list "tailess/postcss" itself, and loads ` +
          `${above.unread}, which doctor could not follow. If that adds it, nothing is wrong; ` +
          "if it does not, no variant class on the page has CSS behind it:",
        edit: handEdit(parent),
        body: { ...own, wired: null, unread: above.unread, ...through },
      };
    }
    if (above.state === "misordered") {
      return {
        code: 1,
        message:
          `[tailess] ${found} lists "tailess/postcss" after "@tailwindcss/postcss", so ` +
          "Tailwind reads the candidate list before tailess has written it and no variant " +
          `class on the page has CSS behind it.${idle} Move it first:`,
        edit: handEdit(parent),
        body: { ...own, wired: false, order: "tailwind-first", ...through },
      };
    }
    // Tailwind compiled there runs ahead of anything listed here, and Next.js and Angular
    // read no other list: either way, that file is the one to add it to. Otherwise the list
    // here decides, after whatever that file runs.
    const tailwind = above.sources.some((source) => mentions(source, "@tailwindcss/postcss"));
    if (reading === undefined || tailwind) {
      return {
        code: 1,
        message:
          `[tailess] ${found} does not list "tailess/postcss", so no variant class on the ` +
          "page has CSS behind it — and nothing else reports that: the build succeeds and the " +
          `class attributes are correct.${idle} Add it to ${at}, ahead of "@tailwindcss/postcss":`,
        edit: handEdit(parent),
        body: { ...own, wired: false, ...through },
      };
    }
  }

  if (reading === undefined) {
    const pkg = await readPackage(dirname(config.file));
    const installed = [...keysOf(pkg.dependencies), ...keysOf(pkg.devDependencies)].includes(
      "@tailwindcss/postcss",
    );
    const angular = config.host === "angular";
    return {
      code: 1,
      message:
        `[tailess] ${file} is here but no ` +
        (angular
          ? ".postcssrc.json or postcss.config.json, and those are the only places Angular "
          : "postcss.config, and that is the only place Next.js ") +
        'reads PostCSS plugins from: "tailess/postcss" never runs, and no variant class on ' +
        `the page has CSS behind it.${idle} Create ` +
        (angular ? ".postcssrc.json" : "postcss.config.mjs") +
        (installed ? ":" : " (`npm install -D @tailwindcss/postcss` first):"),
      edit: angular
        ? '  {\n    "plugins": {\n      "tailess/postcss": {},\n' +
          '      "@tailwindcss/postcss": {}\n    }\n  }'
        : '  export default {\n    plugins: {\n      "tailess/postcss": {},\n' +
          '      "@tailwindcss/postcss": {},\n    },\n  };',
      body: { ...own, wired: false },
    };
  }

  const via = reading.via ? { via: where(reading.via) } : {};
  if (reading.state === "wired") {
    const tailwind = compiler ? undefined : tailwindNote(host, reading, where);
    const note = loader ?? tailwind;
    return {
      code: 0,
      message:
        `[tailess] ${file} lists "tailess/postcss" among its PostCSS plugins` +
        (reading.via ? ` through ${where(reading.via)}` : "") +
        ". Nothing to do.",
      ...(note ? { note } : {}),
      body: { ...own, wired: true, ...via, ...compiles, ...(tailwind ? { tailwind: false } : {}) },
    };
  }
  if (reading.state === "unknown") {
    return {
      code: 0,
      message:
        `[tailess] ${file} does not list "tailess/postcss" itself, and loads ` +
        `${reading.unread}, which doctor could not follow. If that adds it, nothing is wrong; ` +
        "if it does not, no variant class on the page has CSS behind it:",
      edit: handEdit(host),
      body: { ...own, wired: null, unread: reading.unread, ...compiles },
    };
  }
  if (reading.state === "misordered") {
    return {
      code: 1,
      message:
        `[tailess] ${where(reading.via ?? config.file)} lists "tailess/postcss" after ` +
        '"@tailwindcss/postcss", so Tailwind reads the candidate list before tailess has ' +
        "written it and no variant class on the page has CSS behind it. Move it first:",
      edit: handEdit(host),
      body: { ...own, wired: false, ...via, order: "tailwind-first" },
    };
  }
  const unseen =
    "no variant class on the page has CSS behind it — and nothing else reports that: the " +
    "build succeeds and the class attributes are correct.";
  if (compiler) {
    return {
      code: 1,
      message:
        `[tailess] ${file} compiles Tailwind with ${compiler} and runs no "tailess/postcss", ` +
        `so ${unseen}${idle} @import the stylesheet \`tailess emit\` writes, which works whatever ` +
        "compiles Tailwind and in whatever order:",
      edit: emitEdit,
      body: { ...own, wired: false, ...compiles },
    };
  }
  return {
    code: 1,
    message:
      `[tailess] ${file} does not list "tailess/postcss" among its PostCSS plugins, and no ` +
      `postcss.config ${read.how === "none" ? "is read" : "does"}, so ${unseen}${idle} Add it ahead of "@tailwindcss/postcss", in ` +
      `${config.lists}:`,
    edit: handEdit(host),
    body: { ...own, wired: false },
  };
}

/**
 * How webpack, Rspack, Rsbuild, Next.js or Angular runs `tailess/postcss` in `cwd`: what the
 * PostCSS plugins its config lists say, or those of a `postcss.config` above it.
 *
 * `host` is the `postcss.config` in `cwd` itself. postcss-loader runs its plugins and then
 * the config's own list, so with no more than `autoprefixer` in it, it decides nothing, and
 * an app whose `webpack.config` lists tailess and Tailwind was failed for it. Nor does it
 * where the build reads another, or none: see {@link postcssRead}. Then it is `idle` and
 * wires nothing, however right it looks to whoever put it there.
 *
 * `undefined` where the one in `cwd` does decide, and where there is none and no list names a
 * Tailwind compiler. `doctor` fails some of those too, a Next.js app with no `postcss.config`
 * for one, but Tailwind does not run there at all, and an app with no styles needs no gate to
 * say so.
 */
export async function readBundler(
  cwd: string,
  host: Exclude<Host, { kind: "vite" }>,
): Promise<{ file: string; state: Reading["state"]; idle?: Idle } | undefined> {
  const config = await bundlerConfig(cwd);
  if (config === undefined) return undefined;
  const { file, source, lists } = config;
  const beside = host.kind === "postcss" ? host : undefined;
  // A list that wires nothing and compiles no Tailwind either leaves it to the next.
  const answer = async (list: PostcssHost) => {
    const { state, sources } = await readAs(list, "postcss");
    const compiles = ["@tailwindcss/postcss", "@tailwindcss/webpack"].some((name) =>
      sources.some((text) => mentions(text, name)),
    );
    return state !== "unwired" || compiles ? { file, state } : undefined;
  };
  const { postcss, how, why } = await postcssRead(config, cwd, beside);
  const said = postcss && (await answer(postcss));
  if (said && how === "beside") return undefined;
  const idle = host.kind === "unknown" ? host.idle : why ? { file: host.file, why } : undefined;
  const own = lists === "" ? undefined : await answer({ kind: "postcss", file, source });
  const found = said ?? own ?? (idle && { file: idle.file, state: "unwired" as const });
  return found && { ...found, ...(idle ? { idle } : {}) };
}

/** What a failing verdict adds about a PostCSS config that is here and no build reads. */
export const idleNote = (idle: Idle | undefined, where: (file: string) => string): string =>
  idle === undefined ? "" : ` ${where(idle.file)} is never read: ${idle.why}.`;

/** True where the config of a bundler beside a `postcss.config` is the one to go by. */
async function bundlerDecides(cwd: string, host: Host): Promise<boolean> {
  if (host.kind !== "postcss") return false;
  const config = await bundlerConfig(cwd);
  if (config === undefined) return false;
  if ((await postcssRead(config, cwd, host)).how !== "beside") return true;
  const { state = "unwired" } = (await readBundler(cwd, host)) ?? {};
  // Where neither lists tailess, the `postcss.config` is the one `init` can add it to.
  return state !== "unwired";
}

/** What both `doctor` and `init` say of a build no plugin works in, and answer as `--json`. */
interface Verdict {
  message: string;
  edit: string;
  body: Record<string, unknown>;
}

/** The verdict on a rule that has `@tailwindcss/webpack` run ahead of postcss-loader. */
function loaderVerdict({ file, plugin }: TailwindFirst, where: (file: string) => string): Verdict {
  const config = where(file);
  return {
    message:
      `[tailess] ${config} lists ${plugin} after postcss-loader, and loaders run from the last ` +
      'to the first: Tailwind has compiled the stylesheet before "tailess/postcss" can hand it ' +
      "a class, and no variant class on the page has CSS behind it. Put it in front of " +
      'postcss-loader, whose PostCSS config has to list "tailess/postcss":',
    edit:
      `  use: [..., "${plugin}", "postcss-loader"]\n\n` +
      "Or leave it there and @import the stylesheet `tailess emit` writes.",
    body: {
      host: basename(file).startsWith("rspack") ? "rspack" : "webpack",
      file: config,
      wired: false,
      compiles: plugin,
    },
  };
}

/**
 * The verdict on what compiles Tailwind before PostCSS runs in `cwd`, or `undefined` when
 * nothing does — or when a Tailwind entry imports what `tailess emit` writes, which works
 * beside it. `emitted` finds that out once, for both commands.
 */
async function tailwindFirstVerdict(
  cwd: string,
  host: Host,
  where: (file: string) => string,
  emitted: () => Promise<EmittedList | undefined>,
): Promise<Verdict | undefined> {
  const first = await tailwindFirst(cwd);
  if (first === undefined || (await emitted()) !== undefined) return undefined;
  if (first.call === undefined) return loaderVerdict(first, where);
  const postcss = host.kind === "postcss" ? host : host.kind === "vite" ? host.postcss : undefined;
  const wired = postcss !== undefined && (await readAs(postcss, "postcss")).state === "wired";
  const pkg = await readPackage(cwd);
  const installed = [...keysOf(pkg.dependencies), ...keysOf(pkg.devDependencies)].includes(
    "@tailwindcss/postcss",
  );
  const config = where(first.file);
  const message =
    `[tailess] ${config} compiles Tailwind with ${first.plugin}, which runs before PostCSS, ` +
    (wired
      ? `so "tailess/postcss" in ${where((postcss as PostcssHost).file)} only ever sees CSS ` +
        "Tailwind has already compiled"
      : 'so "tailess/postcss" cannot hand Tailwind its list') +
    ", and no variant class on the page has CSS behind it. Compile Tailwind through PostCSS " +
    `instead: remove ${first.call}() from ${config}` +
    (postcss
      ? `. Rsbuild reads ${where(postcss.file)} on its own, and "@tailwindcss/postcss" there ` +
        "then compiles Tailwind after tailess has written its list"
      : ", and add a postcss.config.mjs, which Rsbuild reads on its own") +
    (installed ? ":" : " (`npm install -D @tailwindcss/postcss` first):");
  const edit =
    (postcss
      ? handEdit(postcss)
      : '  export default {\n    plugins: {\n      "tailess/postcss": {},\n      "@tailwindcss/postcss": {},\n    },\n  };') +
    "\n\nOr keep the plugin and @import the stylesheet `tailess emit` writes.";
  return {
    message,
    edit,
    body: {
      host: "rsbuild",
      file: config,
      wired: false,
      compiles: first.plugin,
      ...(postcss ? { through: where(postcss.file) } : {}),
    },
  };
}

/**
 * The verdict on a project whose stylesheets Tailwind's CLI alone compiles, and that imports
 * no list of tailess's.
 *
 * The CLI runs no plugin and reads no config. A `postcss.config` left from v3, whose CLI did
 * read one, passed for the wiring of such a build, and `init` offered to write one into it.
 */
async function cliVerdict(
  { stylesheet, script, dir }: CliBuild,
  host: Host,
  where: (file: string) => string,
): Promise<Verdict> {
  const sheet = where(stylesheet);
  const reading = host.kind === "unknown" ? undefined : await readWiring(host);
  const plugin =
    host.kind === "unknown" || reading === undefined
      ? undefined
      : reading.state === "postcss"
        ? `"tailess/postcss" in ${where(reading.through ?? host.file)}`
        : reading.state === "wired"
          ? `${host.kind === "vite" ? "tailess()" : '"tailess/postcss"'} in ${where(host.file)}`
          : undefined;
  // As the script sees them: one at a monorepo's root compiles the stylesheet of a package.
  const from = (path: string): string => relative(dir, path).split(sep).join("/");
  const home = from((await packageOf(stylesheet)) ?? dir);
  const emit = [
    "tailess emit",
    ...(home === "" || home.startsWith("..") ? [] : ["--content", home]),
    "--out",
    from(join(dirname(stylesheet), "tailess.css")),
  ].map((word, i) => (i > 0 && /\s/.test(word) ? `"${word}"` : word));
  return {
    message:
      `[tailess] the "${script}" script compiles ${sheet} with Tailwind's CLI, which runs no ` +
      "plugin and reads no PostCSS config" +
      (plugin ? `: ${plugin} never sees it, and no ` : ", so no ") +
      "variant class on the page has CSS behind it — and nothing else reports that: the " +
      "build succeeds and the class attributes are correct. Have `tailess emit` write them " +
      `to a file first, in the same script, and @import it beside Tailwind in ${sheet}:`,
    edit:
      `  ${emit.join(" ")}\n\n  @import "tailwindcss";\n  @import "./tailess.css";\n\n` +
      `If something else compiles ${sheet} where this cannot see it, \`npx tailess check ` +
      "--dist` settles it from what the build wrote.",
    body: {
      ...(host.kind === "unknown" ? {} : { host: host.kind, file: where(host.file) }),
      wired: false,
      compiles: "@tailwindcss/cli",
      script,
      stylesheet: sheet,
    },
  };
}

/**
 * What there is to say of a build in `cwd` that no plugin of tailess's reaches, before any
 * config is read as wiring: a correct one makes no difference there. It is a `verdict`, or the
 * `list` that such a build takes the classes from. Neither is there where a plugin may run.
 */
async function withoutPlugin(
  cwd: string,
  host: Host,
  where: (file: string) => string,
  { emitted, onlyCli }: ReturnType<typeof stylesheetsOf>,
): Promise<{ verdict?: Verdict; list?: EmittedList }> {
  const first = await tailwindFirstVerdict(cwd, host, where, emitted);
  if (first) return { verdict: first };
  const cli = await onlyCli();
  if (cli === undefined) return {};
  const list = await emitted();
  return list ? { list } : { verdict: await cliVerdict(cli, host, where) };
}

/** What `init` would write, or `null` when there is nothing to change. */
export interface Edit {
  file: string;
  before: string;
  after: string;
}

/** The `plugins: [...]` array a plugin is added to the front of. */
const pluginsArray = /\bplugins\s*:\s*\[/;
/** The `plugins: { ... }` object a PostCSS plugin is added to the front of. */
const pluginsObject = /\bplugins\s*:\s*\{/;

/**
 * Where a top-level `import` statement starts: at the start of a line. `import(` and
 * `import.meta` are excluded: those are expressions, and can be anywhere.
 */
const importStart = /^[ \t]*import\b(?!\s*[.(])/gm;
/**
 * What may stand between `import` and its module specifier: nothing (a side-effect
 * import), a clause ending in `from`, or TypeScript's `x = require(`. Anything else —
 * `import type Alias = A.B` — has no specifier, and the next quote belongs to someone else.
 */
const importClause = /^(?:\s*|[\s\w$,{}*]*\bfrom\s*|\s*(?:type\s+)?[\w$]+\s*=\s*require\s*\(\s*)$/;

/**
 * Where the top-level import that starts at `from` ends, or -1 when it cannot be read.
 *
 * Walked rather than matched, because the specifier is not always the end: `import pkg
 * from "./package.json" with { type: "json" }` carries an attributes clause after it,
 * `import path = require("node:path")` a closing parenthesis, and splicing at the
 * specifier cut both statements in two. Multi-line imports are what a formatter produces
 * past its print width, so the specifier is found across lines rather than on the first.
 */
function importEnd(masked: string, from: number): number {
  const open = masked.slice(from).search(/["']/);
  if (open === -1 || !importClause.test(masked.slice(from, from + open))) return -1;
  const close = masked.indexOf(masked[from + open] as string, from + open + 1);
  if (close === -1) return -1;
  let end = close + 1;
  for (const tail of [/^[ \t]*\)/, /^\s*(?:with|assert)\s*\{[^}]*\}/, /^[ \t]*;/]) {
    const found = tail.exec(masked.slice(end));
    if (found) end += found[0].length;
  }
  return end;
}

/** Splice `text` into `source` at `at`. */
function insertAt(source: string, at: number, text: string): string {
  return source.slice(0, at) + text + source.slice(at);
}

/**
 * `source` with `text` added as the first entry of the list opened just before `at`,
 * laid out like the entries already there: on a line of its own at their indent when
 * they are one per line, inline otherwise. A fixed four-space line in a tab-indented
 * file, and `tailess(), ` trailing the `[` of a multi-line array, were diff noise in
 * exactly the edit people read before accepting it.
 */
function firstEntry(
  source: string,
  masked: string,
  at: number,
  close: string,
  text: string,
  eol: string,
): string {
  const rest = masked.slice(at);
  const pad = (/^[ \t]*/.exec(rest) as RegExpExecArray)[0].length;
  if (rest.slice(pad).startsWith(close)) {
    // Empty: `{ "tailess/postcss": {} }` and `[tailess()]`.
    const filled = close === "}" ? ` ${text} ` : text;
    return source.slice(0, at) + filled + source.slice(at + pad);
  }
  const next = /^[ \t]*\r?\n(?:[ \t]*\r?\n)*([ \t]*)(\S)/.exec(rest);
  if (!next) return insertAt(source, at + pad, `${text}, `);
  if (next[2] === close) return insertAt(source, at, text);
  return insertAt(source, at + pad, `${eol}${next[1]}${text},`);
}

/**
 * How the file writes its code, so an added line reads like its neighbours: the quote
 * its imports use, and whether its statements end in a semicolon.
 */
function styleOf(masked: string): { quote: string; semi: string } {
  const quote = /(?:\bfrom|^[ \t]*import|\brequire\s*\()\s*(["'])/m.exec(masked)?.[1] ?? '"';
  const semi = /;[ \t]*(?:\r?\n|$)/.test(masked) || !/\S/.test(masked) ? ";" : "";
  return { quote, semi };
}

/**
 * Where a new top-level import can go: after the last existing one, or — when there is
 * none — in front of the first real token, which leaves a leading comment or a
 * `/// <reference>` where it has to stay.
 */
function importInsertPoint(masked: string): number {
  let end = -1;
  for (const match of masked.matchAll(importStart)) {
    end = Math.max(end, importEnd(masked, (match.index ?? 0) + match[0].length));
  }
  return end !== -1 ? end : firstToken(masked);
}

/** The first real token, past a BOM, leading comments and a `"use strict"` directive. */
function firstToken(masked: string): number {
  const directive = /^\s*(["'])use strict\1[ \t]*;?/.exec(masked);
  if (directive) return directive[0].length;
  const at = masked.search(/\S/);
  return at === -1 ? masked.length : at;
}

/** A top-level `const x = require("…")` line — what a CommonJS config imports with. */
const topLevelRequire =
  /^[ \t]*(?:const|let|var)\s+[^=;\n]+=\s*require\s*\(\s*["'][^"'\n]*["']\s*\)[^;\n]*;?/gm;

/** Where a new `require` line goes: after the last one, or at the first real token. */
function requireInsertPoint(masked: string): number {
  let end = -1;
  for (const match of masked.matchAll(topLevelRequire)) end = (match.index ?? 0) + match[0].length;
  return end !== -1 ? end : firstToken(masked);
}

/** An ESM statement at the start of a line — what makes a `.js` config a module. */
const esmSyntax = /^[ \t]*(?:import\b(?!\s*[.(])|export\b)/m;

/**
 * True when the config is CommonJS, so an `import` statement cannot go in it.
 *
 * A `.cjs` file always is. A `.js`, `.ts` or `.cts` one is when it has no ESM statement
 * and uses `require` or `module.exports` — the README documents that shape, and an
 * `import` prepended to it stopped Vite loading the config at all.
 */
function isCommonJs(file: string, masked: string): boolean {
  if (/\.cjs$/.test(file)) return true;
  if (/\.m[jt]s$/.test(file)) return false;
  return !esmSyntax.test(masked) && /\brequire\s*\(|\bmodule\.exports\b/.test(masked);
}

/**
 * The edit that wires the plugin in, or `null` when it cannot be written safely.
 *
 * Deliberately narrow: it inserts into a `plugins: [` array and a `plugins: {` object,
 * and gives up on anything else rather than guessing at a config it does not recognise.
 * A wrong edit to a build config is worse than no edit, and `doctor` still says what to
 * do by hand.
 *
 * Every position is found in {@link maskLiterals} of the source and spliced into the raw
 * text at that index, so a `plugins: [` inside a comment is neither edited nor counted.
 * The result is then read back with {@link wiring}: an edit that does not actually wire
 * the plugin in is not returned at all, however plausible its diff looks.
 */
export function planEdit(host: Host): Edit | null {
  // A plugin listed after Tailwind's is not one to add a second copy of: that is a reorder,
  // which `doctor` describes rather than this guessing at where the entry ends.
  if (host.kind === "unknown") return null;
  // A framework's own config and a JSON or YAML one are read, never written: their
  // shapes are not the two this edits, and a wrong edit is worse than none.
  if ((host.kind === "vite" && host.framework) || (host.kind === "postcss" && host.data)) {
    return null;
  }
  const kind = pluginFor(basename(host.file));
  if (kind !== host.kind || wiring(host.source, kind) !== "unwired") return null;

  const masked = maskLiterals(host.source);
  const blank = maskLiterals(host.source, true);
  // Match the file rather than forcing `\n` into it: a CRLF config edited with a bare
  // newline is left with mixed line endings, which every diff downstream then shows.
  const eol = host.source.includes("\r\n") ? "\r\n" : "\n";
  // Only the config's own lists. With `plugins` held in a variable, the one literal left
  // was `build.rollupOptions.plugins` or `css.postcss.plugins`, and writing there either
  // lost every variant class in dev with nothing printed or failed the build.
  const lists = (pattern: RegExp) =>
    [...masked.matchAll(new RegExp(pattern.source, "g"))].filter(
      (match) => !insideOption(blank, match.index ?? 0),
    );
  const entry = (listAt: number, close: string, text: string) =>
    firstEntry(host.source, masked, listAt, close, text, eol);
  const { quote } = styleOf(masked);
  /** The quote the list's own string entries use, or the file's. */
  const quoteIn = (listAt: number) => /^\s*(["'])/.exec(masked.slice(listAt))?.[1] ?? quote;
  // An import left behind by a deleted call is the commonest unwired shape there is, and
  // adding a second one declared the same name twice: a config that no longer parses,
  // written after `doctor` recommended it. The binding that is there is reused, and a
  // `tailess` that is already something else is not declared a second time.
  const nameFor = (specifier: string) => {
    const bound = nameOf(host.source, specifier);
    if (bound) return { name: bound, bound: true };
    const taken = new RegExp(`${itself}tailess\\b`).test(blank);
    return taken ? undefined : { name: "tailess", bound: false };
  };
  let after: string | null;

  if (host.kind === "vite") {
    const found = lists(pluginsArray);
    const list = found.length === 1 ? found[0] : undefined;
    const binding = nameFor("tailess/vite");
    if (!list || !binding) return null;
    // Later position first, so the earlier index is still valid when it is used.
    const listAt = (list.index ?? 0) + list[0].length;
    after = entry(listAt, "]", `${binding.name}()`);
    if (!binding.bound) after = withImport(after, masked, host.file, eol, "tailess/vite", listAt);
  } else {
    // PostCSS: order matters, so tailess goes first — it has to write the candidate list
    // before Tailwind reads it.
    const found = [...lists(pluginsObject), ...lists(pluginsArray)];
    // A `"tailess/postcss": false` already there wins over a key added in front of it —
    // the later duplicate is the one an object literal keeps — so the plugin would stay
    // off after an edit that read as wiring it.
    if (found.length !== 1 || /["']tailess\/postcss["']\s*:\s*false\b/.test(masked)) return null;
    const list = found[0] as RegExpMatchArray;
    const listAt = (list.index ?? 0) + list[0].length;
    const q = quoteIn(listAt);
    if (list[0].endsWith("{")) {
      after = entry(listAt, "}", `${q}tailess/postcss${q}: {}`);
    } else {
      // An array holds strings for Next.js and plugin instances for postcss-load-config,
      // and each loader rejects the other's: a string put in front of
      // `require("@tailwindcss/postcss")()` is "Invalid PostCSS Plugin found at:
      // plugins[0]". The entries already there say which one reads it; an empty array
      // says nothing, so it is left alone.
      const head = masked.slice(listAt).trimStart();
      if (/^["']/.test(head)) after = entry(listAt, "]", `${q}tailess/postcss${q}`);
      else if (!/^[\w$]/.test(head)) return null;
      else if (isCommonJs(host.file, masked)) {
        after = entry(listAt, "]", `require(${quote}tailess/postcss${quote})()`);
      } else {
        const binding = nameFor("tailess/postcss");
        if (!binding) return null;
        after = entry(listAt, "]", `${binding.name}()`);
        if (!binding.bound) {
          after = withImport(after, masked, host.file, eol, "tailess/postcss", listAt);
        }
      }
    }
  }

  // The point of the command is a config that works afterwards. Anything less is a hand
  // edit `doctor` describes, not a file this writes.
  if (after === null || wiring(after, host.kind) !== "wired") return null;
  return { file: host.file, before: host.source, after };
}

/**
 * `after` with `import tailess from "<specifier>"` added — or the `require` line, in a
 * CommonJS config — or `null` when the only place for it is past `limit`, the list entry
 * that uses it.
 */
function withImport(
  after: string,
  masked: string,
  file: string,
  eol: string,
  specifier: string,
  limit: number,
): string | null {
  const cjs = isCommonJs(file, masked);
  const at = cjs ? requireInsertPoint(masked) : importInsertPoint(masked);
  if (at > limit) return null;
  const { quote, semi } = styleOf(masked);
  const statement = cjs
    ? `const tailess = require(${quote}${specifier}${quote})${semi}`
    : `import tailess from ${quote}${specifier}${quote}${semi}`;
  // Leading, when nothing but trivia precedes the insertion point; trailing otherwise, so
  // the new line follows the import it is placed after rather than splitting it.
  const text = masked.slice(0, at).trim() === "" ? `${statement}${eol}` : `${eol}${statement}`;
  return insertAt(after, at, text);
}

/** Parse `text` as the file `file`, answering with the first syntax error or `null`. */
type Parse = (file: string, text: string) => Promise<string | null>;

/**
 * The parser of the Vite this project has, or `undefined` when it has none.
 *
 * The project's own, because that is the one that will load the config: Vite 8 ships
 * oxc's `parseSync`, which reads TypeScript, and Vite 5–7 ship `transformWithEsbuild`.
 * The ESM entry is imported rather than resolved with `require`, which in Vite 5 picks
 * the CJS build and prints its deprecation notice into the command's output.
 */
async function hostParser(cwd: string): Promise<Parse | undefined> {
  let entry: string;
  try {
    const manifest = createRequire(join(cwd, "_")).resolve("vite/package.json");
    const pkg = JSON.parse(await readFile(manifest, "utf8")) as {
      exports?: { "."?: string | { import?: string | { default?: string } } };
      module?: string;
      main?: string;
    };
    const dot = pkg.exports?.["."];
    const esm = typeof dot === "string" ? dot : dot?.import;
    const path = (typeof esm === "string" ? esm : esm?.default) ?? pkg.module ?? pkg.main;
    if (!path) return undefined;
    entry = join(dirname(manifest), path);
  } catch {
    return undefined;
  }
  const vite = (await import(pathToFileURL(entry).href).catch(() => undefined)) as
    | {
        parseSync?: (file: string, text: string) => { errors?: { message?: string }[] };
        transformWithEsbuild?: (text: string, file: string) => Promise<unknown>;
      }
    | undefined;
  const { parseSync, transformWithEsbuild } = vite ?? {};
  if (typeof parseSync === "function") {
    return async (file, text) => {
      const error = parseSync(file, text).errors?.[0];
      return error ? (error.message ?? "syntax error") : null;
    };
  }
  if (typeof transformWithEsbuild === "function") {
    return (file, text) =>
      transformWithEsbuild(text, file).then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
  }
  return undefined;
}

/**
 * Why `edit` must not be written, or `undefined` when nothing says so.
 *
 * Every edit this command has ever written wrongly was one its own text matching
 * thought was fine, so the result is parsed as well, where the project has a parser to
 * do it with. Only a config that parsed *before* the edit and does not after is refused:
 * a parser that cannot read the original — an older Vite, a syntax it predates — has
 * nothing to say about the edit, and blocking on it would refuse working configs.
 */
export async function checkEdit(edit: Edit, cwd: string): Promise<string | undefined> {
  const parse = await hostParser(cwd);
  if (!parse) return undefined;
  const broken = await parse(edit.file, edit.after);
  if (broken === null || (await parse(edit.file, edit.before)) !== null) return undefined;
  return broken;
}

/**
 * The lines that change, for showing before writing.
 *
 * A shortest-edit-script walk rather than a running index: a *modified* line throws the
 * two sides out of step, and a naive comparison then reports every line after it as
 * new. Showing a wrong diff and then editing someone's build config on the strength of
 * it is worse than not offering the command.
 *
 * Myers' algorithm, which costs time in the size of the *change* rather than of the file:
 * the full longest-common-subsequence table it replaced was (lines + 1)² numbers, took
 * 6.7 s on a 10,000-line config and ran out of memory at 30,000 — with `--json` printing
 * nothing at all. An edit this command writes changes three lines.
 */
export function diffOf(edit: Edit): string {
  const before = edit.before.split("\n");
  const after = edit.after.split("\n");
  // The unchanged ends need no search, and trimming them makes the rest small.
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  return shortestEdit(a, b)
    .map(([op, line]) => `${op} ${line}`)
    .join("\n");
}

/** The fewest `-`/`+` lines that turn `a` into `b`, in order. */
function shortestEdit(a: string[], b: string[]): [op: "-" | "+", line: string][] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  // Past this many changes the search's memory grows as its square; a diff that large is
  // not one of this command's edits, and listing both sides whole is still correct.
  const limit = 2000;
  const v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= Math.min(max, limit) && found === -1; d += 1) {
    trace.push(v.slice(max - d, max + d + 1));
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (v[max + k - 1] as number) < (v[max + k + 1] as number));
      let x = down ? (v[max + k + 1] as number) : (v[max + k - 1] as number) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[max + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found === -1) {
    return [
      ...a.map((line): ["-", string] => ["-", line]),
      ...b.map((line): ["+", string] => ["+", line]),
    ];
  }

  const edits: [op: "-" | "+", line: string][] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d -= 1) {
    const window = trace[d] as Int32Array;
    const at = (k: number) => window[k + d] as number;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const previous = down ? k + 1 : k - 1;
    x = at(previous);
    y = x - previous;
    edits.push(down ? ["+", b[y] as string] : ["-", a[x] as string]);
  }
  return edits.reverse();
}

/** What to call a file for someone in `cwd`. A package goes by the name it is imported by. */
const placeFrom =
  (cwd: string) =>
  (file: string): string =>
    isAbsolute(file) ? (relative(cwd, file) || file).split(sep).join("/") : file;

/**
 * `tailess doctor` — read the project and say what it needs.
 *
 * `json` is honoured here for the same reason it is on `check`: `--help` lists it in the
 * shared option block and annotates the command-scoped flags, so its silence on the other
 * two read as "applies to all four" — and a CI job wiring `doctor --json` got prose on
 * stderr and an empty stdout, with nothing saying the flag had been ignored.
 */
export async function runDoctor(cwd: string, json = false): Promise<number> {
  const host = await findHost(cwd);
  const where = placeFrom(cwd);
  const say = (message: string, error = false) => {
    if (json) return;
    if (error) console.error(asRunHere(message));
    else console.log(asRunHere(message));
  };
  const done = (code: number, body: Record<string, unknown>): number => {
    if (json) console.log(jsonResult("doctor", code, body));
    return code;
  };
  const css = stylesheetsOf(cwd);
  const config = host.kind === "unknown" ? {} : { host: host.kind, file: where(host.file) };
  const onEmitRoute = (list: EmittedList, body: Record<string, unknown> = {}): number => {
    say(emitNote(list, where));
    return done(0, { ...body, wired: false, emitted: emittedBody(list, where) });
  };

  const without = await withoutPlugin(cwd, host, where, css);
  if (without.list) return onEmitRoute(without.list, config);
  if (without.verdict) {
    say(without.verdict.message, true);
    say(`\n${without.verdict.edit}`, true);
    return done(1, without.verdict.body);
  }

  if (host.kind === "unknown" || (await bundlerDecides(cwd, host))) {
    const list = await css.emitted();
    if (list) return onEmitRoute(list);
    const own = host.kind === "postcss" ? host : undefined;
    const bundler = await bundlerConfig(cwd);
    if (bundler) {
      const read = await postcssRead(bundler, cwd, own);
      const { why } = read;
      const idle = host.kind === "unknown" ? host.idle : why ? { file: host.file, why } : undefined;
      const verdict = await bundlerVerdict(bundler, where, read, idleNote(idle, where));
      if (verdict.note) say(verdict.note, true);
      say(verdict.message, verdict.code !== 0 || verdict.edit !== undefined);
      if (verdict.edit) say(`\n${verdict.edit}`, true);
      return done(verdict.code, verdict.body);
    }
    say(
      "[tailess] no build config here that doctor reads — a vite.config, a postcss.config, " +
        "or a webpack, Rspack, Rsbuild or Next.js config — so there is nothing to wire the " +
        "plugin into. Run this from the directory that holds yours: in a monorepo that is " +
        "the app, not the root. A build that runs no plugin, such as Tailwind's CLI, gets " +
        "the class list from the stylesheet `tailess emit` writes, imported beside Tailwind." +
        idleNote(host.kind === "unknown" ? host.idle : undefined, where),
      true,
    );
    return done(2, { error: "no-config" });
  }

  const reading = await readWiring(host);
  const { state } = reading;
  // The list in the stylesheet reaches Tailwind whatever the config does, so a config
  // without the plugin is no failure — and a Vite one compiling with `@tailwindcss/vite`
  // is the route working as written.
  if (state !== "wired" && state !== "postcss") {
    const list = await css.emitted();
    if (list) return onEmitRoute(list, config);
  }
  const bundler = host.kind === "postcss" ? await bundlerConfig(cwd) : undefined;
  const compiler = bundler && compilerIn([bundler.source]);
  const tailwind = compiler ? undefined : tailwindNote(host, reading, where);
  const note = compiler ? loaderNote(where(bundler.file), compiler, bundler.source) : tailwind;
  if (note) say(note, true);
  const extra = tailwind ? { tailwind: false } : compiler ? { compiles: compiler } : {};

  if (state === "wired") {
    const via = reading.via ? ` through ${where(reading.via)}` : "";
    say(`[tailess] ${where(host.file)} calls the plugin${via}. Nothing to do.`);
    return done(0, {
      host: host.kind,
      file: where(host.file),
      wired: true,
      ...(reading.via ? { via: where(reading.via) } : {}),
      ...extra,
    });
  }

  const through = reading.through ? { through: where(reading.through) } : {};

  if (state === "postcss") {
    // Every build has its classes, so failing this failed a working build: the reason a
    // Vite project wired this way used to be read as a PostCSS one. What it misses is a
    // file created while the dev server runs, which only the Vite plugin follows.
    const runs = where(reading.via ?? reading.through ?? host.file);
    // A module the Vite config imports may call `tailess()` already, and a second call is
    // not an edit to make on a guess.
    const { unread } = reading;
    const plan = unread ? null : planEdit(host);
    say(
      `[tailess] ${runs} runs "tailess/postcss", so every build has its classes. Vite's dev ` +
        "server, though, does not rebuild the stylesheet for a file created after it was " +
        "built: a variant class in a new file has no CSS until another source file is saved. " +
        (unread
          ? `${where(host.file)} loads ${unread}, which doctor could not follow. If that adds ` +
            "the Vite plugin, new files have their CSS too; if it does not, add it:"
          : `The Vite plugin in ${where(host.file)} follows new files too, and ` +
            '"tailess/postcss" can stay beside it.'),
      true,
    );
    if (!unread) {
      say(
        plan
          ? "\nRun `npx tailess init` to add it, or add it by hand:"
          : "\nThis config is not one `tailess init` can edit safely. Add it by hand:",
        true,
      );
    }
    say(`\n${handEdit(host)}`, true);
    return done(0, {
      host: host.kind,
      file: where(host.file),
      wired: true,
      via: runs,
      ...through,
      newFiles: unread ? null : false,
      ...(unread ? { unread } : {}),
      fixable: plan !== null,
      ...extra,
    });
  }

  if (state === "unknown") {
    // A plugin list built in a shared preset is the shape every monorepo has, and failing
    // it failed a working build — `check` abstains on the same shape. This says what it
    // could not follow, rather than guessing either way.
    say(
      reading.through
        ? `[tailess] ${where(host.file)} does not call the plugin, and ` +
            `${where(reading.through)}, where Tailwind comes from, loads ${reading.unread}, ` +
            'which doctor could not follow. If that adds "tailess/postcss", every build has its ' +
            "classes but a file created while the dev server runs does not; if it does not, " +
            "no variant class on the page has CSS behind it. The Vite plugin covers both:"
        : `[tailess] ${where(host.file)} does not call the plugin itself, and loads ` +
            `${reading.unread}, which doctor could not follow. If that adds it, nothing is ` +
            "wrong; if it does not, no variant class on the page has CSS behind it:",
      true,
    );
    say(`\n${handEdit(host)}`, true);
    return done(0, {
      host: host.kind,
      file: where(host.file),
      wired: null,
      unread: reading.unread,
      ...through,
      ...extra,
    });
  }

  if (state === "misordered") {
    // The ordering rule is the one this command prints for an unwired config, so passing
    // a config that breaks it contradicted its own advice — and the build only says so in
    // a log line nobody reads. On Vite the plugin that fixes it is the Vite one, which
    // runs before PostCSS, so the order stops mattering — and `init` can write that.
    const plan = reading.through ? planEdit(host) : null;
    say(
      `[tailess] ${where(reading.through ?? host.file)} lists "tailess/postcss" after ` +
        '"@tailwindcss/postcss", so Tailwind reads the candidate list before tailess has ' +
        "written it and no variant class on the page has CSS behind it. " +
        (reading.through
          ? `Add the Vite plugin to ${where(host.file)} instead: it runs before PostCSS, so the ` +
            "order stops mattering, and it follows new files in dev as well:"
          : "Move it first:"),
      true,
    );
    say(`\n${handEdit(host)}`, true);
    return done(1, {
      host: host.kind,
      file: where(host.file),
      wired: false,
      ...through,
      order: "tailwind-first",
      fixable: plan !== null,
    });
  }

  const plan = planEdit(host);
  const fallback = plan ? null : fallbackEdit(host);
  const served = host.kind === "vite" && viteCalls(configOf(host.source));
  say(
    `[tailess] ${where(host.file)} ` +
      (served
        ? 'calls the plugin with `apply: "serve"`, which leaves it out of a build'
        : "does not call the plugin") +
      ", so no variant class on the page has CSS behind it — and nothing else reports that: " +
      "the build succeeds and the class attributes are correct." +
      idleNote(host.kind === "vite" ? host.idle : undefined, where),
    true,
  );
  say(
    plan
      ? "\nRun `npx tailess init` to add it, or add it by hand:"
      : fallback
        ? `\n\`tailess init\` cannot add it to ${where(host.file)} safely. It adds ` +
          `"tailess/postcss" to ${where(fallback.file)} instead, which gives every build its ` +
          "classes; a file created while the dev server runs then waits for another save. " +
          "Run `npx tailess init` for that, or add the Vite plugin by hand:"
        : "\nThis config is not one `tailess init` can edit safely. Add it by hand:",
    true,
  );
  say(`\n${handEdit(host)}`, true);
  return done(1, {
    host: host.kind,
    file: where(host.file),
    wired: false,
    fixable: plan !== null || fallback !== null,
    ...extra,
  });
}

/**
 * What `init` writes when it cannot add `tailess()` to a Vite config that gets Tailwind
 * from a `postcss.config` of its own: `tailess/postcss` there, ahead of Tailwind's. Every
 * build has its classes, and only a file created while the dev server runs waits for
 * another save — where a config `init` cannot edit had no edit at all. A framework's
 * config is left to its own key: Nuxt reads no `postcss.config`.
 */
function fallbackEdit(host: Exclude<Host, { kind: "unknown" }>): Edit | null {
  if (host.kind !== "vite" || host.framework || host.postcss === undefined) return null;
  // One of another folder is other projects' as well, and one init reads and leaves alone.
  const { file } = host.postcss;
  return file === host.file || dirname(file) !== dirname(host.file) ? null : planEdit(host.postcss);
}

/** Why `init` does not edit `host`, as the rest of a sentence that names it. */
function notEditable(host: Exclude<Host, { kind: "unknown" }>): string {
  if (host.kind === "vite" && host.framework) {
    return `is ${host.framework}'s own config, which init reads but does not edit`;
  }
  return host.kind === "postcss" && host.data
    ? "is data rather than code, which init reads but does not edit"
    : "has no plugins list this can edit safely";
}

/** What {@link readWiring} found, and — when it followed an import — where. */
export interface Reading {
  /**
   * `"postcss"`: a Vite project that does not call `tailess/vite`, but gets Tailwind from
   * a PostCSS config that wires `tailess/postcss` ahead of it. Every build has its
   * classes; a file created while the dev server runs does not, until another is saved.
   */
  state: Wiring | "unknown" | "postcss";
  /**
   * What the plugin was found in, when not the config itself: the path of a module of the
   * project's, or the name a package is imported by.
   */
  via?: string;
  /**
   * The first import of the config that could not be read, or followed to the end, when that
   * left it undecided — or, for `"postcss"`, left open whether the Vite config calls
   * `tailess()` as well.
   */
  unread?: string;
  /**
   * The PostCSS config a Vite project gets Tailwind from, when the answer came from
   * there: `"postcss"`, or `"misordered"` and `"unknown"` about `tailess/postcss` in it.
   */
  through?: string;
  /** The code that was read, for questions about the whole config. */
  sources: string[];
}

/**
 * How `host` wires the plugin, following what it takes from other modules.
 *
 * Reading one file answered "not wired" for a plugin list built in `./vite.shared.ts` —
 * a working build, failed, and `init` then registered the plugin a second time. It did the
 * same for one that a package has, as the apps of a company or a monorepo share theirs. A
 * module that does not wire it either leaves the answer "unwired". One that cannot be found
 * or read, or has the plugin under a key of its own, leaves it "unknown", which `doctor` says
 * rather than guessing at.
 *
 * A Vite project that gets Tailwind from PostCSS needs the Vite plugin too, but one wired
 * with `tailess/postcss` — the README's advice until that missed new files — builds every
 * class. When the Vite config does not call `tailess()`, the PostCSS config is read for
 * that, and a wired one answers `"postcss"` rather than failing a working build — also
 * when the Vite config imports a module this cannot read, which leaves open only whether
 * new files are followed too.
 */
export async function readWiring(host: Exclude<Host, { kind: "unknown" }>): Promise<Reading> {
  const own = await readAs(host, host.kind);
  if (host.kind !== "vite" || host.postcss === undefined) return own;
  if (own.state !== "unwired" && own.state !== "unknown") return own;
  const through = await readAs(host.postcss, "postcss");
  const sources = [...own.sources, ...through.sources];
  const at = { through: host.postcss.file, ...(through.via ? { via: through.via } : {}) };
  if (through.state === "wired") {
    return { state: "postcss", ...at, ...(own.unread ? { unread: own.unread } : {}), sources };
  }
  // What the unread module holds decides the rest, so that is what to say.
  if (own.state === "unknown") return { ...own, sources };
  if (through.state === "misordered") return { state: "misordered", ...at, sources };
  if (through.state === "unknown") return { ...through, ...at, sources };
  return { ...own, sources };
}

/** What one module says of the plugin, and whether Tailwind's is in there as well. */
interface Answer {
  state: Wiring | "unknown";
  via?: string | undefined;
  unread?: string | undefined;
  compiles: boolean;
}

/** Where a module has the plugin: in its own list, or in what it takes from `via`. */
interface Place {
  isBehind: (first: number) => boolean;
  via?: string | undefined;
}

/** {@link readWiring} for one config, read as wiring the `kind` plugin. */
async function readAs(
  host: Exclude<Host, { kind: "unknown" }>,
  kind: "vite" | "postcss",
): Promise<Reading> {
  const tailwind = `@tailwindcss/${kind}`;
  const reader = moduleReader(host.file, tailwind);
  const sources: string[] = [];
  const answers = new Map<string, Answer | undefined>();
  /** What is said by the module that `taken` is from, or nothing where none can be read. */
  const follow = async (
    { file, open }: Found,
    taken: Export & { member?: string | undefined },
  ): Promise<Answer | undefined> => {
    if (file === undefined) return undefined;
    const key = [file, taken.name, taken.member].join("\0");
    if (!answers.has(key)) {
      // Files can take from each other, and one that is being read already adds nothing.
      answers.set(key, { state: "unwired", compiles: false });
      const module = await reader.read(file, taken);
      answers.set(key, module && (await read(file, module, wiringFrom(module, kind), open)));
    }
    return answers.get(key);
  };
  const read = async (
    file: string,
    reached: Reached,
    own: Wiring | "unknown",
    open: boolean,
  ): Promise<Answer> => {
    sources.push(reached.code);
    const { blank } = reached;
    let compiles = mentions(reached.code, tailwind);
    let unread: string | undefined;
    // The places that have tailess, what has it behind Tailwind's plugin, and where that is.
    const wired: Place[] = [];
    const late: Array<Pick<Place, "via">> = own === "misordered" ? [{}] : [];
    const compilers = [postcssUse(reached, "@tailwindcss/postcss")];
    if (own === "wired") {
      wired.push({ isBehind: listAt(blank, postcssUse(reached, "tailess/postcss")) });
    }
    const named = nuxtConfig.test(basename(file))
      ? await loadedByNuxt(file, host.file, reached)
      : [];
    for (const taken of [...reached.uses, ...reached.passed, ...named]) {
      const { specifier } = taken;
      const at = "from" in taken ? taken.from : -1;
      // With both of them found, what isn't ahead of tailess in its list changes nothing.
      if (wired.length > 0 && compiles && !wired.some(({ isBehind }) => isBehind(at))) continue;
      const places: Named["places"] = "places" in taken ? taken.places : [[specifier, file]];
      let found: Found | undefined = { packaged: true, open: true };
      for (const [place, from] of places) {
        found = await reader.find(place, from, open);
        if (found?.file) break;
      }
      if (found === undefined) continue;
      const inner = await follow(found, taken);
      if (inner?.compiles) {
        compiles = true;
        compilers.push(at);
      }
      if (inner?.state === "wired" || inner?.state === "misordered") {
        const via = found.packaged ? specifier : (inner.via ?? (found.file as string));
        if (inner.state === "wired") wired.push({ isBehind: listAt(blank, at), via });
        else late.push({ via });
      } else if (inner ? inner.state === "unknown" : found.open) unread ??= specifier;
    }
    // PostCSS runs its plugins in the order of the list. Vite's have an order of their own.
    const right = wired.find(({ isBehind }) => kind === "vite" || !compilers.some(isBehind));
    if (right) return { state: "wired", via: right.via, compiles };
    const [behind] = [...wired, ...late];
    if (behind) return { state: "misordered", via: behind.via, compiles };
    if (kind === "vite" && calledByName(reached)) return { state: "wired", compiles };
    return { state: unread === undefined ? own : "unknown", unread, compiles };
  };
  const config = configOf(host.source);
  const { state, via, unread } = await read(host.file, config, wiringIn(config, kind), true);
  return { state, ...(via ? { via } : {}), ...(unread ? { unread } : {}), sources };
}

/**
 * What tells whether something is ahead of what is at `at` in the same list: in an array, or in
 * an object as a key or a spread. What a block has one after another says nothing of that, and
 * neither does `...shared.filter(…)`, which may have left Tailwind's plugin out.
 */
function listAt(blank: string, at: number): (first: number) => boolean {
  const list = bracketAround(blank, at);
  const isEntry = (place: number) =>
    blank[list] === "[" || /[{,.]\s*$/.test(blank.slice(Math.max(list, place - 200), place));
  const isWhole = (place: number) =>
    !/\.\s*(?:filter|slice)\s*\((?!\s*Boolean\b)/.test(
      blank.slice(place, endOfValue(blank, place)),
    );
  return (first) =>
    first > list &&
    first < at &&
    bracketAround(blank, first) === list &&
    isEntry(first) &&
    isEntry(at) &&
    isWhole(first);
}

/**
 * A note when the config never loads Tailwind's own plugin, or `undefined`.
 *
 * Wiring tailess into a config that compiles no Tailwind leaves nothing styled at all,
 * and `doctor` called that healthy. It is a note rather than a failure: a plugin preset
 * from a package can bring Tailwind in where no file here can see it, and failing a
 * working build on a guess is the one thing this command must not do.
 */
function tailwindNote(
  host: Exclude<Host, { kind: "unknown" }>,
  reading: Reading,
  where: (file: string) => string,
): string | undefined {
  // A Vite project counts as getting Tailwind from PostCSS only where that has it.
  if (reading.state === "unknown" || (host.kind === "vite" && host.postcss)) return undefined;
  const wanted = host.kind === "vite" ? "@tailwindcss/vite" : "@tailwindcss/postcss";
  if (reading.sources.some((source) => mentions(source, wanted))) return undefined;
  return (
    `[tailess] note: ${where(host.file)} does not load ${wanted} either, so unless another ` +
    "plugin brings it in, nothing compiles Tailwind and no class has CSS. Add it too."
  );
}

/**
 * The lines to add by hand, in the shape this config is written in.
 *
 * A PostCSS list of plugin instances takes a call, not the string form: the string is
 * what Next.js reads, and postcss-load-config rejects it. A Vite project that gets
 * Tailwind from PostCSS adds `tailess()` alone: `tailwindcss()` there would compile it twice.
 */
function handEdit(host: Exclude<Host, { kind: "unknown" }>): string {
  const masked = maskLiterals(host.source);
  const cjs = isCommonJs(host.file, masked);
  if (host.kind === "vite") {
    const list = host.postcss ? "[tailess()]" : "[tailwindcss(), tailess()]";
    const plugins = host.framework ? `vite: { plugins: ${list} }` : `plugins: ${list}`;
    return cjs
      ? `  const tailess = require("tailess/vite");\n  ${plugins}`
      : `  import tailess from "tailess/vite";\n  ${plugins}`;
  }
  const order = "\n\ntailess must come first: it writes the candidate list Tailwind then reads.";
  // A JSON config needs its keys quoted, and a YAML one is not braces at all.
  if (host.data === "yaml") {
    return `  plugins:\n    tailess/postcss: {}\n    "@tailwindcss/postcss": {}${order}`;
  }
  if (host.data === "json") {
    return `  "plugins": { "tailess/postcss": {}, "@tailwindcss/postcss": {} }${order}`;
  }
  if (host.data === "package.json") {
    return `  "postcss": { "plugins": { "tailess/postcss": {}, "@tailwindcss/postcss": {} } }${order}`;
  }
  const array = /\bplugins\s*:\s*\[\s*([^\s\]])/.exec(masked)?.[1];
  if (array !== undefined && !/["']/.test(array)) {
    return cjs
      ? `  plugins: [require("tailess/postcss")(), require("@tailwindcss/postcss")()]${order}`
      : `  import tailess from "tailess/postcss";\n  plugins: [tailess(), tailwindcss()]${order}`;
  }
  return `  plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} }${order}`;
}

/** `tailess init` — write that edit, after showing it. */
export async function runInit(cwd: string, write: boolean, json = false): Promise<number> {
  const host = await findHost(cwd);
  const where = placeFrom(cwd);
  const say = (message: string, error = false) => {
    if (json) return;
    if (error) console.error(asRunHere(message));
    else console.log(asRunHere(message));
  };
  const done = (code: number, body: Record<string, unknown>): number => {
    if (json) console.log(jsonResult("init", code, body));
    return code;
  };
  const css = stylesheetsOf(cwd);
  // What `doctor` passes, `init` has nothing to add to: a plugin written beside the list
  // `tailess emit` keeps would be an edit to a working build.
  const onEmitRoute = (list: EmittedList, body: Record<string, unknown> = {}) => {
    say(
      `[tailess] ${where(list.stylesheet)} imports ${where(list.list)}, which \`tailess ` +
        "emit` writes, so Tailwind gets the class list from that file and there is no plugin " +
        "to add. Nothing was written. To use the plugin instead, remove that @import first.",
    );
    return done(0, { ...body, wired: false, written: false, emitted: emittedBody(list, where) });
  };

  // "tailess/postcss" would be written, or found, where it can never run first, or at all. The
  // edit that fixes it takes a plugin out of the bundler's config or changes a script, which
  // init leaves to a person.
  const without = await withoutPlugin(cwd, host, where, css);
  if (without.list) return onEmitRoute(without.list);
  if (without.verdict) {
    say(without.verdict.message, true);
    say(`\n${without.verdict.edit}`, true);
    return done(1, { ...without.verdict.body, written: false });
  }

  if (host.kind === "unknown" || (await bundlerDecides(cwd, host))) {
    const list = await css.emitted();
    if (list) return onEmitRoute(list);
    const own = host.kind === "postcss" ? host : undefined;
    const bundler = await bundlerConfig(cwd);
    const read = bundler && (await postcssRead(bundler, cwd, own));
    const parent = read?.how === "above" ? read.postcss : undefined;
    // A bundler's config, and a PostCSS config above this directory, are read and left
    // alone: `doctor` prints the line. Next.js without either asks for a file, below.
    if (bundler && read && (bundler.host !== "next" || parent)) {
      const verdict = await bundlerVerdict(bundler, where, read, "");
      if (verdict.code === 0 && verdict.edit === undefined) {
        say(verdict.message);
        return done(0, { ...verdict.body, written: false });
      }
      const file = where(parent && bundler.lists === "" ? parent.file : bundler.file);
      say(
        `[tailess] ${file} is not a file init edits from here, so nothing was written. ` +
          "`npx tailess doctor` says what it needs.",
        true,
      );
      return done(2, { error: "not-editable", host: bundler.host, file });
    }
    say(
      "[tailess] no vite.config or postcss.config here. Create the one your build uses " +
        "first — there is nothing to add the plugin to.",
      true,
    );
    return done(2, { error: "no-config" });
  }

  const reading = await readWiring(host);
  const { state } = reading;
  if (state === "wired") {
    const via = reading.via ? ` through ${where(reading.via)}` : "";
    say(`[tailess] ${where(host.file)} already calls the plugin${via}. Nothing to do.`);
    return done(0, { file: where(host.file), wired: true, written: false });
  }
  if (state !== "postcss") {
    const list = await css.emitted();
    if (list) return onEmitRoute(list, { file: where(host.file) });
  }
  // Every build has its classes, and the Vite config may call `tailess()` through the
  // module it imports: a second call is not an edit to make on a guess.
  if (state === "postcss" && reading.unread) {
    say(
      `[tailess] ${where(reading.via ?? reading.through ?? host.file)} runs ` +
        `"tailess/postcss", so every build has its classes. ${where(host.file)} loads ` +
        `${reading.unread}, which init could not follow, so it cannot tell whether the Vite ` +
        "plugin is there too. Nothing was written; `npx tailess doctor` prints the line.",
    );
    return done(0, {
      file: where(host.file),
      wired: true,
      written: false,
      unread: reading.unread,
    });
  }
  // Whatever stands in the PostCSS config a Vite project gets Tailwind from, its Vite
  // config does not call `tailess()`, and that is the edit: the Vite plugin runs before
  // PostCSS and follows new files, and a `tailess/postcss` beside it can stay.
  const why =
    reading.through === undefined
      ? undefined
      : state === "postcss"
        ? `[tailess] ${where(reading.via ?? reading.through)} runs "tailess/postcss", which ` +
          "builds every class but misses a file created while Vite's dev server runs. " +
          "The Vite plugin follows those too:"
        : state === "misordered"
          ? `[tailess] ${where(reading.through)} lists "tailess/postcss" after ` +
            '"@tailwindcss/postcss". The Vite plugin runs before PostCSS, whatever the order ' +
            "there:"
          : `[tailess] ${where(reading.through)} loads ${reading.unread}, which init could ` +
            "not follow. The Vite plugin is the one to have either way:";
  if (why === undefined && state === "unknown") {
    say(
      `[tailess] ${where(host.file)} loads ${reading.unread}, which init could not follow, ` +
        "so it cannot tell whether the plugin is already there. Nothing was written. " +
        "`npx tailess doctor` prints the line to add by hand.",
      true,
    );
    return done(2, { error: "not-editable", file: where(host.file), unread: reading.unread });
  }
  if (why === undefined && state === "misordered") {
    say(
      `[tailess] ${where(host.file)} lists "tailess/postcss" after "@tailwindcss/postcss", ` +
        "which is the same as not listing it. Nothing was written: move it first by hand " +
        "— `npx tailess doctor` shows the line.",
      true,
    );
    return done(2, { error: "misordered", file: where(host.file) });
  }

  const own = planEdit(host);
  const fallback = own || state !== "unwired" ? null : fallbackEdit(host);
  const plan = own ?? fallback;
  if (!plan) {
    if (state === "postcss") {
      // A working build: nothing is missing but new files in dev, so this is no failure.
      say(
        `[tailess] ${where(reading.via ?? reading.through ?? host.file)} runs ` +
          `"tailess/postcss", so every build has its classes. ${where(host.file)} ` +
          `${notEditable(host)}, so nothing was written: \`npx tailess doctor\` prints the ` +
          "line that follows new files in dev too.",
      );
      return done(0, { file: where(host.file), wired: true, written: false });
    }
    say(
      `[tailess] ${where(host.file)} ${notEditable(host)}, so nothing was written. ` +
        "`npx tailess doctor` prints the line to add.",
      true,
    );
    return done(2, { error: "not-editable", file: where(host.file) });
  }

  const broken = await checkEdit(plan, cwd);
  if (broken !== undefined) {
    say(
      `[tailess] the edit to ${where(plan.file)} would not parse (${broken}), so nothing ` +
        "was written. `npx tailess doctor` prints the line to add by hand.",
      true,
    );
    return done(2, { error: "not-editable", file: where(plan.file), reason: broken });
  }

  const diff = diffOf(plan);
  if (plan === fallback) {
    say(
      `[tailess] ${where(host.file)} ${notEditable(host)}, so this adds "tailess/postcss" ` +
        `to ${where(plan.file)} instead: every build then has its classes. A file created ` +
        "while the dev server runs waits for another save until the Vite plugin is added " +
        "by hand; `npx tailess doctor` prints the line.",
    );
  } else if (why !== undefined) say(why);
  say(`[tailess] ${where(plan.file)}\n\n${diff}\n`);
  if (!write) {
    say("[tailess] nothing written. Re-run with --write to apply it.");
    return done(0, { file: where(plan.file), written: false, diff });
  }

  await writeFile(plan.file, plan.after, "utf8");
  say(`[tailess] wrote ${where(plan.file)}. Restart your dev server.`);
  const tailwind = tailwindNote(host, reading, where);
  if (tailwind) say(tailwind, true);
  return done(0, {
    file: where(plan.file),
    written: true,
    diff,
    ...(tailwind ? { tailwind: false } : {}),
  });
}
