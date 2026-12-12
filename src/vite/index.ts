/// <reference types="node" />
import { isAbsolute, join, resolve, sep } from "node:path";
import {
  collect,
  isScannable,
  normalizeExtensions,
  scanReads,
  skippedEverywhere,
} from "../extract/collect.js";
import { isTailwindEntry, resolveWithNode } from "../integration/entry.js";
import { afterImports, afterStatements, buildPrelude } from "../integration/inject.js";
import {
  explainMisreads,
  type Misread,
  mergeDiagnostics,
  misreadClasses,
} from "../integration/merge.js";
import { readOptions } from "../integration/options.js";
import { type DiagnosticMode, reportDiagnostics, reportEmptyScan } from "../integration/report.js";
import { createSidecar, importSpecifier, sidecarScope } from "../integration/sidecar.js";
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
  configResolved(config: { root?: string; cacheDir?: string }): void;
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
   * The sidecar under `cacheDir` for what this instance scans. Vite gives every root
   * under one package.json the same `cacheDir`, so a root that does not own it gets a
   * file of its own: see `sidecarScope`.
   */
  const sidecarIn = (cacheDir: string) =>
    createSidecar(
      cacheDir,
      sidecarScope(cacheDir, ".vite", {
        roots: roots(),
        extensions: options.extensions,
        ignore: options.ignore,
      }),
    );
  let sidecar = sidecarIn(join(root, "node_modules", ".vite"));

  /** Tailwind entry stylesheets we've injected into, by absolute path. */
  const entries = new Set<string>();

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

  let warnedAboutSidecar = false;

  /**
   * Re-scan and refresh the sidecar, returning the files that were read and
   * whether the sidecar is usable.
   *
   * A failed write is reported rather than thrown. It means a locked or read-only
   * cache directory — transient on Windows, permanent in a sandboxed CI — and
   * failing the whole CSS transform over it would take the build down when
   * inlining the list would have worked.
   */
  async function refresh(): Promise<{
    files: string[];
    css: string;
    changed: boolean;
    wrote: boolean;
    keys: string[];
    prefixes: string[];
    ownMerge: boolean;
  }> {
    const scanned = roots();
    const { classes, files, diagnostics, keys, configures, prefixes, ownMerge } = await collect({
      roots: scanned,
      ignore: options.ignore,
      extensions: options.extensions,
    });

    // What the scanner could prove wrong, said once, while the project builds — the
    // runtime equivalents only fire once the offending line renders in a browser. A class
    // dropped for one the CSS says is of another kind is told so: see `explainMisreads`.
    reportDiagnostics(
      explainMisreads(diagnostics, [...misreads.values()].flat()),
      root,
      options.diagnostics,
    );

    // An explicit `content` or `extensions` that matches nothing is always a mistake;
    // see `reportEmptyScan`, which the PostCSS plugin shares.
    if (files.length === 0 && (options.content?.length || options.extensions !== undefined)) {
      reportEmptyScan(scanned, `Vite's root (${root})`, options.extensions);
    }

    try {
      const { css, changed } = await sidecar.refresh(classes, { configures });
      return { files, css, changed, wrote: true, keys, prefixes, ownMerge };
    } catch (error) {
      if (!warnedAboutSidecar) {
        warnedAboutSidecar = true;
        console.warn(
          `[tailess] could not write ${sidecar.path}, so the class list is being ` +
            "inlined into your stylesheet instead. Builds are unaffected; in dev, a " +
            "brand-new variant may need a restart to pick up.",
          error,
        );
      }
      return {
        files,
        css: buildPrelude(classes, { configures }),
        changed: false,
        wrote: false,
        keys,
        prefixes,
        ownMerge,
      };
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
      sidecar = sidecarIn(config.cacheDir ?? join(root, "node_modules", ".vite"));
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
       * The class list this server's stylesheet was last told to rebuild for — not
       * whether this refresh is the one that rewrote the sidecar. The file is shared:
       * Nuxt runs a client and an SSR server off one plugin instance, and the transform
       * hook refreshes too, so another refresh can write the new list first and leave
       * this one reporting no change. Then nothing told this server, and its stylesheet
       * kept the old list: under Nuxt 4, a class in a file nothing imports never reached
       * the browser. Undefined until the first change, which is always passed on.
       */
      let told: string | undefined;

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

      const onChange = (file: string, added = false): void => {
        const path = resolve(file);
        if (!isScannable(path, extensions)) return;
        if (!scanRoots.some((base) => within(path, base))) return;
        // From the path: a rescan already running may not list the file yet.
        if (added && scanReads(path, scanRoots, extensions, skipped)) appeared = true;

        clearTimeout(timer);
        timer = setTimeout(() => {
          const arrived = appeared;
          appeared = false;
          refresh()
            .then(({ css }) => {
              if (css === told && !arrived) return;
              told = css;
              // Rewriting the sidecar is what makes Tailwind rebuild; re-emitting the
              // entry is what makes Vite re-run this chain and push the new CSS. Vite
              // does not invalidate a stylesheet just because a scanned file changed
              // (`addWatchFile` only registers a watch, not a module dependency), so
              // we can't leave this to somebody else.
              for (const entry of entries) server.watcher.emit?.("change", entry);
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

        entries.add(entry);

        // The keys are compiled in, so a `@theme` that moves the breakpoints under
        // them is invisible from the source scan — and three of the four ways it can
        // are silent. This is the one place the CSS itself is in hand. Read before the
        // scan, whose findings it explains, and reported after it, which is what knows
        // the keys and the merge the project has declared for itself.
        const theme = await collectTheme(code, entry);
        const misread = misreadClasses(theme.tokens, theme.utilities);
        misreads.set(entry, misread);

        const { files, css, wrote, keys, prefixes, ownMerge } = await refresh();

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
        for (const dependency of files) this.addWatchFile(dependency);
        if (wrote) this.addWatchFile(sidecar.path);

        const specifier = wrote ? importSpecifier(entry, sidecar.path) : null;
        // No relative path exists when the two sit on different Windows drives (a
        // `cacheDir` pointed at another volume), and there is nothing to import if
        // the write failed. Inline the list instead: still correct, it just loses
        // the mtime signal that makes Tailwind rebuild in dev.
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
