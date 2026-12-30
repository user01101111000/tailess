/// <reference types="node" />
import { isAbsolute, join, resolve, sep } from "node:path";
import {
  type CollectResult,
  collect,
  isScannable,
  normalizeExtensions,
  scanReads,
  skippedEverywhere,
} from "../extract/collect.js";
import { packageVersion } from "../extract/packages.js";
import { isTailwindEntry, resolveWithNode } from "../integration/entry.js";
import { afterImports, afterStatements, buildPrelude } from "../integration/inject.js";
import {
  explainMisreads,
  type Misread,
  mergeDiagnostics,
  misreadClasses,
} from "../integration/merge.js";
import { readOptions } from "../integration/options.js";
import { atRulesIn, namesFiles, readSheet, type Stylesheet } from "../integration/reach.js";
import {
  type DiagnosticMode,
  reportDiagnostics,
  reportEmptyScan,
  warnOnce,
} from "../integration/report.js";
import { type Share, shareExtensions, shareOf } from "../integration/share.js";
import {
  createSidecar,
  importSpecifier,
  type Sidecar,
  sidecarScope,
} from "../integration/sidecar.js";
import { collectTheme, themeDiagnostics } from "../integration/theme.js";

/**
 * Options for the tailess Vite plugin.
 *
 * Each is `| undefined` so that passing one conditionally — `content: isCI ? […] :
 * undefined` — compiles under `exactOptionalPropertyTypes`, which is what the
 * implementation already accepts.
 */
export interface TailessViteOptions {
  /**
   * Files or directories to scan. Relative paths resolve against Vite's `root`,
   * which is also the default.
   */
  content?: string[] | undefined;
  /** Extra directory names to skip while scanning. */
  ignore?: string[] | undefined;
  /** File extensions to scan, without the dot. Defaults to the usual source types. */
  extensions?: string[] | undefined;
  /**
   * What a build does about the checks the scanner can prove from your source.
   * "warn" prints them, "error" also fails the build, "off" says nothing.
   */
  diagnostics?: DiagnosticMode | undefined;
}

/** The slice of Vite's transform context we use. */
interface TransformContext {
  addWatchFile(file: string): void;
  /** Vite's own resolver, aliases included; see {@link isTailwindEntry}. */
  resolve?(source: string, importer?: string): Promise<{ id: string } | null>;
}

/** The slice of Vite's dev server we use. */
interface ViteServer {
  watcher: {
    on(event: string, listener: (file: string) => void): unknown;
    /** Optional: absent when Vite runs with its watcher disabled. */
    emit?(event: string, file: string): unknown;
    /** Optional, like `emit`: what watches a content root outside Vite's own. */
    add?(paths: string[]): unknown;
  };
}

/**
 * Structural stand-in for Vite's `Plugin`, so tailess needs no dependency (not
 * even a peer one) on Vite. It is assignable to `Plugin` / `PluginOption`.
 */
export interface TailessVitePlugin {
  name: string;
  enforce: "pre";
  configResolved(config: {
    root?: string;
    cacheDir?: string;
    command?: string;
    build?: { cssCodeSplit?: boolean; watch?: unknown };
    /** `watch` is `null` for a server that follows no files. */
    server?: { watch?: unknown };
    plugins?: readonly { name: string }[];
  }): void;
  configureServer(server: ViteServer): void;
  transform: {
    order: "pre";
    handler(
      this: TransformContext,
      code: string,
      id: string,
    ): Promise<{ code: string; map: null } | null>;
  };
}

/** `?raw` and `?url` hand the file's bytes to the app verbatim — never touch those. */
const passthroughQuery = /[?&](?:raw|url)(?:&|$)/;

const cssFile = /\.(?:css|pcss|postcss|scss|sass|less|styl|stylus)$/;

/**
 * A stylesheet that is not a file of its own: a Vue or Svelte `<style>` block
 * (`App.vue?vue&type=style&index=0&lang.css`) or an inline `<style>` in `index.html`
 * (`index.html?html-proxy&index=0.css`). Tailwind compiles an `@import "tailwindcss"`
 * written in either, so the same test it uses decides it here — reading only the path
 * before `?` skipped them, and every runtime-built class went unstyled, silently.
 *
 * A block's `lang` takes the extensions {@link cssFile} does: Vue names
 * `<style lang="postcss">` `&lang.postcss`, and reading only `lang.css` left those
 * blocks with no list, while `tailess/postcss` beside the plugin told the user to add it.
 */
