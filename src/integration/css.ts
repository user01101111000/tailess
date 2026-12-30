/**
 * The text of a stylesheet, read for its at-rules.
 *
 * Everything that asks a stylesheet what it imports or declares goes through here, since a
 * comment and a string can hold the same words. A comment that named `@import "tailwindcss"`
 * was taken for that import, and the whole class list went into the CSS of the site.
 */

/**
 * A string. A quote in one, and a line break, take a backslash.
 *
 * Its plain characters have a loop of their own. In one loop with the backslash, each costs a
 * step on the stack of the regular expression, and a font of 8 MB, inlined in a stylesheet that
 * the entry imports, ended a PostCSS build with "Maximum call stack size exceeded".
 */
const quoted = String.raw`"[^"\\\n]*(?:\\[\s\S][^"\\\n]*)*"|'[^'\\\n]*(?:\\[\s\S][^'\\\n]*)*'`;

/** A comment, or a string: whichever opens first holds the other. */
const commentOrString = new RegExp(String.raw`/\*[\s\S]*?(?:\*/|$)|${quoted}`, "g");

/**
 * `css` without its comments. The `/*` of a wildcard in quotes, `@source "../ui/*.tsx"`,
 * opens none: taken for one, it hid all that came before the next comment's end.
 */
export const withoutComments = (css: string): string =>
  css.replace(commentOrString, (found) => (found.startsWith("/*") ? " " : found));

/** `css` without its comments and its strings. */
export const withoutText = (css: string): string => css.replace(commentOrString, " ");

/** An at-rule: its name as it is written, and what stands before its `;` or its block. */
export interface AtRule {
  name: string;
  params: string;
}

const stringOrAtRule = new RegExp(
  String.raw`${quoted}|@([\w-]+)([^;{}"']*(?:(?:${quoted})[^;{}"']*)*)`,
  "g",
);

/** The at-rules of `css`, in order. */
export function atRulesIn(css: string): AtRule[] {
  const rules: AtRule[] = [];
  for (const [, name, params = ""] of withoutComments(css).matchAll(stringOrAtRule)) {
    if (name !== undefined) rules.push({ name, params: params.trim() });
  }
  return rules;
}

/** An `@import`: what it names, and the options behind that. */
export interface ImportRule {
  specifier: string;
  options: string;
}

/** A path in quotes, which may be in a `url(…)`. Tailwind reads no path without them. */
const target = /^(?:url\(\s*)?(?:"([^"]+)"|'([^']+)')\s*\)?/i;

/**
 * Every `@import` of `css`, in source order. The name of an at-rule can be in upper case, and
 * nothing need stand between it and a quote: a minifier writes `@import"a.css"`.
 */
export function importRulesIn(css: string): ImportRule[] {
  return atRulesIn(css).flatMap(({ name, params }) => {
    if (name.toLowerCase() !== "import") return [];
    const [all = "", double, single] = target.exec(params) ?? [];
    const specifier = double ?? single;
    return specifier === undefined ? [] : [{ specifier, options: params.slice(all.length).trim() }];
  });
}

/**
 * Whether an `@import` has the `reference` option: Tailwind then takes the theme of the file it
 * names, and none of its CSS. `@reference` is the newer way to write it.
 */
export const isReference = (options: string): boolean => /(?:^|\s)reference(?=\s|$)/.test(options);
