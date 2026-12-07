/**
 * Put Tailwind's own prefix first in a class that has had variants put in front of it.
 *
 * With `@import "tailwindcss" prefix(tw)` the prefix has to lead: `tw:md:p-4` has a rule,
 * `md:tw:p-4` has none. Every class in such a project is written `tw:…`, so the variant a
 * helper adds lands in front of the prefix, and this moves the prefix back out. Every
 * variant segment that is the prefix is taken out and one goes in front — so a class
 * composed twice comes out the same as one composed once, in whichever order its
 * variants were added. The utility, after the last `:`, is never read as one.
 *
 * The one function both halves use: the runtime calls it on each class `withPrefix`
 * builds, and the build on each class the scanner enumerates, so the two agree by
 * construction rather than by two copies of a rule.
 *
 * A `:` inside brackets or parentheses is part of an arbitrary value, not a separator.
 */
export function prefixFirst(cls: string, prefix: string): string {
  if (!prefix || !cls.includes(`${prefix}:`)) return cls;
  let rest = "";
  let depth = 0;
  let start = 0;
  for (let i = 0; i < cls.length; i += 1) {
    const c = cls[i] as string;
    if ("[(".includes(c)) depth += 1;
    else if ("])".includes(c)) depth -= 1;
    else if (c === ":" && !depth) {
      const segment = cls.slice(start, i);
      if (segment !== prefix) rest += `${segment}:`;
      start = i + 1;
    }
  }
  rest += cls.slice(start);
  // Shorter only if a segment was the prefix and came out.
  return rest.length < cls.length ? `${prefix}:${rest}` : cls;
}