const styleBlock =
  /&lang\.(?:css|pcss|postcss|scss|sass|less|styl|stylus)(?:&|$)|[?&]index=\d+\.css$/;

/** Coalesce bursts of file-system events (editors save in several steps). */
const debounceMs = 25;

/** Whether `path` is `base` or somewhere under it; both already `resolve`d. */
function within(path: string, base: string): boolean {
  return path === base || path.startsWith(base.endsWith(sep) ? base : base + sep);
}

/**
 * Whether Tailwind reads a list that is in the stylesheet's own text once, however often that
 * text changes while it runs.
 *
 * `@tailwindcss/vite` does: it compiles a stylesheet again when a file it imports has changed.
 * So does `@tailwindcss/postcss` before 4.3.3, which is the first to compare the text. Without
 * a version to go by the answer is no, so that nobody is warned of what works. (An old one has
 * nothing to miss with `tailess/postcss` in front of it, which cannot be seen from here.)
 */
function readsListOnce(plugins: readonly { name: string }[], root: string): boolean {
  return (
    plugins.some(({ name }) => name.startsWith("@tailwindcss/vite")) ||
    /^4\.(?:[0-2]\.|3\.[0-2](?!\d))/.test(packageVersion("@tailwindcss/postcss", root) ?? "")
  );
}

/**
 * Vite plugin that bridges tailess to Tailwind v4 — the integration to use with
 * **Vite** (React, Vue, Svelte, Solid, Astro, …).
 *
 * tailess builds variant prefixes (`md:`, `hover:`, …) at runtime, so those full
 * class names never appear literally in your source and Tailwind's scanner misses
 * them. This plugin scans your source, enumerates the classes tailess can produce,
 * and hands them to Tailwind as `@source inline(...)`.
 *
 * ```ts
 * // vite.config.ts
 * import tailwindcss from "@tailwindcss/vite";
 * import tailess from "tailess/vite";
 *
 * export default defineConfig({
 *   plugins: [tailwindcss(), tailess()],
 * });
 * ```
 *
 * Order in the array doesn't matter: the hook is registered `order: "pre"`, so it
 * always runs before `@tailwindcss/vite` wherever you put it.
 *
 * Note this is a real Vite plugin rather than the PostCSS one — with
 * `@tailwindcss/vite`, Tailwind compiles CSS in an `enforce: "pre"` transform,
 * which is *before* Vite's PostCSS stage, so a PostCSS plugin can never reach it.
 * It is the one to use when a Vite project gets Tailwind from `postcss.config` too:
 * Vite rebuilds a stylesheet only for files it already depends on, so only a plugin
 * with the dev server's watcher follows a file created while it runs. A
 * `tailess/postcss` beside it, in a config shared with Next.js, keeps adding its own
 * list and stops warning.
 */
