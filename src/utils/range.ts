import { type ScreenKey, screenKeys } from "../constants.js";
import { isDev } from "../internal/env.js";
import { firstTime, warn } from "../internal/settings.js";
import type { PrefixedClass } from "../types.js";
import { cn } from "./cn.js";
import { withPrefix } from "./prefix.js";

/** Ranges already reported: `between` sits on a render path like everything else here. */
const warnedRanges = new Set<string>();

/**
 * Apply classes only *below* a breakpoint, via Tailwind's `max-*` variant — the
 * complement of {@link responsive}, which is min-width.
 *
 * @example
 * until("md", "hidden"); // => "max-md:hidden"  (applies below md)
 */
export function until<Key extends string>(key: ScreenKey, classes: PrefixedClass<Key>): string {
  return cn(withPrefix(`max-${key}`, classes));
}

/**
 * Apply classes only *between* two breakpoints — inclusive of `min`, exclusive of
 * `max` — by stacking a min-width variant with a `max-*` variant.
 *
 * @example
 * between("sm", "lg", "block"); // => "sm:max-lg:block"  (sm up to, not including, lg)
 */
export function between<Key extends string>(
  min: ScreenKey,
  max: ScreenKey,
  classes: PrefixedClass<Key>,
): string {
  if (
    isDev &&
    screenKeys.indexOf(min) >= screenKeys.indexOf(max) &&
    firstTime(warnedRanges, `${min}:${max}`)
  ) {
    // `lg:max-sm:` is a perfectly valid class that no viewport can ever satisfy, so
    // it produces CSS, passes every check, and styles nothing. Reversed arguments are
    // the obvious way to land here.
    warn(
      `[tailess] between("${min}", "${max}", …) describes an empty range: "${min}" is ` +
        `not narrower than "${max}", so the classes can never apply. Did you mean ` +
        `between("${max}", "${min}", …)?`,
    );
  }
  return cn(withPrefix(`${min}:max-${max}`, classes));
}
