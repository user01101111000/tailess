import { twMerge } from "tailwind-merge";
import { isDev } from "./env.js";
import { prefixFirst } from "./tailwind-prefix.js";

/**
 * The two things a project may need to change about how tailess behaves at runtime.
 *
 * Everything else here is deliberately not configurable: the keys are a closed union
 * the compiler checks, and the emission order is what makes the output deterministic.
 * These two are different — both have an answer that depends on the project, and
 * neither has one this package can pick correctly on its own.
 */
export interface TailessSettings {
  /**
   * How conflicting classes are resolved. Defaults to `tailwind-merge`'s `twMerge`.
   *
   * `tailwind-merge` only knows Tailwind's own utilities, so a project with its own
   * `@utility` or theme scale needs `extendTailwindMerge` — otherwise `cn("text-sm",
   * "text-hero")` emits both and the winner is decided by CSS source order rather than
   * by argument order, which is the one guarantee this package makes about `cn`.
   *
   * Pass `(classes) => classes` to skip merging entirely.
   */
  merge: (classes: string) => string;
  /**
   * Where a development warning goes. Defaults to `console.warn`.
   *
   * Pass a function that throws to make them fatal in CI, one that collects to assert
   * on them in a test, or `() => {}` to silence them — a warning nobody can silence is
   * a warning everybody learns to scroll past.
   */
  onWarn: (message: string) => void;
  /**
   * Keys your own CSS defines, so `ss` stops calling them unknown.
   *
   * The type side of this is the `CustomKeys` interface, which a `declare module` fills
   * in. The runtime cannot see that, so a `@theme` breakpoint declared there would type
   * cleanly and then warn on every render. Name them here too and it goes quiet.
   *
   * They are emitted after the built-in keys, in the order given — there is no place for
   * them in Tailwind's own ordering, and a stable position is what `tailwind-merge`
   * needs.
   */
  keys: readonly string[];
  /**
   * The prefix your CSS imports Tailwind with — `@import "tailwindcss" prefix(tw)` is
   * `prefix: "tw"`. Defaults to none.
   *
   * With a prefix, Tailwind generates a rule only for a class that starts with it:
   * `tw:md:p-4` works and `md:tw:p-4` does not. You write every class `tw:…` already;
   * this is what puts the variants tailess adds after the prefix rather than in front.
   *
   * Write it as a string literal, the way the CSS spells it. The build reads it from the
   * call to enumerate the same classes, and says so if it cannot find it.
   */
  prefix: string;
}

/**
 * How far past the built-in keys a declared one sorts, or `undefined` for a key nobody
 * declared.
 *
 * This is what makes the "in the order given" promise true. Every declared key used to
 * share one rank, and the sort is stable, so the emitted order was whatever order the
 * object literal happened to use — two components declaring the same two keys the other
 * way round emitted them the other way round, and which one won a `tailwind-merge`
 * conflict depended on how someone typed an object. That is the non-determinism the rest
 * of `ss` exists to remove.
 */
export function customRank(key: string): number | undefined {
  const at = settings.keys.indexOf(key);
  return at === -1 ? undefined : at;
}

/**
 * The one settings object in the process, shared by every copy of this module.
 *
 * The package ships an ES module build and a CommonJS one, and a process or a bundle that
 * reaches it both ways — an ESM app rendering a CommonJS component library — loads both.
 * Each kept its own settings, so the app's `configure()` never reached the library's
 * copy: its `merge` ran the default, a declared key warned as unknown, and warnings went
 * to `console.warn` rather than the `onWarn` configured. The key names this shape, so a
 * copy of a version whose settings differ keeps its own instead of reading fields it
 * does not have.
 */
const store = globalThis as { [key: symbol]: TailessSettings | undefined };
const slot = Symbol.for("tailess.settings.1");
// Inline rather than through `shared()`: this is in every consumer's bundle, and `ss` +
// `cn` is the number to keep small.
if (!store[slot]) {
  store[slot] = {
    merge: twMerge,
    keys: [],
    prefix: "",
    onWarn: (message) => {
      console.warn(message);
    },
  };
}
const settings = store[slot] as TailessSettings;

