/// <reference types="node" />
import { join, resolve } from "node:path";
import { collect } from "../extract/collect.js";
import { awaitedBy } from "../integration/awaited.js";
import { isTailwindEntry, isTailwindSpecifier, resolveWithNode } from "../integration/entry.js";
import { sourceLiterals } from "../integration/inject.js";
import { explainMisreads, mergeDiagnostics, misreadClasses } from "../integration/merge.js";
import { readOptions } from "../integration/options.js";
import { namesFiles, readSheet, type Stylesheet } from "../integration/reach.js";
import {
  type DiagnosticMode,
  reportDiagnostics,
  reportEmptyScan,
  warnOnce,
} from "../integration/report.js";
import { shareOf } from "../integration/share.js";
import {
  carriesList,
  createSidecar,
  importSpecifier,
  type Sidecar,
  sidecarScope,
} from "../integration/sidecar.js";
import { collectTheme, themeDiagnostics } from "../integration/theme.js";
import { configureProperty, markerProperty } from "../internal/marker.js";

/**
 * Options for the tailess PostCSS plugin.
 *
 * Each is `| undefined` so that passing one conditionally — `content: isCI ? […] :
 * undefined` — compiles under `exactOptionalPropertyTypes`, which is what the
 * implementation already accepts.
 */
export interface TailessPostcssOptions {
  /** Files or directories to scan. Defaults to the current working directory. */
  content?: string[] | undefined;
  /** Extra directory names to skip while scanning. */
  ignore?: string[] | undefined;
  /** File extensions to scan, without the dot. Defaults to the usual source types. */
  extensions?: string[] | undefined;
  /**
   * The directory the generated stylesheet tailess `@import`s is written under, in
   * `tailess/`. Defaults to `node_modules/.cache`. Apps that share one, or scan
   * differently, each get a file of their own in it.
   */
  cacheDir?: string | undefined;
  /**
   * What a build does about the checks the scanner can prove from your source.
   * "warn" prints them, "error" also fails the build, "off" says nothing.
   */
  diagnostics?: DiagnosticMode | undefined;
}

// Minimal structural types for the slice of the PostCSS API we use, so tailess
// needs no dependency on `postcss` itself (the host build always provides it).
//
// Each mirrors the shape of the matching `*Props` type in PostCSS — notably
// `Rule.selector` and `Declaration.prop`/`value` — so the whole plugin object stays
// assignable to PostCSS's own `AcceptedPlugin`. Drop those fields and a typed
// `postcss.config.ts` stops compiling for every consumer.
interface Declaration {
  prop: string;
  value: string;
}
interface Rule {
  selector: string;
  append(node: Declaration): void;
}
interface AtRule {
  name: string;
  params: string;
  /**
   * The rule as CSS, used only to read a `@theme` block's declarations back out.
   *
   * Every object has `toString`, so naming it here costs nothing and — unlike a
   * `nodes` array typed to the shape we want — cannot make the plugin unassignable
   * to PostCSS's `AcceptedPlugin`, which would stop a typed `postcss.config.ts`
   * compiling for every consumer. `test/postcss/assignable.test.ts` catches that.
   */
  toString(): string;
}
interface Root {
  /** Only ever read to spot Tailwind's banner — see {@link ranAfterTailwind}. */
  first?: { type: string; text?: string } | undefined;
  /**
   * The text this stylesheet was parsed from, and the file; see {@link carriesList} and
   * {@link placed}.
   */
  source?: { input?: { css?: string | undefined } | undefined } | undefined;
  /** Read for the leading statements the injection has to follow; see {@link inject}. */
  nodes: ReadonlyArray<{ type: string; nodes?: unknown }>;
  prepend(...nodes: Array<Rule | AtRule>): void;
  insertAfter(index: number, nodes: Array<Rule | AtRule>): unknown;
  walkAtRules(callback: (rule: AtRule) => false | undefined): void;
}
interface Helpers {
  result: {
    messages: Array<Record<string, unknown>>;
    // Spelled `| undefined` for the same reason the public options interfaces are:
    // under `exactOptionalPropertyTypes` a bare `from?: string` refuses a value that
    // may be *explicitly* undefined, which is exactly what PostCSS's own
    // `ResultOptions.from` is — and the whole point of these structural types is that
    // the plugin stays assignable to `AcceptedPlugin` in a typed `postcss.config.ts`.
    opts?: { from?: string | undefined } | undefined;
    /**
     * Read only for the plugins it runs: to recognise Vite's ({@link underViteDev}), and
     * to tell whether Tailwind's runs before this one ({@link tailwindAheadInChain}).
     */
    processor?: { plugins?: readonly unknown[] | undefined } | undefined;
  };
  postcss: {
    atRule(defaults: { name: string; params: string }): AtRule;
    rule(defaults: { selector: string }): Rule;
    decl(defaults: { prop: string; value: string }): Declaration;
  };
}
/**
 * Put `nodes` after the stylesheet's leading block-less statements — comments,
 * `@charset`, `@import`, `@layer a, b;` and the like — or first when there are none.
 *
 * CSS ignores an `@import` that follows a rule, and the injection carries one: the
 * marker. Prepended, it pushed a font's `@import url("https://fonts…")` behind
 * `:root{--tailess:1}`, and the font vanished from the built CSS.
 */
