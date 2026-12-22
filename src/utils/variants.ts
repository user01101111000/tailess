import { isDev } from "../internal/env.js";
import { own, ownOr } from "../internal/lookup.js";
import { firstTime, warn } from "../internal/settings.js";
import type { ClassArg, SsArg, SsInput } from "../types.js";
import { ss } from "./ss.js";

/** The options one variant offers, e.g. `{ sm: "text-sm", lg: "text-lg" }`. */
export type VariantOptions = Record<string, SsArg>;

/** Every variant a component takes, e.g. `{ tone: {…}, size: {…} }`. */
export type VariantGroups = Record<string, VariantOptions>;

/**
 * The named parts of a multi-part component, each with the classes it always gets.
 *
 * `{ root: "relative", label: "text-sm", icon: "size-4" }`. A recipe with slots has no
 * single `base`, because there is no single element — the slot map *is* the base.
 */
export type SlotDefaults = Record<string, SsArg>;

/** A per-slot value: what one variant option, or one compound rule, adds to each part. */
export type SlotValue<S extends SlotDefaults> = { -readonly [K in keyof S]?: SsArg | undefined };

/** Variant groups whose options are per-slot maps rather than flat class values. */
export type SlottedGroups<S extends SlotDefaults> = Record<string, Record<string, SlotValue<S>>>;

/**
 * Nothing, as a type that intersects cleanly.
 *
 * `X & never` is `never`, which would collapse every merged type here the moment a
 * recipe did not use `extend` — so the "no parent" default has to be the empty object.
 */
type Empty = Record<never, never>;

/**
 * `T`, written where TypeScript must not infer it *from*.
 *
 * A recipe's groups are inferred from its `variants` field. `defaults` and `compound`
 * mention the same type parameter, and while `variants` was required that never
 * mattered — it always supplied the candidate. Leave `variants` out and those two
 * become the only places left to look: `{ extend: button, defaults: { tone: "danger" } }`
 * had its groups "inferred" from the defaults, the result failed the constraint, and the
 * constraint itself — a string index signature — was used instead. The child then took
 * any prop at all.
 *
 * Spelled as the lookup it is rather than the built-in `NoInfer`, which would raise the
 * TypeScript a consumer needs to 5.4 for the sake of one annotation.
 */
type Settled<T> = [T][T extends unknown ? 0 : never];

/** Either shape of variant group, for the parts that only ever read the option *names*. */
type AnyGroups = Record<string, Record<string, unknown>>;

/**
 * Any built recipe, loose enough that a concrete one is assignable.
 *
 * `VariantComponent<VariantGroups>` is not that: its `config` makes the type invariant,
 * so a real component would not fit where a parent is asked for. `config` is still
 * required, as `unknown`: without it a plain config object — a shared `{ base, variants }`
 * — fit too, and its variants were typed as inherited while the runtime inherited nothing.
 */
type AnyRecipe = { readonly variants: AnyGroups; readonly config: unknown };
/** Any built recipe with parts. The `slots` key is what keeps the two overloads apart. */
type AnySlottedRecipe = AnyRecipe & { readonly slots: SlotDefaults };
/**
 * A recipe a flat config may build on: the same key, required absent.
 *
 * `AnyRecipe` alone is satisfied by a slotted component, which is how a flat recipe came
 * to compile as returning `string` while returning an object of parts.
 */
type FlatRecipe = AnyRecipe & { slots?: never };

/**
 * What one variant group accepts as a prop.
 *
 * A group with a `true` or a `false` option takes a `boolean`. Most are exactly
 * `true`/`false` — `disabled`, `loading`, `fullWidth` — and `cva` and `tailwind-variants`
 * both hand back `boolean` there, so a component can write `<Button disabled={isDisabled}>`
 * and forward the prop it already has. The string spellings stay accepted, because the
 * option keys really are `"true"` and `"false"` and refusing them would break code
 * written against them.
 *
 * It is the keys a group *has*, not the keys it has *only*. A checkbox's
 * `{ true, false, indeterminate }` is the state Radix types as `boolean | "indeterminate"`,
 * and asking for `true`/`false` alone refused it — an error on code the runtime, which
 * turns `true` into `"true"`, handled — while `cva` and `tv` took it.
 *
 * The test is wrapped so `never` does not distribute. Numeric option keys —
 * `{ cols: { 1: …, 2: … } }`, a gap or elevation scale — have no string key at all, and
 * a bare `never extends "true" | "false"` is *true*, so such a group was once typed
 * boolean: every value the types accepted did nothing, and `2`, the one that worked, was
 * a compile error.
 *
 * {@link NameOf} is why a numeric option takes both `2` and `"2"`: the key really is the
 * string, exactly as it is for `true` and `"true"`.
 */
type NameOf<K> = K extends number ? K | `${K}` : K;
type Names<O> = NameOf<keyof O & (string | number)>;
type Flag<O> = [Extract<keyof O, "true" | "false">] extends [never] ? never : boolean;
type Option<O> = Names<O> | Flag<O>;

/**
 * One optional key per variant, whose value is one of that variant's own options.
 *
 * Each is spelled `| undefined` for the same reason the plugin options are: under
 * `exactOptionalPropertyTypes` a bare optional refuses a value that may be
 * *explicitly* undefined, and `{ size: props.size }` — a component forwarding an
 * optional prop it did not receive — is precisely that. The runtime already treats it
 * as "leave the default alone", so the type has to let it through.
 */
type PropsOf<V extends AnyGroups> = {
  // `-readonly` because `variants` infers its config `const`, and a component's own
  // props type should not inherit that: `VariantProps<typeof button>` is something a
  // caller builds objects of, not a view of the recipe.
  -readonly [K in keyof V]?: Option<V[K]> | undefined;
};