// Exported only as the default, exactly like `tailess/postcss`, so the CJS build is
// `module.exports = tailess` — a `vite.config.cjs` doing `require("tailess/vite")`
// gets the plugin creator itself rather than a namespace object Vite would reject.
// Adding a named export back would also make Rollup's CJS writer warn on every
// build, since it cannot tell which shape a mixed entry was meant to have.
function tailess(given: TailessViteOptions = {}): TailessVitePlugin {
  const options = readOptions<TailessViteOptions>(given, "tailess/vite");
  let root = process.cwd();

  /**
   * `content` resolved against Vite's root, not the working directory.
   *
   * The two are the same only when the build runs from the project it builds.
   * `vite build apps/web`, a monorepo task launched from the workspace root, or a
   * `--config` pointing elsewhere all break that assumption, and a relative
   * `content` would then name a directory that does not exist. The scan finds
   * nothing, the sidecar still gets its marker, and every runtime-built class
   * silently loses its CSS — with the integration check reporting success.
   */
  let contentRoots: string[] | undefined;

  const roots = (): string[] => contentRoots ?? [root];

  /**
   * Whether the build puts every stylesheet into one file, which is `cssCodeSplit: false` and
   * what Vite does for a library. Every page has them all then, so each needs every class.
   */
  let oneFile = false;

  const share = async (sheet: Stylesheet, scanned: CollectResult): Promise<Share> => {
    const { extensions, ignore } = options;
    return oneFile
      ? { classes: scanned.classes, others: [] }
      : shareOf(sheet, scanned, { roots: [root, ...roots()], ignore, extensions });
  };

  let cacheDir = join(root, "node_modules", ".vite");
  const sidecars = new Map<string | undefined, Sidecar>();

  /**
   * The sidecar under `cacheDir` for what this instance scans, and for `sheet` where that
   * needs one of its own. Vite gives every root under one package.json the same `cacheDir`,
   * so a root that does not own it gets a file of its own as well: see `sidecarScope`.
   */
  const sidecarFor = (sheet: Stylesheet): Sidecar => {
    const scan = { roots: roots(), extensions: options.extensions, ignore: options.ignore };
    const scope = sidecarScope(cacheDir, ".vite", scan, sheet);
    const known = sidecars.get(scope) ?? createSidecar(cacheDir, scope);
    sidecars.set(scope, known);
    return known;
  };

  /**
   * Tailwind entry stylesheets we've injected into, as of their last transform: by path, or
   * by id for a `<style>` block, since a component can have several.
   */
  const entries = new Map<string, Stylesheet>();

  /**
   * The classes each entry's CSS adds that the default merge misreads, as of its last
   * transform. The scan's findings are project-wide, so it reads all of them; a rescan the
   * watcher starts uses what the stylesheets last said.
   */
  const misreads = new Map<string, Misread[]>();

  /**
   * Watchers already wired up. Scoped to the watcher rather than to this closure
   * because Vite calls `configureServer` again on every restart, and a plugin
   * instance passed through `inlineConfig.plugins` is reused across one — a latch
   * on the instance would leave the new server with no listeners, and new classes
   * would quietly stop reaching Tailwind until the process was restarted.
   */
  const watched = new WeakSet<object>();

  // Normalized through the same helper the scan itself uses, so the watcher and the
  // scan always agree on what `extensions: [".tsx"]` means.
  const extensions = normalizeExtensions(options.extensions);
  const shared = normalizeExtensions(shareExtensions(options));

  /**
   * Whether Tailwind would miss a class added to a list in the stylesheet's own text. It is
   * no loss where nothing is watched, as in a single build: see {@link readsListOnce}.
   */
  let missesChanges = false;

  /** Scan the source for `sheets`, and report what is wrong in it. */
  async function scan(sheets: Iterable<Stylesheet>): Promise<CollectResult> {
    const scanned = await collect({
      roots: roots(),
      ignore: options.ignore,
      extensions: options.extensions,
      provenance: [...sheets].some(namesFiles),
    });

    // What the scanner could prove wrong, said once, while the project builds — the
    // runtime equivalents only fire once the offending line renders in a browser. A class
    // dropped for one the CSS says is of another kind is told so: see `explainMisreads`.
    reportDiagnostics(
      explainMisreads(scanned.diagnostics, [...misreads.values()].flat()),
      root,
      options.diagnostics,
    );

    // An explicit `content` or `extensions` that matches nothing is always a mistake;
    // see `reportEmptyScan`, which the PostCSS plugin shares.
    if (
      scanned.files.length === 0 &&
      (options.content?.length || options.extensions !== undefined)
    ) {
      reportEmptyScan(roots(), `Vite's root (${root})`, options.extensions);
    }
    return scanned;
  }

  /**
   * Refresh the sidecar for `sheet`, returning its list, its path, why the file could not
   * be written when it could not, and the files besides the scanned ones that had a say in
   * the list.
   *
   * A failed write is not thrown. It means a locked or read-only cache directory —
   * transient on Windows, permanent in a container whose `node_modules` another user
   * installed — and failing the whole CSS transform over it would take the build down when
   * inlining the list works.
   */
  async function refresh(
    sheet: Stylesheet,
    scanned: CollectResult,
  ): Promise<{ css: string; path: string; refused?: string; others: string[] }> {
    const { configures } = scanned;
    const { classes, others } = await share(sheet, scanned);
    const sidecar = sidecarFor(sheet);
    const { path } = sidecar;
    try {
      const { css } = await sidecar.refresh(classes, { configures });
      return { css, path, others };
    } catch (error) {
      const refused = error instanceof Error ? error.message : String(error);
      return { css: buildPrelude(classes, { configures }), path, refused, others };
    }
  }

  return {
    name: "tailess",
    // `enforce: "pre"` puts us in the same bucket as `@tailwindcss/vite`;
    // `order: "pre"` on the hook itself is what makes us win inside that bucket.
    enforce: "pre",

    configResolved(config) {
      if (config.root) root = config.root;
      contentRoots = options.content?.length
        ? options.content.map((path) => (isAbsolute(path) ? path : resolve(root, path)))
        : undefined;
      cacheDir = config.cacheDir ?? join(root, "node_modules", ".vite");
      sidecars.clear();
      oneFile = config.build?.cssCodeSplit === false;
      const watches =
        config.command === "serve" ? config.server?.watch !== null : Boolean(config.build?.watch);
      missesChanges = watches && readsListOnce(config.plugins ?? [], root);
    },

    configureServer(server) {
      if (watched.has(server.watcher)) return;
      watched.add(server.watcher);

      let timer: ReturnType<typeof setTimeout> | undefined;
      const scanRoots = roots().map((path) => resolve(path));

      // Vite watches its own root. A content root outside it — a monorepo's shared
      // package — was watched only file by file, through `addWatchFile`, so on Linux a
      // *new* file there raised no event at all, and its classes waited for whatever
      // rebuilt the stylesheet next. (Windows reports it anyway.) Tailwind's `@source`
      // does not cover it either: it registers a glob, and Vite only watches a path that
      // exists.
      const own = resolve(root);
      const outside = scanRoots.filter((base) => !within(base, own));
      if (outside.length > 0) server.watcher.add?.(outside);

      /**
       * The class list this server's stylesheets were last told to rebuild for, by the
       * sidecar that holds it — not whether this refresh is the one that rewrote it. The
       * file is shared: Nuxt runs a client and an SSR server off one plugin instance, and
       * the transform hook refreshes too, so another refresh can write the new list first
       * and leave this one reporting no change. Then nothing told this server, and its
       * stylesheet kept the old list: under Nuxt 4, a class in a file nothing imports never
       * reached the browser. None until the first change, which is always passed on.
       */
      const told = new Map<string, string>();

      /**
       * Whether a file the scan reads appeared since the last rescan began — which re-emits
       * the stylesheet even when tailess's list stays the same.
       *
       * Tailwind finds a new file only when the stylesheet is rebuilt, and Vite rebuilds it
       * only for files it already depends on; a file nothing imports is not one. So the
       * classes Tailwind reads from such a file itself, which tailess never lists, waited
       * for an unrelated save — with `@tailwindcss/vite` alone as much as beside tailess,
       * whose re-emit carried them only when the same file changed its list. Not on
       * `unlink`: a rebuild in dev never drops a class Tailwind has seen.
       */
      let appeared = false;
      const skipped = skippedEverywhere(options.ignore);

      /** Scan again, and say which entries this server has to rebuild. */
      const rescan = async (arrived: boolean): Promise<Set<string>> => {
        const scanned = await scan(entries.values());
        const lists = new Map<string, string>();
        const stale = new Set<string>();
        for (const sheet of entries.values()) {
          const { path } = sidecarFor(sheet);
          // Entries that share a sidecar have one list between them.
          if (!lists.has(path)) lists.set(path, (await refresh(sheet, scanned)).css);
          if (arrived || lists.get(path) !== told.get(path)) stale.add(sheet.file);
        }
        for (const [path, css] of lists) told.set(path, css);
        return stale;
      };

      const onChange = (file: string, added = false): void => {
        const path = resolve(file);
        const source =
          isScannable(path, extensions) && scanRoots.some((base) => within(path, base));
        // It can still change which classes a stylesheet needs, as another stylesheet can.
        const other = (): boolean =>
          scanReads(path, [own, ...scanRoots], shared, skipped) &&
          [...entries.values()].some(namesFiles);
        if (!source && !other()) return;
        // From the path: a rescan already running may not list the file yet.
        if (added && scanReads(path, scanRoots, extensions, skipped)) appeared = true;

        clearTimeout(timer);
        timer = setTimeout(() => {
          const arrived = appeared;
          appeared = false;
          rescan(arrived)
            .then((stale) => {
              // Rewriting the sidecar is what makes Tailwind rebuild; re-emitting the
              // entry is what makes Vite re-run this chain and push the new CSS. Vite
              // does not invalidate a stylesheet just because a scanned file changed
              // (`addWatchFile` only registers a watch, not a module dependency), so
              // we can't leave this to somebody else.
              for (const entry of stale) server.watcher.emit?.("change", entry);
            })
            // Never let a failed rescan become an unhandled rejection: that would
            // take down the dev server over a transient file-system error.
            .catch((error: unknown) => {
              console.error("[tailess] could not refresh the class list:", error);
            });
        }, debounceMs);
      };

      server.watcher.on("change", (file) => onChange(file));
      server.watcher.on("add", (file) => onChange(file, true));
      server.watcher.on("unlink", (file) => onChange(file));
    },

    transform: {
      order: "pre",
      async handler(code, id) {
        if (passthroughQuery.test(id)) return null;
        const [file = ""] = id.split("?");
        if (!cssFile.test(file) && !styleBlock.test(id)) return null;

        const entry = resolve(file);
        // Only a stylesheet Tailwind emits utilities into — directly, or through a
        // chain of relative `@import`s. Anywhere else the injection is dead weight,
        // and in a stylesheet Tailwind skips entirely it would leak into the output.
        // Through Vite's own resolver first, so an alias (`@/styles/tailwind.css`) is
        // followed the way the build will follow it; Node's for anything it declines.
        const resolveImport = async (specifier: string, importer: string) => {
          const resolved = await this.resolve?.(specifier, importer).catch(() => null);
          const [path] = resolved?.id.split("?") ?? [];
          return path || resolveWithNode(specifier, importer);
        };
        if (!(await isTailwindEntry(code, entry, undefined, undefined, resolveImport))) return null;

        const sheet = await readSheet(entry, atRulesIn(code), resolveImport);
        entries.set(cssFile.test(file) ? entry : id, sheet);

        // The keys are compiled in, so a `@theme` that moves the breakpoints under
        // them is invisible from the source scan — and three of the four ways it can
        // are silent. This is the one place the CSS itself is in hand. Read before the
        // scan, whose findings it explains, and reported after it, which is what knows
        // the keys and the merge the project has declared for itself.
        const theme = await collectTheme(code, entry);
        const misread = misreadClasses(theme.tokens, theme.utilities);
        misreads.set(entry, misread);

        const scanned = await scan([sheet]);
        const { files, keys, prefixes, ownMerge } = scanned;
        const { css, path, refused, others } = await refresh(sheet, scanned);

        reportDiagnostics(
          [
            ...themeDiagnostics(theme.breakpoints, theme.variants, theme.prefix, keys, prefixes),
            ...mergeDiagnostics(misread, ownMerge),
          ].map((d) => ({ ...d, file: entry })),
          root,
          options.diagnostics,
        );

        // Watch the sources so `build --watch` retriggers, and so Vite's watcher is
        // listening on them in dev even outside its own module graph.
        for (const dependency of [...files, ...others]) this.addWatchFile(dependency);
        if (refused === undefined) this.addWatchFile(path);

        // There is nothing to import if the write failed, and no way to import it from a
        // network share. Inline the list instead: as good for a build, and in dev without
        // the file whose change makes Tailwind compile again.
        const specifier = refused === undefined ? importSpecifier(entry, path) : null;
        if (specifier === null && missesChanges && options.diagnostics !== "off") {
          const why = refused ?? `a stylesheet cannot import from a network share, ${path}`;
          const remedy =
            refused === undefined
              ? "Set `cacheDir` in the Vite config to a folder on a drive."
              : "Make that folder writable, or set `cacheDir` in the Vite config to one that is.";
          warnOnce(
            `cache\0${cacheDir}`,
            `[tailess] Vite's cache folder cannot hold the class list (${why}), so it went ` +
              "into the stylesheet instead, where Tailwind reads it once: a variant class you " +
              "add while this runs has no CSS until you save the stylesheet or restart. A " +
              `build is complete either way. ${remedy}`,
          );
        }
        const injection = specifier === null ? css : `@import "${specifier}";\n`;
        // An import goes with the file's own, the one place postcss-import keeps it: see
        // `afterImports`. The inline list carries a rule, so it goes after every leading
        // statement instead: see `afterStatements`.
        const at = specifier === null ? afterStatements(code) : afterImports(code);
        const head = at === 0 ? "" : `${code.slice(0, at)}\n`;
        return { code: `${head}${injection}${code.slice(at)}`, map: null };
      },
    },
  };
}

export default tailess;