function inject(root: Root, nodes: Array<Rule | AtRule>): void {
  let last = -1;
  for (const [index, node] of root.nodes.entries()) {
    if (node.type === "comment" || (node.type === "atrule" && node.nodes === undefined)) {
      last = index;
    } else break;
  }
  if (last === -1) root.prepend(...nodes);
  else root.insertAfter(last, nodes);
}

/**
 * `node`, said to be from the file `root` is, as a node that was parsed says of itself.
 *
 * Other plugins go by it. postcss-import, which a config from Tailwind 3 has after this one,
 * looks for a relative `@import` that names no file from the working directory: the build of
 * `src/app.css` failed with "Failed to find '../node_modules/.cache/tailess/tailess.css'".
 * Vite takes a declaration without one for a broken plugin, and says to report it.
 */
function placed<T extends object>(node: T, root: Root): T {
  // Not in the types above: `source` there, with less in it than PostCSS's own, would keep
  // the plugin from being an `AcceptedPlugin`.
  return Object.assign(node, { source: root.source });
}

/**
 * The plugin a call to `tailessPostcss()` returns.
 *
 * Exported so a consumer's declaration emit can name it: a typed `postcss.config.ts` in a
 * `composite` project, or a shared config package exporting the plugin, failed with
 * "Default export of the module has or is using private name 'Plugin'".
 */
export interface TailessPostcssPlugin {
  postcssPlugin: string;
  Once(root: Root, helpers: Helpers): Promise<void>;
  OnceExit(root: Root, helpers: Helpers): void;
}

/**
 * True if Tailwind will emit utilities into this stylesheet. Reads the AST rather
 * than stringifying it, then defers to {@link isTailwindEntry} to follow relative
 * `@import`s when Tailwind isn't imported here directly.
 */
async function isTailwindStylesheet(root: Root, from: string | undefined): Promise<boolean> {
  const imports: string[] = [];
  let direct = false;

  root.walkAtRules((rule) => {
    // PostCSS reports the name as written, and an at-rule name is ASCII
    // case-insensitive in CSS — `@Import "tailwindcss"` is the same rule.
    const name = rule.name.toLowerCase();
    if (name === "import") {
      const specifier = /["']([^"']+)["']/.exec(rule.params)?.[1];
      if (specifier) {
        if (isTailwindSpecifier(specifier)) direct = true;
        else imports.push(specifier);
      }
    } else if (name === "tailwind" && /^\s*(?:utilities|all)\b/i.test(rule.params)) {
      direct = true;
    }
    return direct ? false : undefined;
  });

  if (direct) return true;
  if (imports.length === 0) return false;

  // Hand the shared resolver just the import list to follow.
  const css = imports.map((specifier) => `@import "${specifier}";`).join("\n");
  return isTailwindEntry(css, from, undefined, undefined, resolveWithNode);
}

