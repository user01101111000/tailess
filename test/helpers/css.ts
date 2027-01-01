/**
 * Helpers for the end-to-end tests, which run tailess' output through the real
 * Tailwind compiler. Asserting on generated CSS is the only way to catch the
 * class of bug this package exists to avoid: a class name that lands on the
 * element but has no rule behind it.
 *
 * The escaping itself lives in `src/internal/selector.ts`, because `tailess check`
 * needs the same answer — a second copy here could drift from the one that ships,
 * and then the suite would be proving something the CLI does not do.
 *
 * So `hasRule` here is what `check` asks of the CSS it compiles, spelled as Tailwind spells
 * it. The one that `tailess/build` exports also finds what a minifier spelled otherwise.
 */
import { hasSelector as hasRule, rulesOf, selectorFor } from "../../src/internal/selector.js";

export { hasRule, selectorFor };

/** Every class in `classes` that has no rule in `css`. */
export function missingRules(css: string, classes: readonly string[]): string[] {
  return classes.filter((cls) => !hasRule(css, cls));
}

/**
 * {@link missingRules} for what a build wrote, read as `check --dist` reads it. Vite minifies,
 * and each minifier has a spelling of its own: a class that starts with `2xl` is `.\32 xl` to
 * Lightning CSS, which Vite 8 uses, and `.\32xl` to esbuild, which the ones before it do.
 */
export function missingFromBuild(css: string, classes: readonly string[]): string[] {
  const has = rulesOf(css);
  return classes.filter((cls) => !has(cls));
}
