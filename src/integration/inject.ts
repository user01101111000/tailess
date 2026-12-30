import { configureProperty, markerProperty } from "../internal/marker.js";

/**
 * Candidates per `@source inline(...)` directive. A single directive would work
 * fine — the limit only keeps the injected CSS from becoming one unreadable line
 * in devtools.
 */
const chunkSize = 200;

/** Custom property the runtime reads to confirm the integration is wired up. */
export { markerProperty };

/**
 * A `:root` rule the runtime can observe. Tailwind passes plain CSS through
 * untouched, so this survives compilation and lets a missing integration produce
 * a real error message instead of silently unstyled elements.
 */
export const markerRule = `:root{${markerProperty}:1}`;

/**
 * Split candidates into the quoted payloads of one or more `@source inline(…)`
 * directives, each ready to write between the parentheses.
 *
 * `@source inline()` is Tailwind's own safelist directive, so these candidates go
 * through the exact same pipeline as classes found in source: unknown ones are
 * ignored rather than fatal, and variants/theme values resolve identically.
 *
 * Double-quoted, except for candidates that carry a double quote themselves —
 * `after:content-["x"]` — which get single-quoted directives of their own. Tailwind
 * reads neither `\"` nor `\22` inside the string, so the other quote is the only
 * way to carry one; such a class used to be dropped, and was silently unstyled.
 */
export function sourceLiterals(classes: readonly string[]): string[] {
  const literals: string[] = [];
  const plain = classes.filter((cls) => !cls.includes('"'));
  const quoted = classes.filter((cls) => cls.includes('"'));
  for (const [list, quote] of [
    [plain, '"'],
    [quoted, "'"],
  ] as const) {
    for (let i = 0; i < list.length; i += chunkSize) {
      literals.push(`${quote}${list.slice(i, i + chunkSize).join(" ")}${quote}`);
    }
  }
  return literals;
}

/**
 * A stylesheet's leading block-less statements, in order: each one's name, lowercased,
 * and the offset just past its `;`. Comments between them are skipped; the first rule,
 * block or unterminated statement ends the run.
 */
function* leadingStatements(css: string): Generator<{ name: string; end: number }> {
  let i = 0;
  for (;;) {
    while (i < css.length) {
      if (/\s/.test(css[i] as string)) i += 1;
      else if (css.startsWith("/*", i)) {
        const close = css.indexOf("*/", i + 2);
        if (close === -1) return;
        i = close + 2;
      } else break;
    }
    if (css[i] !== "@") return;
    const name = (/^@([\w-]*)/.exec(css.slice(i, i + 64))?.[1] ?? "").toLowerCase();
    let depth = 0;
    let j = i + 1;
    for (; j < css.length; j += 1) {
      const c = css[j];
      if (c === '"' || c === "'") {
        // A font URL's query is full of `;` — `wght@400;700` — inside the quotes.
        let k = j + 1;
        while (k < css.length && css[k] !== c && css[k] !== "\n") k += css[k] === "\\" ? 2 : 1;
        j = k;
      } else if (c === "(") depth += 1;
      else if (c === ")") depth -= 1;
      else if (c === "{") return;
      else if (c === ";" && depth <= 0) break;
    }
    if (j >= css.length) return;
    yield { name, end: j + 1 };
    i = j + 1;
  }
}

/**
 * Where a stylesheet's leading block-less statements end: comments, `@charset`,
 * `@import`, `@layer a, b;`, `@namespace`, and Tailwind's own `@source`, `@plugin`,
 * `@config` or `@custom-variant`. The inline list goes there rather than at offset 0.
 *
 * CSS ignores an `@import` that follows a rule, and the inline list carries one — the
 * marker. Prepended, it pushed a font's `@import url("https://fonts…")` behind
 * `:root{--tailess:1}`, and the font vanished from dev and production CSS alike.
 */
export function afterStatements(css: string): number {
  let end = 0;
  for (const statement of leadingStatements(css)) end = statement.end;
  return end;
}

/**
 * Where a stylesheet's own leading `@import`s end: past `@charset`, `@layer a, b;` and
 * the consecutive `@import`s after them. The one place another `@import` is valid.
 *
 * postcss-import, which Vite runs ahead of a project's own PostCSS plugins, deletes an
 * `@import` that follows any other statement, and says so only in Vite's log. Put after
 * every leading statement, the sidecar's import followed shadcn/ui's
 * `@custom-variant dark (…);`, or a `@plugin` or `@source` line, and with Tailwind
 * compiled through PostCSS every runtime-built class lost its CSS.
 */
export function afterImports(css: string): number {
  let end = 0;
  let imported = false;
  for (const { name, end: at } of leadingStatements(css)) {
    if (name === "import") {
      imported = true;
      end = at;
    } else if (!imported && (name === "charset" || name === "layer")) end = at;
    else break;
  }
  return end;
}

/** What the build knows about the project that the browser should, beyond its classes. */
export interface PreludeOptions {
  /**
   * The app calls `configure()` with a merge, keys or a prefix — `collect().configures`.
   * Marked beside the marker, so a browser where that call never ran can say so rather
   * than render with the defaults.
   */
  configures?: boolean | undefined;
}

/**
 * The CSS that hands `classes` to Tailwind: a `@source inline(…)` directive for them, after the
 * marker rule that tells the runtime they were handed over.
 *
 * It goes at the end of the stylesheet that imports Tailwind. Before the `@import`s, the rule in
 * it would cost the site its fonts: CSS ignores an `@import url("https://fonts…")` after one.
 */
export function buildPrelude(classes: readonly string[], options: PreludeOptions = {}): string {
  let css = options.configures
    ? `:root{${markerProperty}:1;${configureProperty}:1}\n`
    : `${markerRule}\n`;
  for (const literal of sourceLiterals(classes)) css += `@source inline(${literal});\n`;
  return css;
}
