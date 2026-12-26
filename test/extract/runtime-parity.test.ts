import { afterEach, describe, expect, it, vi } from "vitest";
import { diagnose } from "../../src/extract/diagnose.js";
import { extractClasses } from "../../src/extract/extract.js";
import {
  aria,
  between,
  cn,
  configure,
  container,
  data,
  group,
  has,
  inside,
  match,
  notHas,
  notSupports,
  nth,
  nthLast,
  nthLastOfType,
  nthOfType,
  on,
  peer,
  responsive,
  ss,
  supports,
  until,
  variants,
  withPrefix,
} from "../../src/index.js";
import { prefixFirst } from "../../src/internal/tailwind-prefix.js";

/**
 * The one invariant this package exists to hold: **every class the runtime can
 * emit must be a candidate the scanner found**. A class on the element with no
 * rule behind it is invisible — no console error, no build warning, just an
 * unstyled element — so the two halves are checked against each other directly
 * rather than each against a hand-written list that can drift.
 *
 * Each case is a source string. It is handed to the scanner *as text*, then
 * evaluated with the real helpers and the bindings a call site would have. The
 * scanner over-approximates by design, so the assertion is one-directional:
 * runtime output must be a subset of the candidates, never the reverse.
 */
const helpers = {
  ss,
  cn,
  configure,
  match,
  on,
  until,
  between,
  responsive,
  data,
  aria,
  withPrefix,
  supports,
  notSupports,
  group,
  peer,
  container,
  has,
  notHas,
  inside,
  nth,
  nthLast,
  nthOfType,
  nthLastOfType,
  variants,
} as const;

/** Run `src` with `env` bound, using the same text the scanner was given. */
function evaluate(src: string, env: Record<string, unknown>): string {
  const names = [...Object.keys(helpers), ...Object.keys(env)];
  const values = [...Object.values(helpers), ...Object.values(env)];
  return new Function(...names, `return ${src}`)(...values) as string;
}