/**
 * The stylesheet `from` as {@link readSheet} has it. Tailwind takes the paths in it from the
 * folder of `from`, and so it does for a file that postcss-import has put in its place.
 */
async function sheetOf(root: Root, from: string | undefined): Promise<Stylesheet | undefined> {
  if (from === undefined) return undefined;
  const rules: AtRule[] = [];
  root.walkAtRules((rule) => {
    rules.push(rule);
    return undefined;
  });
  // Under Vite, a component's `<style>` block is named by the component and a query. Turbopack
  // gives the path as seen from the working directory.
  return readSheet(resolve(from.replace(/\?.*$/, "")), rules);
}

/**
 * PostCSS plugin that bridges tailess to Tailwind v4 — the integration to use with
 * **Next.js** and any other PostCSS-based setup. (On Vite, use `tailess/vite`
 * instead, however Tailwind is compiled there: `@tailwindcss/vite` compiles CSS before
 * PostCSS ever runs, and with `@tailwindcss/postcss` Vite's dev server does not rebuild
 * the stylesheet for a file created while it runs. Where both run, this one still adds
 * its own list, and stops warning about what the Vite plugin covers.)
 *
 * tailess builds variant prefixes (`md:`, `hover:`, …) at runtime, so those full
 * class names never appear literally in your source and Tailwind's scanner misses
 * them. This plugin scans your source, enumerates the classes tailess can produce,
 * and hands them to Tailwind as `@source inline(...)` — no CSS changes and no scan
 * step of your own.
 *
 * Register it **before** `@tailwindcss/postcss`:
 *
 * ```js
 * // postcss.config.mjs
 * export default {
 *   plugins: {
 *     "tailess/postcss": {},
 *     "@tailwindcss/postcss": {},
 *   },
 * };
 * ```
 */
/**
 * True when this stylesheet is Tailwind's *output* rather than its input — which
 * means something compiled it already: `@tailwindcss/postcss` listed first, or a
 * bundler plugin before PostCSS ran at all ({@link tailwindAheadInChain} tells which).
 *
 * Order is the one thing a consumer has to get right, and getting it wrong is
 * otherwise completely silent: the build succeeds, and every runtime-built class
 * loses its CSS. Tailwind puts its licence banner at the very top of what it emits,
 * so recognising it costs one property read — no stringifying the compiled AST.
 */
function ranAfterTailwind(root: Root): boolean {
  const first = root.first;
  return first?.type === "comment" && (first.text ?? "").startsWith("! tailwindcss");
}

/** tailess's marker, declared: what a list Tailwind compiled leaves in its output. */
const marked = new RegExp(`${markerProperty}\\s*:\\s*1(?![\\w-])`);

/**
 * True when Tailwind's output carries tailess's marker, which only a list Tailwind read
 * puts there: the stylesheet `tailess emit` writes, imported ahead of the compile. A
 * project on that route has every class beside a bundler plugin that compiles first, and
 * the warning below told it the opposite.
 */
function compiledWithList(root: Root): boolean {
  return marked.test(root.source?.input?.css ?? "");
}

/** A plugin of Tailwind's in the PostCSS chain: `@tailwindcss/postcss` nests its own. */
const isTailwindPlugin = (name: unknown): boolean =>
  typeof name === "string" &&
  (name === "tailwindcss" || name.startsWith("tailwindcss-") || name.startsWith("@tailwindcss/"));

/**
 * True when Tailwind's PostCSS plugin runs before this one in the chain: the order that
 * listing "tailess/postcss" first fixes.
 *
 * When Tailwind's comes after it, or is not in the chain at all, the stylesheet reached
 * PostCSS already compiled, because a bundler plugin did it first: `@tailwindcss/vite`
 * before Vite runs PostCSS, or Rsbuild's `pluginTailwindcss`, whose
 * `@tailwindcss/webpack` loader runs before postcss-loader. Both projects were told to
 * list "tailess/postcss" first while it was first, which sent them back to a config that
 * was right. A chain this cannot read keeps the old advice.
 */
