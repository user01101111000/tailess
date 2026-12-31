import type { BuiltInKey, ScreenKey, SsKey, StateKey } from "./constants.js";

/**
 * An object whose truthy keys become class names — the `clsx` dictionary form.
 *
 * The value type is `any` rather than `unknown` deliberately: TypeScript lets any
 * object type flow into `Record<string, any>`, while `Record<string, unknown>`
 * rejects an interface that has no index signature. `clsx` declares it this way and
 * a stricter type here would reject code that used to compile.
 */
// biome-ignore lint/suspicious/noExplicitAny: matches clsx's declaration; see above
export type ClassDictionary = Record<string, any>;

/** A nestable list of class values. */
export type ClassArray = ClassValue[];

/**
 * Anything {@link cn} and the `clsx`-style bucket values accept.
 *
 * Structurally identical to `clsx`'s own `ClassValue`, so it stays a drop-in for
 * code that used to import the type from there. `bigint` is included for the same
 * reason it is there — and, as in `clsx`, one contributes nothing at runtime.
 */
export type ClassValue =
  | ClassArray
  | ClassDictionary
  | string
  | number
  | bigint
  | null
  | boolean
  | undefined;

/**
 * Anything {@link ss} accepts — both as a top-level argument and as a bucket
 * value. The two are deliberately the same set, so a nested group reads exactly
 * like the outer one.
 *
 * - a class string, or a `clsx`-style array, becomes classes;
 * - a falsy value drops whatever it stood for, prefix included;
 * - a plain object is an {@link SsInput} map, which stacks the prefix.
 *
 * A bare `clsx` dictionary is deliberately *not* in the union. `{ "text-lg": on }`
 * and `{ hover: "text-lg" }` are the same shape at runtime, and guessing which one
 * was meant is exactly the silent mistake this package exists to prevent. Put the
 * dictionary in an array — `[{ "text-lg": on }]` — where nothing can be confused
 * with it.
 */
export type SsValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined
  // `readonly`, so an `as const` list — which the runtime reads exactly like a mutable one —
  // is a class value here too, as it already is for `on` and a recipe's `compound`.
  | readonly ClassValue[]
  | SsInput;

/**
 * Object accepted by {@link ss}: a `base` bucket for classes that take no further
 * prefix, plus one entry per Tailwind breakpoint (`sm`…`2xl`), `max-*` range, or
 * state variant (`hover`, `dark`, `group-hover`, …).
 *
 * Keys are a closed union, so every one is autocompleted and a typo is a compile
 * error rather than a class name that silently never matches anything.
 *
 * A bucket's value may be another map, which stacks the prefixes — that is how a
 * compound variant is written: `{ dark: { hover: "bg-black" } }` is
 * `dark:hover:bg-black`.
 */
export type SsInput = { base?: SsValue } & { [K in SsKey]?: SsValue };

/**
 * One argument of a variadic {@link ss} call.
 *
 * Identical to {@link SsValue} on purpose: an argument is just a bucket whose
 * prefix happens to be empty.
 */
export type SsArg = SsValue;

/**
 * A class value that stacks no prefix: every {@link SsArg} except a map.
 *
 * What a component built by `variants` takes from its caller. The build reads the
 * recipe, never the call sites of the component it builds, so an `ss` map passed there
 * would build prefixed classes that nothing generates CSS for. `ss({ md: "p-4" })` is
 * the spelling that works: that call is literal, so the build reads it where it is
 * written.
 */
export type ClassArg = Exclude<SsArg, SsInput>;

/** Breakpoint -> classes that apply at that breakpoint and up. */
export type ResponsiveMap = { [K in ScreenKey]?: ClassValue };

/** A class value with no keys to look at. */
type FlatClass = string | number | bigint | boolean | null | undefined;

/**
 * An object by the names of its keys. `unknown` rather than `any` for what they hold: an
 * `any` swallows what {@link PrefixedClass} says of a key, and the error moves from the key
 * to the whole argument.
 */
type Keyed<Key extends string> = { readonly [K in Key]?: unknown };

/** What a type error says of a key of {@link ss} given where a class goes. */
type KeyOfSs<Key extends string> = `\`${Key}\` is a key of ss(), not a class`;

/** What a type error says of a function — a recipe nobody called, nearly always. */
type NotCalled = "a function is not a class: call it";

/** What a dictionary's key may hold and be a class of the project's own: a condition. */
type Condition<Otherwise extends string> = number | bigint | boolean | null | undefined | Otherwise;

/**
 * The keys of {@link ss} that are no word a stylesheet names a class with: `base`, the
 * breakpoints, the container sizes and each state with a dash in it. In the `clsx` calls of
 * 40 public projects, 103 of 1,531 dictionary keys were one of the others — `active`,
 * `disabled`, `open` — and none was one of these.
 */
type OnlyInSs = Exclude<BuiltInKey, Exclude<StateKey, `${string}-${string}` | "*" | "**">> | "base";

/** Refuses a component built by `variants`, by the one key that tells it from a dictionary. */
type NoRecipe<Key extends string> = {
  readonly [K in Extract<Key, "variants">]?: Condition<NotCalled>;
};

/**
 * The classes a helper puts a variant in front of: a {@link ClassValue}, but no
 * {@link ss} map and no recipe that was not called.
 *
 * To every helper but `ss` an object is a `clsx` dictionary, whose *keys* are the classes.
 * `on("hover", { md: "p-4" })` therefore builds `hover:md` and drops the padding, and a
 * {@link ClassDictionary} is any object at all, so it used to compile. Behind a variant none of
 * the keys Tailwind gives `ss` is a class, whatever it holds: Tailwind has no utility of such a
 * name, and a class of the project's own has no variants. (One that an `@utility` declares has,
 * and is written as a string: `on("hover", isActive && "active")`.) A key from `CustomKeys` may
 * be: that is a name the project chose, and it can have a utility of the same name.
 *
 * `Key` is inferred, as the names of the object's keys and nothing else about it, and that
 * is the whole trick. Written as optional properties of a plain type, the refused keys were
 * what an editor offered between the braces. A condition on the type of the argument refused
 * working code: a generic wrapper's, a recursive type's, `open ? { flex: true } : ["grid"]`.
 *
 * It is plain `string`, and nothing is refused, for a value whose keys are not known: a
 * `Record`, a `ClassValue`, a list, or one of those beside a map — `open ? { md: "p-4" } : list`,
 * or two options of one `match`. Nor is what is inside a list looked at. Asking about lists
 * apart cost the error its one line at the key, so these are the build's to report, as
 * everything is in JavaScript.
 */
export type PrefixedClass<Key extends string> =
  | FlatClass
  | (string extends Key
      ? ClassDictionary
      : Keyed<Key> & {
          readonly [K in Extract<Key, BuiltInKey | "base">]?: KeyOfSs<K>;
        } & NoRecipe<Key>);

/**
 * The classes a helper takes as they are: {@link PrefixedClass} with no variant in front.
 *
 * Here a dictionary's key can be a class of the project's own that `ss` has a key for as
 * well — `{ active: isActive }` — so only the keys no class is named after are refused, and
 * only for holding something that is no condition: classes, or another map.
 */
export type UnprefixedClass<Key extends string> =
  | FlatClass
  | (string extends Key
      ? ClassDictionary
      : Keyed<Key> & {
          readonly [K in Extract<Key, OnlyInSs>]?: Condition<KeyOfSs<K>>;
        } & NoRecipe<Key>);