const cases: Array<{ src: string; env?: Record<string, unknown> }> = [
  // Nesting, at every depth and under every kind of key.
  { src: `ss({ base: "flex", md: "p-6", lg: { base: "p-8", hover: "shadow-lg" } })` },
  { src: `ss({ dark: { md: { hover: "bg-black" } } })` },
  {
    src: `ss({ md: { base: "p-6", hover: "p-8", "max-lg": "grid" }, dark: { hover: "text-blue-300" } })`,
  },
  { src: `ss({ sm: { "max-lg": "block" } })` },
  { src: `ss({ "2xl": { hover: "brightness-125" } })` },
  { src: `ss({ md: "w-[calc(100%-2rem)]", lg: { hover: "grid-cols-[repeat(2,1fr)]" } })` },

  // Maps that do not start their argument — the shape the scanner used to miss.
  {
    src: `ss({ base: "rounded" }, loading && { base: "animate-pulse", dark: "bg-neutral-800" })`,
    env: { loading: true },
  },
  { src: `ss(a, open ? { md: "p-6" } : { md: "p-2" })`, env: { a: "x", open: true } },
  { src: `ss(a, open ? { md: "p-6" } : { md: "p-2" })`, env: { a: "x", open: false } },
  { src: `ss({ md: isOpen && { hover: "p-8" } })`, env: { isOpen: true } },
  { src: `ss({ md: wide ? { hover: "p-8" } : "p-2" })`, env: { wide: true } },
  { src: `ss({ md: wide ? { hover: "p-8" } : "p-2" })`, env: { wide: false } },

  // Values that are classes rather than maps, including the ones that look alike.
  { src: `ss({ md: [{ "text-lg": cond }, other && "gap-4"] })`, env: { cond: true, other: true } },
  { src: `ss({ md: match(size, { sm: "p-1", lg: "p-8" }) })`, env: { size: "sm" } },
  { src: `ss({ md: cn("p-1", cond && "p-2") })`, env: { cond: true } },
  { src: `ss(rows[0], { md: "p-4" })`, env: { rows: ["z"] } },
  { src: `ss("px-2", cond && "px-4", { md: "p-6" })`, env: { cond: true } },

  // A whole className, the way one is actually written.
  {
    src: `ss({ base: "flex", md: wide ? "p-6" : "p-2", "2xl": { hover: "brightness-125" } }, disabled && { sm: "contrast-125", "peer-checked": "saturate-150" }, ["shadow-sm", wide && "shadow-lg"], match(tone, { info: "bg-blue-50" }), className)`,
    env: { wide: true, disabled: true, tone: "info", className: "underline" },
  },

  // The other helpers, including one behind a condition.
  { src: `responsive("text-sm", cond && { md: "text-lg" })`, env: { cond: true } },
  { src: `on(["dark", "hover"], "bg-black")` },
  { src: `between("sm", "lg", "grid")` },
  { src: `until("md", "hidden")` },

  // A `clsx` dictionary names its classes in the *keys*, so an unquoted one puts no
  // string literal in the source at all. Every case below used to emit a class with
  // no CSS behind it; the quoted spelling worked only by accident, because the key
  // happened to look like a string to the sweep.
  { src: `until("md", { hidden: collapsed })`, env: { collapsed: true } },
  { src: `on("hover", { underline: yes })`, env: { yes: true } },
  { src: `on(["dark", "hover"], { hidden: yes })`, env: { yes: true } },
  { src: `between("sm", "lg", { grid: yes })`, env: { yes: true } },
  { src: `aria("expanded", { hidden: yes })`, env: { yes: true } },
  { src: `data("state", "open", { hidden: yes })`, env: { yes: true } },
  { src: `withPrefix("has-[:checked]", { underline: yes })`, env: { yes: true } },
  { src: `responsive("text-sm", { md: { hidden: yes } })`, env: { yes: true } },
  { src: `ss({ md: ["p-4", { hidden: yes }] })`, env: { yes: true } },
  { src: `ss({ md: cn("p-4", { hidden: yes }) })`, env: { yes: true } },
  { src: `ss({ lg: ["ring-2", { hidden: !open }] })`, env: { open: false } },
  { src: `ss({ md: [{ truncate: long }] })`, env: { long: true } },

  // `data`'s value is `string | number | boolean | …`, and a number or a boolean is
  // every bit as static as a string — it is just not a string *literal*.
  { src: `data("count", 3, "opacity-100")` },
  { src: `data("checked", true, "underline")` },
  { src: `data("index", 0, "font-bold")` },
  { src: `data("open", false, "hidden")` },

  // A helper called inside a bucket has already built its own prefix, so the
  // bucket's key stacks on top of it. `has-[…]` takes a selector, so it is the one
  // spelling with no key of its own — the plain `has-checked` form is a key.
  { src: `ss({ md: withPrefix("has-[:checked]", "underline") })` },
  { src: `ss({ md: on("hover", "underline") })` },
  { src: `ss({ md: aria("expanded", "rotate-180") })` },
  { src: `ss({ md: until("lg", "hidden") })` },
  { src: `ss({ dark: { md: data("state", "open", "hidden") } })` },

  // The same stacking, but where the *outer* call is a helper rather than an `ss`
  // bucket. A helper's result is already prefixed by the time its caller sees it.
  { src: `until("md", on("hover", "p-2"))` },
  { src: `on("hover", until("md", "p-2"))` },
  { src: `between("sm", "lg", on("hover", "p-2"))` },
  { src: `data("state", "open", on("hover", "p-2"))` },
  { src: `aria("expanded", on("hover", "p-2"))` },
  { src: `withPrefix("group-hover", on("focus", "p-2"))` },
  { src: `responsive("p-1", { md: on("hover", "p-2") })` },
  { src: `responsive("p-1", { md: withPrefix("has-[:checked]", "p-9") })` },
  { src: `until("lg", aria("busy", "p-3"))` },
  { src: `on(["dark", "hover"], withPrefix("has-[:checked]", "p-5"))` },
  // Three prefixes deep, which is what these helpers composing produces.
  { src: `on("hover", until("md", withPrefix("has-[:checked]", "p-6")))` },
  { src: `until("md", on("hover", aria("busy", "p-7")))` },

  // A feature query is rewritten before it can be a class name — spaces become `_` —
  // so the scanner has to perform the identical rewrite or it predicts a string the
  // runtime never builds. What these cases pin is that the two halves *agree*: give
  // the scanner a rewrite of its own and the multi-space case fails, drop its escape
  // entirely and twelve fail. They cannot pin the rewrite itself, since both halves
  // import one `escapeCondition` and so move together — that is what the unit tests
  // in `test/utils/supports.test.ts` are for.
  { src: `supports("display:grid", "grid")` },
  { src: `supports("display: grid", "grid")` },
  { src: `supports("display:  grid", "grid")` },
  { src: `supports("  display: grid  ", "grid")` },
  { src: `supports("gap", "gap-4")` },
  { src: `supports("(display:grid) and (gap:1rem)", "grid gap-4")` },
  { src: `supports("selector(&>*)", "p-5")` },
  { src: `notSupports("display: grid", "flex")` },
  { src: `notSupports("backdrop-filter: blur(1px)", "bg-white")` },
  { src: `supports("display: grid", { grid: yes })`, env: { yes: true } },
  { src: `supports("display: grid", ["grid", cond && "gap-4"])`, env: { cond: true } },

  // …and the same stacking every other helper gets, in both directions.
  { src: `ss({ md: supports("display: grid", "grid") })` },
  { src: `on("hover", supports("display: grid", "underline"))` },
  { src: `supports("display: grid", on("hover", "underline"))` },
  { src: `until("md", notSupports("display: grid", "flex"))` },
  { src: `ss({ dark: { md: supports("gap", "gap-2") } })` },

  // A name is a modifier on the variant rather than part of it, so it lands after a
  // `/` — a shape no other helper produces, and one the scanner has to rebuild
  // exactly. The unnamed spellings are already keys, so these are the only way to say
  // *which* group, peer or container is meant.
  { src: `group("row", "hover", "underline")` },
  { src: `group("card", "focus-within", "ring-2")` },
  { src: `peer("email", "invalid", "text-red-600")` },
  { src: `peer("terms", "checked", "font-bold")` },
  { src: `container("sidebar", "@md", "grid-cols-2")` },
  { src: `container("main", "@max-lg", "hidden")` },
  { src: `group("row", "hover", { underline: yes })`, env: { yes: true } },
  { src: `group("row", "hover", ["underline", cond && "font-bold"])`, env: { cond: true } },

  // …and the same stacking every other helper gets, in both directions.
  { src: `ss({ md: group("row", "hover", "underline") })` },
  { src: `on("dark", group("row", "hover", "underline"))` },
  { src: `until("lg", container("sidebar", "@md", "grid"))` },
  { src: `group("row", "hover", on("focus", "underline"))` },
  { src: `ss({ dark: { md: peer("email", "invalid", "text-red-600") } })` },

  // An arbitrary selector carries the same space trap a feature query does, and the
  // plain-state spellings (`has-checked`, `in-focus`) are keys rather than calls.
  { src: `has(":checked", "bg-blue-50")` },
  { src: `has("> img", "p-0")` },
  { src: `has(">  img", "p-1")` },
  { src: `has("input[type=text]", "ring-2")` },
  { src: `notHas(":checked", "opacity-50")` },
  { src: `inside(".dark", "text-white")` },
  { src: `inside("[data-theme=dark]", "bg-black")` },
  { src: `has(":checked", { underline: yes })`, env: { yes: true } },
  { src: `ss({ md: has(":checked", "underline") })` },
  { src: `on("dark", has("> img", "p-2"))` },
  { src: `has(":checked", on("hover", "underline"))` },
  { src: `ss({ "has-checked": "underline", "in-focus": "ring-2" })` },

  // A position goes in bare and an expression in brackets, and the scanner has to make
  // the same call from the source text alone — a quoted 3 is the bracket form.
  { src: `nth(3, "bg-neutral-50")` },
  { src: `nth("3", "p-1")` },
  { src: `nth("3n+1", "border-t")` },
  { src: `nth("3n + 1", "border-t")` },
  { src: `nth("-n+3", "font-bold")` },
  { src: `nthLast(1, "border-b-0")` },
  { src: `nthOfType(2, "mt-4")` },
  { src: `nthOfType("odd", "bg-white")` },
  { src: `nthLastOfType(1, "mb-0")` },
  { src: `ss({ md: nth(3, "p-4") })` },
  { src: `on("hover", nth("2n", "underline"))` },

  // The one call site whose object keys are not prefixes: `tone` and `size` name
  // variants, `primary` and `lg` name options, and only the leaves hold classes. The
  // config is evaluated and called here, so what the component actually emits is what
  // the scanner has to have found.
  {
    src: `variants({ base: { base: "rounded", hover: "brightness-110" }, variants: { tone: { primary: "bg-blue-600", danger: { base: "bg-red-600", dark: "bg-red-400" } }, size: { sm: "text-sm", lg: { base: "text-lg", md: "px-6", "2xl": "px-8" } } }, compound: [{ tone: "danger", size: "lg", class: { base: "ring-2", focus: "ring-4" } }], defaults: { tone: "primary", size: "sm" } })({ tone: "danger", size: "lg" })`,
  },
  {
    src: `variants({ variants: { pad: { lots: { base: "p-8", md: "p-12" } } } })({ pad: "lots" })`,
  },
  {
    src: `variants({ base: { md: "gap-2" }, variants: { s: { a: { hover: "underline" } } }, defaults: { s: "a" } })()`,
  },

  // A recipe with no `variants` of its own: parts that never change, and a child that
  // only builds on its parent. Both are configs, and neither is a base value — read as
  // one, the first builds `slots:root:md:p-6` and the second drops what it inherited.
  {
    src: `variants({ slots: { root: { base: "rounded", md: "p-6" }, title: { hover: "underline" } } })().root`,
  },
  { src: `variants({ slots: { root: "rounded", title: { hover: "underline" } } })().title` },
  { src: `variants({ slots: { root: { base: "rounded", md: "p-6" } } }).slots.root` },
  {
    src: `variants({ extend: variants({ base: { md: "p-2" }, variants: { t: { a: { hover: "p-4" } } } }), base: { lg: "p-8" } })({ t: "a" })`,
  },
  {
    src: `variants({ extend: variants({ slots: { root: { md: "p-2" } } }), slots: { foot: { lg: "pt-4" } } })().foot`,
  },
  { src: `variants({ base: { md: "p-2" }, defaults: {} })()` },

  // A boolean variant nobody passed is `false`, so its `false` option and a compound rule
  // asking for `false` are both built by a bare call — and both have to be enumerated.
  {
    src: `variants({ variants: { on: { true: { md: "p-4" }, false: { md: "p-2" } } }, compound: [{ on: false, class: { hover: "ring-2" } }] })()`,
  },
  {
    src: `variants({ slots: { root: "rounded" }, variants: { on: { false: { root: { lg: "p-6" } } } } })().root`,
  },

  // `aria` with a value is `aria-[name=value]`, built the way `data` builds its own —
  // and the count of arguments is the only thing that says which form a call is.
  { src: `aria("current", "page", "font-semibold")` },
  { src: `aria("sort", dir ? "ascending" : "descending", "underline")`, env: { dir: true } },
  { src: `aria("sort", dir ? "ascending" : "descending", "underline")`, env: { dir: false } },
  { src: `aria("level", 2, "text-lg")` },
  { src: `aria("hidden", false, "block")` },
  { src: `aria("current", null, "underline")` },
  { src: `aria("current", here ? "page" : null, "underline")`, env: { here: true } },
  { src: `aria("current", here ? "page" : null, "underline")`, env: { here: false } },
  { src: `aria("current", "page", { underline: yes })`, env: { yes: true } },
  { src: `ss({ md: aria("current", "page", "font-semibold") })` },
  { src: `on("hover", aria("current", "page", "underline"))` },
  { src: `aria("current", "page", on("hover", "underline"))` },
  // A formatter's trailing comma leaves an empty slot behind, and must not turn the
  // two-argument form into the three-argument one.
  { src: `aria("expanded", "rotate-180",)` },
  { src: `aria("current", "page", "font-semibold",)` },

  // A lookup keyed by a number or a boolean, inside a bucket.
  { src: `ss({ md: match(cols, { 1: "grid-cols-1", 2: "grid-cols-2" }) })`, env: { cols: 2 } },
  { src: `ss({ md: match(open, { true: "block", false: "hidden" }) })`, env: { open: false } },

  // A whole responsive map behind a condition.
  { src: `responsive("text-sm", wide ? { md: "text-lg" } : null)`, env: { wide: true } },

  // Every spelling of a numeric literal, since the runtime interpolates the *number*.
  { src: `data("count", 1e3, "opacity-100")` },
  { src: `data("count", 1_000, "opacity-100")` },
  { src: `data("count", .5, "opacity-100")` },
  { src: `data("count", 1., "opacity-100")` },
  { src: `data("count", +1, "opacity-100")` },
  { src: `data("count", 0x10, "opacity-100")` },
  { src: `data("count", 0b11, "opacity-100")` },
  { src: `data("count", 0o17, "opacity-100")` },
  { src: `data("count", 2e-2, "opacity-100")` },
  { src: `data("count", -0, "opacity-100")` },
  { src: `data("checked", false, "opacity-100")` },
  // A ternary over values that are not strings. The string sweep finds no literal in
  // `c ? 1 : 2`, and the number was read only when it was the whole argument, so the
  // presence form was the only candidate — and `data-[level=1]:` never got a rule.
  ...[true, false].flatMap((c) => [
    { src: `data("level", c ? 1 : 2, "p-2")`, env: { c } },
    { src: `data("active", c ? true : false, "p-2")`, env: { c } },
    { src: `data("state", c ? "open" : null, "p-2")`, env: { c } },
    { src: `data("state", c ? "open" : undefined, "p-2")`, env: { c } },
    { src: `data("level", c ? 2 : "max", "p-2")`, env: { c } },
    // A state stack with a conditional element is a product, not one long stack; and a
    // ternary between a stack and a single state is two alternatives, not three states.
    { src: `on(["dark", c ? "hover" : "focus"], "underline")`, env: { c } },
    { src: `on(c ? ["dark", "hover"] : "focus", "underline")`, env: { c } },
    { src: `on([c ? "md" : "lg", "dark", c ? "hover" : "focus"], "underline")`, env: { c } },
  ]),
  // An inline lookup picks one of its values; under a prefix, each value is a class.
  ...["a", "b"].map((k) => ({ src: `ss({ md: { a: "p-2", b: "p-4" }[k] })`, env: { k } })),
  // What a lookup picks is a class value, so an object among its options is a dictionary:
  // `md:underline` was on the page and in no list, and nothing said so.
  ...["a", "b", "c", "d", "other"].flatMap((tone) => {
    const options = `a: { underline: open, hidden: !open }, b: ["p-1", { italic: open }], ...{ c: cn({ flex: open }) }`;
    const env = { tone, open: true };
    return [
      { src: `ss({ md: match(tone, { ${options}, d: "p-2" }, { grid: open }) })`, env },
      { src: `on("hover", { ${options}, d: { grid: open }, other: "p-2" }[tone])`, env },
      { src: `on("hover", ({ ${options}, d: "p-2" })?.[tone] ?? { grid: open })`, env },
    ];
  }),
  { src: `ss({ md: match(1, ["p-1", { underline: true }]) })` },
  // Through a namespace import, a method call is still ours.
  { src: `t.on("hover", "underline")`, env: { t: { on } } },
  { src: `t.on(["dark", "hover"], "underline")`, env: { t: { on } } },
  // cva's one-argument call with an ss map: no `variants` key, so the runtime reads the
  // whole object as the base — and the scanner read it as a config and kept only `base`.
  { src: `variants({ base: "flex", md: "p-4", lg: { hover: "p-6" } })()` },
  // Composition four and five deep. Following stopped at the third helper, so the
  // innermost stacked class — the only one the runtime builds — was never enumerated.
  { src: `ss({ dark: on("hover", data("state", "open", aria("selected", "bg-blue-50"))) })` },
  { src: `on("focus", on("hover", until("md", withPrefix("[&>li]", "p-2"))))` },
  {
    src: `variants({ variants: { s: { a: { md: on("hover", until("xl", aria("selected", "p-2"))) } } } })({ s: "a" })`,
  },
  {
    src: `ss({ md: on("hover", on("focus", on("active", until("xl", aria("selected", "p-3"))))) })`,
  },
  // A helper in a place of an `ss` or a `responsive` that adds no prefix, where that one
  // stands in another helper or bucket. An empty prefix was taken for the top level, where
  // there is nothing to add: the page had `hover:focus:p-1`, and the list `focus:p-1`.
  ...[
    `ss({ base: on("focus", "p-1") })`,
    `ss("p-0", on("focus", "p-1"))`,
    `ss(["p-0", open && on("focus", "p-1")])`,
    `ss(open ? { base: { base: on("focus", "p-1") } } : "p-0")`,
    `ss({ ...(open && { base: on("focus", "p-1") }) })`,
    `responsive(on("focus", "p-1"), { md: "p-2" })`,
    `variants({ base: on("focus", "p-1") })()`,
    // No call, and the same place: a bare key was read only where a prefix stood in front.
    `ss(["p-0", { underline: open }])`,
  ].flatMap((inner) => [
    { src: `on("hover", ${inner})`, env: { open: true } },
    { src: `ss({ md: ${inner} })`, env: { open: true } },
    { src: `variants({ base: { hover: ${inner} } })()`, env: { open: true } },
  ]),
  // Call spellings the pattern did not recognise: an optional call, and a comment
  // between the name and its parenthesis. Each built a class nothing enumerated.
  { src: `t.ss?.({ md: "p-4" })`, env: { t: { ss } } },
  { src: `t.on?.("hover", "underline")`, env: { t: { on } } },
  { src: `ss /* why */ ({ md: "p-4" })` },
  // A comment after a key belonged to the key: `lg /* desktops */:p-3`.
  { src: `ss({ lg /* desktops */: "p-3", md: "p-2" })` },
  // A parenthesized state list is still a list.
  { src: `on((["dark", "hover"]), "underline")` },
  // The scanner passes over a function handed to `on`, since the runtime drops one. It does
  // not drop what a function returns, nor what stands beside one.
  { src: `on("hover", (() => "p-2")())` },
  { src: `on("hover", function () { return "p-2"; }())` },
  { src: `on("hover", memo(() => "p-2"))`, env: { memo: (get: () => string) => get() } },
  { src: `on("hover", [() => "p-1", "p-2"])` },
  { src: `on("hover", open ? "p-2" : () => "p-1")`, env: { open: true } },
  // Escapes the runtime decodes: each of these is a space, so the value is two classes.
  { src: String.raw`ss({ md: "p-4\x20text-lg" })` },
  { src: String.raw`ss({ md: "p-4 text-lg" })` },
  { src: String.raw`ss({ md: "p-4\u{20}text-lg" })` },
  { src: String.raw`ss({ md: "after:content-['→']" })` },
  // A template literal decodes its escapes too.
  { src: "ss({ md: `p-4\\ttext-lg` })" },
  // A backslash line continuation is nothing at runtime — and with CRLF the string
  // ended early, taking the next argument's classes with it.
  { src: `ss({ md: "p-4 \\\r\ntext-lg" }, { lg: "p-6" })` },
  { src: `ss({ md: "p-4 \\\ntext-lg" }, { lg: "p-6" })` },

  // Whole classes joined with `+`: each piece is read on its own, and a space parts them.
  ...[true, false].flatMap((open) => [
    { src: `ss({ md: "p-4" + (open ? " m-2" : "") })`, env: { open } },
    { src: `on("hover", (open ? "p-4 " : "") + "m-2 " + "flex")`, env: { open } },
  ]),

  // A negative number in a branch. The sweep read `-1` as `1`, so the class the runtime
  // built for that branch was never enumerated, and `check` passed on the other one.
  { src: `data("dir", forward ? 1 : -1, "-translate-x-full")`, env: { forward: true } },
  { src: `data("dir", forward ? 1 : -1, "-translate-x-full")`, env: { forward: false } },
  { src: `data("n", x ? 2e-2 : -.5, "p-1")`, env: { x: true } },
  { src: `data("n", x ? 2e-2 : -.5, "p-1")`, env: { x: false } },
  { src: `aria("level", deep ? - 2 : 2, "text-sm")`, env: { deep: true } },
  { src: `nth(last ? -1 : 1, "border-b-0")`, env: { last: true } },

  // What the directive's string carries: a `;`, and an arbitrary value of any length.
  { src: `ss({ md: "bg-[url(data:image/svg+xml;base64,PHN2Zz4=)] p-4" })` },
  { src: `on("hover", "after:content-['a;b']")` },
  {
    src: `ss({ md: "bg-[${Array(5).fill("radial-gradient(at_40%_20%,hsla(28,100%,74%,1)_0px,transparent_50%)").join(",")}]" })`,
  },

  // A literal in a condition is no value of the argument, and is no longer read as one:
  // the runtime builds `active:` or `hover:` here, never `touch:`. Every branch still is,
  // under each helper that builds a variant, with the condition going both ways.
  ...(
    [
      [`on(m === "touch" ? "active" : "hover", "underline")`, "m", "touch", "mouse"],
      [`on(["touch", "pen"].includes(m) ? "active" : "hover", "underline")`, "m", "pen", "x"],
      [`on(["dark", s === "" ? "hover" : "focus"], "underline")`, "s", "", "x"],
      [`on(/^t/.test(m) ? "active" : "hover", "underline")`, "m", "touch", "mouse"],
      [`on(/a?:/.test(m) ? "active" : "hover", "underline")`, "m", "a:", "b"],
      [`until(bp === "" ? "md" : "lg", "hidden")`, "bp", "", "x"],
      [`until(["sm", "md"].includes(bp) ? "lg" : "xl", "hidden")`, "bp", "sm", "2xl"],
      [`between(bp === "lg" ? "sm" : "md", "lg", "grid")`, "bp", "lg", "x"],
      [`data("value", v === "" ? "empty" : "set", "p-2")`, "v", "", "a"],
      [`data("dir", step < 0 ? -1 : 1, "-translate-x-full")`, "step", -2, 2],
      [`data("state", s === null ? "unset" : null, "p-2")`, "s", null, "x"],
      [`aria("current", p === "home" ? "page" : "false", "font-semibold")`, "p", "home", "x"],
      [`aria(n === "" ? "expanded" : "selected", "rotate-180")`, "n", "", "x"],
      [`withPrefix(v === "" ? "[&>li]" : "[&>p]", "border-b")`, "v", "", "a"],
      [`group("row", t === "" ? "hover" : "focus", "underline")`, "t", "", "x"],
      [`peer("email", t === "x" ? "invalid" : "focus", "text-red-600")`, "t", "x", "y"],
      [`container("sidebar", w === "wide" ? "@md" : "@sm", "p-4")`, "w", "wide", "x"],
      [`has(sel === "" ? "> img" : "> svg", "p-2")`, "sel", "", "a"],
      [`inside(t === "dark" ? ".dark" : ".light", "p-2")`, "t", "dark", "x"],
      [`supports(k === "" ? "display: grid" : "display: flex", "p-2")`, "k", "", "a"],
      [`nth(i === 0 ? 1 : 2, "p-2")`, "i", 0, 3],
      [`nth(i === 0 ? "odd" : 2, "p-2")`, "i", 0, 3],
    ] as const
  ).flatMap(([src, name, yes, no]) => [
    { src, env: { [name]: yes } },
    { src, env: { [name]: no } },
  ]),
  // An attribute's value that answers yes or no builds `=true` or `=false`, never the
  // literal it compares with or looks for.
  ...(
    [
      [`data("active", tab === "home", "font-bold")`, { tab: "home" }, { tab: "x" }],
      [`aria("pressed", a === b, "bg-blue-50")`, { a: 1, b: 1 }, { a: 1, b: 2 }],
      [`data("big", n > 3, "p-2")`, { n: 5 }, { n: 1 }],
      [`data("open", !closed, "p-2")`, { closed: false }, { closed: true }],
      [`data("open", !!state, "p-2")`, { state: "a" }, { state: "" }],
      [`data("kind", typeof v === "string", "p-2")`, { v: "x" }, { v: 1 }],
      [`data("has", "k" in o, "p-2")`, { o: { k: 1 } }, { o: {} }],
      [`data("multi", text.includes(" "), "tracking-tight")`, { text: "a b" }, { text: "ab" }],
      [`data("multi", label?.includes(" "), "tracking-tight")`, { label: "a b" }, { label: null }],
      [`data("multi", /\\s/.test(t), "tracking-tight")`, { t: "a b" }, { t: "ab" }],
      [`data("ok", Boolean(v), "p-2")`, { v: 1 }, { v: 0 }],
      [`data("state", busy ? "busy" : n > 0, "p-2")`, { busy: true, n: 0 }, { busy: false, n: 1 }],
      [`data("state", busy ? "busy" : n > 0, "p-2")`, { busy: false, n: 0 }, { busy: false, n: 2 }],
    ] as const
  ).flatMap(([src, yes, no]) => [
    { src, env: yes },
    { src, env: no },
  ]),
];

