import { describe, expect, expectTypeOf, it } from "vitest";
import { configure, resetWarnings } from "../../src/internal/settings.js";
import { ss } from "../../src/utils/ss.js";
import { type VariantComponent, type VariantProps, variants } from "../../src/utils/variants.js";

/**
 * A `cva`-shaped recipe, with the one difference that makes it worth having here:
 * every value is an `SsArg`, so a variant option can be an `ss` map rather than a
 * flat string. `lg: { base: "text-lg", md: "px-6" }` is a variant that carries its
 * own breakpoint — which a plain string cannot express, and which is the whole reason
 * this package exists.
 */

const button = variants({
  base: { base: "rounded font-medium", hover: "brightness-110" },
  variants: {
    tone: { primary: "bg-blue-600", danger: "bg-red-600" },
    size: { sm: "text-sm px-2", lg: { base: "text-lg px-4", md: "px-6" } },
  },
  compound: [{ tone: "danger", size: "lg", class: "ring-2" }],
  defaults: { tone: "primary", size: "sm" },
});

describe("variants", () => {
  it("applies the defaults when called with nothing", () => {
    expect(button()).toBe("rounded font-medium hover:brightness-110 bg-blue-600 text-sm px-2");
  });

  it("lets an option be an ss map, which is the point", () => {
    expect(button({ size: "lg" })).toContain("md:px-6");
  });

  it("emits base, then the variants, then the compounds", () => {
    expect(button({ tone: "danger", size: "lg" })).toBe(
      "rounded font-medium hover:brightness-110 bg-red-600 text-lg px-4 md:px-6 ring-2",
    );
  });

  it("applies a compound rule only when every named variant matches", () => {
    expect(button({ tone: "danger", size: "sm" })).not.toContain("ring-2");
    expect(button({ tone: "primary", size: "lg" })).not.toContain("ring-2");
  });

  it("does not let an explicitly undefined prop erase a default", () => {
    // What a component writes when it forwards an optional prop it did not receive.
    expect(button({ size: undefined })).toBe(button());
  });

  it("takes extra arguments like cn, and the last one still wins", () => {
    expect(button({}, "underline")).toContain("underline");
    const t = variants({ base: "p-2", variants: { s: { a: "p-4" } }, defaults: { s: "a" } });
    expect(t({}, "p-8")).toBe("p-8");
  });

  it("drops a falsy extra argument", () => {
    expect(button({}, false)).toBe(button());
  });

  it("refuses an ss map as an extra argument, which the build could never see", () => {
    // The scanner reads the recipe and `ss(...)` calls, never `button(...)`: a map here
    // built `md:w-auto` on the element with no rule behind it, and nothing said so. The
    // literal `ss()` call is what the build reads, so that is the spelling to reach for.
    // @ts-expect-error an ss map is not a class value.
    const quiet = button({}, { md: "w-auto" });
    expect(typeof quiet).toBe("string");
    expect(button({}, ss({ md: "w-auto" }))).toContain("md:w-auto");
    expect(button({}, ["mt-2", { underline: true }], "p-1")).toContain("underline");
  });

  it("says so at runtime when an ss map reaches it anyway", () => {
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    try {
      button({}, { md: "w-auto-js" } as never);
      expect(seen.some((m) => m.includes("got an ss map") && m.includes("md"))).toBe(true);
      seen.length = 0;
      // Arrays hold clsx dictionaries, and a class string is just classes: both quiet.
      button({}, [{ "w-auto": true }], "w-full");
      expect(seen).toEqual([]);
    } finally {
      configure({ onWarn: (message) => console.warn(message) });
    }
  });

  it("works with no defaults and no compounds", () => {
    const box = variants({ variants: { pad: { none: "p-0", lots: { base: "p-8", md: "p-12" } } } });
    expect(box()).toBe("");
    expect(box({ pad: "lots" })).toBe("p-8 md:p-12");
  });

  it("ignores an option name that is not one of its own", () => {
    // Only reachable from JavaScript — the type is a closed union — but a `Record`
    // read would find `toString` on the prototype and put it in a className.
    const t = variants({ variants: { s: { a: "p-4" } } });
    expect(t({ s: "toString" } as never)).toBe("");
    expect(t({ s: "constructor" } as never)).toBe("");
  });

  it("merges conflicts across base, variants and compounds", () => {
    // It ends in `ss`, so `tailwind-merge` runs over the whole thing exactly once.
    const t = variants({
      base: "p-2",
      variants: { s: { a: "p-4" } },
      compound: [{ s: "a", class: "p-6" }],
      defaults: { s: "a" },
    });
    expect(t()).toBe("p-6");
  });

  it("carries its variants, so VariantProps can be read off the component", () => {
    // `VariantProps<typeof button>` is the spelling every cva-shaped library uses,
    // and the one a component reaches for to declare its own props. Parameterising
    // the type on the groups alone left that spelling a compile error.
    type Props = VariantProps<typeof button>;
    expectTypeOf<Props>().toEqualTypeOf<{
      tone?: "primary" | "danger" | undefined;
      size?: "sm" | "lg" | undefined;
    }>();

    // @ts-expect-error "medium" is not one of size's options.
    const bad: Props = { size: "medium" };
    expect(bad).toBeDefined();

    // The same type off the groups, for a config written apart from the call.
    expectTypeOf<VariantProps<{ tone: { primary: string } }>>().toEqualTypeOf<{
      tone?: "primary" | undefined;
    }>();

    expect(Object.keys(button.variants)).toEqual(["tone", "size"]);
    expect(Object.keys(button.variants.size)).toEqual(["sm", "lg"]);
  });

  it("keeps each variant's order stable, whatever order the props arrive in", () => {
    // Variants are emitted in declaration order, not call order, so the same props
    // always produce the same string and `tailwind-merge` stays predictable.
    expect(button({ size: "lg", tone: "danger" })).toBe(button({ tone: "danger", size: "lg" }));
  });
});

describe("a boolean variant", () => {
  const box = variants({
    base: "rounded",
    variants: {
      disabled: { true: "opacity-50", false: "opacity-100" },
      loading: { true: "animate-pulse" },
    },
    defaults: { disabled: false },
  });

  it("takes the boolean a component already has", () => {
    // The most common variant kind there is, and the one both cva and tv type as
    // `boolean` — so a component can forward `disabled` rather than stringify it.
    expect(box({ disabled: true })).toBe("rounded opacity-50");
    expect(box({ disabled: false })).toBe("rounded opacity-100");
    expect(box({ loading: true })).toBe("rounded opacity-100 animate-pulse");
  });

  it("still takes the string spellings, which are the real option keys", () => {
    expect(box({ disabled: "true" })).toBe(box({ disabled: true }));
    expect(box({ disabled: "false" })).toBe(box({ disabled: false }));
  });

  it("reads a boolean default too", () => {
    expect(box()).toBe("rounded opacity-100");
  });

  it("types the prop as boolean", () => {
    expectTypeOf<VariantProps<typeof box>>().toEqualTypeOf<{
      disabled?: boolean | "true" | "false" | undefined;
      loading?: boolean | "true" | undefined;
    }>();
  });

  it("leaves a non-boolean group alone", () => {
    const t = variants({ variants: { size: { sm: "p-1", lg: "p-4" } } });
    // @ts-expect-error a size is not a boolean.
    expect(t({ size: true })).toBeDefined();
  });

  it("takes a boolean beside other options too, as a tri-state checkbox's group has", () => {
    // Radix types a checkbox's `checked` as `boolean | "indeterminate"`. Typing the prop
    // boolean only when the options were `true`/`false` and nothing else refused it — an
    // error on code that worked, since the runtime turns `true` into `"true"` — while cva
    // and tv took it.
    const check = variants({
      variants: {
        checked: { true: "bg-blue-600", false: "bg-white", indeterminate: "bg-gray-400" },
      },
      compound: [{ checked: [true, "indeterminate"], class: "ring-2" }],
    });
    const states: Array<boolean | "indeterminate"> = [true, false, "indeterminate"];
    expect(states.map((checked) => check({ checked }))).toEqual([
      "bg-blue-600 ring-2",
      "bg-white",
      "bg-gray-400 ring-2",
    ]);
    expectTypeOf<VariantProps<typeof check>>().toEqualTypeOf<{
      checked?: boolean | "true" | "false" | "indeterminate" | undefined;
    }>();
    // @ts-expect-error still only the options the group has.
    expect(check({ checked: "mixed" })).toBe("");

    // One of the two is enough, as in cva: `false` is "not done", which has no option.
    const task = variants({ variants: { done: { true: "line-through", partial: "opacity-50" } } });
    expect([false, true, "partial" as const].map((done) => task({ done }))).toEqual([
      "",
      "line-through",
      "opacity-50",
    ]);
  });
});

