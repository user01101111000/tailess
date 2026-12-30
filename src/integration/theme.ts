/// <reference types="node" />
import { dirname, resolve } from "node:path";
import {
  containerKeys,
  maxContainerKeys,
  maxScreenKeys,
  screenKeys,
  screens,
  stateKeys,
} from "../constants.js";
import type { Diagnostic } from "../extract/diagnose.js";
import { packageFolder, packageNameIn } from "../extract/packages.js";
import { atRulesIn, importRulesIn, withoutText } from "./css.js";
import { maxDepth, tailwindPrefixIn } from "./entry.js";
import { type ImportResolver, readImport, remote } from "./stylesheet.js";

/**
 * Breakpoints tailess ships keys for, checked against the ones the project's CSS
 * actually defines.
 *
 * `screenKeys` and `screens` are compiled in — they have to be, since the keys are a
 * closed union the compiler checks and `screens` is read from JS for `matchMedia`.
 * A `@theme` block can move all of that underneath them, and three of the four ways
 * it can are completely silent:
 *
 * - `--breakpoint-sm: initial` removes a breakpoint. `ss({ sm: … })` still compiles,
 *   still emits `sm:`, and no rule is ever generated for it.
 * - `--breakpoint-*: initial` removes every one of them at once, as do the wider
 *   `--*: initial` and the prefix form `--breakpoint-s-*: initial`.
 * - `--breakpoint-md: 50rem` keeps the key working but makes `screens.md` a lie, so
 *   JS and CSS disagree about where the breakpoint is.
 *
 * The fourth — adding `--breakpoint-3xl` — is at least loud, because `ss({ "3xl": … })`
 * is a compile error. It is reported anyway, since the error says nothing about the
 * escape hatch that does work.
 *
 * **`@config` silences all of it.** A v3-style JS config can set `theme.screens` too,
 * and that is a JavaScript file this never opens — evaluating a consumer's config is a
 * far larger surface than the question warrants. Rather than answer from half the
 * inputs and risk being confidently wrong, a project with a `@config` anywhere in its
 * stylesheet chain gets no answer at all.
 */

/**
 * `@theme`, with or without a modifier (`inline`, `static`, `reference`).
 *
 * The lookahead is what keeps `@theme-ui` and `"@theme/tokens.css"` from matching:
 * `\b` alone treats `-` and `/` as boundaries, and `[^{]*` would then run to the next
 * `{` anywhere in the file and read an ordinary rule's body as a theme. That turned an
 * aliased `@import` into a warning about CSS that was doing nothing wrong. Excluding
 * `;`, `"` and `'` from the gap keeps the scan inside one at-rule prelude.
 */