/**
 * Which variants a compound rule requires.
 *
 * A value may be a list, which is what makes "ring on danger *or* warning" one rule
 * rather than two that have to be kept in step by hand — the count is multiplicative
 * otherwise. `cva` and `tv` both take a list here. `null` asks for the variant to be off,
 * as it does in cva.
 */
type CompoundMatch<V extends AnyGroups> = {
  -readonly [K in keyof V]?: Option<V[K]> | ReadonlyArray<Option<V[K]>> | null | undefined;
};

/**
 * One rule in `compound`: the match, plus the classes it contributes.
 *
 * Every optional key here and in the configs below is spelled `| undefined`, as the props
 * are: under `exactOptionalPropertyTypes` a bare optional refuses a value that may be
 * explicitly undefined, and `defaults: cond ? { … } : undefined`, or `extend: parent` with
 * a parent that is optional, is exactly that. The runtime reads every one of them as
 * absent.
 */
export type CompoundRule<V extends AnyGroups, C = SsArg> = CompoundMatch<V> & {
  /** The classes this rule adds. `className` is accepted as an alias. */
  class?: C | undefined;
  className?: C | undefined;
};

/**
 * The props a built component accepts. A typo in either half is a compile error.
 *
 * Takes the component itself — `VariantProps<typeof button>`, the spelling every
 * `cva`-shaped library uses — or the variant groups directly, since a config written
 * apart from the call has no component to point at yet.
 */
export type VariantProps<T> = T extends { variants: infer V extends AnyGroups }
  ? PropsOf<V>
  : T extends AnyGroups
    ? PropsOf<T>
    : never;

/**
 * What {@link variants} is given.
 *
 * `compoundVariants` and `defaultVariants` are accepted as aliases for `compound` and
 * `defaults`, so a `cva` or `tailwind-variants` recipe ports by changing nothing but the
 * function name. Give both spellings of one and the tailess name wins.
 */
export interface VariantsConfig<V extends VariantGroups, P extends AnyGroups = Empty> {
  /** Classes every instance gets, before any variant applies. */
  base?: SsArg;
  /**
   * The variants themselves.
   *
   * Optional, because a recipe does not have to have any of its own: a child that only
   * changes its parent's `defaults`, or adds to its base, declares none. What marks a
   * config is any key only a config has — see `ConfigShaped` — and a lone argument with
   * none of them is read as base classes, which is `cva`'s one-argument call.
   */
  variants?: V | undefined;
  /**
   * Extra classes for a *combination* of variants, applied after the singles.
   *
   * Matched against the inherited variants as well as this recipe's own. Relating a new
   * variant to one the parent declared — "ring when `tone` is danger and `size` is lg" —
   * is most of the reason `extend` exists, and typing the rule against `V` alone made it
   * an error TypeScript blamed on the property name, whose only way out was `as any` over
   * the whole config.
   */
  compound?: ReadonlyArray<CompoundRule<Settled<V> & P>> | undefined;
  /** `cva` / `tailwind-variants` spelling of {@link VariantsConfig.compound}. */
  compoundVariants?: ReadonlyArray<CompoundRule<Settled<V> & P>> | undefined;
  /** What each variant is when the caller does not say — inherited ones included. */
  defaults?: Choices<Settled<V> & P> | undefined;
  /** `cva` / `tailwind-variants` spelling of {@link VariantsConfig.defaults}. */
  defaultVariants?: Choices<Settled<V> & P> | undefined;
  /**
   * A recipe to build on. Its base, variants, compounds and defaults come first, and
   * anything declared here wins — per option, not per group, so adding one `tone` does
   * not drop the ones inherited.
   *
   * A *slotted* recipe is not one of these. Extending one from a flat config switches
   * what the built component returns — an object of parts, where the declared type still
   * says `string` — and drops every class the child declares, because a flat option value
   * has no part to spread into. Declare `slots` here too and the slotted overload applies.
   */
  extend?: FlatRecipe | undefined;
}

/** What {@link variants} is given when the component has named parts. */
export interface SlottedConfig<
  S extends SlotDefaults,
  V extends SlottedGroups<S>,
  P extends AnyGroups = Empty,
  PS extends SlotDefaults = Empty,
> {
  /** The parts, each with the classes it always gets. Replaces `base`. */
  slots: S;
  /**
   * The variants themselves; every option says what it adds to each part.
   *
   * Optional: a component whose parts never change is still a component with parts, and
   * `variants({ slots: { root: …, title: … } })` is the whole of its styles.
   */
  variants?: V | undefined;
  /** Matched against inherited variants too, and free to name an inherited slot. */
  compound?: ReadonlyArray<CompoundRule<Settled<V> & P, SlotValue<MergedSlots<S, PS>>>> | undefined;
  compoundVariants?:
    | ReadonlyArray<CompoundRule<Settled<V> & P, SlotValue<MergedSlots<S, PS>>>>
    | undefined;
  defaults?: Choices<Settled<V> & P> | undefined;
  defaultVariants?: Choices<Settled<V> & P> | undefined;
  /** A slotted recipe to build on. Its slots and variants are merged, then overridden. */
  extend?: AnySlottedRecipe | undefined;
}

/**
 * Where nothing can go: the one key of the props a recipe with no variants takes.
 *
 * Declared, never defined, and not exported, so no caller can name it — it exists so the
 * props type is not empty. TypeScript runs no excess-property check against an empty
 * object type, so `variants("flex")({ tone: "danger" })` compiled, and did nothing.
 */
declare const noVariants: unique symbol;

/**
 * The props of a recipe that declares no variants and inherits none: an object with
 * nothing in it.
 *
 * A literal that names a prop is an error now, against this name. An object that is not
 * a literal still passes — a component forwarding its own props, `card(props,
 * props.className)` — because the `object` half is no weak type, so nothing asks it to
 * share a key; that is how a recipe with variants takes one too.
 */