describe("what the runtime builds, the scanner finds", () => {
  for (const { src, env = {} } of cases) {
    const bindings = Object.entries(env)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join(", ");
    it(`${src}${bindings ? `  [${bindings}]` : ""}`, () => {
      const candidates = new Set(extractClasses(src));
      // Unprefixed classes are literal in the source, so Tailwind finds those itself;
      // the prefixed ones are the ones only this bridge can supply.
      const emitted = evaluate(src, env)
        .split(/\s+/)
        .filter((cls) => cls !== "" && cls.includes(":"));

      expect(emitted.length).toBeGreaterThan(0);
      expect(emitted.filter((cls) => !candidates.has(cls))).toEqual([]);
    });
  }
});

/**
 * The same invariant under `@import "tailwindcss" prefix(tw)`, where every class is written
 * `tw:…` and the runtime, configured with the prefix, puts it in front of the variants it
 * adds. `collect` puts it first in each enumerated class with the same function, so that is
 * what the candidates go through here. A class with no variant past the prefix is literal
 * in the source, and Tailwind finds it without help.
 */
const prefixedCases: Array<{ src: string; env?: Record<string, unknown> }> = [
  { src: `ss({ base: "tw:flex", md: "tw:p-6", lg: { base: "tw:p-8", hover: "tw:shadow-lg" } })` },
  { src: `ss({ dark: { md: { hover: "tw:bg-black" } } })` },
  { src: `ss({ md: wide ? { hover: "tw:p-8" } : "tw:p-2" })`, env: { wide: true } },
  { src: `ss({ md: wide ? { hover: "tw:p-8" } : "tw:p-2" })`, env: { wide: false } },
  { src: `ss({ md: match(size, { sm: "tw:p-1", lg: "tw:p-8" }) })`, env: { size: "lg" } },
  { src: `ss({ md: cn("tw:p-1", cond && "tw:p-2") })`, env: { cond: true } },
  { src: `ss("tw:px-2", cond && "tw:px-4", { md: "tw:p-6" })`, env: { cond: true } },
  { src: `on(["dark", "hover"], "tw:bg-black")` },
  { src: `between("sm", "lg", "tw:grid")` },
  { src: `until("md", on("hover", "tw:p-2"))` },
  { src: `on("hover", until("md", "tw:p-2"))` },
  { src: `on("hover", ss({ base: on("focus", "tw:p-2") }))` },
  { src: `data("state", "open", "tw:opacity-100")` },
  { src: `aria("expanded", "tw:rotate-180")` },
  { src: `ss({ md: withPrefix("has-[:checked]", "tw:underline") })` },
  { src: `responsive("tw:p-1", { md: on("hover", "tw:p-2") })` },
  { src: `supports("display: grid", "tw:grid")` },
  { src: `notSupports("display: grid", "tw:flex")` },
  { src: `group("row", "hover", "tw:underline")` },
  { src: `peer("email", "invalid", "tw:text-red-600")` },
  { src: `container("sidebar", "@md", "tw:grid-cols-2")` },
  { src: `has(":checked", on("hover", "tw:underline"))` },
  { src: `inside(".dark", "tw:text-white")` },
  { src: `nth(3, "tw:bg-neutral-50")` },
  // A prefix the caller writes into a variant of its own is still put first, once.
  { src: `ss({ lg: withPrefix("tw:md", "p-2") })` },
  {
    src: `variants({ base: { base: "tw:rounded", hover: "tw:brightness-110" }, variants: { size: { sm: "tw:text-sm", lg: { base: "tw:text-lg", md: "tw:px-6" } } }, defaults: { size: "sm" } })({ size: "lg" })`,
  },
  { src: `variants({ slots: { root: { base: "tw:rounded", md: "tw:p-6" } } })().root` },
];