/**
 * For an on/off state, "not passed" means off — `<Tab />` is not active. Reading it as
 * *nothing* left the `false` option, and every compound rule asking for `false`, unapplied
 * until someone remembered `defaults: { active: false }`: no error and no warning, just an
 * element missing the classes written for exactly this state.
 */
describe("a boolean variant nobody passed", () => {
  const tab = variants({
    base: "px-3",
    variants: {
      active: { true: "text-blue-700", false: "text-neutral-500" },
      loading: { true: "animate-pulse" },
      tone: { primary: "bg-blue-600", ghost: "bg-transparent" },
    },
    compound: [
      { active: false, tone: "primary", class: "hover:bg-blue-700" },
      { loading: false, class: "cursor-pointer" },
    ],
  });

  it("is false, so its false option applies with no default", () => {
    expect(tab()).toBe("px-3 text-neutral-500 cursor-pointer");
    expect(tab({})).toBe(tab({ active: false }));
    // What a component writes when it forwards an optional prop it did not receive.
    expect(tab({ active: undefined })).toBe(tab({ active: false }));
    expect(tab({ active: true })).toBe("px-3 text-blue-700 cursor-pointer");
  });

  it("satisfies a compound rule that asks for false", () => {
    expect(tab({ tone: "primary" })).toBe(
      "px-3 text-neutral-500 bg-blue-600 hover:bg-blue-700 cursor-pointer",
    );
    expect(tab({ tone: "primary", active: true })).not.toContain("hover:bg-blue-700");
    // `loading` has no `false` option at all, and the rule asking for it holds anyway.
    expect(tab({ loading: true })).not.toContain("cursor-pointer");
    expect(tab({ loading: true })).toContain("animate-pulse");
  });

  it("still gives way to a default, and to a prop", () => {
    const on = variants({
      variants: { active: { true: "underline", false: "no-underline" } },
      defaults: { active: true },
    });
    expect(on()).toBe("underline");
    expect(on({ active: undefined })).toBe("underline");
    expect(on({ active: false })).toBe("no-underline");
  });

  it("adds nothing for a variant that has no false to fall to", () => {
    // A choice between options is still a choice nobody made.
    const sized = variants({
      base: "rounded",
      variants: { size: { sm: "p-1", lg: "p-4" } },
      compound: [{ size: "sm", class: "text-sm" }],
    });
    expect(sized()).toBe("rounded");
  });

  it("holds for a part of a slotted recipe too", () => {
    const card = variants({
      slots: { root: "rounded", title: "font-semibold" },
      variants: {
        selected: {
          true: { root: "border-blue-600", title: "text-blue-700" },
          false: { root: "border-neutral-200" },
        },
      },
    });
    expect(card()).toEqual({ root: "rounded border-neutral-200", title: "font-semibold" });
    expect(card({ selected: true }).title).toBe("font-semibold text-blue-700");
  });

  it("is inherited with the variant", () => {
    const child = variants({ extend: tab, base: "rounded" });
    expect(child()).toBe("px-3 rounded text-neutral-500 cursor-pointer");
  });
});

describe("class or className passed in the props, the cva and tv habit", () => {
  it("is not applied, and says where extra classes go", () => {
    // cva and tv both read `class`/`className` off the props; here extra classes are a
    // second argument, and a props object built elsewhere slips past the types — so the
    // class was dropped with nothing said.
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    try {
      const props = { tone: "danger", className: "mt-2" } as const;
      expect(button(props as never)).not.toContain("mt-2");
      expect(seen.some((m) => m.includes("className") && m.includes("second argument"))).toBe(true);
    } finally {
      configure({ onWarn: (message) => console.warn(message) });
    }
  });
});

/**
 * cva reads `null` as "turn this variant off": no option, not even the default. It reads
 * `""`, which is what an empty form field or `?size=` hands over, as not passed. tailess
 * had them the other way round: `null` put the default back, and `""` was looked up as
 * an option, so the default went and nothing came in its place. A port that relied on
 * either changed its classes, with no error and no warning.
 *
 * Each expected string for a call cva can make too is cva 0.7.1's output for that call,
 * after tailwind-merge, except the compound rule given `""`, which says why. cva has no
 * `slots` or `extend` to compare.
 */
describe("null and an empty string, as cva reads them", () => {
  const button = variants("inline-flex rounded", {
    variants: {
      intent: { primary: "bg-blue-600 text-white", danger: "bg-red-600 text-white" },
      size: { sm: "h-8 px-2 text-sm", md: "h-10 px-4" },
    },
    compoundVariants: [{ intent: "danger", size: "md", class: "ring-2" }],
    defaultVariants: { intent: "primary", size: "md" },
  });

  it("turns a variant off for null: no option, and not the default either", () => {
    expect(button({ size: null })).toBe("inline-flex rounded bg-blue-600 text-white");
    expect(button({ intent: null })).toBe("inline-flex rounded h-10 px-4");
    expect(button({ intent: null, size: null })).toBe("inline-flex rounded");
    expect(button({ intent: "danger", size: null })).toBe(
      "inline-flex rounded bg-red-600 text-white",
    );
  });

  it("applies no compound rule that asks for an option of a variant set to null", () => {
    expect(button({ intent: "danger" })).toBe(
      "inline-flex rounded bg-red-600 text-white h-10 px-4 ring-2",
    );
    expect(button({ intent: "danger", size: null })).not.toContain("ring-2");
  });

  it("turns a boolean variant off too, its false option and the rules asking for it included", () => {
    const tab = variants({
      base: "px-3",
      variants: { active: { true: "text-blue-700", false: "text-neutral-500" } },
      compound: [{ active: false, class: "hover:text-neutral-900" }],
    });
    expect(tab()).toBe("px-3 text-neutral-500 hover:text-neutral-900");
    expect(tab({ active: null })).toBe("px-3");
  });

  it("reads an empty string as not passed, so the default applies", () => {
    const query = new URLSearchParams("?size=&intent=");
    // The cast such a call makes, and the value it really hands over: "".
    const size = query.get("size") as "sm" | "md";
    expect(button({ size })).toBe("inline-flex rounded bg-blue-600 text-white h-10 px-4");
    expect(button({ size: "" as "md", intent: query.get("intent") as "danger" })).toBe(button());
    // A boolean variant's "not passed" is false, as it is with no prop at all.
    const box = variants({
      variants: { disabled: { true: "opacity-50", false: "cursor-pointer" } },
    });
    expect(box({ disabled: "" as never })).toBe("cursor-pointer");
  });

  it("satisfies a compound rule asking for the default the empty string fell back to", () => {
    // cva leaves this rule out: it falls back to the default for the variant's own
    // classes, but its compound rules compare the "" itself. Here the rule sees the option
    // the variant settled on, so both halves of the default apply.
    expect(button({ intent: "danger", size: "" as "md" })).toBe(button({ intent: "danger" }));
  });

  it("still picks an option whose name is the empty string", () => {
    const text = variants({
      variants: { tone: { "": "text-black", muted: "text-gray-500" } },
      defaults: { tone: "muted" },
    });
    expect(text({ tone: "" })).toBe("text-black");
    expect(text()).toBe("text-gray-500");
  });

  it("is the same for a recipe with slots, and for one built on another", () => {
    const card = variants({
      slots: { root: "rounded", title: "font-semibold" },
      variants: { size: { sm: { root: "p-2" }, lg: { root: "p-6", title: "text-xl" } } },
      defaults: { size: "lg" },
    });
    expect(card({ size: null })).toEqual({ root: "rounded", title: "font-semibold" });
    expect(card({ size: "" as "lg" })).toEqual(card());
    const raised = variants({ extend: button, base: "shadow" });
    expect(raised({ size: null })).toBe("inline-flex rounded shadow bg-blue-600 text-white");
    expect(raised({ size: "" as "md" })).toBe(raised());
  });

  it("turns a variant off in defaults too, so a child can drop what its parent set", () => {
    const plain = variants({ extend: button, defaults: { size: null } });
    expect(plain()).toBe("inline-flex rounded bg-blue-600 text-white");
    expect(plain({ size: "sm" })).toBe(
      "inline-flex rounded bg-blue-600 text-white h-8 px-2 text-sm",
    );
    // Off, not false: what cva gives a boolean whose default is null.
    const tab = variants({
      variants: { active: { true: "underline", false: "no-underline" } },
      defaults: { active: null },
    });
    expect(tab()).toBe("");
    expect(tab({ active: false })).toBe("no-underline");
  });

  it("leaves a parent's default in place for a child's undefined, as a call does", () => {
    // A spread let the child's undefined through, and the size the parent set went.
    const big = false as boolean;
    const child = variants({ extend: button, defaults: { size: big ? "sm" : undefined } });
    expect(child()).toBe(button());
  });

  it("matches a compound rule that asks for null when the variant is off", () => {
    const chip = variants({
      base: "chip",
      variants: { tone: { info: "bg-sky-100", warn: "bg-amber-100" } },
      compound: [{ tone: null, class: "bg-white" }],
      defaults: { tone: "info" },
    });
    expect(chip({ tone: null })).toBe("chip bg-white");
    expect(chip()).toBe("chip bg-sky-100");
    expect(chip({ tone: "warn" })).toBe("chip bg-amber-100");
  });

  it("takes null in a call, and leaves it out of VariantProps", () => {
    expectTypeOf<VariantProps<typeof button>>().toEqualTypeOf<{
      intent?: "primary" | "danger" | undefined;
      size?: "sm" | "md" | undefined;
    }>();
    // A component's props are the options; `null` is what a call adds to them.
    const forwarded: VariantProps<typeof button> = { size: "sm" };
    expect(button(forwarded)).toContain("h-8");
    // @ts-expect-error an option the variant does not have is still refused.
    button({ size: "lg" });
  });

  it("says nothing about a class or className that adds no class", () => {
    // It is dropped either way, and dropping `null`, `""` or `false` loses nothing.
    resetWarnings();
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    try {
      for (const value of [null, "", false]) {
        expect(button({ className: value, class: value } as never)).toBe(button());
      }
      expect(seen).toEqual([]);
      button({ className: "mt-2" } as never);
      expect(seen).toHaveLength(1);
    } finally {
      configure({ onWarn: (message) => console.warn(message) });
    }
  });
});