type NoVariants = { readonly [noVariants]?: never } & object;

/**
 * What a call and `defaults` take for each variant: one of its options, `undefined` for
 * none given, or `null` for none at all — cva's spelling for turning a variant off, in
 * both places, so a ported recipe that does it still compiles, and still does it.
 *
 * {@link VariantProps} leaves `null` out. It names the options, which is what a component's
 * own props are made of, and a value that may be `null` would follow every one of them
 * into code that has no use for it.
 */
type Choices<V extends AnyGroups> = {
  -readonly [K in keyof V]?: Option<V[K]> | null | undefined;
};

/**
 * What a built component takes as props: one of its variants each, or {@link NoVariants}.
 *
 * Always an object: with no variants the type was `{}`, which a string satisfies, so
 * `bare(className)` — the `cn` habit — compiled and dropped the class.
 */
type CallProps<V extends AnyGroups> = [keyof V] extends [never] ? NoVariants : Choices<V> & object;

/** A component built by {@link variants}. */
export interface VariantComponent<V extends VariantGroups> {
  /**
   * The class string for these props, with the caller's extra classes last. An extra is
   * a {@link ClassArg} — not an `ss` map, which the build could never see here; wrap
   * one in `ss()`. `props` is an object, always; see {@link CallProps}.
   */
  (props?: CallProps<V>, ...rest: ClassArg[]): string;
  /**
   * The variants it was built from, kept so `VariantProps<typeof button>` has
   * something to read the option names back out of — and useful in its own right for
   * anything that has to enumerate them, a story or a docs table.
   */
  readonly variants: V;
  /** The config it was built from, which is what makes `extend` possible. */
  readonly config: unknown;
}

/**
 * A multi-part component built by {@link variants}: one class string per slot.
 *
 * `S` says which parts there are: only its keys are read. So a type written by hand may
 * name them any way it likes, `Record<"root" | "title", string>` or `typeof` the slots the
 * recipe was given.
 */
export interface SlottedComponent<V extends AnyGroups, S extends SlotDefaults> {
  /**
   * One class string per part. Extra classes are keyed by part, each a
   * {@link ClassArg} — an `ss` map there is never seen by the build; wrap it in `ss()`.
   */
  (
    props?: CallProps<V>,
    extra?: { -readonly [K in keyof S]?: ClassArg | undefined },
  ): { -readonly [K in keyof S]: string };
  readonly variants: V;
  /**
   * The classes each part always gets, the parent's in front, built into one string.
   *
   * Not typed as `S`: that said `SsArg` where there is a string, and it made
   * `SlottedComponent<typeof options, typeof parts>` refuse the recipe built from those two,
   * where `VariantComponent<typeof options>` fits its own.
   */
  readonly slots: { readonly [K in keyof S]: string };
  readonly config: unknown;
}

/**
 * The option key a prop value names.
 *
 * A boolean variant's options really are keyed `"true"` and `"false"`, so a `boolean`
 * prop — which is what a component already has, and what `cva` and `tv` hand back — has
 * to become the string before the lookup.
 */
function optionKey(value: unknown): string | undefined {
  if (typeof value === "boolean") return String(value);
  // A numeric option key is spelled `2` at the call site and `"2"` in the group, so the
  // number has to become the string too. `NaN` and the infinities name no key and are
  // left to fall through to the default, which is what they did before.
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : undefined;
  return typeof value === "string" ? value : undefined;
}

/**
 * Record what `value` picks for the variant `name`, given in a call or in `defaults`.
 *
 * `null` turns the variant off, as it does in cva: no option, so not the default and not
 * the `false` a variant nobody chose falls back to, and no compound rule that asks for one
 * of its options. Read as "not passed", it put back the very classes a ported call had
 * asked to drop. A value that names no option at all, `undefined` or `NaN`, leaves what
 * was there.
 */
function choose(chosen: Record<string, string | undefined>, name: string, value: unknown): void {
  const key = optionKey(value);
  if (key !== undefined || value === null) own(chosen, name, key);
}

/** Slot sets already reported, so a recipe built in a render loop warns once. */
const warnedFlatExtends = new Set<string>();
const warnedExtraMap = new Set<string>();
const warnedStaleCompound = new Set<string>();
const warnedClassProp = new Set<string>();

const warnedExtend = new Set<string>();

/** Say so, once, when `extend` names something this recipe cannot build on. */
function warnExtend(what: string): void {
  if (firstTime(warnedExtend, what))
    warn(`variants(): \`extend\` ${what}, so it inherits nothing.`);
}

/** Say so, once, when extra classes arrive in the props rather than after them. */
function warnClassProp(name: string): void {
  if (!firstTime(warnedClassProp, name)) return;
  warn(
    `variants(): props.${name} is not applied — extra classes are the second argument: ` +
      `component(props, ${name}).`,
  );
}

/** Say so, once, when a compound rule names a group the recipe does not declare. */
function warnStaleCompound(keys: string[]): void {
  const named = keys.join(", ");
  if (!firstTime(warnedStaleCompound, named)) return;
  warn(
    `variants(): a compound rule names ${keys.map((k) => `"${k}"`).join(", ")}, which ` +
      `the recipe does not declare, so the rule never applies.`,
  );
}

/**
 * Say so when a caller hands a component an `ss` map as an extra class value.
 *
 * The types refuse it; this is for plain JavaScript and casts. The runtime builds the
 * prefixed classes happily, but the build reads the recipe and never the calls of the
 * component, so every one of them lands on the element with no rule behind it.
 */
