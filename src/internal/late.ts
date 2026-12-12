/**
 * What a `configure()` call changes about the classes tailess had already built.
 *
 * A module builds its classes when it is imported, before the code of the file importing
 * it runs — so a `configure()` written in the body of an entry file comes after every
 * styles file that entry imports, and those strings keep what they were built with. With
 * Tailwind's `prefix()` that is `md:tw:p-4`, a class with no rule; with a merge, a class the
 * project's own merge keeps, dropped by the default one. Nothing said so: the build reads
 * the call, not when it runs, and the browser check blamed a variable five seconds later.
 * A second call — a component library's — that replaces the prefix the app set is the
 * same failure the other way round: every class built after it has the app's prefix behind
 * a variant.
 *
 * Re-running what was built is the one way to say this without saying it about working
 * code: a call that would have built nothing differently is quiet, and so is the same call
 * run again by a hot update.
 *
 * Loaded with `import()` by `settings.ts`, in development, and only when there is something
 * to check, for the reason `rules.ts` is: dev-only code a bundle can reach ships to
 * production. It imports nothing, so no shared chunk carries it to every page — what it
 * needs is handed to {@link report}.
 */

type Merge = (classes: string) => string;

/** A call to `configure()`, and what it is checked against. */
export interface Change {
  /** The variant classes built while no prefix was set — read only if the call sets one. */
  built: ReadonlySet<string> | undefined;
  /** The strings the default merge merged, as they went in — read only if it sets a merge. */
  merged: ReadonlySet<string> | undefined;
  /** The prefix the call sets. */
  prefix: string | undefined;
  /** The prefix set before the call. */
  replaced: string;
  /** The merge the call sets. */
  merge: Merge | undefined;
  /** The default merge, which merged `merged`. */
  twMerge: Merge;
  prefixFirst: (cls: string, prefix: string) => string;
  warn: (message: string) => void;
}

/** A prefix Tailwind accepts: `settings.ts` warns about any other, and no rule starts with it. */
const valid = /^[a-z]+$/;

/** Where each message points: written once, since a minifier keeps every copy of a string. */
const readme = "https://github.com/user01101111000/tailess#";

/** Warn about what the call changes of what was built, and about a prefix it replaces. */
export function report(change: Change): void {
  const { prefix, replaced, merge, prefixFirst, warn } = change;
  const late: string[] = [];

  if (prefix && valid.test(prefix)) {
    scan: for (const built of change.built ?? []) {
      for (const cls of built.split(" ")) {
        const fixed = prefixFirst(cls, prefix);
        if (fixed !== cls) {
          late.push(`"${cls}" has no rule, where the prefix makes it "${fixed}"`);
          break scan;
        }
      }
    }
  }

  if (merge) {
    for (const classes of change.merged ?? []) {
      // A merge that throws, or returns no string, says so the first time it is called.
      let now: unknown;
      try {
        now = merge(classes);
      } catch {
        break;
      }
      const was = change.twMerge(classes);
      if (typeof now === "string" && now !== was) {
        late.push(
          `the default merge made "${classes}" into "${was}", which this one makes "${now}"`,
        );
        break;
      }
    }
  }

  if (late.length > 0) {
    warn(
      "[tailess] configure() ran after tailess had built classes without it, and those keep " +
        `what they were built with: ${late.join("; and ")}. A module builds its classes when ` +
        "it is imported, before the code of the file importing it runs — call configure() in " +
        "a module of its own, and import that first. " +
        `${readme}before-the-first-style-is-built`,
    );
  }

  // Two prefixes in one page cannot both be served: the settings are one set, and every
  // class built from here on puts this one first. A prefix Tailwind refuses has a warning of
  // its own and never had a rule to lose.
  if (prefix && replaced && replaced !== prefix && valid.test(prefix) && valid.test(replaced)) {
    warn(
      `[tailess] configure({ prefix: "${prefix}" }) replaced the prefix "${replaced}" that an ` +
        "earlier call set. The settings are process-global, so every class tailess builds " +
        `from here on puts "${prefix}" first, and a "${replaced}:" class it adds a variant to ` +
        "has no rule. Call configure() once, from the app — a component library never calls " +
        `it. ${readme}configure--the-two-things-that-depend-on-your-project`,
    );
  }
}