function tailwindAheadInChain(helpers: Helpers): boolean {
  const names = (helpers.result.processor?.plugins ?? []).map(
    (plugin) => (plugin as { postcssPlugin?: unknown } | null)?.postcssPlugin,
  );
  const own = names.indexOf("tailess");
  const tailwind = names.findIndex(isTailwindPlugin);
  return own === -1 || (tailwind !== -1 && tailwind < own);
}

/**
 * Rebuild the at-rules the theme check reads — `@theme` blocks, `@utility` rules,
 * `@custom-variant` definitions, `@config` (which silences the check), and the `@import`s
 * that might hold more of any of them — as CSS text.
 *
 * The same trick {@link isTailwindStylesheet} uses for imports, and for the same
 * reason: it keeps one parser serving both integrations, when only this one has an
 * AST at the point the question is asked.
 */
function themeSource(root: Root): string {
  const parts: string[] = [];
  root.walkAtRules((rule) => {
    const name = rule.name.toLowerCase();
    if (name === "theme" || name === "utility") {
      // Stringify just this block, never the whole AST — the reason `first` is read
      // as a property above rather than the root being serialised.
      parts.push(rule.toString());
    } else if (name === "custom-variant" || name === "config") {
      parts.push(`@${name} ${rule.params};`);
    } else if (name === "import") {
      // The params as written, not a rebuilt `@import "<specifier>"`: `prefix(tw)` rides
      // on the import itself, and dropping it hid the one total failure the theme check
      // exists to catch whenever it sat on the entry's own import. The Vite plugin hands
      // over the whole stylesheet, so this is what makes the two agree.
      if (/["']/.test(rule.params)) parts.push(`@import ${rule.params};`);
    }
    return undefined;
  });
  return parts.join("\n");
}

/**
 * True when this is Vite's dev server running the PostCSS stage: Vite adds its
 * `vite-url-rewrite` plugin to the chain, and sets `NODE_ENV` to `development` for
 * `vite` and to `production` for `vite build`.
 *
 * A build keeps a `NODE_ENV` the project set itself, though — in the shell or a `.env`
 * file — and `astro build --devOutput` sets `development` on purpose, while
 * `storybook build` sets `production` only when nothing else has. Nothing PostCSS sees
 * tells a build from the dev server, so a `build` command line rules one out.
 *
 * What is missed if a signal changes is a hint, never a class, so a miss is silence
 * rather than a wrong answer.
 */
function underViteDev(helpers: Helpers): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  if (process.argv.slice(2).includes("build")) return false;
  const plugins = helpers.result.processor?.plugins ?? [];
  return plugins.some(
    (plugin) =>
      (plugin as { postcssPlugin?: unknown } | null)?.postcssPlugin === "vite-url-rewrite",
  );
}

const tailessPostcss = Object.assign(
  (given: TailessPostcssOptions = {}): TailessPostcssPlugin => {
    const options = readOptions<TailessPostcssOptions>(given, "tailess/postcss");
    const roots = options.content?.length ? options.content : [process.cwd()];
    const cacheDir = options.cacheDir ?? join(process.cwd(), "node_modules", ".cache");
    const sidecars = new Map<string | undefined, Sidecar>();
    // A file of its own unless this is the working directory's own cache and the default
    // scan, so two apps given one `cacheDir`, or two pipelines that scan differently, never
    // compile each other's list: see `sidecarScope`.
    const sidecarFor = (sheet: Stylesheet | undefined): Sidecar => {
      const { extensions, ignore } = options;
      const scope = sidecarScope(cacheDir, ".cache", { roots, extensions, ignore }, sheet);
      const known = sidecars.get(scope) ?? createSidecar(cacheDir, scope);
      sidecars.set(scope, known);
      return known;
    };

    return {
      postcssPlugin: "tailess",
      async Once(root, helpers) {
        const from = helpers.result.opts?.from;

        // `tailess/vite` already put its list in this stylesheet, before PostCSS ran: a
        // Vite project whose `postcss.config` is shared with Next.js, say. This plugin
        // still adds its own, which its options may make wider. What the Vite plugin
        // covers is no longer worth a warning, though: the classes it handed over have
        // CSS whatever the order below, and its watcher follows new files.
        const listed = carriesList(root.source?.input?.css ?? "", from);

        // Injecting into a stylesheet Tailwind doesn't compile would leak our
        // directives into the output, so bail unless utilities land here.
        if (!(await isTailwindStylesheet(root, from))) {
          if (!listed && ranAfterTailwind(root) && !compiledWithList(root)) {
            if (tailwindAheadInChain(helpers)) {
              warnOnce(
                "postcss-order",
                '[tailess] "tailess/postcss" ran after "@tailwindcss/postcss", so Tailwind ' +
                  "had already compiled and no md:/hover:/dark: class will have any CSS. " +
                  'List "tailess/postcss" first in your postcss config.',
              );
            } else {
              warnOnce(
                "postcss-precompiled",
                "[tailess] Tailwind compiled this stylesheet before PostCSS ran, so " +
                  '"tailess/postcss" got finished CSS and no md:/hover:/dark: class will have ' +
                  "any CSS. Your postcss config is not the problem: a bundler plugin compiled " +
                  'Tailwind ahead of it. With @tailwindcss/vite, add tailess() from "tailess/vite" ' +
                  "to vite.config. With Rsbuild's pluginTailwindcss or the @tailwindcss/webpack " +
                  'loader, remove it and let "@tailwindcss/postcss", after "tailess/postcss", ' +
                  "compile Tailwind, or @import the stylesheet `tailess emit` writes. " +
                  "`npx tailess doctor` says what to change.",
              );
            }
          }
          return;
        }

        // Vite rebuilds a stylesheet when a file it already depends on changes, and it
        // expands the dir-dependency below once, when the stylesheet is built. A file
        // created after that is in neither, so its classes wait for some other save. Only
        // the Vite plugin has the dev server's watcher to follow it.
        if (!listed && options.diagnostics !== "off" && underViteDev(helpers)) {
          warnOnce(
            "postcss-under-vite",
            '[tailess] "tailess/postcss" is running in Vite\'s dev server, which does not ' +
              "rebuild this stylesheet for a file created after it was built: a variant class in " +
              "a new file (a story, a page found by import.meta.glob) has no CSS until another " +
              "source file is saved or the server restarts. Builds are complete either way. " +
              'Add tailess() from "tailess/vite" to the Vite config\'s plugins (in Storybook, ' +
              "through viteFinal), which follows new files; this plugin can stay beside it.",
          );
        }

        // The breakpoint keys are compiled in, so a `@theme` that moves them is
        // invisible to the source scan — and three of the four ways it can are
        // silent. This is the one place the CSS itself is in hand. Read before the scan,
        // whose dead-class findings it explains: see `explainMisreads`.
        const theme = await collectTheme(themeSource(root), from);
        const misread = misreadClasses(theme.tokens, theme.utilities);

        const sheet = await sheetOf(root, from);
        const scanned = await collect({
          roots: options.content?.length ? options.content : [process.cwd()],
          ignore: options.ignore,
          extensions: options.extensions,
          provenance: sheet !== undefined && namesFiles(sheet),
        });
        const {
          files,
          roots,
          folders,
          extensions,
          diagnostics,
          keys,
          configures,
          prefixes,
          ownMerge,
        } = scanned;
        const { classes, others } = await shareOf(sheet, scanned, {
          roots: [process.cwd(), ...roots],
          ignore: options.ignore,
          extensions: options.extensions,
        });

        reportDiagnostics(
          explainMisreads(diagnostics, misread),
          process.cwd(),
          options.diagnostics,
        );
        if (files.length === 0 && (options.content?.length || options.extensions !== undefined)) {
          reportEmptyScan(
            options.content?.length ? options.content : [process.cwd()],
            `the working directory (${process.cwd()})`,
            options.extensions,
          );
        }

        reportDiagnostics(
          [
            ...themeDiagnostics(theme.breakpoints, theme.variants, theme.prefix, keys, prefixes),
            ...mergeDiagnostics(misread, ownMerge),
          ].map((d) => ({ ...d, file: from ?? "your stylesheet" })),
          process.cwd(),
          options.diagnostics,
        );

        // Prefer the sidecar: it is a build dependency Tailwind tracks, so a
        // rewritten list always takes effect. Falling back to inlining keeps things
        // working when no import leads to it (no `from`, a cache dir that is unwritable or
        // on a network share). Nothing is lost by it, in dev either, so it is not reported:
        // Tailwind's PostCSS plugin compiles again when a file named by an earlier plugin
        // has changed, and the messages below name every source the list comes from.
        const sidecar = sidecarFor(sheet);
        const specifier = from === undefined ? null : importSpecifier(from, sidecar.path);
        let inline = specifier === null;

        if (specifier !== null) {
          try {
            await sidecar.refresh(classes, { configures });
            const params = `"${specifier}"`;
            inject(root, [placed(helpers.postcss.atRule({ name: "import", params }), root)]);
          } catch {
            inline = true;
          }
        }

        if (inline) {
          const marker = placed(helpers.postcss.rule({ selector: ":root" }), root);
          for (const prop of configures ? [markerProperty, configureProperty] : [markerProperty]) {
            marker.append(placed(helpers.postcss.decl({ prop, value: "1" }), root));
          }
          inject(root, [
            marker,
            ...sourceLiterals(classes).map((chunk) =>
              placed(helpers.postcss.atRule({ name: "source", params: `inline(${chunk})` }), root),
            ),
          ]);
        }

        const parent = from ?? "";

        // Per-file `dependency` messages are what make the *bundler* rebuild this
        // stylesheet when a source file changes, which is what re-runs this plugin. They
        // have Tailwind compile again as well, which is all that an inlined list goes by.
        const awaited = await awaitedBy(scanned, options.ignore);
        for (const file of [...files, ...others, ...awaited.files]) {
          helpers.result.messages.push({ type: "dependency", plugin: "tailess", file, parent });
        }

        // Directory watching covers files created after this run. Not the project's own
        // folder, whatever the glob: webpack, Rspack and Next.js watch all there is below
        // a folder they are given and leave the glob aside, so what they write to
        // `node_modules/.cache`, or to a `distDir` of Next.js, had this run again, which
        // had them write again. Those that keep to it, Parcel and Angular, read each file
        // that fits it, and those of `node_modules` are thousands.
        const glob = extensions.length > 0 ? `**/*.{${extensions.join(",")}}` : "**/*";
        for (const dir of [...folders, ...awaited.folders]) {
          helpers.result.messages.push({
            type: "dir-dependency",
            plugin: "tailess",
            dir,
            glob,
            parent,
          });
        }
      },

      // Tailwind has the bundler watch every stylesheet it reads, and so the list, which this
      // plugin had written during that very build. So webpack and Rspack built the stylesheet
      // twice for each new class, the second time to the same CSS. Nothing is missed without
      // that: the list changes when a source file does, and then the messages above have this
      // plugin run again, which writes it before Tailwind reads it.
      OnceExit(_root, { result: { messages } }) {
        const lists = [...sidecars.values()];
        // In the same array: another plugin can have it at hand and still add to it.
        for (let at = messages.length - 1; at >= 0; at -= 1) {
          const { type, file } = messages[at] ?? {};
          if (type !== "dependency" || typeof file !== "string") continue;
          if (lists.some((list) => list.isAt(file))) messages.splice(at, 1);
        }
      },
    };
  },
  { postcss: true as const },
);

export default tailessPostcss;