describe("a compound rule naming a variant the recipe does not have", () => {
  it("never applies, as in cva and tailwind-variants, and says so once", () => {
    // Only the declared groups were checked, so a typo or a since-renamed group counted
    // as matched and the rule applied to every instance meeting its other conditions.
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    try {
      const config = {
        base: "btn",
        variants: { tone: { danger: "bg-red-600" } },
        compoundVariants: [{ tone: "danger", sizee: "lg", class: "ring-4" }],
        defaultVariants: { tone: "danger" },
      };
      const t = variants(config as never) as unknown as (props?: object) => string;
      expect(t()).toBe("btn bg-red-600");
      expect(seen.some((m) => m.includes('"sizee"'))).toBe(true);
    } finally {
      configure({ onWarn: (message) => console.warn(message) });
    }
  });
});

describe("a compound rule matching a list", () => {
  const button = variants({
    base: "rounded",
    variants: {
      tone: { primary: "bg-blue-600", danger: "bg-red-600", warning: "bg-amber-500" },
      size: { sm: "text-sm", md: "text-base", lg: "text-lg" },
    },
    compound: [{ tone: ["danger", "warning"], size: ["md", "lg"], class: "ring-2" }],
    defaults: { tone: "primary", size: "sm" },
  });

  it("matches any option in the list", () => {
    // Without this, four alternatives are four literal rules kept in step by hand,
    // and the count is multiplicative.
    expect(button({ tone: "danger", size: "md" })).toContain("ring-2");
    expect(button({ tone: "warning", size: "lg" })).toContain("ring-2");
  });

  it("does not match outside it", () => {
    expect(button({ tone: "primary", size: "lg" })).not.toContain("ring-2");
    expect(button({ tone: "danger", size: "sm" })).not.toContain("ring-2");
  });

  it("still matches a single option, and a boolean one", () => {
    const t = variants({
      variants: { on: { true: "underline", false: "" }, tone: { a: "p-1", b: "p-2" } },
      compound: [{ on: true, tone: ["a", "b"], class: "ring-1" }],
    });
    expect(t({ on: true, tone: "a" })).toContain("ring-1");
    expect(t({ on: false, tone: "a" })).not.toContain("ring-1");
  });
});

describe("the cva and tailwind-variants spellings", () => {
  it("accepts compoundVariants, defaultVariants and className", () => {
    // A ported recipe should need nothing changed but the function name.
    const button = variants({
      base: "rounded",
      variants: { tone: { primary: "bg-blue-600", danger: "bg-red-600" } },
      compoundVariants: [{ tone: "danger", className: "ring-2" }],
      defaultVariants: { tone: "danger" },
    });
    expect(button()).toBe("rounded bg-red-600 ring-2");
    expect(button({ tone: "primary" })).toBe("rounded bg-blue-600");
  });

  it("prefers the tailess name when both are given", () => {
    const t = variants({
      variants: { s: { a: "p-1", b: "p-2" } },
      defaults: { s: "a" },
      defaultVariants: { s: "b" },
    });
    expect(t()).toBe("p-1");
  });
});

describe("slots — a component with named parts", () => {
  const card = variants({
    slots: {
      root: { base: "rounded-lg border", dark: "border-neutral-800" },
      title: "font-semibold",
      body: "text-sm",
    },
    variants: {
      size: {
        sm: { root: "p-3", title: "text-base" },
        lg: { root: { base: "p-5", md: "p-8" }, title: "text-xl" },
      },
      tone: { danger: { root: "border-red-500", title: "text-red-700" } },
    },
    compound: [{ size: "lg", tone: "danger", class: { root: "ring-2" } }],
    defaults: { size: "sm" },
  });

  it("returns one class string per part", () => {
    const parts = card();
    expect(parts).toEqual({
      root: "rounded-lg border dark:border-neutral-800 p-3",
      title: "font-semibold text-base",
      body: "text-sm",
    });
  });

  it("lets a slot's value be an ss map, same as anywhere else", () => {
    expect(card({ size: "lg" }).root).toContain("md:p-8");
  });

  it("adds only the slots an option names", () => {
    const parts = card({ tone: "danger" });
    expect(parts.root).toContain("border-red-500");
    expect(parts.title).toContain("text-red-700");
    // `body` is named by no option, so it is exactly its slot default.
    expect(parts.body).toBe("text-sm");
  });

  it("applies a compound rule per slot", () => {
    expect(card({ size: "lg", tone: "danger" }).root).toContain("ring-2");
    expect(card({ size: "sm", tone: "danger" }).root).not.toContain("ring-2");
  });

  it("takes extra classes per slot, and the last one still wins", () => {
    const parts = card({}, { root: "p-10", title: "text-3xl" });
    expect(parts.root).toContain("p-10");
    expect(parts.root).not.toContain("p-3");
    expect(parts.title).toContain("text-3xl");
  });

  it("merges each slot on its own, once", () => {
    // `p-3` from the size option and `p-10` from the caller conflict; `body` is
    // untouched by either, which is the point of merging per part.
    expect(card({}, { root: "p-10" }).body).toBe("text-sm");
  });

  it("types the parts and the props", () => {
    expectTypeOf(card()).toEqualTypeOf<{ root: string; title: string; body: string }>();
    expectTypeOf<VariantProps<typeof card>>().toEqualTypeOf<{
      size?: "sm" | "lg" | undefined;
      tone?: "danger" | undefined;
    }>();
    // @ts-expect-error "footer" is not a slot.
    card({}, { footer: "p-2" });
  });

  it("refuses an ss map as a part's extra, and warns when one gets through", () => {
    // @ts-expect-error a part's extra is a class value; wrap a map in ss().
    card({}, { root: { md: "p-10" } });
    expect(card({}, { root: ss({ md: "p-10" }) }).root).toContain("md:p-10");

    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    try {
      card({}, { title: { lg: "text-2xl-js" } } as never);
      expect(seen.some((m) => m.includes('"title" extra') && m.includes("lg"))).toBe(true);
    } finally {
      configure({ onWarn: (message) => console.warn(message) });
    }
  });

  it("refuses an option naming a part that does not exist, even beside one that does", () => {
    // Only an option whose every key was unknown failed; one typo next to a real part
    // compiled, and its classes reached no part at all.
    // One line, since the directive covers only the next one: TypeScript 6 reports this at
    // the call, 7 at `titel`.
    const parts = { root: "r", title: "t" } as const;
    // @ts-expect-error `titel` is not a part.
    variants({ slots: parts, variants: { s: { a: { root: "p-2", titel: "text-xl" } } } });
    const parent = variants({ slots: { root: "r" }, variants: {} });
    // An inherited part is a part.
    const child = variants({
      slots: { icon: "size-4" },
      variants: { s: { a: { root: "p-2", icon: "text-red-500" } } },
      extend: parent,
    });
    expect(child({ s: "a" })).toEqual({ root: "r p-2", icon: "size-4 text-red-500" });
  });

  it("ignores a slot name off the prototype", () => {
    const t = variants({ slots: { root: "p-1" }, variants: { s: { a: { root: "p-2" } } } });
    expect(t({ s: "toString" } as never).root).toBe("p-1");
  });

  it("exposes each part's own classes, frozen, rather than its internal arrays", () => {
    // `slots` was the list the component spreads on every call: through `ss` a map inside
    // it read as a clsx dictionary ("base dark"), and a write the types allowed corrupted
    // every later render.
    expect(card.slots).toEqual({
      root: "rounded-lg border dark:border-neutral-800",
      title: "font-semibold",
      body: "text-sm",
    });
    expect(ss(card.slots.root)).toBe("rounded-lg border dark:border-neutral-800");
    expect(Object.isFrozen(card.slots)).toBe(true);
    try {
      // @ts-expect-error a recipe's parts are read-only.
      card.slots.root = "SMUGGLED";
    } catch {
      /* strict mode */
    }
    expect(card().root).toBe("rounded-lg border dark:border-neutral-800 p-3");
  });

  it("gives an inherited part both recipes' classes", () => {
    const parent = variants({ slots: { root: "rounded" }, variants: {} });
    const child = variants({
      slots: { root: "border", icon: "size-4" },
      variants: {},
      extend: parent,
    });
    expect(child.slots).toEqual({ root: "rounded border", icon: "size-4" });
  });
});