function warnExtraMap(value: unknown, where: string): void {
  // `{ base: "mt-2" }` and `{}` build no prefixed class, and a literal `mt-2` is one
  // Tailwind styles itself — so they work, and saying "those classes get no CSS" was false.
  if (!prefixes(value)) return;
  const keys = Object.keys(value as object).join(", ");
  if (!firstTime(warnedExtraMap, `${where}:${keys}`)) return;
  warn(
    `variants(): ${where} got an ss map ({ ${keys} }). The build never reads a ` +
      `component's call, so those classes get no CSS. Wrap the map in ss().`,
  );
}

/** Whether `value` is an `ss` map that builds a prefixed class: a key other than `base`, at any depth. */
function prefixes(value: unknown, seen = new Set<object>()): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value) || seen.has(value))
    return false;
  seen.add(value);
  const map = value as Record<string, unknown>;
  return Object.keys(map).some((key) => key !== "base" || prefixes(map[key], seen));
}

/**
 * Warn that a flat recipe extended a slotted one, and what was dropped.
 *
 * Only reachable through a cast or an untyped boundary — {@link FlatRecipe} refuses it —
 * but that is exactly where it was silent before: the built component returned an object
 * of parts while its type said `string`, so React rendered `class="[object Object]"` and
 * `.split()` on the value threw.
 */
function warnFlatExtendsSlotted(slots: string[]): void {
  const named = slots.join(", ");
  if (!firstTime(warnedFlatExtends, named)) return;
  warn(
    `variants(): this recipe extends a slotted one (${named}) but declares no slots of ` +
      `its own, so there is nothing to spread the inherited parts into. The parent's slot ` +
      `classes are ignored and this stays a flat component. Declare slots here too, or ` +
      `extend a recipe without them.`,
  );
}

/** The keys only a config has — `ConfigShaped`, as the runtime reads it. */
const configKeys = [
  "variants",
  "slots",
  "extend",
  "compound",
  "compoundVariants",
  "defaults",
  "defaultVariants",
];

/**
 * True for a recipe's config, as opposed to the base classes `cva`'s call shape puts first.
 *
 * `variants` used to be the whole test, and required. But a recipe does not have to have
 * any of its own: a component whose parts never change is `{ slots }` and nothing else,
 * and a child that only moves its parent's defaults is `{ extend, defaults }`. Both were
 * read as a base value — an `ss` map — which emitted `slots:root:p-2` for the first and
 * dropped the parent entirely for the second. The types refused both, which is how
 * anyone found out; from JavaScript nothing did but an unknown-key warning.
 *
 * So a config is whatever has a key only a config can have. None of them is an `ss` key,
 * so a map handed in as the base cannot be mistaken for one. The scanner asks the same
 * question of the same keys, in `extract/recipe.ts`.
 */
function isConfig(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    configKeys.some((key) => key in value)
  );
}

/** True when a compound rule's requirement — one option, or a list — is satisfied. */
function rulePicks(wanted: unknown, chosen: string | undefined): boolean {
  if (Array.isArray(wanted)) return wanted.some((one) => optionKey(one) === chosen);
  return optionKey(wanted) === chosen;
}

/** The shape the runtime actually walks, with both spellings already resolved. */
interface Resolved {
  /** Kept as a list, not wrapped in one: an object *inside* an array is a clsx
   *  dictionary to `ss`, so an inherited base map would come out as its own keys. */
  base: SsArg[];
  slots?: Record<string, SsArg[]>;
  variants: Record<string, Record<string, unknown>>;
  compound: ReadonlyArray<Record<string, unknown>>;
  defaults: Record<string, unknown>;
  /** Slot names on an ancestor a flat recipe could not inherit; see {@link resolve}. */
  skippedSlots?: string[];
}

/**
 * A frozen copy of the config, which is what a component keeps and hands to its children.
 *
 * `config` and `variants` are declared `readonly`, and were the caller's own objects — so
 * the promise was one the values did not keep. Writing to either after building had two
 * effects, neither of them an error: a child built later inherited a definition its parent
 * does not have, so the two disagree about the parent; and adding an option to
 * `component.variants` produced a class the runtime builds and the scanner can never
 * enumerate, which is the invariant this package is written around.
 *
 * A copy rather than freezing what was passed in, because freezing someone else's object
 * as a side effect of reading it is its own surprise. All the way down: one level per
 * group left compound rules, defaults and every `ss` map inside an option the caller's
 * live objects, so a write to any of them still changed the parent after the fact — and
 * built classes the scanner never saw. `extend` is a built component, with its own.
 */
function snapshot(config: Record<string, unknown>): Record<string, unknown> {
  const { extend, ...rest } = config;
  const copy = frozen(rest) as Record<string, unknown>;
  return extend === undefined ? copy : Object.freeze({ ...copy, extend });
}

/**
 * `value` copied, with every plain object and array in it frozen.
 *
 * Each copy is registered before its contents are, so a map that contains itself gets a
 * copy that contains itself — which `ss` cuts, with one warning — rather than recursing
 * until `RangeError` took the whole module import down with it.
 */
