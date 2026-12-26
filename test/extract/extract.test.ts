import { describe, expect, it } from "vitest";
import { classesIn, extractClasses, isOwnKey } from "../../src/extract/extract.js";
import { sourceOf } from "../../src/extract/names.js";

describe("extractClasses", () => {
  it("prefixes ss() buckets with their key and skips base", () => {
    expect(
      extractClasses(
        `ss({ base: "flex text-xl", md: "text-2xl font-bold", hover: "opacity-100" })`,
      ),
    ).toEqual(["hover:opacity-100", "md:font-bold", "md:text-2xl"]);
  });

  it("handles max-* keys in ss()", () => {
    expect(extractClasses(`ss({ "max-md": "hidden" })`)).toEqual(["max-md:hidden"]);
  });

  it("emits every branch of a conditional bucket", () => {
    expect(extractClasses(`ss({ md: isActive ? "text-2xl" : "text-xs" })`)).toEqual([
      "md:text-2xl",
      "md:text-xs",
    ]);
    expect(extractClasses(`ss({ md: isActive && "text-2xl" })`)).toEqual(["md:text-2xl"]);
    // A clsx dictionary lives inside an array, where nothing can confuse it with a
    // nested bucket map — and the brackets are exactly how the scanner tells.
    expect(extractClasses(`ss({ md: [{ "text-2xl": a, "text-xs": b }] })`)).toEqual([
      "md:text-2xl",
      "md:text-xs",
    ]);
    expect(extractClasses(`ss({ lg: ["gap-4", a && "grid-cols-3"] })`)).toEqual([
      "lg:gap-4",
      "lg:grid-cols-3",
    ]);
  });

  it("reads responsive() variants but leaves the literal base alone", () => {
    expect(extractClasses(`responsive("text-sm", { md: "text-lg", xl: "text-2xl" })`)).toEqual([
      "md:text-lg",
      "xl:text-2xl",
    ]);
  });

  it("handles on() with a single state and with a stacked array", () => {
    expect(extractClasses(`on("hover", "bg-blue-600 text-white")`)).toEqual([
      "hover:bg-blue-600",
      "hover:text-white",
    ]);
    expect(extractClasses(`on(["dark", "hover"], "bg-black")`)).toEqual(["dark:hover:bg-black"]);
  });

  it("reads on() whatever it is reached through, and whatever its state", () => {
    // `on` takes the keys a project declares, and the sizes too at runtime. Anywhere but on
    // a name the file bound the package to, only Tailwind's own states were read, so that an
    // event emitter's call was not. `ui.on("sidebar-open", …)`, through a barrel imported
    // whole or a wrapper object, was built, never enumerated, and `check` passed over it.
    for (const on of ["on", "ui.on", "ui?.on", "this.ui.on", "useUi().on"]) {
      expect(extractClasses(`${on}("sidebar-open", "p-1")`), on).toEqual(["sidebar-open:p-1"]);
      expect(extractClasses(`${on}(["sidebar-open", "hover"], "p-2")`), on).toEqual([
        "sidebar-open:hover:p-2",
      ]);
      expect(extractClasses(`${on}("max-md", "p-3")`), on).toEqual(["max-md:p-3"]);
      expect(extractClasses(`ss({ lg: ${on}("sidebar-open", "p-4") })`), on).toContain(
        "lg:sidebar-open:p-4",
      );
    }
    // An emitter's own reads the same. Tailwind knows no `end:`, so it costs nothing.
    expect(extractClasses(`stream.on("end", "animate-spin")`)).toEqual(["end:animate-spin"]);
  });

  it("reads nothing out of a function handed to on(), which the runtime drops", () => {
    // An event emitter is handed little else. Read for its strings, the body of every
    // listener in a project went to Tailwind, each word behind the name of the event.
    for (const listener of [
      `() => nav.show("flex")`,
      `event => nav.show("flex")`,
      `async ({ detail }) => { nav.show("flex"); }`,
      `(event: Change<string>): Promise<void> => nav.show("flex")`,
      `<T,>(event: T) => nav.show("flex")`,
      `(nav = $("#nav"), show = noop()) => nav.show("flex")`,
      `function () { nav.show("flex"); }`,
      `async function onOpen(event) { await nav.show("flex"); }`,
    ]) {
      expect(extractClasses(`bus.on("open", ${listener});`), listener).toEqual([]);
      expect(extractClasses(`on(["sidebar-open", "md"], ${listener});`), listener).toEqual([]);
    }
    // A call in its body is one of its own, and stands where it stands.
    expect(extractClasses(`bus.on("open", () => nav.set(on("hover", "p-1")))`)).toEqual([
      "hover:p-1",
    ]);
  });

  it("handles until() and between()", () => {
    expect(extractClasses(`until("md", "hidden")`)).toEqual(["max-md:hidden"]);
    expect(extractClasses(`between("sm", "lg", "block")`)).toEqual(["sm:max-lg:block"]);
  });

  it("handles data() in both value and presence form", () => {
    expect(extractClasses(`data("state", "open", "opacity-100")`)).toEqual([
      "data-[state=open]:opacity-100",
    ]);
    expect(extractClasses(`data("disabled", null, "pointer-events-none")`)).toEqual([
      "data-[disabled]:pointer-events-none",
    ]);
    // A dynamic value can't be resolved, so fall back to the presence form.
    expect(extractClasses(`data("state", value, "underline")`)).toEqual(["data-[state]:underline"]);
  });

  it("reads a data() value that is a number or a boolean", () => {
    // `data` takes `string | number | boolean | …`. These are static too — they are
    // just not string *literals*, so the sweep that recovers strings finds nothing and
    // the presence form used to be emitted instead: the class the runtime puts on the
    // element gets no CSS, and the CSS that is generated matches whenever the
    // attribute merely exists. `data-checked={true}` is what React writes.
    expect(extractClasses(`data("count", 3, "opacity-100")`)).toEqual([
      "data-[count=3]:opacity-100",
    ]);
    expect(extractClasses(`data("checked", true, "underline")`)).toEqual([
      "data-[checked=true]:underline",
    ]);
    expect(extractClasses(`data("index", 0, "font-bold")`)).toEqual(["data-[index=0]:font-bold"]);
    expect(extractClasses(`data("open", false, "hidden")`)).toEqual(["data-[open=false]:hidden"]);
    expect(extractClasses(`data("ratio", -1.5, "grid")`)).toEqual(["data-[ratio=-1.5]:grid"]);
  });

  it("reads the keys of an unquoted clsx dictionary", () => {
    // A dictionary names its classes in the *keys*, so an unquoted one puts no string
    // literal in the source at all. Quoting was the only reason the documented
    // `[{ "text-lg": on }]` form ever worked.
    expect(extractClasses(`until("md", { hidden: collapsed })`)).toEqual(["max-md:hidden"]);
    expect(extractClasses(`on("hover", { underline: yes })`)).toEqual(["hover:underline"]);
    expect(extractClasses(`aria("expanded", { hidden: yes })`)).toEqual(["aria-expanded:hidden"]);
    expect(extractClasses(`ss({ md: ["p-4", { hidden: yes }] })`)).toEqual(["md:hidden", "md:p-4"]);
    // Shorthand is `{ hidden: hidden }`, which emits the same class.
    expect(extractClasses(`on("hover", { underline })`)).toEqual(["hover:underline"]);
  });

  it("does not read a lookup's keys as classes", () => {
    // `match`'s second argument is keyed by a discriminant, not by class name, so its
    // keys must not be safelisted the way a dictionary's are.
    expect(extractClasses(`on("hover", match(tone, { block: "a", flex: "b" }))`)).toEqual([
      "hover:a",
      "hover:b",
    ]);
    // Nor in brackets, where the bucket used to be read as a map: `md:block:a`.
    const picked = `({ block: "a", flex: "b" } as const)[tone]`;
    expect(extractClasses(`on("hover", ${picked})`)).toEqual(["hover:a", "hover:b"]);
    expect(extractClasses(`ss({ md: ${picked} })`)).toEqual(["md:a", "md:b"]);
  });

  it("reads a dictionary that a lookup picks", () => {
    // What it picks is a class value, and the object in one is a dictionary: the element had
    // `md:underline`, and no list did.
    for (const lookup of [
      "match(tone, { block: { underline: open }, flex: [{ italic: !open }] })",
      "match(tone, { block: cn({ underline: open }) }, { italic: !open })",
      "match(tone, wide ? { block: { underline: open } } : { flex: { italic } })",
      "match(tone, { block: { underline: open }, ...{ flex: { italic } } })",
    ]) {
      expect(extractClasses(`ss({ md: ${lookup} })`), lookup).toEqual([
        "md:italic",
        "md:underline",
      ]);
    }
    const picked = "{ block: { underline: open }, flex: { italic } }[tone]";
    expect(extractClasses(`on("hover", ${picked})`)).toEqual(["hover:italic", "hover:underline"]);
    // Picked for a bucket it is a map like any other: this is `ss({ md: { hover: "a" } })`.
    expect(extractClasses(`ss({ md: { block: { hover: "a" } }[tone] })`)).toEqual(["md:hover:a"]);
  });

  it("does not read what a recipe is called with as classes", () => {
    const recipe = `variants({ base: "a" })`;
    expect(extractClasses(`on("hover", ${recipe}({ block }))`)).toEqual(["hover:a"]);
    expect(extractClasses(`on("hover", [${recipe}({ block }), { flex: open }])`)).toEqual([
      "hover:a",
      "hover:flex",
    ]);
    // Brackets around a name are no call yet, so this is one of `cn` or `clsx`.
    expect(extractClasses(`on("hover", (open ? cn : clsx)({ block: open }))`)).toEqual([
      "hover:block",
    ]);
  });

  it("stacks one helper's prefix onto another called inside it", () => {
    // Not an `ss` bucket this time — the outer call is a helper too, and its result
    // is the already-prefixed string the inner one returned.
    expect(extractClasses(`until("md", on("hover", "p-2"))`)).toContain("max-md:hover:p-2");
    expect(extractClasses(`on("hover", until("md", "p-2"))`)).toContain("hover:max-md:p-2");
    expect(extractClasses(`aria("expanded", on("hover", "p-2"))`)).toContain(
      "aria-expanded:hover:p-2",
    );
    expect(extractClasses(`responsive("p-1", { md: on("hover", "p-2") })`)).toContain(
      "md:hover:p-2",
    );
    expect(
      extractClasses(`on("hover", until("md", withPrefix("has-[:checked]", "p-6")))`),
    ).toContain("hover:max-md:has-[:checked]:p-6");
  });

  it("resolves a data() value written in any numeric spelling", () => {
    // The runtime interpolates the *number*, so the candidate has to be the number's
    // string form — `1e3` is `data-[n=1000]:` on the element, never `data-[n=1e3]:`.
    const cases: Array<[string, string]> = [
      [`data("n", 1e3, "p-1")`, "data-[n=1000]:p-1"],
      [`data("n", 1_000, "p-1")`, "data-[n=1000]:p-1"],
      [`data("n", .5, "p-1")`, "data-[n=0.5]:p-1"],
      [`data("n", 1., "p-1")`, "data-[n=1]:p-1"],
      [`data("n", +1, "p-1")`, "data-[n=1]:p-1"],
      [`data("n", 0x10, "p-1")`, "data-[n=16]:p-1"],
      [`data("n", 0b11, "p-1")`, "data-[n=3]:p-1"],
      [`data("n", 0o17, "p-1")`, "data-[n=15]:p-1"],
      [`data("n", 2e-2, "p-1")`, "data-[n=0.02]:p-1"],
      [`data("n", -0, "p-1")`, "data-[n=0]:p-1"],
    ];
    for (const [src, expected] of cases) expect(extractClasses(src)).toEqual([expected]);
  });

  it("keeps the sign of a number in a branch, and reads a minus between two as subtraction", () => {
    // The sweep read `forward ? 1 : -1` as `1` twice: `data-[dir=-1]:` was built, never
    // enumerated, and `check` passed on the class it had enumerated instead.
    expect(extractClasses(`data("dir", forward ? 1 : -1, "-translate-x-full")`)).toEqual([
      "data-[dir=-1]:-translate-x-full",
      "data-[dir=1]:-translate-x-full",
    ]);
    expect(extractClasses(`data("n", [0, -2, - 3][i], "p-1")`)).toEqual([
      "data-[n=-2]:p-1",
      "data-[n=-3]:p-1",
      "data-[n=0]:p-1",
    ]);
    // An exponent's sign is the literal's own, not a second number.
    expect(extractClasses(`data("n", x ? 2e-2 : -.5, "p-1")`)).toEqual([
      "data-[n=-0.5]:p-1",
      "data-[n=0.02]:p-1",
    ]);
    // After a name, a number or a closing bracket, a minus subtracts.
    expect(extractClasses(`data("n", n - 1, "p-1")`)).toEqual(["data-[n=1]:p-1"]);
    expect(extractClasses(`data("n", list[0] - 2, "p-1")`)).toEqual([
      "data-[n=0]:p-1",
      "data-[n=2]:p-1",
    ]);
    // A position goes through the same sweep. `nth--1:` is what the runtime builds for
    // the other branch, and Tailwind has no rule for it — which `check` can say now.
    expect(extractClasses(`nth(first ? 1 : -1, "p-1")`)).toEqual(["nth--1:p-1", "nth-1:p-1"]);
  });

  it("still falls back to the presence form for a value it cannot resolve", () => {
    expect(extractClasses(`data("n", value, "p-1")`)).toEqual(["data-[n]:p-1"]);
    expect(extractClasses(`data("n", null, "p-1")`)).toEqual(["data-[n]:p-1"]);
    expect(extractClasses(`data("n", undefined, "p-1")`)).toEqual(["data-[n]:p-1"]);
    expect(extractClasses(`data("n", Infinity, "p-1")`)).toEqual(["data-[n]:p-1"]);
    expect(extractClasses(`data("n", 1n, "p-1")`)).toEqual(["data-[n]:p-1"]);
  });

  it("stacks a bucket key onto a helper called inside the bucket", () => {
    // The inner call has already built its prefix by the time the bucket sees the
    // string it returned, so the key stacks on top. `has-*` takes a value and so is
    // not one of the keys, which leaves `withPrefix` with no other spelling.
    expect(extractClasses(`ss({ md: withPrefix("has-[:checked]", "underline") })`)).toContain(
      "md:has-[:checked]:underline",
    );
    expect(extractClasses(`ss({ md: on("hover", "underline") })`)).toContain("md:hover:underline");
    expect(extractClasses(`ss({ dark: { md: aria("expanded", "rotate-180") } })`)).toContain(
      "dark:md:aria-expanded:rotate-180",
    );
  });

  it("handles aria() and withPrefix()", () => {
    expect(extractClasses(`aria("expanded", "rotate-180")`)).toEqual(["aria-expanded:rotate-180"]);
    expect(extractClasses(`withPrefix("supports-[display:grid]", "grid")`)).toEqual([
      "supports-[display:grid]:grid",
    ]);
  });

  it("reads aria() with a value the way it reads data()", () => {
    expect(extractClasses(`aria("current", "page", "font-semibold")`)).toEqual([
      "aria-[current=page]:font-semibold",
    ]);
    // Both branches of a ternary, a number, a boolean, and the presence form.
    expect(extractClasses(`aria("sort", up ? "ascending" : "descending", "underline")`)).toEqual([
      "aria-[sort=ascending]:underline",
      "aria-[sort=descending]:underline",
    ]);
    expect(extractClasses(`aria("level", 2, "text-lg")`)).toEqual(["aria-[level=2]:text-lg"]);
    expect(extractClasses(`aria("hidden", false, "block")`)).toEqual(["aria-[hidden=false]:block"]);
    expect(extractClasses(`aria("current", null, "underline")`)).toEqual([
      "aria-[current]:underline",
    ]);
    expect(extractClasses(`aria("current", value, "underline")`)).toEqual([
      "aria-[current]:underline",
    ]);
    // A value that is one thing or nothing: the value form and the presence form both.
    expect(extractClasses(`aria("current", here ? "page" : null, "underline")`)).toEqual([
      "aria-[current=page]:underline",
      "aria-[current]:underline",
    ]);
  });

  it("is not thrown by the trailing comma a formatter adds", () => {
    // The form is decided by the argument count, and a wrapped call ends in a comma.
    // Counting the empty slot after it read the two-argument form as the three-argument
    // one: the classes were taken for the value, and there was nothing left to enumerate.
    const wrapped = `aria(
      "expanded",
      "rotate-180 opacity-100",
    )`;
    expect(extractClasses(wrapped)).toEqual([
      "aria-expanded:opacity-100",
      "aria-expanded:rotate-180",
    ]);
    const valued = `aria(
      "current",
      "page",
      "font-semibold",
    )`;
    expect(extractClasses(valued)).toEqual(["aria-[current=page]:font-semibold"]);
  });

  it("handles supports() and notSupports(), escaping the query as the runtime does", () => {
    expect(extractClasses(`supports("display: grid", "grid")`)).toEqual([
      "supports-[display:_grid]:grid",
    ]);
    expect(extractClasses(`notSupports("display: grid", "flex")`)).toEqual([
      "not-supports-[display:_grid]:flex",
    ]);
  });

  it("handles the named group(), peer() and container() variants", () => {
    expect(extractClasses(`group("row", "hover", "underline")`)).toEqual([
      "group-hover/row:underline",
    ]);
    expect(extractClasses(`peer("email", "invalid", "text-red-600")`)).toEqual([
      "peer-invalid/email:text-red-600",
    ]);
    expect(extractClasses(`container("sidebar", "@md", "grid-cols-2")`)).toEqual([
      "@md/sidebar:grid-cols-2",
    ]);
  });

  it("drops a candidate whose brackets do not close", () => {
    // `@source inline("…")` is parsed by matching parentheses, so one stray `(`
    // swallows the rest of the directive — and every later class in that chunk,
    // from files with nothing to do with it. The sweep reads *every* string
    // literal at a call site, so a query holding `calc(100% - 2rem)` splits on
    // whitespace into `calc(100%`, which is otherwise a perfectly safe candidate.
    const found = extractClasses(
      `ss({ md: supports("width: calc(100% - 2rem)", "grid") }); ss({ md: "text-2xl" })`,
    );
    expect(found).toContain("md:supports-[width:_calc(100%_-_2rem)]:grid");
    expect(found).toContain("md:text-2xl");
    for (const candidate of found) {
      const open = (candidate.match(/[([]/g) ?? []).length;
      const close = (candidate.match(/[)\]]/g) ?? []).length;
      expect(open, candidate).toBe(close);
    }
    expect(found).not.toContain("md:calc(100%");
  });

  it("drops a candidate carrying an unclosed quote", () => {
    // `@source inline("…")` is CSS, so an odd `'` opens a string that runs to the end
    // of the payload and takes every later candidate in the chunk with it — measured
    // at 60 of 60. An apostrophe in *any* string a matched call touches does it, and
    // `console.group("user's session")` is a matched call now.
    const found = extractClasses(
      `console.group("[auth]", "login", "user's session expired");\nss({ hover: "underline" })`,
    );
    expect(found).toContain("hover:underline");
    expect(found.filter((c) => (c.match(/'/g) ?? []).length % 2 === 1)).toEqual([]);
  });

  it("keeps a candidate whose quotes do close", () => {
    // The test is balance, not absence: `content-['x']` is a real utility.
    expect(extractClasses(`ss({ hover: "content-['x']" })`)).toEqual(["hover:content-['x']"]);
  });

  it("finds calls nested inside other calls", () => {
    expect(extractClasses(`cn(ss({ md: "flex" }), on("hover", "underline"))`)).toEqual([
      "hover:underline",
      "md:flex",
    ]);
  });

  it("finds method-style calls", () => {
    expect(extractClasses(`t.ss({ md: "flex" })`)).toEqual(["md:flex"]);
  });

  it("de-duplicates and sorts", () => {
    expect(extractClasses(`ss({ md: "flex" }); ss({ md: "flex" }); ss({ lg: "grid" })`)).toEqual([
      "lg:grid",
      "md:flex",
    ]);
  });

  it("ignores classes it cannot know statically", () => {
    expect(extractClasses("ss({ md: size })")).toEqual([]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the interpolation is the subject of the test
    expect(extractClasses("ss({ md: `text-${size}` })")).toEqual([]);
    expect(extractClasses("ss({ ...shared })")).toEqual([]);
    expect(extractClasses("ss({ [key]: 'flex' })")).toEqual([]);
  });

  // Over-approximating on purpose: a candidate that matches no utility is
  // dropped by `@source inline(...)`, while a missed one costs a real style.
  // See the note on `scanCalls` for why context tracking can't be trusted in the
  // markup-ish files this scans.
  it("also picks up calls written inside strings and comments", () => {
    expect(extractClasses(`// ss({ md: "flex" })`)).toEqual(["md:flex"]);
    expect(extractClasses(`const doc = 'ss({ md: "flex" })'`)).toEqual(["md:flex"]);
  });

  it("never loses a call to an apostrophe in surrounding markup", () => {
    // `Let's` is not a string literal, but a JS-only scanner reads it as one and
    // swallows everything up to the next quote — including the call below it.
    expect(extractClasses(`<p>Let's go</p>\n<div class={ss({ md: "grid" })}>x</div>`)).toEqual([
      "md:grid",
    ]);
    expect(
      extractClasses(`<h2>Here's what's new</h2>\n<b class={on("hover", "underline")}>y</b>`),
    ).toEqual(["hover:underline"]);
  });

  it("reads calls inside quoted markup attributes (Vue, HTML, Alpine)", () => {
    expect(
      extractClasses(`<div :class="ss({ base: 'flex', md: 'grid' })">It's here</div>`),
    ).toEqual(["md:grid"]);
    expect(extractClasses(`<div v-bind:class="on('hover', 'underline')" />`)).toEqual([
      "hover:underline",
    ]);
  });

  it("keeps reading after a call it cannot parse", () => {
    // An unbalanced or malformed call must not take the rest of the file with it.
    expect(extractClasses(`ss({ md: "flex"\n\nss({ lg: "grid" })`)).toContain("lg:grid");
    expect(extractClasses(`const s = "oops;\nss({ md: "flex" })`)).toContain("md:flex");
  });

  it("ignores cn() and match(), whose classes are already literal in source", () => {
    expect(extractClasses(`cn("px-2", "px-4")`)).toEqual([]);
    expect(extractClasses(`match(size, { sm: "text-sm", lg: "text-lg" })`)).toEqual([]);
  });

  it("keeps candidates with brackets, parens and single quotes", () => {
    expect(extractClasses(`ss({ md: "w-[calc(100%-2rem)] grid-cols-[repeat(2,1fr)]" })`)).toEqual([
      "md:grid-cols-[repeat(2,1fr)]",
      "md:w-[calc(100%-2rem)]",
    ]);
    expect(extractClasses(`ss({ before: "content-['x']" })`)).toEqual(["before:content-['x']"]);
  });

  it("drops candidates that would break the @source inline directive", () => {
    // Braces trigger Tailwind's brace expansion; a backslash starts an escape; both kinds
    // of quote cannot share one string.
    expect(extractClasses(`ss({ md: "content-['{}'] a\\\\b" })`)).toEqual([]);
    expect(extractClasses(`ss({ md: \`content-["x'"]\` })`)).toEqual([]);
  });

  it("keeps a semicolon, which the directive's string carries", () => {
    // An inlined image is the usual one. Dropped, the class was unstyled while `check`
    // said there was nothing to check; carried, Tailwind generates its rule, and the
    // classes after it in the same directive keep theirs (end-to-end.test.ts compiles it).
    const image = "bg-[url(data:image/svg+xml;base64,PHN2Zz4=)]";
    expect(extractClasses(`ss({ md: "${image} p-4" })`)).toEqual([`md:${image}`, "md:p-4"]);
    expect(extractClasses(`ss({ md: "after:content-['a;b']" })`)).toEqual([
      "md:after:content-['a;b']",
    ]);
  });

  it("keeps a class however long its arbitrary value is", () => {
    // A layered gradient runs well past 255 characters, which was a limit here and is
    // not one Tailwind has.
    const layer = "radial-gradient(at_40%_20%,hsla(28,100%,74%,1)_0px,transparent_50%)";
    const gradient = `bg-[${Array(5).fill(layer).join(",")}]`;
    expect(gradient.length).toBeGreaterThan(255);
    expect(extractClasses(`ss({ md: "${gradient}" })`)).toEqual([`md:${gradient}`]);
  });

  it("keeps a candidate with a double quote, which goes in a single-quoted directive", () => {
    expect(extractClasses(`ss({ md: 'after:content-["x"]' })`)).toEqual(['md:after:content-["x"]']);
  });

  it("returns nothing for source with no tailess calls", () => {
    expect(extractClasses(`export const x = 1;`)).toEqual([]);
    expect(extractClasses("")).toEqual([]);
  });
});

describe("extractClasses, variadic ss()", () => {
  it("reads every argument, not just the first", () => {
    expect(extractClasses(`ss({ md: "p-6" }, { hover: "shadow-md" }, className)`)).toEqual([
      "hover:shadow-md",
      "md:p-6",
    ]);
  });

  it("reads a map behind a condition", () => {
    // The whole point of the argument sweep: this map does not start the argument,
    // and missing it would land the class on the element with no CSS behind it.
    expect(extractClasses(`ss(base, isDisabled && { sm: "bg-red-500" })`)).toEqual([
      "sm:bg-red-500",
    ]);
  });

  it("reads both branches when the argument is a ternary of maps", () => {
    expect(extractClasses(`ss(a, open ? { md: "p-6" } : { md: "p-2" })`)).toEqual([
      "md:p-2",
      "md:p-6",
    ]);
  });

  it("reads both branches of a ternary position, the way every other helper does", () => {
    // `on(cond ? "hover" : "focus", …)` enumerates both because the string sweep
    // finds both literals. Reading the position only when the *whole* argument is one
    // number enumerated neither, and the class landed with no rule behind it.
    expect(extractClasses(`nth(cond ? 3 : 4, "p-4")`)).toEqual(["nth-3:p-4", "nth-4:p-4"]);
    expect(extractClasses(`nthOfType(open ? 1 : 2, "underline")`)).toEqual([
      "nth-of-type-1:underline",
      "nth-of-type-2:underline",
    ]);
  });

  it("never reads the digits inside a position written as a string", () => {
    // `"3n+1"` is one expression, not the positions 3 and 1, so the sweep runs over the
    // argument with its strings blanked out.
    expect(extractClasses(`nth("3n+1", "border-t")`)).toEqual(["nth-[3n+1]:border-t"]);
    expect(extractClasses(`nth("2n", "border-t")`)).toEqual(["nth-[2n]:border-t"]);
  });

  it("reads both branches when a ternary mixes a number with an expression", () => {
    // The guard used to be "if any string was found, ignore all numbers", so a mixed
    // ternary lost its numeric branch entirely and silently — the same failure the two
    // cases above exist to prevent, reached from the other side.
    expect(extractClasses(`nth(cond ? 2 : "odd", "p-4")`)).toEqual(["nth-2:p-4", "nth-[odd]:p-4"]);
    expect(extractClasses(`nthLast(first ? "even" : 3, "mb-0")`)).toEqual([
      "nth-last-3:mb-0",
      "nth-last-[even]:mb-0",
    ]);
  });

  it("ignores plain class arguments, which Tailwind already sees itself", () => {
    expect(extractClasses(`ss("px-2 px-4", cond && "hidden", className)`)).toEqual([]);
  });

  it("reads a map spread across several lines and arguments", () => {
    expect(
      extractClasses(`ss(
        {
          base: "rounded border",
          md: "p-6",   // still read
        },
        loading && { base: "animate-pulse", dark: "bg-neutral-800" },
        "text-sm",
      )`),
    ).toEqual(["dark:bg-neutral-800", "md:p-6"]);
  });
});

describe("extractClasses, a literal in a condition", () => {
  it("builds no variant from what a condition compares against", () => {
    // `mode === "touch"` decides between two states and is neither of them. Read as one,
    // it put `touch:underline` among the candidates: `underline` resolves on its own, so
    // `check` reported the variant as one with no rule, and failed code that works.
    expect(extractClasses(`on(mode === "touch" ? "active" : "hover", "underline")`)).toEqual([
      "active:underline",
      "hover:underline",
    ]);
    expect(extractClasses(`group("row", t === "" ? "hover" : "focus", "underline")`)).toEqual([
      "group-focus/row:underline",
      "group-hover/row:underline",
    ]);
    expect(extractClasses(`supports(k === "" ? "display: grid" : "display: flex", "p-2")`)).toEqual(
      ["supports-[display:_flex]:p-2", "supports-[display:_grid]:p-2"],
    );
    expect(extractClasses(`has(sel === "" ? "> img" : "> svg", "p-2")`)).toEqual([
      "has-[>_img]:p-2",
      "has-[>_svg]:p-2",
    ]);
    expect(extractClasses(`data("value", v === "" ? "empty" : "set", "p-2")`)).toEqual([
      "data-[value=empty]:p-2",
      "data-[value=set]:p-2",
    ]);
    expect(extractClasses(`nth(i === 0 ? 1 : 2, "p-2")`)).toEqual(["nth-1:p-2", "nth-2:p-2"]);
    expect(extractClasses(`on(["dark", s === "" ? "hover" : "focus"], "underline")`)).toEqual([
      "dark:focus:underline",
      "dark:hover:underline",
    ]);
  });

  it("still reads every part a value can be", () => {
    // `||` and `??` keep both sides, `&&` its last, and `null` is the presence form.
    expect(extractClasses(`on(isTouch && "active", "underline")`)).toEqual(["active:underline"]);
    expect(extractClasses(`on(state ?? "hover", "underline")`)).toEqual(["hover:underline"]);
    expect(extractClasses(`data("state", open ? "open" : null, "p-2")`)).toEqual([
      "data-[state=open]:p-2",
      "data-[state]:p-2",
    ]);
    expect(extractClasses(`data("dir", step < 0 ? -1 : 1, "-translate-x-full")`)).toEqual([
      "data-[dir=-1]:-translate-x-full",
      "data-[dir=1]:-translate-x-full",
    ]);
  });

  it("reads an attribute's value that answers yes or no as true and false", () => {
    // `tab === "home"` is never `home`: the call builds `=true` or `=false`, and reading
    // its literal enumerated `data-[active=home]:` and neither of those.
    expect(extractClasses(`data("active", tab === "home", "font-bold")`)).toEqual([
      "data-[active=false]:font-bold",
      "data-[active=true]:font-bold",
    ]);
    expect(extractClasses(`aria("pressed", a === b, "bg-blue-50")`)).toEqual([
      "aria-[pressed=false]:bg-blue-50",
      "aria-[pressed=true]:bg-blue-50",
    ]);
    expect(extractClasses(`data("big", n > 3, "p-2")`)).toEqual([
      "data-[big=false]:p-2",
      "data-[big=true]:p-2",
    ]);
    expect(extractClasses(`data("multiword", text.includes(" "), "tracking-tight")`)).toEqual([
      "data-[multiword=false]:tracking-tight",
      "data-[multiword=true]:tracking-tight",
    ]);
    // Through `?.`, the answer is `undefined` when there is nothing to ask: the presence form.
    expect(extractClasses(`data("multiword", label?.includes(" "), "tracking-tight")`)).toEqual([
      "data-[multiword=false]:tracking-tight",
      "data-[multiword=true]:tracking-tight",
      "data-[multiword]:tracking-tight",
    ]);
    // One branch an answer, the other a literal.
    expect(extractClasses(`data("state", busy ? "busy" : n > 0, "p-2")`)).toEqual([
      "data-[state=busy]:p-2",
      "data-[state=false]:p-2",
      "data-[state=true]:p-2",
    ]);
  });

  it("still reads the literals in a call that is not a question", () => {
    expect(extractClasses(`data("state", pick("open", "closed"), "p-2")`)).toEqual([
      "data-[state=closed]:p-2",
      "data-[state=open]:p-2",
    ]);
  });

  it("reads past a list that is only the condition", () => {
    // `["touch", "pen"].includes(pointer)` starts with a bracket and is a condition, not
    // a list of states. Read as a list from that bracket, it kept the condition's strings
    // and lost both branches behind it.
    expect(
      extractClasses(`on(["touch", "pen"].includes(pointer) ? "active" : "hover", "underline")`),
    ).toEqual(["active:underline", "hover:underline"]);
    expect(extractClasses(`until(["sm", "md"].includes(bp) ? "lg" : "xl", "hidden")`)).toEqual([
      "max-lg:hidden",
      "max-xl:hidden",
    ]);
  });
});

describe("extractClasses, nested ss() buckets", () => {
  it("stacks a nested key onto its parent", () => {
    expect(extractClasses(`ss({ dark: { hover: "bg-black" } })`)).toEqual(["dark:hover:bg-black"]);
  });

  it("reads a nested base as the parent prefix alone", () => {
    expect(extractClasses(`ss({ dark: { base: "text-white", hover: "text-blue-300" } })`)).toEqual([
      "dark:hover:text-blue-300",
      "dark:text-white",
    ]);
  });

  it("emits nothing extra for a value that is only a map", () => {
    // `md:p-8` would resolve, so an over-approximation here ships a rule nothing
    // uses. Only `md:hover:p-8` can actually be produced.
    expect(extractClasses(`ss({ md: { hover: "p-8" } })`)).toEqual(["md:hover:p-8"]);
  });

  it("reads a nested map behind a condition, and the classes beside it", () => {
    // `md:p-8` is the over-approximation: once a value holds anything besides the
    // map, the token sweep runs over all of it. Narrowing the sweep to the text
    // *outside* the braces is the obvious fix and the wrong one — it would silently
    // drop `ss({ md: match(size, { sm: "p-1" }) })`, where the classes live inside
    // an object that is an argument, not a bucket.
    expect(extractClasses(`ss({ md: wide ? { hover: "p-8" } : "p-2" })`)).toEqual([
      "md:hover:p-8",
      "md:p-2",
      "md:p-8",
    ]);
  });

  it("reads a lookup called inside a bucket, and only its classes", () => {
    // `match`'s keys are discriminant values, not breakpoints, so `sm` and `lg` here
    // name sizes. Reading them as buckets safelisted `md:sm:p-1`, which nothing
    // generates a rule for — junk in the stylesheet, and a class `tailess check` then
    // reports against a healthy build. Both classes the lookup can return are still
    // enumerated, which is the part that has to be right.
    expect(extractClasses(`ss({ md: match(size, { sm: "p-1", lg: "p-8" }) })`)).toEqual([
      "md:p-1",
      "md:p-8",
    ]);
  });

  it("reads a call with types on it as the same call without them", () => {
    // Its paren was taken for one that only groups, and the options for a map: `md:a:p-1`
    // has no rule, and `check` failed code that works. This is what `check` goes by.
    const certain = (code: string) => classesIn(sourceOf(code), () => true, isOwnKey);
    const options = `{ a: "p-1", b: "p-2" }`;
    for (const call of [
      `match<Tone, Record<Tone, string>>(tone, ${options})`,
      `match<Tone, Options<Tone>>(tone, ${options})`,
      `match<Tone, { a: string; b: string }>(tone, ${options})`,
      `match?.(tone, ${options})`,
      `match /* by tone */ (tone, ${options})`,
      `pick<Tone>(tone, ${options})`,
      `styles.pick<Record<Tone, Array<() => Tone>>>(tone, ${options})`,
      `styles.pick?.<Tone>(tone, ${options})`,
      `pick!(tone, ${options})`,
      `pick<Tone>(tone, (${options} as const))`,
      `pick<Tone>(tone, (open ? ${options} : { a: "p-2" }))`,
    ]) {
      expect(certain(`ss({ md: ${call} })`), call).toEqual(["md:p-1", "md:p-2"]);
      expect(certain(`on("hover", ${call})`), call).toEqual(["hover:p-1", "hover:p-2"]);
    }
    // What a recipe is called with is no map either, and `outline` alone is a class.
    expect(certain(`ss({ md: button?.({ variant: "outline" }) })`)).toEqual(["md:outline"]);
    // A `match` is known to look up, so its options are not on the list for Tailwind either.
    expect(extractClasses(`ss({ md: match<Tone, Options<Tone>>(tone, ${options}) })`)).toEqual([
      "md:p-1",
      "md:p-2",
    ]);
  });

  it("still reads a map that a call with types may hand on", () => {
    // Read by that same accident, these had their CSS. Their keys tell them from options.
    for (const code of [
      `ss(useMemo<Box>(() => ({ md: "p-1" }), []))`,
      `ss({ base: useMemo<Box>(() => (open ? { md: "p-1" } : {}), [open]) })`,
      `ss(useMemo<Box>(() => (({ md: "p-1" }) as Box), []))`,
      `ss(props.box?.({ md: "p-1" }))`,
      // A prop can have the name of a helper.
      `ss(props.container?.({ md: "p-1" }))`,
      `responsive("p-2", define<Steps>({ md: "p-1" }))`,
      `variants(define<Config>({ base: { md: "p-1" } }))`,
      `variants({ slots: define<Slots>({ root: { md: "p-1" } }) })`,
      `variants({ variants: define<Tones>({ tone: { a: { md: "p-1" } } }) })`,
    ]) {
      expect(extractClasses(code), code).toEqual(["md:p-1"]);
    }
    // A project declares keys of its own, and not in the file that uses one.
    for (const code of [
      `ss(useMemo<Box>(() => ({ "3xl": "p-1" }), []))`,
      `ss(define<Box>({ "3xl": "p-1" }))`,
      `ss(props.box?.({ "3xl": "p-1" }))`,
      `responsive("p-2", define<Steps>({ "3xl": "p-1" }))`,
    ]) {
      expect(extractClasses(code), code).toEqual(["3xl:p-1"]);
    }
    // One a function returns can be a dictionary, where a class goes.
    for (const made of ["{ underline: open }", "cn({ underline: open })", "[{ underline }]"]) {
      expect(extractClasses(`on("hover", useMemo<Cls>(() => (${made}), []))`), made).toEqual([
        "hover:underline",
      ]);
    }
  });

  it("does not read a lookup's keys as buckets when it stands beside a map", () => {
    // The README's own shape: `ss({…}, match(tone, {…}), className)`. The lookup's
    // keys are tone names, and `danger:bg-red-50` is not a class anyone ever built.
    expect(
      extractClasses(`ss({ md: "p-6" }, match(tone, { info: "bg-blue-50", danger: "bg-red-50" }))`),
    ).toEqual(["md:p-6"]);
  });

  it("handles a nested max-* range", () => {
    expect(extractClasses(`ss({ md: { "max-lg": "grid" } })`)).toEqual(["md:max-lg:grid"]);
  });

  it("nests more than one level", () => {
    expect(extractClasses(`ss({ md: { dark: { hover: "bg-black" } } })`)).toEqual([
      "md:dark:hover:bg-black",
    ]);
  });

  it("puts the prefix in front of an ss before the calls in it that have none", () => {
    // `base` and a plain argument add nothing of their own; `hover` is still to come.
    for (const inner of [
      `ss({ base: on("focus", "p-1") })`,
      `ss(on("focus", "p-1"))`,
      `responsive(on("focus", "p-1"))`,
    ]) {
      expect(extractClasses(`on("hover", ${inner})`), inner).toEqual([
        "focus:p-1",
        "hover:focus",
        "hover:focus:p-1",
        "hover:p-1",
      ]);
    }
  });

  it("gives a call beside a map none of the map's prefixes", () => {
    // Nothing stands in front of these, so what the call builds by itself is all there is:
    // `md:focus:p-2` would be a rule for a class no page has.
    for (const code of [
      `ss({ md: "p-1" }, on("focus", "p-2"))`,
      `ss({ md: "p-1", base: on("focus", "p-2") })`,
      `responsive(on("focus", "p-2"), { md: "p-1" })`,
      `variants({ base: on("focus", "p-2"), variants: { size: { lg: { md: "p-1" } } } })`,
      `variants({ slots: { root: ["p-3", on("focus", "p-2")], icon: { md: "p-1" } } })`,
    ]) {
      expect(extractClasses(code), code).toEqual(["focus:p-2", "md:p-1"]);
    }
  });

  it("leaves a call in a bucket under the bucket's key", () => {
    // Inside `on("hover", …)` too, where a call with no key in front is followed.
    const nested = extractClasses(`on("hover", ss({ md: on("focus", "p-1") }))`);
    expect(nested).toContain("hover:md:focus:p-1");
    expect(nested).not.toContain("hover:focus:p-1");
  });

  it("keeps an object inside an array as clsx classes", () => {
    expect(extractClasses(`ss({ md: [{ "text-lg": a }, cond && "gap-4"] })`)).toEqual([
      "md:gap-4",
      "md:text-lg",
    ]);
  });

  it("survives an unterminated object read mid-save", () => {
    expect(extractClasses(`ss({ md: { hover: "p-8"`)).toEqual(["md:hover:p-8"]);
  });
});

describe("extractClasses, a variants() recipe", () => {
  it("enumerates a slotted recipe's classes, and no slot-name junk", () => {
    // The invariant, on the one shape where the scanner has to look a level deeper:
    // an option's value is a slot map, not a class value. Reading it as an `ss` map
    // emitted `root:md:p-8` — junk — while missing the `md:p-8` the runtime builds,
    // which is the silent failure this package exists to prevent.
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

  it("still reads a slotted recipe whose slot names are not written inline", () => {
    // A recipe is slotted because it has a `slots` field, not because the scanner could
    // read the names out of it. Hoisted to a const or built with a spread, the names are
    // invisible while the option values are still one level deep — and reading those as
    // a flat `ss` map emitted `root:md:p-8`, junk matching no utility, in place of the
    // `md:p-8` the runtime does build.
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

  it("still reads a flat recipe's option values as class values", () => {
    // The other half of the same decision: no `slots` field means the option value is a
    // class value, and descending into it would lose the map it really is.
    const flat = `variants({
      base: "rounded",
      variants: { size: { lg: { md: "p-8", hover: "shadow" } } },
    })`;
    expect(extractClasses(flat)).toEqual(["hover:shadow", "md:p-8"]);
  });

  it("reads the cva spellings the same as the tailess ones", () => {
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

  it("reads cva's call shape the same as the config form", () => {
    const cva = `variants({ base: "rounded", md: "p-6" }, { variants: { t: { a: { hover: "ring-2" } } } })`;
    const own = `variants({ base: { base: "rounded", md: "p-6" }, variants: { t: { a: { hover: "ring-2" } } } })`;
    expect(extractClasses(cva)).toEqual(["hover:ring-2", "md:p-6"]);
    expect(extractClasses(cva)).toEqual(extractClasses(own));
  });

  it("reads a config with no variants as the config it is", () => {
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