describe("extend — building on another recipe", () => {
  const base = variants({
    base: "rounded",
    variants: {
      tone: { primary: "bg-blue-600", danger: "bg-red-600" },
      size: { sm: "text-sm", lg: { base: "text-lg", md: "px-6" } },
    },
    compound: [{ tone: "danger", size: "lg", class: "ring-2" }],
    defaults: { tone: "primary", size: "sm" },
  });

  const brand = variants({
    extend: base,
    base: "font-medium",
    variants: { tone: { brand: "bg-violet-600" } },
    defaults: { tone: "brand" },
  });

  it("keeps the parent's base and adds its own, in order", () => {
    expect(brand()).toBe("rounded font-medium bg-violet-600 text-sm");
  });

  it("merges per option, so an inherited one is not dropped", () => {
    // The whole reason to extend rather than copy: adding one `tone` must not lose
    // `primary` and `danger`.
    expect(brand({ tone: "danger" })).toContain("bg-red-600");
    expect(brand({ tone: "primary" })).toContain("bg-blue-600");
    expect(Object.keys(brand.variants.tone)).toEqual(["primary", "danger", "brand"]);
  });

  it("inherits the parent's compounds", () => {
    expect(brand({ tone: "danger", size: "lg" })).toContain("ring-2");
  });

  it("lets the child's defaults win", () => {
    expect(brand()).toContain("bg-violet-600");
    expect(base()).toContain("bg-blue-600");
  });

  it("types the merged variants", () => {
    expectTypeOf<VariantProps<typeof brand>>().toEqualTypeOf<{
      tone?: "primary" | "danger" | "brand" | undefined;
      size?: "sm" | "lg" | undefined;
    }>();
  });

  it("leaves the parent alone", () => {
    expect(Object.keys(base.variants.tone)).toEqual(["primary", "danger"]);
    expect(base()).toBe("rounded bg-blue-600 text-sm");
  });

  it("extends a slotted recipe too", () => {
    const card = variants({
      slots: { root: "rounded", title: "font-semibold" },
      variants: { size: { sm: { root: "p-2" } } },
    });
    const wide = variants({
      extend: card,
      slots: { root: "border", footer: "text-xs" },
      variants: { size: { lg: { root: "p-6", footer: "pt-2" } } },
    });
    expect(wide({ size: "lg" })).toEqual({
      root: "rounded border p-6",
      title: "font-semibold",
      footer: "text-xs pt-2",
    });
    // The inherited option still works, and the inherited slot keeps its classes.
    expect(wide({ size: "sm" }).root).toBe("rounded border p-2");
  });

  it("refuses to build a flat recipe on a slotted one", () => {
    // The types say `string` for a flat recipe, so following a slotted parent would hand
    // back an object of parts — `class="[object Object]"` — and spread its options by
    // slot name, emitting `root:p-2`, a candidate matching no utility. The child's own
    // classes were dropped entirely, since a flat value has no part to spread into.
    const card = variants({
      slots: { root: "rounded", title: "font-bold" },
      variants: { size: { sm: { root: "p-2" }, lg: { root: "p-4" } } },
      defaults: { size: "sm" },
    });
    // @ts-expect-error a slotted recipe is not something a flat config may extend.
    const flat = variants({ base: "flex", variants: { tone: { a: "bg-red-500" } }, extend: card });

    const built = flat({ tone: "a" });
    expect(typeof built).toBe("string");
    expect(built).toBe("flex bg-red-500");
    expect(built).not.toContain("root:");
  });

  it("still stops at a slotted ancestor further up the chain", () => {
    const card = variants({
      slots: { root: "rounded" },
      variants: { size: { sm: { root: "p-2" } } },
    });
    const middle = variants({
      base: "flex",
      variants: { tone: { a: "text-red-500" } },
      // Through a cast, which is the only way this shape exists at all — and the reason
      // the runtime has to stop at the boundary rather than trust the declared type.
      extend: card as unknown as VariantComponent<{ tone: { a: string } }>,
    });
    const leaf = variants({
      base: "gap-2",
      variants: { edge: { hard: "rounded-none" } },
      extend: middle,
    });

    // `middle`'s own base and variants are inherited normally — only the slotted
    // grandparent is dropped, and nothing turns into a `root:` prefix on the way down.
    expect(leaf({ edge: "hard", tone: "a" })).toBe("flex gap-2 text-red-500 rounded-none");
    expect(leaf({ edge: "hard" })).not.toContain("root:");
    expect(typeof leaf({ edge: "hard" })).toBe("string");
  });
});

describe("extend given something it cannot build on", () => {
  /** Run `fn`, returning what it warned. */
  function warned(fn: () => void): string[] {
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    try {
      fn();
    } finally {
      configure({ onWarn: (message) => console.warn(message) });
    }
    return seen;
  }

  it("refuses a plain config object, and says so when one gets through", () => {
    // Sharing a base config between recipes is a plausible pattern: the prop types said
    // `tone` was inherited, and the built component had no base, no tone and no default.
    const shared = {
      base: "rounded",
      variants: { tone: { danger: "bg-red-600" } },
      defaults: { tone: "danger" },
    } as const;
    // @ts-expect-error `extend` takes a built recipe, not its config.
    variants({ extend: shared, variants: { size: { lg: "text-lg" } } });

    type Built = (props?: object) => string;
    const seen = warned(() => {
      const b = variants({ extend: shared, variants: { size: { lg: "text-lg" } } } as never);
      expect((b as unknown as Built)({ size: "lg" })).toBe("text-lg");
    });
    expect(seen.some((m) => m.includes("not a config object"))).toBe(true);
    expect(variants({ extend: variants(shared), variants: {} })()).toBe("rounded bg-red-600");
  });

  it("warns when a slotted recipe extends a flat one, and inherits none of it", () => {
    // The mirror of the flat-on-slotted case, and as silent: the parent's ss-map option
    // was spread by slot name, so the `base` part picked up `p-2` and `md:p-4` was lost.
    const flat = variants({
      base: { base: "rounded", md: "rounded-lg" },
      variants: { tone: { a: "bg-red-500", b: { base: "p-2", md: "p-4" } } },
      compound: [{ tone: "a", class: "ring" }],
      defaults: { tone: "a" },
    });
    type Parts = ((props?: object) => Record<string, string>) & { variants: object };
    let slotted: Parts | undefined;
    const seen = warned(() => {
      const config = { extend: flat, slots: { base: "block", root: "r" }, variants: {} };
      slotted = variants(config as never) as unknown as Parts;
    });
    expect(seen.some((m) => m.includes("names a recipe without slots"))).toBe(true);
    expect(slotted?.({ tone: "b" })).toEqual({ base: "block", root: "r" });
    expect(Object.keys(slotted?.variants ?? { x: 1 })).toEqual([]);
  });

  it("refuses that config held in a variable too, which compiled as a flat recipe", () => {
    // Written inline, the flat overload refused it for the unknown `slots` key. Held in a
    // variable, no key is unknown, so it compiled as a *flat* component — typed as
    // returning a string, while the runtime went by `slots` and built parts. The flat
    // overload now steps aside whenever a config has `slots`, however it is written.
    const flat = variants({ base: "flex", variants: { tone: { a: "p-1" } } });
    const config = { slots: { root: "rounded" }, extend: flat };
    let built: unknown;
    warned(() => {
      // @ts-expect-error a recipe with slots cannot extend one without.
      built = variants(config)();
    });
    expect(built).toEqual({ root: "rounded" });
  });
});