/**
 * The shared object, with what `configure()` records beside the settings: whether it was
 * called with a merge, keys or a prefix, and what puts that prefix first. Not settings —
 * `ConfigureOptions` is built from `TailessSettings` and must not offer them — and
 * optional, so an object an older copy created reads as unset.
 *
 * `lead` is `prefixFirst` bound to the prefix. A function rather than the prefix itself
 * so the code that moves it is loaded with `configure`, which a project with a prefix
 * calls anyway, rather than with `ss` and `cn`, which every project loads.
 */
type Shared = TailessSettings & {
  configured?: true;
  lead?: ((cls: string) => string) | undefined;
  /**
   * Development only: what `configure()` checks a call that sets a prefix or a merge
   * against — each variant class built while no prefix was set, and each string merged
   * while the merge was the default. Kept here rather than in this module so that a copy
   * which built them and a copy whose `configure()` runs read the same record.
   */
  built?: Set<string> | undefined;
  merged?: Set<string> | undefined;
};

/**
 * How many strings each of those records keeps. A call is late because of what modules
 * built when they were imported, and those come first.
 */
const kept = 500;

/** Keep `value` in one of the records {@link configure} checks itself against. */
export function keep(record: "built" | "merged", value: string): void {
  const shared = settings as Shared;
  const seen = shared[record] ?? new Set<string>();
  shared[record] = seen;
  if (seen.size < kept) seen.add(value);
}

/**
 * True once `configure()` has been called with a merge, keys or a prefix in this
 * JavaScript environment. A page rendered on a server needs that call on both sides, and
 * the browser check in `rules.ts` reads this to tell whether its side ever made it.
 */
export function configured(): boolean {
  return (settings as Shared).configured === true;
}

/**
 * What puts the prefix Tailwind is imported with first in a class `withPrefix` built, or
 * `undefined` with no prefix — which is also how a shared object an older copy of this
 * module created reads.
 */
export function prefixLead(): ((cls: string) => string) | undefined {
  return (settings as Shared).lead;
}

/**
 * What {@link configure} accepts.
 *
 * Spelled out rather than `Partial<TailessSettings>`, because under
 * `exactOptionalPropertyTypes` a bare optional refuses a value that may be *explicitly*
 * undefined — and `onWarn: process.env.CI ? fatal : undefined` is the natural way to
 * write a conditional setting, and was what the README's own example did.
 */
export type ConfigureOptions = {
  [K in keyof TailessSettings]?: TailessSettings[K] | undefined;
};

/**
 * Change how tailess merges classes, the keys your CSS adds, the prefix it imports
 * Tailwind with, or where warnings go.
 *
 * Call it once, before anything builds a class — in a module of its own that your entry
 * imports first. A module builds its classes when it is imported, before the code of the
 * file importing it runs, so a call in the body of the entry comes after every styles file
 * it imports. Only the keys given are changed.
 *
 * The settings are process-global — one set, shared by the ES module and CommonJS builds
 * when both are loaded — and the last call wins for every render already in flight. Calling it per request, or per
 * tenant in a shared SSR process, is not supported — two requests configuring different
 * `merge` functions produce wrong output for one of them, with no error. A component
 * library never calls it: its call would replace the app's settings for the whole page.
 *
 * In development it says so when it comes too late — when it sets a prefix or a merge
 * that tailess would have built a class differently with, after that class was built —
 * and when it replaces a prefix an earlier call set.
 *
 * @example
 * import { configure } from "tailess";
 * import { extendTailwindMerge } from "tailwind-merge";
 *
 * configure({
 *   merge: extendTailwindMerge({ extend: { classGroups: { "font-size": ["text-hero"] } } }),
 * });
 */