describe("what the runtime builds under a Tailwind prefix, the scanner finds", () => {
  afterEach(() => {
    configure({ prefix: "" });
  });

  for (const { src, env = {} } of prefixedCases) {
    const bindings = Object.entries(env)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join(", ");
    it(`${src}${bindings ? `  [${bindings}]` : ""}`, () => {
      const candidates = new Set(extractClasses(src).map((cls) => prefixFirst(cls, "tw")));
      configure({ prefix: "tw" });
      const emitted = evaluate(src, env)
        .split(/\s+/)
        .filter((cls) => cls.replace(/^tw:/, "").includes(":"));

      expect(emitted.length).toBeGreaterThan(0);
      expect(emitted.filter((cls) => !cls.startsWith("tw:"))).toEqual([]);
      expect(emitted.filter((cls) => !candidates.has(cls))).toEqual([]);
    });
  }
});

/**
 * Calls through a name that holds the helpers. `on` takes a project's own keys there as
 * well, which the scanner filtered out as if `t` were an event emitter: first behind an
 * import of the package, then behind everything but one. So the scanner is handed each way
 * a file comes to such a name, and the runtime the helpers under it.
 */
const namespaceCases: string[] = [
  `t.on("sidebar-open", "translate-x-0")`,
  `t.on(["sidebar-open", "hover"], "p-2")`,
  `t.on("md", "p-2")`,
  `t.ss({ md: t.on("sidebar-open", "p-2") })`,
  `t.until("lg", t.on("sidebar-open", "hidden"))`,
  `t.until("lg", t.ss({ base: t.on("sidebar-open", "hidden") }))`,
];