describe("a recipe's definition, once it is built", () => {
  it("is a snapshot, so writing to config or variants cannot change it", () => {
    // Both are declared `readonly` and were the caller's own objects. Writing to `config`
    // made a child built later inherit a definition its parent does not have — the two
    // disagree about the parent, with no error either way — and adding an option to
    // `component.variants` produced a class the runtime builds and the scanner can never
    // enumerate, which is the invariant the package is written around.
    const cfg = { base: "orig", variants: { t: { a: "A" } }, defaults: { t: "a" } } as const;
    const live = variants(cfg);
    expect(live.config).not.toBe(cfg);
    expect(Object.isFrozen(live.config)).toBe(true);
    expect(Object.isFrozen(live.variants)).toBe(true);
    expect(Object.isFrozen(live.variants.t)).toBe(true);

    // Frozen objects are silent in sloppy mode and throw in strict; either way nothing
    // takes, which is what the assertions below check rather than the throw itself.
    try {
      (live.variants.t as Record<string, string>).zzz = "SMUGGLED";
    } catch {
      /* strict mode */
    }
    expect(live({ t: "zzz" } as never)).not.toContain("SMUGGLED");
    expect(live()).toBe("orig A");
    // Both bases first, then the variants — the child inherits the parent as declared.
    expect(variants({ base: "child", variants: {}, extend: live })()).toBe("orig child A");
  });

  it("leaves the caller's own object alone", () => {
    // Freezing what was handed in would be its own surprise.
    const cfg = { base: "b", variants: { t: { a: "A" } } };
    variants(cfg);
    expect(Object.isFrozen(cfg)).toBe(false);
    cfg.base = "changed";
    expect(cfg.base).toBe("changed");
  });

  it("is a snapshot all the way down: compounds, defaults and nested maps", () => {
    // One level per group left these as the caller's live objects, so a write after
    // building still changed the parent, a child built later disagreed with it, and
    // `md:bg-green-500` — never in the source — was a class the component built.
    const cfg = {
      base: { base: "rounded", md: "rounded-lg" },
      variants: { tone: { a: "bg-red-500", b: { base: "bg-blue-500", md: "bg-blue-700" } } },
      compound: [{ tone: "a", class: "ring-1" }],
      defaults: { tone: "a" },
    };
    type Built = ((props?: object) => string) & { config: unknown };
    const parent = variants(cfg as never) as unknown as Built;
    const before = [parent(), parent({ tone: "b" })];

    cfg.base.md = "rounded-SMUGGLED";
    cfg.compound.push({ tone: "b", class: "ring-SMUGGLED" });
    cfg.compound[0] = { tone: "a", class: "ring-SMUGGLED" };
    cfg.defaults.tone = "b";
    cfg.variants.tone.b.md = "bg-SMUGGLED";

    expect([parent(), parent({ tone: "b" })]).toEqual(before);
    const child = variants({ variants: {}, extend: parent } as never) as unknown as Built;
    expect([child(), child({ tone: "b" })]).toEqual(before);
    expect(JSON.stringify(parent.config)).not.toContain("SMUGGLED");
  });

  it("names an extend cycle instead of overflowing the stack", () => {
    const a = { base: "a", variants: {} } as Record<string, unknown>;
    const built = variants(a as never);
    // The snapshot is what a child reads, so this no longer closes a loop — the guard is
    // for the chain itself, which used to fail as a bare RangeError from library code.
    a.extend = built;
    expect(() => variants(a as never)).not.toThrow();
    const self = { base: "s", variants: {} } as Record<string, unknown>;
    self.extend = { config: self, variants: {} };
    expect(() => variants(self as never)).toThrow(/cycle/);
  });
});