export function configure(next: ConfigureOptions): void {
  const shared = settings as Shared;
  const by = next.merge;
  const prefix = next.prefix;
  // What this call is checked against, read before it changes anything: the classes built
  // with no prefix set and with the default merge, and the prefix an earlier call set.
  const { built, merged } = shared;
  const replaced = settings.prefix;
  if (by) {
    settings.merge = by;
    shared.merged = undefined;
  }
  if (next.keys) settings.keys = next.keys;
  if (prefix !== undefined) {
    settings.prefix = prefix;
    shared.lead = prefix ? (cls) => prefixFirst(cls, prefix) : undefined;
    shared.built = undefined;
  }
  // The keys the build looks for in the call, whatever they hold: `merge: ci ? x :
  // undefined` and `prefix: env.PREFIX` are that call even where the value is empty.
  if ("merge" in next || "keys" in next || "prefix" in next) shared.configured = true;
  if (next.onWarn) {
    settings.onWarn = next.onWarn;
    // Changing where warnings go is exactly the moment the dedup history stops meaning
    // anything. Without this, "collect it in a test" — one of the three documented uses —
    // passes vacuously the moment the code under test, a fixture, or an earlier test in
    // the same process has already tripped that warning: the collector stays empty and
    // the assertion looks like it holds. The same trap makes the fatal-in-CI mode miss
    // every repeat of a value it has already seen.
    resetWarnings();
  }
  // After `onWarn`, so a call that sets both says it through the new one. Tailwind fails
  // the build on any prefix but lowercase letters, so no rule can start with this one:
  // `"tw:"` and the v3 spelling `"tw-"` are the likely ones.
  if (isDev && prefix && !/^[a-z]+$/.test(prefix)) {
    warn(`[tailess] configure({ prefix: "${prefix}" }): prefix(tw) is { prefix: "tw" }.`);
  }
  // Whether the classes already built would have come out differently, which only re-running
  // them can tell: a call that changes nothing built is quiet. The check is a chunk of its
  // own, requested only when there is something to check — `late.ts` says why.
  if (
    isDev &&
    ((prefix && (built?.size || (replaced && replaced !== prefix))) ||
      (by && by !== twMerge && merged?.size))
  ) {
    import("./late.js").then(
      (late) =>
        late.report({ built, merged, prefix, replaced, merge: by, twMerge, prefixFirst, warn }),
      () => {},
    );
  }
}

/** Every memo `firstTime` guards, so they can be cleared together. */
const memos = new Set<Set<string>>();

/**
 * Forget which warnings have already been reported.
 *
 * Called for you by `configure({ onWarn })`. Exported for a test that needs to assert on
 * the same warning twice.
 */
export function resetWarnings(): void {
  for (const memo of memos) memo.clear();
}

/** True when the project declared this key itself, so it is not unknown after all. */
export function isCustomKey(key: string): boolean {
  return settings.keys.includes(key);
}

/** Merge a class string the way this project asked for. */
export function merge(classes: string): string {
  const merged = settings.merge(classes);
  if (isDev) {
    // What a `configure({ merge })` that comes after this checks itself against.
    if (settings.merge === twMerge) keep("merged", classes);
    // A custom `merge` is newly the consumer's code this release, and one that falls off
    // the end of a branch hands React `class="undefined"` rather than crashing — a wrong
    // class attribute with nothing to debug, which is the failure mode this package treats
    // as unacceptable everywhere else. Dev-only: TypeScript catches the common case, and
    // the production hot path should not pay for a mistake it already refuses.
    else if (typeof merged !== "string") {
      warn(
        `[tailess] configure({ merge }) returned ${typeof merged}, not a string — that goes ` +
          "straight into the class attribute. The unmerged classes are used instead.",
      );
      return classes;
    }
  }
  return merged;
}

/** Report a development warning the way this project asked for. */
export function warn(message: string): void {
  settings.onWarn(message);
}

/**
 * Remember `key`, and say whether it is new — so a warning in a render loop prints once.
 *
 * The cap is what keeps the set from being a leak. A dev server, or an SSR process in
 * development, can run for days and see a fresh value on every request — `has(userInput)`
 * is enough — and an unbounded set of every value ever seen would grow with it. Clearing
 * rather than refusing to add keeps the warnings working: the worst that happens is one
 * of them prints a second time after a wrap.
 */
const limit = 500;

export function firstTime(seen: Set<string>, key: string): boolean {
  memos.add(seen);
  if (seen.has(key)) return false;
  if (seen.size >= limit) seen.clear();
  seen.add(key);
  return true;
}