const themeAtRule = /@theme(?=[\s{])[^{;"']*\{/gi;

/** A `--breakpoint-*` custom property inside one. */
const breakpointDecl = /--breakpoint-([\w-]*\*|[\w-]+)\s*:\s*([^;}]*)/g;

/** Tailwind's whole-theme reset, which takes the breakpoints with it. */
const themeReset = /--\*\s*:\s*([^;}]*)/g;

/**
 * `@custom-variant <name>`, in either the `(…)` or the `{ … @slot; }` form.
 *
 * Only the name is needed: whatever the body says, Tailwind registers it as a static
 * variant, and a static variant tailess has no key for is a compile error on a class
 * that works perfectly.
 */
const customVariantAtRule = /@custom-variant\s+([\w-]+)/g;

/** Every key `ss` accepts, for deciding whether a custom variant is already one. */
const everyKey = new Set<string>([
  ...stateKeys,
  ...screenKeys,
  ...maxScreenKeys,
  ...containerKeys,
  ...maxContainerKeys,
]);

/**
 * Every `@custom-variant` name `css` defines that tailess has no key for.
 *
 * A redefinition of a name that *is* a key is deliberately not reported: Tailwind
 * simply replaces the variant, the key still resolves, and the class still works —
 * whether the new meaning is what the author wanted is not something this can judge,
 * and guessing would fire a warning at working CSS.
 */
export function customVariantsIn(source: string): string[] {
  if (hasJsConfig(source)) return [];
  const css = withoutText(source);
  const found: string[] = [];

  customVariantAtRule.lastIndex = 0;
  for (let m = customVariantAtRule.exec(css); m !== null; m = customVariantAtRule.exec(css)) {
    const name = m[1] as string;
    if (!everyKey.has(name) && !found.includes(name)) found.push(name);
  }

  return found;
}

/**
 * True if the project defers part of its theme to a v3-style JavaScript config, with `@config`.
 *
 * That file can set `theme.screens`, and it is not something this opens — so when one
 * is present the CSS in hand is only part of the answer, and the honest response is
 * none at all rather than a confident one drawn from half the inputs.
 */
export function hasJsConfig(css: string): boolean {
  return atRulesIn(css).some(({ name }) => name.toLowerCase() === "config");
}

/**
 * One `--breakpoint-*` declaration, in source order.
 *
 * Order is the whole point of keeping these as a list rather than a map: `initial`
 * removes what came before it and nothing after, so `--breakpoint-md: 50rem` followed
 * by `--breakpoint-*: initial` leaves `md` gone, while the same two lines the other
 * way round leave it working at 50rem. A map would read both as the same input.
 */
export interface BreakpointDecl {
  /** The key, `*` for a whole-namespace reset, or `<prefix>*` for a partial one. */
  name: string;
  value: string;
}

/**
 * Every `--breakpoint-*` declared in a `@theme` block of `css`, in source order.
 *
 * Text rather than an AST because both integrations have to agree, and only one of
 * them has an AST at the point this runs. Declarations outside `@theme` are ignored:
 * a `--breakpoint-x` in a plain rule is an ordinary custom property and defines no
 * variant — confirmed against the compiler, which leaves the breakpoint untouched.
 */
export function breakpointsIn(source: string): BreakpointDecl[] {
  const found: BreakpointDecl[] = [];
  if (hasJsConfig(source)) return [];

  for (const body of themeBodies(source)) {
    // Both patterns, interleaved by position, because `--*: initial` and a
    // `--breakpoint-*` line only mean what they do relative to each other.
    const hits: Array<{ at: number; decl: BreakpointDecl }> = [];
    breakpointDecl.lastIndex = 0;
    for (let m = breakpointDecl.exec(body); m !== null; m = breakpointDecl.exec(body)) {
      hits.push({ at: m.index, decl: { name: m[1] as string, value: (m[2] ?? "").trim() } });
    }
    themeReset.lastIndex = 0;
    for (let m = themeReset.exec(body); m !== null; m = themeReset.exec(body)) {
      hits.push({ at: m.index, decl: { name: "*", value: (m[1] ?? "").trim() } });
    }
    hits.sort((a, b) => a.at - b.at);
    for (const hit of hits) found.push(hit.decl);
  }

  return found;
}

/**
 * The text inside each `{ … }` that follows `opener` in `source`, comments and strings
 * removed first.
 *
 * A commented-out declaration is not one, and reporting it would be a warning fired
 * at code that is already doing the right thing — the failure mode this whole check
 * is written to avoid. Stripping first also settles brace counting, since a comment
 * is free to hold an unmatched `{`. No breakpoint value is ever quoted, so nothing real is
 * lost with the strings — while a quoted one holding the text of a whole `@theme` block (a
 * `content:` value, a `url()`) would otherwise be read as CSS and reported.
 *
 * Walks to the matching `}` so a declaration after the block is not read as part of it.
 * Values can hold braces only inside a string, and the strings are gone.
 */
function blocks(source: string, opener: RegExp): Array<{ head: RegExpExecArray; body: string }> {
  const css = withoutText(source);
  const found: Array<{ head: RegExpExecArray; body: string }> = [];
  opener.lastIndex = 0;
  for (let match = opener.exec(css); match !== null; match = opener.exec(css)) {
    let depth = 1;
    let end = opener.lastIndex;
    while (end < css.length && depth > 0) {
      const ch = css.charCodeAt(end);
      if (ch === 123) depth += 1;
      else if (ch === 125) depth -= 1;
      end += 1;
    }
    found.push({
      head: match,
      body: css.slice(opener.lastIndex, depth === 0 ? end - 1 : css.length),
    });
    opener.lastIndex = end;
  }
  return found;
}

/** The body of every `@theme` block in `source`. */
function themeBodies(source: string): string[] {
  return blocks(source, themeAtRule).map((block) => block.body);
}

/**
 * One custom property declared in a `@theme` block, in source order: `text-hero` for
 * `--text-hero: 4rem`, `text-*` for a namespace reset, `*` for the whole-theme one.
 */
export interface ThemeDecl {
  /** The name without its leading `--`. */
  name: string;
  value: string;
}

/** Any custom property inside a `@theme` block, the resets included. */
const themeDecl = /--([\w-]*\*|[\w-]+)\s*:\s*([^;}]*)/g;