describe("a slot or option named like an Object member", () => {
  it("keeps a `__proto__` slot's classes instead of losing them to the prototype", () => {
    // `map["__proto__"] = v` invokes the prototype setter rather than creating a key, so
    // the part vanished and the accumulator's prototype was replaced — a class the recipe
    // declares emitted nowhere, with no error.
    // Typed loosely on purpose: TypeScript will not infer the slotted overload through a
    // `__proto__` key at all, so this shape only ever arrives from JavaScript — which is
    // exactly why the runtime has to hold it.
    const card = variants({
      slots: { ["__proto__"]: "p-proto", constructor: "p-ctor", root: "p-root" },
      variants: { s: { a: { root: "r-a", ["__proto__"]: "proto-a" } } },
      defaults: { s: "a" },
    } as never) as unknown as () => Record<string, string>;
    const built = card();
    // Read through a descriptor, not `built.__proto__` — going through the accessor is
    // precisely the mistake under test, and it would report the prototype either way.
    expect(Object.hasOwn(built, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(built, "__proto__")?.value).toBe("p-proto proto-a");
    expect(built.constructor).toBe("p-ctor");
    expect(built.root).toBe("p-root r-a");
  });

  it("keeps a `__proto__` variant group", () => {
    const t = variants({
      base: "b",
      variants: { ["__proto__"]: { x: "px" }, constructor: { x: "cx" } },
      defaults: { ["__proto__"]: "x", constructor: "x" },
    });
    expect(Object.keys(t.variants).sort()).toEqual(["__proto__", "constructor"]);
    expect(t()).toBe("b px cx");
  });
});

describe("cva's one-argument call", () => {
  it("builds a component that just emits its base", () => {
    // `cva("font-semibold border rounded")` with no config is documented and common; this
    // threw `TypeError: Cannot convert undefined or null to object` from `Object.keys`,
    // naming neither tailess nor the recipe.
    const plain = variants("flex items-center");
    expect(plain()).toBe("flex items-center");
    expect(plain({}, "gap-2")).toBe("flex items-center gap-2");
    expect(variants({ base: "only" } as never)()).toBe("only");
  });

  it("refuses a class string where the props go", () => {
    // Its props were typed `{}`, which a string satisfies, so `plain(className)` — the
    // cn habit — compiled and the class vanished.
    const plain = variants("flex items-center");
    const className = "mt-2";
    // @ts-expect-error extra classes are the second argument.
    plain("mt-2");
    // @ts-expect-error the same, through a variable.
    plain(className);
    expect(plain(undefined, className)).toBe("flex items-center mt-2");
  });

  it("does not take a recipe config held in a variable for base classes", () => {
    // With the base-first overloads ahead of the config ones, a config in a variable —
    // no excess-property check to refuse it — would have matched `variants(base)` and
    // lost its variants' types.
    const config = {
      base: "rounded",
      variants: { tone: { a: "bg-red-500", b: "bg-blue-500" } },
    } as const;
    const recipe = variants(config);
    expectTypeOf<VariantProps<typeof recipe>>().toEqualTypeOf<{
      tone?: "a" | "b" | undefined;
    }>();
    // @ts-expect-error "c" is not one of tone's options.
    recipe({ tone: "c" });
    expect(recipe({ tone: "b" })).toBe("rounded bg-blue-500");
  });

  it("does not take a config with a misspelt key for base classes", () => {
    // `base` is an `ss` key, so `{ base, varaints }` was an `ss` map with one key wrong.
    // It compiled as base classes, every variant came out as a prefix —
    // `varaints:tone:a:bg-blue-600` — and the component took no props.
    // @ts-expect-error `varaints` is not `variants`.
    variants({ base: "rounded", varaints: { tone: { a: "bg-blue-600" } } });
    // @ts-expect-error nor `defualts` `defaults`.
    variants({ base: "rounded", defualts: { tone: "a" } });
    // @ts-expect-error nor `hovr` an ss key.
    variants({ base: "rounded", hovr: "underline" });
    expect(variants({ base: "rounded", hover: "underline" })()).toBe("rounded hover:underline");
  });
});

describe("a readonly class list", () => {
  it("is a class value wherever a mutable one is", () => {
    // `as const` lists were refused by ss and variants, though the runtime reads them the
    // same and `on` and a recipe's `compound` already took them.
    const layout = ["flex", "gap-2"] as const;
    const fromProps: readonly string[] = ["p-4"];
    expect(ss({ base: layout, md: "gap-4" })).toBe("flex gap-2 md:gap-4");
    expect(ss(layout)).toBe("flex gap-2");
    expect(ss({ md: fromProps })).toBe("md:p-4");
    const recipe = variants({ base: layout, variants: { s: { a: ["p-1", "m-1"] as const } } });
    expect(recipe({ s: "a" })).toBe("flex gap-2 p-1 m-1");
  });
});

describe("a variant whose options are numbered", () => {
  /**
   * `{ cols: { 1: …, 2: … } }` is an ordinary recipe — a column count, a gap or an
   * elevation scale. Numeric keys leave `keyof O & string` empty, and `never` extends
   * `"true" | "false"`, so the group was classified boolean: every value the types
   * accepted did nothing, and `2` — the one that worked — was a compile error.
   */
  const grid = variants({
    base: "grid",
    variants: { cols: { 1: "grid-cols-1", 2: "grid-cols-2", 3: "grid-cols-3" } },
  });

  it("takes the number the option is keyed by", () => {
    expect(grid({ cols: 2 })).toBe("grid grid-cols-2");
    expect(grid({ cols: 1 })).toBe("grid grid-cols-1");
  });

  it("takes the string spelling too, since that is the key itself", () => {
    // Both spellings, exactly as a boolean variant takes `true` and `"true"`.
    expect(grid({ cols: "2" })).toBe("grid grid-cols-2");
  });

  it("is not a boolean variant", () => {
    // @ts-expect-error `cols` names three options, none of them true or false.
    expect(grid({ cols: true })).toBe("grid");
    expectTypeOf<VariantProps<typeof grid>>().toEqualTypeOf<{
      cols?: 1 | "1" | 2 | "2" | 3 | "3" | undefined;
    }>();
  });

  it("treats a number exactly as it treats the string spelling of it", () => {
    const withDefault = variants({
      base: "grid",
      variants: { cols: { 1: "grid-cols-1", 2: "grid-cols-2" } },
      defaults: { cols: 1 },
    });
    // A value that names no key still names *something*, so it replaces the default and
    // contributes nothing — which is what a string that names no option already did.
    expect(withDefault({ cols: 9 as unknown as 2 })).toBe("grid");
    expect(withDefault({ cols: "9" as unknown as 2 })).toBe("grid");
    // `NaN` and the infinities name nothing at all, so the default stands.
    expect(withDefault({ cols: Number.NaN as unknown as 2 })).toBe("grid grid-cols-1");
    expect(withDefault({ cols: Number.POSITIVE_INFINITY as unknown as 2 })).toBe(
      "grid grid-cols-1",
    );
  });

  it("does not turn an empty group into a boolean one", () => {
    const future = variants({ base: "b", variants: { future: {} } });
    // @ts-expect-error the group offers nothing, so nothing selects it.
    expect(future({ future: true })).toBe("b");
  });
});

describe("what the scanner has to agree with", () => {
  it("enumerates a slotted recipe's classes, and no slot-name junk", async () => {
    // The invariant, on the one shape where the scanner has to look a level deeper:
    // an option's value is a slot map, not a class value. Reading it as an `ss` map
    // emitted `root:md:p-8` — junk — while missing the `md:p-8` the runtime builds,
    // which is the silent failure this package exists to prevent.
    const { extractClasses } = await import("../../src/extract/extract.js");
    const src = `variants({
      slots: { root: { base: "rounded", dark: "border-neutral-800" }, title: "font-semibold" },
      variants: { size: { lg: { root: { base: "p-5", md: "p-8" }, title: { hover: "underline" } } } },
      compound: [{ size: "lg", class: { root: { focus: "ring-2" } } }],
    })`;
    expect(extractClasses(src)).toEqual([
      "dark:border-neutral-800",
      "focus:ring-2",
      "hover:underline",
      "md:p-8",
    ]);
  });

  it("still reads a slotted recipe whose slot names are not written inline", async () => {
    // A recipe is slotted because it has a `slots` field, not because the scanner could
    // read the names out of it. Hoisted to a const or built with a spread, the names are
    // invisible while the option values are still one level deep — and reading those as
    // a flat `ss` map emitted `root:md:p-8`, junk matching no utility, in place of the
    // `md:p-8` the runtime does build.
    const { extractClasses } = await import("../../src/extract/extract.js");

    const hoisted = `const slots = { root: "rounded", title: "font-semibold" };
    variants({
      slots,
      variants: { size: { lg: { root: { md: "p-8" }, title: { md: "text-xl" } } } },
    })`;
    expect(extractClasses(hoisted)).toEqual(["md:p-8", "md:text-xl"]);

    const spread = `variants({
      slots: { ...shared, title: "font-semibold" },
      variants: { size: { lg: { root: { lg: "p-9" }, title: { lg: "text-2xl" } } } },
    })`;
    expect(extractClasses(spread)).toEqual(["lg:p-9", "lg:text-2xl"]);

    // A quoted key is the same declaration.
    const quoted = `variants({
      "slots": slotMap,
      variants: { size: { lg: { root: { md: "p-7" } } } },
    })`;
    expect(extractClasses(quoted)).toEqual(["md:p-7"]);
  });

  it("still reads a flat recipe's option values as class values", async () => {
    // The other half of the same decision: no `slots` field means the option value is a
    // class value, and descending into it would lose the map it really is.
    const { extractClasses } = await import("../../src/extract/extract.js");
    const flat = `variants({
      base: "rounded",
      variants: { size: { lg: { md: "p-8", hover: "shadow" } } },
    })`;
    expect(extractClasses(flat)).toEqual(["hover:shadow", "md:p-8"]);
  });

  it("reads the cva spellings the same as the tailess ones", async () => {
    const { extractClasses } = await import("../../src/extract/extract.js");
    const aliases = `variants({
      variants: { tone: { danger: { md: "bg-red-700" } } },
      compoundVariants: [{ tone: "danger", className: { hover: "ring-2" } }],
    })`;
    const own = `variants({
      variants: { tone: { danger: { md: "bg-red-700" } } },
      compound: [{ tone: "danger", class: { hover: "ring-2" } }],
    })`;
    expect(extractClasses(aliases)).toEqual(["hover:ring-2", "md:bg-red-700"]);
    expect(extractClasses(aliases)).toEqual(extractClasses(own));
  });
});

describe("cva's own call shape", () => {
  it("takes the base classes as a first argument", async () => {
    // With `compoundVariants` and `defaultVariants` already aliased, this was the last
    // thing that differed — so porting a cva codebase is `cva(` -> `variants(` and
    // nothing else, which is why there is no codemod to write.
    const button = variants("rounded font-medium", {
      variants: { tone: { primary: "bg-blue-600", danger: "bg-red-600" } },
      compoundVariants: [{ tone: "danger", className: "ring-2" }],
      defaultVariants: { tone: "primary" },
    });
    expect(button()).toBe("rounded font-medium bg-blue-600");
    expect(button({ tone: "danger" })).toBe("rounded font-medium bg-red-600 ring-2");
    expectTypeOf<VariantProps<typeof button>>().toEqualTypeOf<{
      tone?: "primary" | "danger" | undefined;
    }>();
  });

  it("takes an ss map as the base, which cva could not", () => {
    const t = variants({ base: "p-2", hover: "underline" } as never, {
      variants: { s: { a: "p-4" } },
    });
    expect(t({ s: "a" })).toBe("hover:underline p-4");
  });

  it("is read by the scanner the same as the config form", async () => {
    const { extractClasses } = await import("../../src/extract/extract.js");
    const cva = `variants({ base: "rounded", md: "p-6" }, { variants: { t: { a: { hover: "ring-2" } } } })`;
    const own = `variants({ base: { base: "rounded", md: "p-6" }, variants: { t: { a: { hover: "ring-2" } } } })`;
    expect(extractClasses(cva)).toEqual(["hover:ring-2", "md:p-6"]);
    expect(extractClasses(cva)).toEqual(extractClasses(own));
  });
});

describe("regressions the release-candidate audit found in its own fixes", () => {
  /** Run `fn` collecting the warnings it prints. */
  function collect(fn: () => unknown): { value: unknown; seen: string[] } {
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    try {
      return { value: fn(), seen };
    } finally {
      configure({ onWarn: (message) => console.warn(message) });
    }
  }

  it("builds a recipe whose map contains itself, rather than throwing on import", () => {
    // The deep snapshot recursed with no guard, so a self-referencing option, base or
    // slot map threw `RangeError` from `variants()` itself — taking the module down.
    const option: Record<string, unknown> = { base: "p-2" };
    option.md = option;
    const base: Record<string, unknown> = { base: "flex" };
    base.lg = base;
    const { value, seen } = collect(() => [
      variants({ variants: { size: { lg: option } } } as never)({ size: "lg" } as never),
      variants({ base, variants: { size: { sm: "p-1" } } } as never)(),
      variants(base as never, { variants: { size: { sm: "p-1" } } })(),
      (
        variants({
          slots: { root: base },
          variants: { size: { sm: {} } },
        } as never)() as unknown as { root: string }
      ).root,
    ]);
    expect(value).toEqual(["p-2", "flex", "flex", "flex"]);
    expect(seen.length).toBeGreaterThan(0);
  });

  it("stays quiet when props.className is also passed on as the extra argument", () => {
    // `<button {...p} className={button(p, p.className)} />` is the natural wrapper, and
    // the class does reach the output; the warning threw under a CI `onWarn`.
    const props = { tone: "danger" as const, className: "mt-2" };
    const { value, seen } = collect(() => button(props, props.className));
    expect(value).toContain("mt-2");
    expect(seen).toEqual([]);
    expect(collect(() => button({ className: "mt-2" } as never)).seen).toHaveLength(1);
  });

  it("says nothing about an extra map that builds no prefixed class", () => {
    // `{ base: "mt-2" }` and `{}` work — `mt-2` is a literal Tailwind styles itself.
    expect(collect(() => button({}, { base: "mt-2" } as never)).seen).toEqual([]);
    expect(collect(() => button({}, {} as never)).seen).toEqual([]);
    expect(collect(() => button({}, { base: { md: "mt-3" } } as never)).seen).toHaveLength(1);
  });

  it("builds a config that lacks variants but is still a config", () => {
    // Read as base classes (`base` is an ss key too), it inherited nothing at runtime —
    // so the types refused it, which was the audit's fix. The runtime asks what the types
    // ask now, of the same keys, and the shape builds instead of being turned away.
    const child = variants({ extend: button, base: "shadow" });
    expect(child({ tone: "danger" })).toBe(
      "rounded font-medium hover:brightness-110 shadow bg-red-600 text-sm px-2",
    );
    expect(variants({ base: "p-2", defaults: {} })()).toBe("p-2");
    // A plain ss map is still base classes.
    expect(variants({ base: "p-2", md: "p-4" })()).toBe("p-2 md:p-4");
  });
});

/**
 * `variants` was the whole test for "is this a config", and required. But a recipe does
 * not have to have any of its own: a component whose parts never change is `{ slots }` and
 * nothing else, and a child that only moves its parent's defaults is `{ extend, defaults }`.
 * Both were read as base classes — an `ss` map — which emitted `slots:root:p-2` for the
 * first and dropped the parent entirely for the second.
 */
describe("a recipe with no variants of its own", () => {
  it("is a config because it has slots, and returns its parts", () => {
    const card = variants({
      slots: { root: { base: "rounded-lg border", md: "p-6" }, title: "font-semibold" },
    });
    expect(card()).toEqual({ root: "rounded-lg border md:p-6", title: "font-semibold" });
    expect(card({}, { root: "mt-4" }).root).toBe("rounded-lg border md:p-6 mt-4");
    expectTypeOf(card()).toEqualTypeOf<{ root: string; title: string }>();
    // Parts that never change need no call at all: each one's own classes, built once.
    expect(card.slots).toEqual({ root: "rounded-lg border md:p-6", title: "font-semibold" });
  });

  it("takes no props, rather than any prop at all", () => {
    // With nothing to infer the groups from, TypeScript falls back to their constraint
    // unless a default says otherwise — and the constraint is a string index signature.
    const card = variants({ slots: { root: "rounded" } });
    expectTypeOf<keyof VariantProps<typeof card>>().toEqualTypeOf<never>();

    const raised = variants({ extend: button, base: "shadow-md" });
    expectTypeOf<VariantProps<typeof raised>>().toEqualTypeOf<VariantProps<typeof button>>();
    // @ts-expect-error an inherited variant still only has the options it was given.
    expect(raised({ tone: "ghost" })).toBeDefined();
  });

  it("is a config because it extends, and keeps everything it inherited", () => {
    const loud = variants({ extend: button, defaults: { tone: "danger" } });
    expect(loud()).toBe(button({ tone: "danger" }));
    expect(loud({ tone: "primary", size: "lg" })).toBe(button({ tone: "primary", size: "lg" }));
    expectTypeOf<VariantProps<typeof loud>>().toEqualTypeOf<VariantProps<typeof button>>();

    const raised = variants({ extend: button, base: "shadow-md" });
    expect(raised({ size: "lg" })).toBe(
      "rounded font-medium hover:brightness-110 shadow-md bg-blue-600 text-lg px-4 md:px-6",
    );
  });

  it("does not infer its groups from the defaults or the compound rules", () => {
    // Those mention the same type parameter, and with `variants` gone they were the only
    // places left to infer it from: the result failed the constraint, the constraint was
    // used instead, and the child took any prop at all.
    const loud = variants({ extend: button, defaults: { tone: "danger" } });
    // @ts-expect-error `colour` is not a variant of the parent, so it is not one here.
    expect(loud({ colour: "red" })).toBe(loud());
    const ringed = variants({
      extend: button,
      compound: [{ tone: "danger", size: "lg", class: "ring-4" }],
    });
    // @ts-expect-error nor here.
    expect(ringed({ colour: "red" })).toBe(ringed());
    expect(ringed({ tone: "danger", size: "lg" })).toContain("ring-4");
    expectTypeOf<VariantProps<typeof ringed>>().toEqualTypeOf<VariantProps<typeof button>>();

    // @ts-expect-error a default has to be one of the inherited options.
    expect(variants({ extend: button, defaults: { tone: "ghost" } })).toBeDefined();
  });

  it("adds a part to a slotted parent with slots alone", () => {
    const card = variants({
      slots: { root: "rounded", title: "font-semibold" },
      variants: { size: { lg: { root: "p-6" } } },
    });
    const withFooter = variants({ extend: card, slots: { footer: "text-xs" } });
    expect(withFooter({ size: "lg" })).toEqual({
      root: "rounded p-6",
      title: "font-semibold",
      footer: "text-xs",
    });
  });

  it("refuses a prop written in a literal, which it would ignore", () => {
    // TypeScript runs no excess-property check against an empty object type, so these
    // compiled, and did nothing.
    const bare = variants("flex items-center");
    // @ts-expect-error a recipe without variants has no `tone`.
    expect(bare({ tone: "danger" })).toBe("flex items-center");
    const card = variants({ slots: { root: "rounded" } });
    // @ts-expect-error nor a slotted one, a `size`.
    expect(card({ size: "lg" }).root).toBe("rounded");
    const child = variants({ extend: variants({ base: "p-2" }), base: "m-2" });
    // @ts-expect-error nor a child whose parent has none.
    expect(child({ tone: "danger" })).toBe("p-2 m-2");
  });

  it("still takes an empty object, and a component's own props passed on", () => {
    const bare = variants("flex");
    expect(bare({})).toBe("flex");
    // Not a literal, so nothing is checked for excess — the same as a recipe with
    // variants takes a component's props.
    const props: { children?: string; className?: string } = { className: "mt-2" };
    expect(bare(props, props.className)).toBe("flex mt-2");
    interface CardProps {
      title?: string;
    }
    const cardProps: CardProps = { title: "Hello" };
    expect(variants({ slots: { root: "rounded" } })(cardProps).root).toBe("rounded");
  });

  it("still reads a map with none of a config's keys as base classes", () => {
    // cva's one-argument call. `base` alone is both things at once, and they agree.
    expect(variants({ base: "rounded", md: "p-2" })()).toBe("rounded md:p-2");
    expect(variants({ base: "only" })()).toBe("only");
    expect(variants(["flex", "gap-2"])()).toBe("flex gap-2");
  });

  it("is read by the scanner as the config it is", async () => {
    const { extractClasses } = await import("../../src/extract/extract.js");
    // No `slots:root:md:p-6`: the slot names are not prefixes.
    expect(
      extractClasses(`variants({ slots: { root: { md: "p-6" }, title: { hover: "underline" } } })`),
    ).toEqual(["hover:underline", "md:p-6"]);
    expect(extractClasses(`variants({ extend: button, base: { md: "p-3" } })`)).toEqual(["md:p-3"]);
    expect(extractClasses(`variants({ extend: card, slots: { footer: { lg: "pt-4" } } })`)).toEqual(
      ["lg:pt-4"],
    );
    // No `defaults:tone:danger`: a config's other keys are not buckets either.
    expect(
      extractClasses(`variants({ base: { md: "p-3" }, defaults: { tone: "danger" } })`),
    ).toEqual(["md:p-3"]);
    expect(
      extractClasses(`variants({ compound: [{ tone: "danger", class: { hover: "ring-2" } }] })`),
    ).toEqual(["hover:ring-2"]);
    // A shorthand key is the same declaration.
    expect(
      extractClasses(`variants({ slots, extend, compound: [{ class: { root: { md: "p-1" } } }] })`),
    ).toEqual(["md:p-1"]);
  });
});

/**
 * A recipe's option values, its parts and a lone base argument are inferred, so the
 * excess-property check that makes `ss({ base: "text-lg", hovr: "underline" })` an error
 * never ran on them, and a map with one right key passed the weak-type check. The typo
 * compiled, and built `hovr:underline`, which nothing styles.
 */
describe("a key ss does not take, inside a map the recipe infers", () => {
  it("is refused in an option, at any depth", () => {
    // @ts-expect-error `hovr` is not a key.
    variants({ variants: { size: { lg: { base: "text-lg", hovr: "underline" } } } });
    // @ts-expect-error nor one level down, beside a key that is right.
    variants({ variants: { size: { lg: { md: { dark: "p-4", hovr: "p-6" } } } } });
    // @ts-expect-error nor in cva's call shape.
    variants("flex", { variants: { size: { lg: { base: "text-lg", hovr: "underline" } } } });
  });

  it("is refused in a part's own classes, and in what an option adds to one", () => {
    // @ts-expect-error `drak` is not a key.
    variants({ slots: { root: { base: "rounded", drak: "border-neutral-800" } } });
    const parts = { root: "rounded" } as const;
    // @ts-expect-error nor here. On one line: TypeScript 6 reports it at the call, 7 at `hovr`.
    variants({ slots: parts, variants: { lg: { on: { root: { base: "p-2", hovr: "x" } } } } });
  });

  it("still takes every key ss does, and a clsx dictionary inside a list", () => {
    const recipe = variants({
      variants: {
        size: {
          lg: { base: "text-lg", hover: "underline", md: { dark: "p-6" }, "@md": "p-8" },
          sm: ["text-sm", { "font-bold": true }],
          md: ss({ md: "p-4" }),
          none: null,
        },
      },
    });
    expect(recipe({ size: "lg" })).toBe("text-lg md:dark:p-6 @md:p-8 hover:underline");
    expect(recipe({ size: "sm" })).toBe("text-sm font-bold");
    expect(recipe({ size: "md" })).toBe("md:p-4");
    expect(recipe({ size: "none" })).toBe("");
    const card = variants({
      slots: { root: { base: "rounded", dark: "border-neutral-800" } },
      variants: { size: { lg: { root: { md: "p-6" } } } },
    });
    expect(card({ size: "lg" }).root).toBe("rounded dark:border-neutral-800 md:p-6");
  });
});

/**
 * This repository compiles with `exactOptionalPropertyTypes`, as many apps do. A bare
 * optional key refuses a value that may be explicitly undefined there, and a config built
 * from a component's own options is full of them.
 */
describe("a config whose optional keys may be undefined", () => {
  const parent = variants({ variants: { tone: { a: "bg-blue-600", b: "bg-red-600" } } });

  it("takes a parent that may not be there, and its variants as props", () => {
    const build = (from?: typeof parent) =>
      variants({ extend: from, variants: { size: { sm: "p-1" } } });
    expect(build(parent)({ tone: "a", size: "sm" })).toBe("bg-blue-600 p-1");
    expect(build()({ size: "sm" })).toBe("p-1");
    expectTypeOf<VariantProps<ReturnType<typeof build>>>().toEqualTypeOf<{
      size?: "sm" | undefined;
      tone?: "a" | "b" | undefined;
    }>();
  });

  it("takes variants, compounds and defaults that may be undefined", () => {
    const toned = (on: boolean) =>
      variants({
        variants: on ? { tone: { a: "bg-blue-600" } } : undefined,
        compound: on ? [{ tone: "a", class: "ring-2" }] : undefined,
        defaults: on ? { tone: "a" } : undefined,
      });
    expect(toned(true)()).toBe("bg-blue-600 ring-2");
    expect(toned(false)()).toBe("");
    expectTypeOf<VariantProps<ReturnType<typeof toned>>>().toEqualTypeOf<{
      tone?: "a" | undefined;
    }>();
    const cva = (on: boolean) =>
      variants("flex", {
        variants: { tone: { a: "bg-blue-600" } },
        compoundVariants: on ? [{ tone: "a", className: "ring-2" }] : undefined,
        defaultVariants: on ? { tone: "a" } : undefined,
      });
    expect(cva(true)()).toBe("flex bg-blue-600 ring-2");
    expect(cva(false)()).toBe("flex");
  });

  it("takes them in a slotted recipe too, and a compound's classes for a part", () => {
    const card = (on: boolean) =>
      variants({
        slots: { root: "rounded", title: "font-bold" },
        variants: { size: { lg: { root: "p-6" } } },
        compound: [{ size: "lg", class: on ? { title: "text-xl" } : undefined }],
        defaultVariants: on ? { size: "lg" } : undefined,
      });
    expect(card(true)()).toEqual({ root: "rounded p-6", title: "font-bold text-xl" });
    expect(card(false)({ size: "lg" })).toEqual({ root: "rounded p-6", title: "font-bold" });
  });

  it("types no part of a slotted parent that may not be there", () => {
    // Its variants are props, which cost nothing when it is absent. Its parts are in what
    // the call returns, and would be typed `string` and be undefined.
    const base = variants({
      slots: { root: "rounded" },
      variants: { tone: { a: { root: "bg-blue-600" } } },
    });
    const withFooter = (from?: typeof base) =>
      variants({ extend: from, slots: { footer: "text-xs" } });
    expect(withFooter(base)({ tone: "a" })).toEqual({
      root: "rounded bg-blue-600",
      footer: "text-xs",
    });
    expect(withFooter()()).toEqual({ footer: "text-xs" });
    expectTypeOf(withFooter()()).toEqualTypeOf<{ footer: string }>();
  });
});

describe("a recipe with a mistake in it", () => {
  it("is reported once, at the recipe, and not again at each call of it", () => {
    // TypeScript types a call no overload accepts by the first overload that takes as
    // many arguments — the base-classes one, whose recipe takes no props — so a mistake
    // anywhere in a config came back at every call of the recipe, on a line that was right.
    const tone = { a: "bg-blue-600" } as const;
    // @ts-expect-error "zz" is not one of tone's options.
    const wrong = variants({ variants: { tone }, defaults: { tone: "zz" } });
    expect(wrong({ tone: "a" })).toBe("bg-blue-600");
    // @ts-expect-error `tones` is not a variant.
    const stale = variants({ base: "p-2", variants: { tone }, compound: [{ tones: "a" }] });
    expect(stale({ tone: "a" })).toBe("p-2 bg-blue-600");
  });
});