const namespaces: Record<string, string> = {
  "a namespace import": `import * as t from "tailess";`,
  "a barrel imported whole": `import * as t from "./lib/ui";`,
  "a wrapper object": `import { t } from "./lib/wrap";`,
  "a prop": `export const Card = ({ t }) =>`,
};

describe.each(Object.entries(namespaces))(
  "what the runtime builds through %s, the scanner finds",
  (_, binding) => {
    for (const src of namespaceCases) {
      it(src, () => {
        const candidates = new Set(extractClasses(`${binding}\n${src}`));
        const emitted = evaluate(src, { t: helpers })
          .split(/\s+/)
          .filter((cls) => cls !== "" && cls.includes(":"));
        expect(emitted.length).toBeGreaterThan(0);
        expect(emitted.filter((cls) => !candidates.has(cls))).toEqual([]);
      });
    }
  },
);

/**
 * A class map or a recipe's config held in a variable, which builds what the same map in
 * the call does. The scanner read the name and saw no map: `const box = { md: "p-8" };
 * ss(box)` left `md:p-8` with no rule, and `check --strict` with nothing to fail.
 *
 * Each is the body of a function, as a component is.
 */
const hoistedCases: { body: string; env?: Record<string, unknown> }[] = [
  { body: `const box = { base: "p-4", md: "p-8" }; return ss(box);` },
  { body: `const box = { md: "p-8" }; return responsive("p-4", box);` },
  { body: `const hov = { hover: "p-8" }; return ss({ md: hov });` },
  { body: `const box = { base: on("focus", "p-1"), md: "p-8" }; return on("hover", ss(box));` },
  { body: `const box = { base: on("focus", "p-1") }; return ss({ md: ss({ ...box }) });` },
  {
    body: `const config = { base: { md: "p-8" }, variants: { size: { lg: { lg: "p-9" } } }, defaults: { size: "lg" } };
           return variants(config)();`,
  },
  { body: `const box = { md: "p-8" }; return variants({ base: box })();` },
  {
    body: `const sizes = { size: { lg: { md: "p-8" } } }; return variants({ variants: sizes })({ size: "lg" });`,
  },
  {
    body: `const large = { md: "p-8" }; return variants({ variants: { size: { lg: large } } })({ size: "lg" });`,
  },
  {
    body: `const slots = { root: { md: "p-8" }, icon: "p-1" }; return variants({ slots })().root;`,
  },
  {
    body: `const base = { md: "p-8" }, config = { variants: { size: { lg: { xl: "p-9" } } } };
           return variants(base, config)({ size: "lg" });`,
  },
  {
    body: `const rules = [{ size: "lg", class: { md: "p-8" } }];
           return variants({ variants: { size: { lg: "p-1" } }, compound: rules })({ size: "lg" });`,
  },
  // In a later place of its list, in a block, and given by a later line or a default.
  { body: `const n = 1, { a: box } = { a: { md: "p-8" } }; return ss(box);` },
  { body: `if (true) { var box = { md: "p-8" }; } return ss(box);` },
  { body: `const [, box] = [{ lg: "p-1" }, { md: "p-8" }]; return ss(box);` },
  { body: `const list = [, { lg: "p-1" }, { md: "p-8" }]; return ss(list[2]);` },
  {
    body: `const f = (box) => { box = { ...box, md: "p-8" }; return ss(box); }; return f({ base: "p-1" });`,
  },
  {
    body: `const card = { md: "p-8" }; const f = ({ tone = open ? "p-1" : card }) => ss(card, tone); return f({});`,
    env: { open: false },
  },
  {
    body: `let out = ""; for (const { box = { md: "p-8" } } of [{}]) out += ss(box); return out;`,
  },
  // Through other names, members, lookups, choices and spreads.
  { body: `const inner = { md: "p-8" }; const box = inner; return ss(box);` },
  { body: `const styles = { card: { md: "p-8" } }; return ss(styles.card, styles["card"]);` },
  {
    body: `const sizes = { sm: { md: "p-4" }, lg: { md: "p-8" } }; return ss(sizes[size]);`,
    env: { size: "lg" },
  },
  {
    body: `const a = { md: "p-4" }, b = { lg: "p-8" }; return ss(open ? a : b, open || a);`,
    env: { open: false },
  },
  { body: `const box = { base: "p-1", md: "p-8" }; return ss({ ...box, lg: "p-9" });` },
  {
    body: `const a = { ...b(), md: "p-4", lg: "p-8" }; function b() {} return ss({ ...a, md: "p-2" });`,
  },
  { body: `const list = [{ md: "p-8" }, { lg: "p-9" }]; return ss(...list);` },
  {
    body: `const { card: { root }, ...rest } = { card: { root: { md: "p-8" } } }; return ss(root);`,
  },
  { body: `const f = ({ box = { md: "p-8" } }) => ss(box); return f({});` },
  { body: `return ss({ ...(open && { md: "p-8" }) });`, env: { open: true } },
  { body: `return ss({ sm: { md: "p-4" }, lg: { md: "p-8" } }[size]);`, env: { size: "lg" } },
  { body: `return ss(Object.freeze({ md: "p-8" }));` },
  // What later lines put in it.
  { body: `let box = { md: "p-4" }; box = { lg: "p-8" }; return ss(box);` },
  { body: `let box; if (open) box = { md: "p-8" }; return ss(box);`, env: { open: true } },
  { body: `const box = { base: "p-1" }; box.md = "p-8"; box["lg"] = "p-9"; return ss(box);` },
  {
    body: `const config = { variants: { size: { lg: { root: { md: "p-8" } } } } };
           config.slots = { root: "p-1" };
           return variants(config)({ size: "lg" }).root;`,
  },
  // A name of the same spelling that stands for something else.
  {
    body: `const box = { md: "p-8" }; { const box = { lg: "p-1" }; void box; }
           const f = (box) => box.length; return ss(box, f("") && box);`,
  },
  // A dictionary's keys are classes in every helper, spread into another object or not.
  {
    body: `return on("hover", { "p-1": true, ...(open && { "p-8": true }) });`,
    env: { open: true },
  },
  { body: `return on("hover", { [open ? "p-8" : "p-1"]: true });`, env: { open: false } },
];