function frozen(value: unknown, copies = new Map<object, unknown>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (copies.has(value)) return copies.get(value);
  const list = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (!list && proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> | unknown[] = list ? [] : {};
  copies.set(value, out);
  for (const key of Object.keys(value))
    own(
      out as Record<string, unknown>,
      key,
      frozen((value as Record<string, unknown>)[key], copies),
    );
  return Object.freeze(out);
}

/**
 * Read a config down to one shape, following `extend` first so the child overrides.
 *
 * `wantSlots` is whether the recipe being built has slots of its own, and it decides
 * where the chain stops. A flat recipe cannot inherit from a slotted one: its options are
 * flat class values with no part to spread into, so following that parent hands back an
 * object of parts where the caller declared a `string` — React renders
 * `class="[object Object]"` — and spreads the parent's option values by their slot names,
 * emitting `root:p-2` and other prefixes that match no utility. {@link FlatRecipe} refuses
 * the shape at compile time; this is what happens when a cast gets it through anyway.
 */
function resolve(
  config: Record<string, unknown>,
  wantSlots: boolean,
  seen: Set<object> = new Set(),
): Resolved {
  // A cycle used to be a bare `RangeError: Maximum call stack size exceeded` thrown from
  // library code, naming neither this function nor either recipe — nothing to search for.
  // Unreachable through the public API now that a component keeps a frozen `snapshot` of
  // its config — but the recursion is the kind that fails as a bare
  // `RangeError: Maximum call stack size exceeded` naming neither this package nor either
  // recipe, so it is worth the guard and a sentence.
  if (seen.has(config)) throw new Error("variants(): `extend` chain is a cycle.");
  seen.add(config);
  const parent = config.extend as { config?: Record<string, unknown> } | undefined;
  let parentConfig = parent?.config;
  // A shared config object, not a built recipe: the types said its variants were
  // inherited, and the runtime inherited nothing and said nothing.
  if (isDev && parent !== undefined && !parentConfig) {
    warnExtend("takes a recipe built with variants(), not a config object");
  }
  const parentSlots = parentConfig?.slots as Record<string, SsArg> | undefined;
  // The mirror of a flat recipe on a slotted parent, and as silent: a flat option has no
  // part to go to, so an `ss` map in one was spread by *slot name* — its `base` landing on
  // a `base` part, the rest nowhere — while the parent's groups stayed props.
  if (wantSlots && parentConfig && !parentSlots) {
    if (isDev) warnExtend("names a recipe without slots, and this one has them");
    parentConfig = undefined;
  }
  const skipped = !wantSlots && parentSlots !== undefined ? Object.keys(parentSlots) : undefined;
  const from: Resolved =
    parentConfig && !skipped
      ? resolve(parentConfig, wantSlots, seen)
      : { base: [], variants: {}, compound: [], defaults: {} };

  // `?? {}` so `variants("flex")` — cva's one-argument call, which only JavaScript and an
  // `any`-typed call site can reach — builds a component that just emits its base rather
  // than throwing an unattributed TypeError out of `Object.keys`.
  const declared = (config.variants ?? {}) as Record<string, Record<string, unknown>>;
  // Merged per *option*, not per group: a child adding one `tone` must not drop the
  // ones it inherited, which is the whole reason to extend rather than copy.
  const merged: Record<string, Record<string, unknown>> = { ...from.variants };
  for (const group of Object.keys(declared)) {
    own(merged, group, { ...from.variants[group], ...declared[group] });
  }

  const slots = config.slots as Record<string, SsArg> | undefined;
  const ownCompound = (config.compound ?? config.compoundVariants ?? []) as ReadonlyArray<
    Record<string, unknown>
  >;
  const ownDefaults = (config.defaults ?? config.defaultVariants ?? {}) as Record<string, unknown>;

  const inherited = skipped ?? from.skippedSlots;
  return {
    base: [...from.base, config.base as SsArg],
    ...(slots || from.slots ? { slots: mergeSlots(from.slots, slots) } : {}),
    variants: merged,
    compound: [...from.compound, ...ownCompound],
    // A child's `undefined` leaves the parent's default in place, as it does in a call. A
    // spread let it through, so `defaults: { size: big ? "lg" : undefined }` dropped the
    // size the parent set whenever `big` was false. `null` still goes through: it is how a
    // child turns a default off.
    defaults: {
      ...from.defaults,
      ...Object.fromEntries(Object.entries(ownDefaults).filter(([, value]) => value !== undefined)),
    },
    ...(inherited ? { skippedSlots: inherited } : {}),
  };
}

/** Concatenate two slot maps, so an inherited part keeps its classes and gains more. */
function mergeSlots(
  from: Record<string, SsArg[]> | undefined,
  slots: Record<string, SsArg> | undefined,
): Record<string, SsArg[]> {
  const out: Record<string, SsArg[]> = {};
  for (const name of new Set([...Object.keys(from ?? {}), ...Object.keys(slots ?? {})])) {
    own(out, name, [...(from?.[name] ?? []), slots?.[name]]);
  }
  return out;
}

/**
 * The parent's variant groups, read off whatever was passed as `extend`.
 *
 * Inferring a parent type parameter directly does not work: with `extend` absent there
 * is nothing to infer from, and TypeScript falls back to the *constraint* rather than
 * the default — so `V & VariantGroups` leaked a string index signature into the props
 * of every recipe that did not extend anything. Reading it back out of the component
 * type keeps the "no parent" case exactly `V`.
 *
 * The "no parent" case is tested first, and wrapped so it does not distribute. With
 * `strictNullChecks` off — TypeScript's default — `undefined` is assignable to every
 * object type, so `undefined extends { variants: infer P }` succeeded, `P` fell back to
 * its constraint, and every recipe in such a project inherited `Record<string, …>` as its
 * variants: boolean props refused, typos accepted, `ComponentProps & VariantProps`
 * rejecting `onClick`.
 *
 * A parent that may be undefined — `extend: props.parent` — is read without its
 * `undefined`, so the child takes the parent's variants as props. Read as the union it
 * is, each half gave its own answer, `P | Empty`, and the props of that union were the
 * keys the halves share: none. A prop for a group the parent turns out not to have is
 * one the runtime ignores, which costs nothing.
 */
type Inherited<E> = [E] extends [undefined]
  ? Empty
  : Exclude<E, undefined> extends { variants: infer P extends AnyGroups }
    ? P
    : Empty;
/**
 * The parent's slots, read the same way — except for a parent that may be undefined,
 * whose parts stay out. They are in what the call *returns*, where a part the parent
 * turns out not to have would be typed `string` and be `undefined`. So each half answers
 * on its own here, and a part counts only if both have it.
 */
type InheritedSlots<E> = [E] extends [undefined]
  ? Empty
  : E extends { slots: infer P extends SlotDefaults }
    ? P
    : Empty;

/**
 * Every slot name from both recipes.
 *
 * A plain intersection would not do: two recipes that both declare `root` give it
 * `"border" & "rounded"`, which is `never`, and the part disappears from the result.
 * Only the *names* matter downstream, so the values are widened.
 */
type MergedSlots<A extends SlotDefaults, B extends SlotDefaults> = {
  readonly [K in keyof A | keyof B]: SsArg;
};

/**
 * Every part an option names, required to be a part.
 *
 * `V` is inferred `const` from the literal, so no excess-property check runs against
 * {@link SlotValue}; and since every part in it is optional, TypeScript's weak-type check
 * fires only when an option shares *no* key with the slots. `{ root: "p-2", titel: "…" }`
 * shares `root`, so the typo compiled, and its classes reached no part at runtime.
 */
type KnownParts<V, S> = {
  [G in keyof V]: {
    // `never`, rather than a message spelled as a string literal: `"text-xl" & "…"` is
    // two literals that cannot meet, and TypeScript reduces an object holding such a
    // property to `never` whole — which reports `root`, the part that was right, as well.
    [O in keyof V[G]]: {
      [K in keyof V[G][O]]: K extends keyof S ? KnownMap<V[G][O][K]> : never;
    };
  };
};

/**
 * An `ss` map the recipe infers, with every key `ss` does not take turned to `never`.
 *
 * The same hole as a part's name, one level down. Option values, a part's classes and a
 * lone base argument are all inferred `const`, so the excess-property check that makes
 * `ss({ base: "text-lg", hovr: "underline" })` an error never runs on them, and the
 * weak-type check passes any map with one right key: `lg: { base: "text-lg", hovr: … }`
 * compiled, and built `hovr:underline`, which nothing styles. At any depth, since a
 * bucket's value may be a map of its own.
 *
 * A list is left alone: an object in one is a `clsx` dictionary, whose keys are classes.
 * So is a type an `SsInput` already fits — a map not written as a literal, which has only
 * keys `ss` takes — and that is also what ends the recursion through `SsValue`.
 */
type KnownMap<T> = T extends readonly unknown[]
  ? unknown
  : T extends object
    ? SsInput extends T
      ? unknown
      : { [K in keyof T]: K extends keyof SsInput ? KnownMap<T[K]> : never }
    : unknown;

/** {@link KnownMap} over every option of every group. */
type KnownOptions<V> = { [G in keyof V]: { [O in keyof V[G]]: KnownMap<V[G][O]> } };

/** {@link KnownMap} over each part's own classes. */
type KnownSlots<S> = { [P in keyof S]: KnownMap<S[P]> };

/**
 * No more arguments for a flat config, and one nobody can pass when the config has `slots`.
 *
 * TypeScript drops an overload whose rest parameter, once instantiated, asks for more
 * arguments than the call has — before it checks any of them. So a config with `slots`
 * never reaches the flat overload, and a mistake in it is reported against the slotted one.
 * Without this, TypeScript 7 reported every such mistake as the flat config's: a typo in a
 * part name was "'root' does not exist in type 'SsInput'", pointing at the part that was
 * right.
 */
type FlatOnly<S> = [S] extends [undefined] ? [] : [slots: never];

// The overloads that take base classes first come first. A call no overload accepts is
// reported against the *last* one TypeScript tried — always on TypeScript 7; on 6 unless
// two or three failed, which it lists in full — and with `variants(base)` last a typo
// anywhere in a flat recipe — `compound: [{ tones: … }]` — was "'variants' does not exist
// in type 'SsInput'", pointing at `variants` and naming nothing that was wrong. With the
// flat config last, the error is about the flat config, at the rule, with the typo in it.
// A slotted config is kept from reaching it by `FlatOnly`, so its own errors are its own.
// A config object is refused by the base overload by type rather than by excess-property
// checking, so a config held in a variable cannot land there either.

/**
 * An object with any key only a config has. Testing for `variants` alone let
 * `variants({ extend: button, base: "font-medium" })` through as base classes — `base` is
 * an `ss` key too — and the runtime, which read an object without `variants` the same
 * way, rendered `font-medium` and inherited nothing.
 *
 * The runtime asks the same question now, of the same keys — `configKeys` below — so
 * such an object is a config on both sides, `variants` or not.
 */
type ConfigShaped =
  | { variants: unknown }
  | { extend: unknown }
  | { slots: unknown }
  | { compound: unknown }
  | { compoundVariants: unknown }
  | { defaults: unknown }
  | { defaultVariants: unknown };

/**
 * What the base-classes overload returns — and what a recipe with a mistake in it is.
 *
 * TypeScript types a call no overload accepts by the first overload that takes that many
 * arguments, and for a lone config that is the base-classes one. A recipe with no
 * variants takes {@link NoVariants}, so a mistake anywhere in a config came back at every
 * call of the recipe as a second error, on a line that was right, about a `NoVariants`
 * the recipe never was. So `B` says which call this was. One that reached here honestly
 * holds base classes; one that failed every overload holds a config, or — when the config
 * fit nothing at all — is the constraint `SsArg`, which TypeScript falls back to. Those
 * get {@link Unchecked}, and the mistake is reported once, at the recipe.
 */
type BaseOnly<B> = [SsArg] extends [B]
  ? Unchecked
  : [B] extends [ConfigShaped]
    ? Unchecked
    : [B] extends [KnownMap<B>]
      ? VariantComponent<Empty>
      : Unchecked;

/**
 * A recipe the compiler could not type: one that takes any object as props, as every
 * recipe without variants did before {@link NoVariants}. An alias, not an interface, so a
 * project emitting declarations can still spell it.
 */
type Unchecked = VariantComponent<Empty> & ((props?: object, ...rest: ClassArg[]) => string);

// `V` defaults to nothing in every overload that takes a config, and has to: with
// `variants` left out there is nothing to infer it from, and without a default TypeScript
// falls back to the *constraint* — a string index signature that would let a recipe with
// no variants of its own be called with any prop at all.

/**
 * `cva`'s one-argument call: base classes and nothing else.
 *
 * {@link KnownMap} is what keeps a config with a misspelt key out of here. `B` is
 * inferred, so `{ base: "rounded", varaints: { … } }` met no excess-property check, and
 * `base` is an `ss` key: the whole config compiled as base classes, every variant came out
 * as a prefix — `varaints:tone:a:bg-blue-600` — and the component took no props. Refused
 * here, the call falls through to the flat config, which names the key that is wrong.
 */
export function variants<const B extends SsArg>(
  base: B extends ConfigShaped ? never : B & KnownMap<B>,
): BaseOnly<B>;
/**
 * `cva`'s own call shape: the base classes first, everything else second.
 *
 * With `compoundVariants` and `defaultVariants` already accepted as aliases, this is
 * the last thing that differed — so porting a `cva` codebase is `cva(` → `variants(`
 * and nothing else, which is why there is no codemod to write.
 */
export function variants<
  const V extends VariantGroups = Empty,
  const E extends AnyRecipe | undefined = undefined,
>(
  base: SsArg,
  config: Omit<VariantsConfig<V, Inherited<E>>, "base"> & { extend?: E } & {
    variants?: KnownOptions<V> | undefined;
  },
): VariantComponent<V & Inherited<E>>;
export function variants<
  const S extends SlotDefaults,
  const V extends SlottedGroups<S> = Empty,
  const E extends AnySlottedRecipe | undefined = undefined,
>(
  config: SlottedConfig<S, V, Inherited<E>, InheritedSlots<E>> & { extend?: E } & {
    slots: KnownSlots<S>;
    variants?: KnownParts<V, MergedSlots<S, InheritedSlots<E>>> | undefined;
  },
): SlottedComponent<V & Inherited<E>, MergedSlots<S, InheritedSlots<E>>>;
export function variants<
  const V extends VariantGroups = Empty,
  const E extends AnyRecipe | undefined = undefined,
  S = undefined,
>(
  config: VariantsConfig<V, Inherited<E>> & { extend?: E; slots?: S } & {
    variants?: KnownOptions<V> | undefined;
  },
  ...slotted: FlatOnly<S>
): VariantComponent<V & Inherited<E>>;

/**
 * Build a component's `className` from a set of typed variants.
 *
 * The shape a `cva`-style recipe has, with one difference that matters here: every
 * value is an {@link SsArg}, so a variant option can be an `ss` map rather than a flat
 * string. That is what lets a variant carry breakpoints and states of its own —
 * `lg: { base: "text-lg", md: "px-6" }` — which a plain string cannot express and
 * which is exactly what tailess is for.
 *
 * Emission order is `base`, then each variant in the order it was declared, then the
 * compound rules, then whatever the caller passed. Later wins, as everywhere else, so
 * a trailing `className` still overrides — see {@link cn}.
 *
 * A variant nobody passed, and that has no default, is `false`: an on/off variant's
 * `false` option applies, and so does a compound rule asking for `false`. A variant
 * with no `false` option has nothing to fall to and adds nothing.
 *
 * Declare `slots` instead of `base` and it builds a *multi-part* component: every
 * option says what it adds to each named part, and the call returns one class string
 * per part rather than one string.
 *
 * @example
 * const button = variants({
 *   base: { base: "rounded font-medium", hover: "brightness-110" },
 *   variants: {
 *     tone: { primary: "bg-blue-600", danger: "bg-red-600" },
 *     size: { sm: "text-sm px-2", lg: { base: "text-lg px-4", md: "px-6" } },
 *   },
 *   compound: [{ tone: "danger", size: "lg", class: "ring-2" }],
 *   defaults: { tone: "primary", size: "sm" },
 * });
 *
 * button();                            // the defaults
 * button({ size: "lg" });              // => "… text-lg px-4 md:px-6"
 * button({ tone: "danger" }, className);
 *
 * @example
 * const card = variants({
 *   slots: { root: "rounded-lg border", title: "font-semibold", body: "text-sm" },
 *   variants: {
 *     size: {
 *       sm: { root: "p-3", title: "text-base" },
 *       lg: { root: { base: "p-5", md: "p-8" }, title: "text-xl" },
 *     },
 *   },
 *   defaults: { size: "sm" },
 * });
 *
 * const { root, title, body } = card({ size: "lg" });
 */
// The two overloads above are the contract; this signature only has to be wide enough
// to serve both, which no shared type would be without giving up on either.
// biome-ignore lint/suspicious/noExplicitAny: an implementation signature, never called
export function variants(first: any, second?: any): any {
  // `cva`'s shape: base classes first, config second. A lone argument is either one, and
  // `cva("flex items-center")` has no config at all — so it is told apart the way the
  // types and the scanner tell it apart, by the keys only a config has. See `isConfig`.
  const bare = second === undefined && !isConfig(first);
  const config = snapshot(
    bare
      ? { base: first, variants: {} }
      : second === undefined
        ? first
        : { ...second, base: first },
  );
  const resolved = resolve(config, config.slots !== undefined);
  if (isDev && resolved.skippedSlots) warnFlatExtendsSlotted(resolved.skippedSlots);
  for (const name of Object.keys(resolved.variants)) Object.freeze(resolved.variants[name]);
  const groups = Object.freeze(resolved.variants);
  const names = Object.keys(groups);
  const slots = resolved.slots;

  /** The option each variant resolves to for one call, defaults included. */
  const pick = (
    props?: Record<string, unknown>,
    forwarded: readonly unknown[] = [],
  ): Record<string, string | undefined> => {
    // Spread would let an explicitly-`undefined` prop erase a default, and
    // `{ size: undefined }` is what a component writes when it forwards an optional
    // prop it did not receive.
    const chosen: Record<string, string | undefined> = {};
    // A variant nobody chose is `false`. For an on/off state that is what "not passed"
    // means everywhere else — `<Tab />` is not active — and reading it as *nothing*
    // left a boolean's `false` option, and every compound rule asking for `false`,
    // unapplied until someone remembered `defaults: { active: false }`: no error, no
    // warning, an element missing the classes written for exactly this state. It costs
    // a group with no `false` option nothing, since there is nothing there to look up.
    for (const name of names) own(chosen, name, "false");
    for (const name of Object.keys(resolved.defaults)) {
      choose(chosen, name, resolved.defaults[name]);
    }
    if (props) {
      for (const name of Object.keys(props)) {
        const value = props[name];
        // `""` names no option unless the variant has one by that name. It is what an
        // empty form field or `?size=` hands over, and cva gives that call the default;
        // looked up as an option, it dropped the default and left the variant with nothing.
        if (value !== "" || Object.hasOwn(groups[name] ?? {}, "")) choose(chosen, name, value);
      }
      // cva and tv read extra classes off the props; here they are a second argument,
      // and a props object built elsewhere slips past the types, so the class was
      // dropped without a word. Other unknown props — `children`, `onClick` — are the
      // normal cost of forwarding a component's props, and stay quiet. So does one that
      // was passed on as the extra argument too — `button(p, p.className)` is the
      // natural wrapper, and it works. And so does one that adds no class: dropping a
      // `className` of `null`, `""` or `false` loses nothing.
      if (isDev) {
        for (const name of ["class", "className"]) {
          const value = props[name];
          if (value && !names.includes(name) && !forwarded.includes(value)) {
            warnClassProp(name);
          }
        }
      }
    }
    return chosen;
  };

  // A rule that names a group this recipe does not have can never be satisfied — cva
  // and tailwind-variants never apply one — but only the declared groups were checked,
  // so a typo or a since-renamed group counted as met and the rule applied everywhere.
  const live = resolved.compound.filter((rule) => {
    const stale = Object.keys(rule).filter(
      (key) => key !== "class" && key !== "className" && !names.includes(key),
    );
    if (stale.length > 0 && isDev) warnStaleCompound(stale);
    return stale.length === 0;
  });

  /** Every compound rule this call satisfies, in declaration order. */
  const matching = (chosen: Record<string, string | undefined>): unknown[] => {
    const out: unknown[] = [];
    for (const rule of live) {
      let matched = true;
      for (const name of names) {
        const wanted = rule[name];
        if (wanted !== undefined && !rulePicks(wanted, chosen[name])) {
          matched = false;
          break;
        }
      }
      if (matched) out.push(rule.class ?? rule.className);
    }
    return out;
  };

  if (slots) {
    const slotNames = Object.keys(slots);
    const component = (props?: Record<string, unknown>, extra?: Record<string, SsArg>) => {
      const chosen = pick(props, extra === undefined ? [] : Object.values(extra));
      const parts: Record<string, SsArg[]> = {};
      for (const slot of slotNames) own(parts, slot, [...(slots[slot] as SsArg[])]);

      /** Spread one per-slot value across the parts it names. */
      const spread = (value: unknown): void => {
        if (typeof value !== "object" || value === null) return;
        const map = value as Record<string, SsArg>;
        for (const slot of slotNames) {
          (parts[slot] as SsArg[]).push(ownOr<SsArg>(map, slot, undefined));
        }
      };

      for (const name of names) {
        const value = chosen[name];
        if (value === undefined) continue;
        // `ownOr` rather than an index read, so an option named `toString` or
        // `constructor` cannot pull something off the prototype and into a className.
        spread(ownOr<unknown>(groups[name] as Record<string, unknown>, value, undefined));
      }
      for (const rule of matching(chosen)) spread(rule);
      if (extra) {
        if (isDev)
          for (const slot of slotNames)
            warnExtraMap(ownOr(extra, slot, undefined), `the "${slot}" extra`);
        spread(extra);
      }

      const out: Record<string, string> = {};
      for (const slot of slotNames) own(out, slot, ss(...(parts[slot] as SsArg[])));
      return out;
    };
    // Each part's own classes, frozen — not the arrays the component spreads on every
    // call, which read as clsx dictionaries through `ss` and which a write corrupted for
    // every later render. Built on first read: at creation, `configure()` may not have
    // run yet, and a declared key would warn as unknown.
    // `fromEntries` defines each key as its own, so a `__proto__` part stays a part.
    let declared: Readonly<Record<string, string>> | undefined;
    return Object.defineProperty(Object.assign(component, { variants: groups, config }), "slots", {
      enumerable: true,
      get: () =>
        (declared ??= Object.freeze(
          Object.fromEntries(slotNames.map((slot) => [slot, ss(...(slots[slot] as SsArg[]))])),
        )),
    });
  }

  const component = (props?: Record<string, unknown>, ...rest: SsArg[]): string => {
    const chosen = pick(props, rest);
    const parts: SsArg[] = [...resolved.base];
    for (const name of names) {
      const value = chosen[name];
      if (value === undefined) continue;
      parts.push(ownOr<SsArg>(groups[name] as Record<string, SsArg>, value, undefined));
    }
    for (const rule of matching(chosen)) parts.push(rule as SsArg);
    if (isDev) for (const extra of rest) warnExtraMap(extra, "an extra argument");
    return ss(...parts, ...rest);
  };

  return Object.assign(component, { variants: groups, config });
}