/**
 * Every custom property declared in a `@theme` block of `source`, in source order.
 *
 * The same reading as {@link breakpointsIn}, for every namespace at once: a theme token
 * names a utility (`--text-hero` is `text-hero`), and what `tailwind-merge` makes of
 * that name is a question about the token, not about the breakpoints.
 */
export function themeDeclsIn(source: string): ThemeDecl[] {
  if (hasJsConfig(source)) return [];
  const found: ThemeDecl[] = [];
  for (const body of themeBodies(source)) {
    themeDecl.lastIndex = 0;
    for (let m = themeDecl.exec(body); m !== null; m = themeDecl.exec(body)) {
      found.push({ name: m[1] as string, value: (m[2] ?? "").trim() });
    }
  }
  return found;
}

/**
 * A static `@utility` the project's CSS defines, with what its body declares.
 *
 * Read so the build can tell when `tailwind-merge`, which only knows Tailwind's own
 * utilities, files the name under a group whose properties it does not set.
 */
export interface UtilityDecl {
  /** The class: `bg-grid` for `@utility bg-grid { … }`. */
  name: string;
  /** The properties the body declares, nested rules included, lower-cased but for custom ones. */
  properties: string[];
  /** The classes it pulls in with `@apply`. */
  applies: string[];
}

/** `@utility <name> {`, the name everything up to the brace. */
const utilityAtRule = /@utility\s+([^\s{]+)\s*\{/g;

/** A declaration at the start of a statement: the property and its colon. */
const declaration = /^(--[\w-]+|-?[A-Za-z][\w-]*)\s*:/;

/**
 * Every static `@utility` in `source`. A functional one (`tab-*`) takes a value the
 * name does not show, and is left out.
 */
export function utilitiesIn(source: string): UtilityDecl[] {
  if (hasJsConfig(source)) return [];
  const found: UtilityDecl[] = [];
  for (const { head, body } of blocks(source, utilityAtRule)) {
    const name = head[1] as string;
    if (name.includes("*")) continue;
    const properties: string[] = [];
    const applies: string[] = [];
    // A statement ends at `;` or `}`. One that ends at `{` is a selector or an at-rule's
    // prelude — `&:hover`, `@media (hover: hover)` — whose colon is not a declaration's.
    let start = 0;
    for (let i = 0; i <= body.length; i += 1) {
      const ch = body[i];
      if (i < body.length && ch !== "{" && ch !== "}" && ch !== ";") continue;
      const statement = body.slice(start, i).trim();
      start = i + 1;
      if (ch === "{" || statement === "") continue;
      if (/^@apply\s/.test(statement)) {
        applies.push(...statement.slice(6).split(/\s+/).filter(Boolean));
        continue;
      }
      const property = declaration.exec(statement)?.[1];
      if (property === undefined) continue;
      properties.push(property.startsWith("--") ? property : property.toLowerCase());
    }
    found.push({ name, properties, applies });
  }
  return found;
}

/** The theme of a stylesheet, and of those it imports. */
export interface CollectedTheme {
  /** `--breakpoint-*` declarations, in the order the browser would apply them. */
  breakpoints: BreakpointDecl[];
  /** `@custom-variant` names tailess has no key for. */
  variants: string[];
  /**
   * The prefix Tailwind was imported with, which the project has to hand `configure()`
   * too. Only `@import … prefix(…)` is read: a v3 `@config` file can set one as well, and
   * that is JavaScript this never opens.
   */
  prefix?: string | undefined;
  /**
   * Every custom property the `@theme` blocks declare, in the order the browser would
   * apply them — the tokens whose names become utilities, and the resets between them.
   */
  tokens: ThemeDecl[];
  /** The static `@utility` rules, with what each declares. */
  utilities: UtilityDecl[];
}

/**
 * Whether `specifier`, in a stylesheet in the folder `base`, is a file of the project. What a
 * package adds to the theme is not the project's to declare a key for.
 */
const isOwn = (specifier: string, base: string): boolean =>
  specifier.startsWith(".") ||
  !(remote.test(specifier) || packageFolder(packageNameIn(specifier), base));

/**
 * Every breakpoint declared by `css` and by the project's stylesheets that it imports, by a
 * path or through `resolveImport`, in the order the browser would see them, and the rest of
 * what they say of the theme.
 *
 * Same traversal and the same budget as {@link isTailwindEntry}, because it is the
 * same shape of question — a project that splits its theme into `theme.css` and
 * imports it is ordinary, and the answer has to follow it there. Behind an alias it was not
 * followed, so `@import "@/theme.css"` hid a removed breakpoint, and a prefix that no
 * `configure()` names.
 *
 * Imports come first and in source order, then the file's own declarations, which is
 * where CSS puts them: `@import` has to precede every other rule, so the importing
 * file's text is always the later one. Getting this backwards made a later import
 * that restores a default look like drift.
 */
export function collectTheme(
  css: string,
  file?: string,
  resolveImport?: ImportResolver,
): Promise<CollectedTheme> {
  return themeOf(css, file && resolve(file), maxDepth, new Set(), resolveImport);
}

/** {@link collectTheme}, `hops` `@import`s at most from here, and to no file of `seen`. */
async function themeOf(
  css: string,
  file: string | undefined,
  hops: number,
  seen: Set<string>,
  resolveImport: ImportResolver | undefined,
): Promise<CollectedTheme> {
  const prefix = tailwindPrefixIn(css);
  const empty: CollectedTheme = {
    breakpoints: [],
    variants: [],
    prefix,
    tokens: [],
    utilities: [],
  };
  if (hasJsConfig(css)) return empty;

  const own: CollectedTheme = {
    breakpoints: breakpointsIn(css),
    variants: customVariantsIn(css),
    prefix,
    tokens: themeDeclsIn(css),
    utilities: utilitiesIn(css),
  };
  if (hops === 0 || !file) return own;

  const imported: CollectedTheme = { breakpoints: [], variants: [], tokens: [], utilities: [] };
  for (const { specifier } of importRulesIn(css)) {
    if (!isOwn(specifier, dirname(file))) continue;
    const next = await readImport(specifier, file, resolveImport);
    if (next === undefined || seen.has(next.file)) continue;
    seen.add(next.file);
    // One `@config` anywhere in the chain silences the whole answer, not just its own
    // file: what it sets would apply to every one of them.
    if (hasJsConfig(next.css)) return empty;
    const from = await themeOf(next.css, next.file, hops - 1, seen, resolveImport);
    imported.breakpoints.push(...from.breakpoints);
    imported.variants.push(...from.variants);
    imported.tokens.push(...from.tokens);
    imported.utilities.push(...from.utilities);
    // Tailwind is often imported from a file the entry pulls in, so the prefix has to
    // travel back up the chain the same way the breakpoints do.
    imported.prefix ??= from.prefix;
  }

  return {
    breakpoints: [...imported.breakpoints, ...own.breakpoints],
    variants: [...new Set([...imported.variants, ...own.variants])],
    prefix: own.prefix ?? imported.prefix,
    tokens: [...imported.tokens, ...own.tokens],
    utilities: [...imported.utilities, ...own.utilities],
  };
}

/** True for the value Tailwind reads as "remove this". */
const isRemoval = (value: string): boolean => value.toLowerCase() === "initial";

/**
 * Replay the declarations over Tailwind's defaults and return what is left.
 *
 * This is the whole model: a `@theme` is a sequence of edits, not a set of values.
 * `initial` on a name removes it, on `*` removes everything, and on `<prefix>*`
 * removes every name that starts with the prefix — which includes the exact name, so
 * `--breakpoint-sm-*: initial` takes `sm` with it. Anything else sets a value.
 */
function resolveBreakpoints(declared: readonly BreakpointDecl[]): Map<string, string> {
  const resolved = new Map<string, string>(screenKeys.map((key) => [key, screens[key]]));

  for (const { name, value } of declared) {
    const wildcard = name === "*" || name.endsWith("*");
    if (isRemoval(value)) {
      if (name === "*") {
        resolved.clear();
      } else if (wildcard) {
        const prefix = name.slice(0, -1).replace(/-$/, "");
        for (const key of [...resolved.keys()]) {
          if (key.startsWith(prefix)) resolved.delete(key);
        }
      } else {
        resolved.delete(name);
      }
      continue;
    }
    // A wildcard is only ever a reset; it never names a breakpoint of its own.
    if (!wildcard) resolved.set(name, value);
  }

  return resolved;
}

/** A breakpoint written as a plain length, which is the only form worth comparing. */
const length = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|rem|em)$/i;

/**
 * True when two breakpoint values describe the same width.
 *
 * v4 spells the defaults in `rem` where v3 spelled them in `px`, so a project that
 * pins the v3 numbers — the standard migration, and a very common `@theme` — declares
 * `--breakpoint-md: 768px` for the width tailess already exports as `48rem`. Nothing
 * has drifted there, and saying so would fire five warnings on a build that is fine.
 *
 * Inside a media query `rem` and `em` both resolve against the *initial* font size
 * rather than the root element's, so 16 is exact rather than an assumption.
 */
function sameWidth(a: string, b: string): boolean {
  if (a === b) return true;
  const left = length.exec(a);
  const right = length.exec(b);
  if (!left || !right) return false;
  const px = (m: RegExpExecArray) => Number(m[1]) * (m[2]?.toLowerCase() === "px" ? 1 : 16);
  return px(left) === px(right);
}

/**
 * What to say about a stylesheet that imports Tailwind with `prefix(…)` when nothing the
 * build scans hands tailess the same prefix. `tailess check` says it too.
 *
 * It says what the build could not read rather than that nothing calls `configure()`:
 * a call with the prefix in a variable is a call, and being told there was none sent
 * people looking for a missing line they had written.
 */
export function unconfiguredPrefix(prefix: string): string {
  return (
    `your CSS imports Tailwind with prefix(${prefix}), so the working class is ` +
    `"${prefix}:md:p-4" — but no file this build scans hands configure() that prefix as a ` +
    `string, so the build lists tailess's classes with the variants first, as ` +
    `"md:${prefix}:p-4", which no rule is generated for. Every runtime-built class is ` +
    `unstyled. Call configure({ prefix: "${prefix}" }) where your app starts, on the ` +
    "server and in the browser. The build reads the prefix off that call, so write it " +
    "there as a string, not a variable."
  );
}

/**
 * Compare what the theme leaves in place against what tailess ships, and report only
 * the differences that change what a call site can do.
 *
 * Nothing is reported for a theme that merely restates a default — in any unit — or
 * that customises anything other than the breakpoints.
 *
 * `keys` are the keys the project has declared itself (`CollectResult.keys`). A note
 * about a breakpoint or variant the CSS adds says how to declare a key for it, so it is
 * left out for one that already is.
 *
 * `prefixes` are the ones the project hands `configure()` (`CollectResult.prefixes`). A
 * prefix the CSS imports Tailwind with is reported unless it is one of them.
 */
export function themeDiagnostics(
  declared: readonly BreakpointDecl[],
  variants: readonly string[] = [],
  prefix?: string | undefined,
  keys: Iterable<string> = [],
  prefixes: readonly string[] = [],
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const own = new Set(keys);

  // Reported first and on its own, because it is not drift — it is total. Every class
  // tailess builds puts its variants in front of the prefix, where no rule is generated
  // for it, so nothing else this function could say would matter next to it.
  if (prefix !== undefined && !prefixes.includes(prefix)) {
    out.push({ kind: "unconfigured-prefix", message: unconfiguredPrefix(prefix) });
  }

  // Adding a variant or a breakpoint, and moving a width, all leave CSS that works: they
  // are notes, and `informational` keeps `diagnostics: "error"` from failing a project
  // that declared its keys exactly as the README says to.
  for (const name of variants) {
    if (own.has(name)) continue;
    out.push({
      kind: "theme-drift",
      informational: true,
      message:
        `your CSS defines the "${name}" variant, which tailess has no built-in key for. ` +
        `The class works — declare the key to write ss({ "${name}": … }) (see "Keys your ` +
        `own CSS adds" in the README), or reach it with withPrefix("${name}", …).`,
    });
  }

  if (declared.length === 0) return out;

  const resolved = resolveBreakpoints(declared);
  const known = new Set<string>(screenKeys);

  for (const key of screenKeys) {
    const value = resolved.get(key);
    if (value === undefined) {
      out.push({
        kind: "theme-drift",
        message:
          `your theme removes the "${key}" breakpoint, but tailess still offers it as a ` +
          `key — ss({ "${key}": … }) compiles, emits "${key}:", and no rule is generated ` +
          "for it.",
      });
    } else if (!sameWidth(value, screens[key])) {
      out.push({
        kind: "theme-drift",
        informational: true,
        message:
          `your theme sets "${key}" to ${value}, but tailess exports screens.${key} as ` +
          `${screens[key]} — the classes are fine, but matching this breakpoint from JS ` +
          "will use the wrong width.",
      });
    }
  }

  for (const name of resolved.keys()) {
    if (known.has(name) || own.has(name)) continue;
    out.push({
      kind: "theme-drift",
      informational: true,
      message:
        `your theme adds the "${name}" breakpoint, which tailess has no built-in key for. ` +
        `The class works — declare the key to write ss({ "${name}": … }) (see "Keys your ` +
        `own CSS adds" in the README), or reach it with withPrefix("${name}", …).`,
    });
  }

  return out;
}