describe("what the runtime builds from a map in a variable, the scanner finds", () => {
  for (const { body, env = {} } of hoistedCases) {
    it(body.replace(/\s+/g, " "), () => {
      const candidates = new Set(extractClasses(body));
      const emitted = evaluate(`(() => { ${body} })()`, env)
        .split(/\s+/)
        .filter((cls) => cls.includes(":"));
      expect(emitted.length).toBeGreaterThan(0);
      expect(emitted.filter((cls) => !candidates.has(cls))).toEqual([]);
    });
  }
});

/**
 * TypeScript the runtime never sees. The scanner reads the source as written, types and
 * all; the runtime runs what the compiler leaves. So these are transpiled first, and the
 * scanner is handed the original.
 */
const typescriptCases: string[] = [
  // A compound list is an ordinary place for a TypeScript assertion, and the scanner
  // only unwrapped text that started with `[` and ended with `]`: every one of these
  // lost all of its compound classes, with no diagnostic.
  `variants({ variants: { t: { a: "p-1" } }, compound: [{ t: "a", class: { md: "p-4" } }] as const })({ t: "a" })`,
  `variants({ variants: { t: { a: "p-1" } }, compound: [{ t: "a", class: { md: "p-4" } }] satisfies ReadonlyArray<object> })({ t: "a" })`,
  `variants({ variants: { t: { a: "p-1" } }, compoundVariants: [{ t: "a", className: { dark: "ring-2" } }] as const })({ t: "a" })`,
  `variants({ variants: { t: { a: "p-1" } }, compound: ([{ t: "a", class: { lg: "p-6" } }]) })({ t: "a" })`,
  `variants({ variants: { t: { a: "p-1" } }, compound: ([{ t: "a", class: { xl: "p-8" } }] as const) })({ t: "a" })`,
  `variants("flex", { variants: { t: { a: "p-1" } }, compoundVariants: [{ t: "a", class: { sm: "p-2" } }] as const })({ t: "a" })`,
  // Type arguments on the call, and an angle-bracket assertion on a state list.
  `variants<any>({ variants: { s: { a: { md: "p-4" } } } })({ s: "a" })`,
  `on(<const>["dark", "hover"], "underline")`,
  // Types on a call inside a bucket, and a map that a function in such a call returns.
  `ss({ md: match<Tone, Record<Tone, string>>("a", { a: "p-1", b: "p-2" }) })`,
  `on("hover", match<Tone, Options<Tone>>("b", { a: "p-1", b: { underline: true } }))`,
  `ss({ md: ((pick) => pick<Tone, Set<Tone>>("p-1"))((cls) => cls) })`,
  `ss(((make) => make<Box>(() => ({ md: "p-1", dark: "p-2" })))((box) => box()))`,
  // A map in a variable, with what TypeScript writes around one.
  `(() => { const box = { md: "p-8" } as const; return ss(box); })()`,
  `(() => { const box = { md: "p-8" } as const satisfies { md: string }; return ss(box); })()`,
  `(() => { const box: { md: string; lg?: string } = { md: "p-8" }; return ss(box!); })()`,
  `(() => { const box = <const>{ md: "p-8" }; return ss(box as object); })()`,
  `(() => { const box = <Record<string, string>>{ md: "p-8" }; return ss(box); })()`,
  `(() => { const sizes = { lg: { md: "p-8" } }; const f = (size: keyof typeof sizes): string => ss(sizes[size]); return f("lg"); })()`,
  `(() => { const f = (box: Record<string, string> = { md: "p-8" }) => ss(box); return f(); })()`,
];

