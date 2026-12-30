/// <reference types="node" />
import { resolve } from "node:path";
import { atRulesIn, importRulesIn, isReference } from "./css.js";
import { readImport, remote } from "./stylesheet.js";

/**
 * A stylesheet is worth injecting into only if Tailwind can emit utilities there —
 * which means it pulls Tailwind in, directly or through a chain of `@import`s.
 *
 * Getting this wrong is costly in both directions, and both were measured against
 * the real compiler:
 *
 * - Too narrow and a split setup silently gets nothing. `app.css` containing just
 *   `@import "./tailwind.css";` is a normal way to organise styles, and the
 *   candidate list has to reach it.
 * - Too wide and `@source` leaks verbatim into the output of stylesheets Tailwind
 *   never compiles (a plain `.css` with no Tailwind at-rules bails immediately).
 *
 * A file Tailwind compiles but puts no utilities in, such as a CSS module that takes the
 * theme by `@reference`, is one of the others too. It has no use for the list, and the
 * marker beside the list is a rule for `:root`: in a CSS module, that ended a Next.js build
 * on webpack with 'Selector ":root" is not pure'.
 */

/**
 * How many `@import` hops to follow before giving up. The `seen` set already stops a
 * cycle, so this only bounds the work; three hops was too few for a real layout
 * (`app.css` → `base.css` → `theme.css` → `tokens.css` → Tailwind), and the fourth hop
 * got no injection and no warning.
 */
export const maxDepth = 8;

// An at-rule's *name* is ASCII case-insensitive in CSS, so `@Import` is the same rule as
// `@import`. The specifier is not: it resolves as a path.
const tailwindSpecifier = /(?:^|[/\\])tailwindcss(?:$|[/\\])|^tailwindcss/;

/** True if an `@import` specifier refers to Tailwind itself. */
export function isTailwindSpecifier(specifier: string): boolean {
  return tailwindSpecifier.test(specifier.trim());
}

/** True if this stylesheet has a `@tailwind utilities` (or `all`) at-rule. */
export function hasUtilitiesAtRule(css: string): boolean {
  return atRulesIn(css).some(
    ({ name, params }) => name.toLowerCase() === "tailwind" && /^(?:utilities|all)\b/i.test(params),
  );
}

/** Tailwind v4's `prefix(…)` import option, which renames every class it generates. */
const prefixOption = /\bprefix\(\s*([\w-]+)\s*\)/i;

/**
 * The prefix Tailwind was imported with, if any.
 *
 * `@import "tailwindcss" prefix(tw)` makes the working class `tw:hover:underline`. Until
 * `configure({ prefix: "tw" })` says so, tailess puts the variant in front —
 * `hover:tw:underline` — and no class it builds has a rule. The failure is completely silent
 * otherwise: the plugin runs, the marker is written, the integration check passes, and
 * nothing on the page has styles.
 */
export function tailwindPrefixIn(css: string): string | undefined {
  for (const { specifier, options } of importRulesIn(css)) {
    const prefix = isTailwindSpecifier(specifier) && prefixOption.exec(options)?.[1];
    if (prefix) return prefix;
  }
  return undefined;
}

/** What {@link isTailwindEntry} can be told about the build a stylesheet is part of. */
export interface EntryOptions {
  /**
   * The bundler's own resolver, for an `@import` that is not a relative path. It is given
   * what the `@import` names and the absolute path of the file that has it, and answers with
   * the path of a file.
   *
   * Only it can follow an alias, `@import "@/styles/tailwind.css"`. Where it has no answer, or
   * fails, the file is looked for as Tailwind does it by itself, which finds the stylesheet of
   * another package.
   */
  resolve?:
    | ((specifier: string, importer: string) => string | undefined | Promise<string | undefined>)
    | undefined;
}

/**
 * Whether a stylesheet is one that Tailwind puts its utilities in: it imports Tailwind, or
 * another stylesheet that does, and not by `reference`. Only such a one can be handed the
 * classes. In any other, the `@source inline(…)` they come in can be left standing in the CSS
 * a browser gets.
 *
 * `file` is the stylesheet's path. Without it, only its own text is read, and none of what
 * it imports.
 *
 * An app's stylesheet often gets Tailwind from another package, or through an alias; see
 * {@link EntryOptions.resolve}. When neither was followed, no class of such an app had any
 * CSS, and a warning in development told its author to add a plugin that was already there.
 */
export async function isTailwindEntry(
  css: string,
  file?: string,
  options: EntryOptions = {},
): Promise<boolean> {
  const seen = new Set<string>();

  const reaches = async (css: string, file: string | undefined, hops: number): Promise<boolean> => {
    // Nothing of what an `@import … reference` names comes out in this stylesheet.
    const specifiers = importRulesIn(css).flatMap(({ specifier, options }) =>
      isReference(options) ? [] : specifier,
    );
    if (specifiers.some(isTailwindSpecifier) || hasUtilitiesAtRule(css)) return true;
    if (hops === 0 || !file) return false;

    for (const specifier of specifiers) {
      if (remote.test(specifier)) continue;
      const next = await readImport(specifier, resolve(file), options.resolve);
      if (next === undefined || seen.has(next.file)) continue;
      seen.add(next.file);
      if (await reaches(next.css, next.file, hops - 1)) return true;
    }
    return false;
  };

  return reaches(css, file, maxDepth);
}