describe("what the runtime builds from TypeScript, the scanner finds", () => {
  for (const src of typescriptCases) {
    it(src, async () => {
      const { transformSync } = await import("esbuild");
      const js = transformSync(`(${src})`, { loader: "ts" }).code.trim().replace(/;$/, "");
      const candidates = new Set(extractClasses(src));
      const emitted = evaluate(js, {})
        .split(/\s+/)
        .filter((cls) => cls !== "" && cls.includes(":"));
      expect(emitted.length).toBeGreaterThan(0);
      expect(emitted.filter((cls) => !candidates.has(cls))).toEqual([]);
    });
  }
});

/**
 * Every place a helper takes a class in, inside every other. A list of cases holds the ones
 * somebody thought of, and what goes missing is a pair nobody did: no single helper was
 * wrong when a `base` lost the prefix in front of its `ss`.
 */
const places: Array<(inner: string) => string> = [
  (inner) => `ss(${inner})`,
  (inner) => `ss(["m-1", ${inner}])`,
  (inner) => `ss({ base: ${inner} })`,
  (inner) => `ss({ md: ${inner} })`,
  (inner) => `ss(true && { lg: { base: ${inner} } })`,
  (inner) => `cn("m-1", ${inner})`,
  (inner) => `match("a", { a: ${inner} })`,
  (inner) => `responsive(${inner}, { md: "m-1" })`,
  (inner) => `responsive("m-1", { md: ${inner} })`,
  (inner) => `on("hover", ${inner})`,
  (inner) => `on(["dark", "hover"], ${inner})`,
  (inner) => `until("xl", ${inner})`,
  (inner) => `between("sm", "2xl", ${inner})`,
  (inner) => `data("state", "open", ${inner})`,
  (inner) => `aria("busy", ${inner})`,
  (inner) => `group("row", "hover", ${inner})`,
  (inner) => `peer("email", "invalid", ${inner})`,
  (inner) => `container("side", "@md", ${inner})`,
  (inner) => `has(":checked", ${inner})`,
  (inner) => `notHas(":checked", ${inner})`,
  (inner) => `inside(".dark", ${inner})`,
  (inner) => `nth(3, ${inner})`,
  (inner) => `nthLast(3, ${inner})`,
  (inner) => `nthOfType(3, ${inner})`,
  (inner) => `nthLastOfType(3, ${inner})`,
  (inner) => `supports("gap", ${inner})`,
  (inner) => `notSupports("gap", ${inner})`,
  (inner) => `withPrefix("group-hover", ${inner})`,
  (inner) => `withPrefix("", ${inner})`,
  (inner) => `variants({ base: ${inner} })()`,
  (inner) => `variants({ slots: { root: ${inner} } })().root`,
  (inner) => `variants({ variants: { tone: { a: ${inner} } } })({ tone: "a" })`,
  (inner) => `variants({ variants: {}, compound: [{ class: ${inner} }] })()`,
];

describe("what the runtime builds from helpers in one another, the scanner finds", () => {
  it("with no helper left out", () => {
    const named = new Set(places.map((place) => /^\w+/.exec(place(""))?.[0]));
    const classes = Object.keys(helpers).filter((name) => name !== "configure");
    expect(classes.filter((name) => !named.has(name))).toEqual([]);
  });

  it("in every place of every one", () => {
    // `withPrefix("", …)` says that it adds nothing, which is what it is here for.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const missed: string[] = [];
    for (const outer of places) {
      for (const middle of places) {
        const src = outer(middle(`on("focus", "p-1")`));
        const candidates = new Set(extractClasses(src));
        const emitted = evaluate(src, {})
          .split(/\s+/)
          .filter((cls) => cls.includes(":"));
        expect(emitted.length, src).toBeGreaterThan(0);
        const lost = emitted.filter((cls) => !candidates.has(cls));
        if (lost.length > 0) missed.push(`${src} → ${lost.join(" ")}`);
      }
    }
    warn.mockRestore();
    expect(missed).toEqual([]);
  });

  it("and reports none of them when the class is a key", () => {
    // Listed, and reported all the same as a value nobody can read, since only a class in
    // quotes counted: `check --strict` failed over an element with its rule.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const imports = `import { ${Object.keys(helpers).join(", ")} } from "tailess";\n`;
    const wrong: string[] = [];
    for (const outer of [
      ...places,
      ...places.map((place) => (inner: string) => place(`cn(${inner})`)),
    ]) {
      for (const middle of places) {
        const src = outer(middle("cn({ underline: true })"));
        const candidates = new Set(extractClasses(src));
        const emitted = evaluate(src, {}).split(/\s+/);
        const lost = emitted.filter((cls) => cls.includes(":") && !candidates.has(cls));
        // What `withPrefix("", …)` says is true, and about the prefix.
        const said = diagnose(imports + src).filter((d) => d.kind !== "blank-prefix");
        if (lost.length > 0 || said.length > 0) wrong.push(src);
      }
    }
    warn.mockRestore();
    expect(wrong).toEqual([]);
  });

  it("and what it cannot find is reported, once, wherever it stands", () => {
    const imports = `import { ${Object.keys(helpers).join(", ")} } from "tailess";\n`;
    // Two are left out. `withPrefix("", …)` is reported for its prefix, whatever is under it,
    // and a part taken out of a recipe where it is built is no call the check can follow.
    const followed = places.filter((place) => !/^withPrefix\("",|\.root$/.test(place("")));
    const wrong: string[] = [];
    for (const outer of followed) {
      for (const middle of followed) {
        // A name nobody can follow, alone and spread beside a class that is there to read.
        for (const inner of ["size", 'match("b", { a: "p-1", ...more })']) {
          const src = outer(middle(inner));
          const candidates = new Set(extractClasses(src));
          const emitted = evaluate(src, { size: "p-9", more: { b: "p-9" } }).split(/\s+/);
          const lost = emitted.filter((cls) => cls.includes(":") && !candidates.has(cls));
          const said = diagnose(imports + src);
          if (said.length !== (lost.length > 0 ? 1 : 0)) wrong.push(`${src} ×${said.length}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
