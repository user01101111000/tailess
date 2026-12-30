import { describe, expect, it } from "vitest";
import { diagnose } from "../../src/extract/diagnose.js";
import { classesIn, extractClasses } from "../../src/extract/extract.js";
import { sourceOf } from "../../src/extract/names.js";

/**
 * A class map or a recipe's config held in a variable.
 *
 * `const box = { md: "p-8" }; ss(box)` puts `md:p-8` on the page exactly as the map written
 * in the call does, and the scanner saw three letters: no candidate, no rule, and nothing
 * for `check --strict` to fail. So a name is read as the map it holds.
 *
 * What can go wrong is the opposite: a name read as a map it does not hold. A lookup of
 * another component — `{ primary: "bg-blue-600" }` — read as buckets is
 * `primary:bg-blue-600`, which no Tailwind has a rule for, and `check` fails code that
 * works. The part about scopes is the one that matters most here.
 */

const head = `import { ss, variants, responsive, on, match, configure } from "tailess";\n`;

const classes = (code: string): string[] => extractClasses(head + code);
const kinds = (code: string): string[] =>
  diagnose(head + code, "a.tsx")
    .filter((d) => !d.informational)
    .map((d) => d.kind);

/** Every case of a list builds exactly these classes, and none is reported for anything. */
function reads(expected: string[], cases: string[]): void {
  for (const code of cases) {
    expect(classes(code), code).toEqual(expected);
    expect(kinds(code), code).toEqual([]);
  }
}

describe("a map held in a variable", () => {
  it("is read in every place a map or a config can stand", () => {
    reads(
      ["md:p-8"],
      [
        `const box = { base: "p-4", md: "p-8" }; ss(box);`,
        `const box = { md: "p-8" }; ss("p-1", box);`,
        `const box = { md: "p-8" }; responsive("p-1", box);`,
        `const config = { base: { md: "p-8" } }; variants(config);`,
        `const sizes = { size: { lg: { md: "p-8" } } }; variants({ variants: sizes });`,
        `const size = { lg: { md: "p-8" } }; variants({ variants: { size } });`,
        `const large = { md: "p-8" }; variants({ variants: { size: { lg: large } } });`,
        `const box = { md: "p-8" }; variants({ base: box });`,
        `const slots = { root: { md: "p-8" } }; variants({ slots });`,
        `const lg = { root: { md: "p-8" } }; variants({ slots: { root: "p-1" }, variants: { size: { lg } } });`,
        `const rules = [{ size: "lg", class: { md: "p-8" } }]; variants({ variants: {}, compound: rules });`,
        `const rule = { size: "lg", className: { md: "p-8" } }; variants({ variants: {}, compoundVariants: [rule] });`,
        `const base = { md: "p-8" }, config = { variants: { s: { a: "p-1" } } }; variants(base, config);`,
      ],
    );
    reads(["md:hover:p-8"], [`const hov = { hover: "p-8" }; ss({ md: hov });`]);
    reads(["md:hover:p-8"], [`const md = { hover: "p-8" }; ss({ base: "p-1", md });`]);
  });

  it("is read however it is declared", () => {
    reads(
      ["md:p-8"],
      [
        `const box = { md: "p-8" } as const; ss(box);`,
        `const box = { md: "p-8" } satisfies Record<string, string>; ss(box);`,
        `const box = { md: "p-8" } as const satisfies Partial<Record<Key, string>>; ss(box);`,
        `const box: Record<string, string> = { md: "p-8" }; ss(box);`,
        `const box: { md: string; lg?: string } = { md: "p-8" }; ss(box);`,
        `const box: Partial<Record<Key, string | (() => string)>> = { md: "p-8" }; ss(box);`,
        `export const box = { md: "p-8" }; ss(box);`,
        `let box = { md: "p-8" }; ss(box);`,
        `var box = { md: "p-8" }; ss(box);`,
        `const box = Object.freeze({ md: "p-8" }); ss(box);`,
        `const size = 1, box = { md: "p-8" }, more = [2, 3]; ss(box);`,
        `const size = count(1, 2)\n  , box = { md: "p-8" }; ss(box);`,
        `const inner = { md: "p-8" }; const box = inner; ss(box);`,
        // No semicolon, by the rule JavaScript has for a missing one.
        `const box = { md: "p-8" }\nconst other = { lg: "p-1" }\nss(box)`,
        `const inner = { md: "p-8" }\nconst box = inner\nconst other = 1\nss(box)`,
        `const box = {\n  // small first\n  base: "p-4",\n  /* then */ md: "p-8", // eight\n};\nss(box);`,
        // Used above its declaration, as a component at the top of its file does.
        `const f = () => ss(box);\nconst box = { md: "p-8" };`,
        `function f() { const box = { md: "p-8" }; return ss(box); }`,
        `const { box } = { box: { md: "p-8" } }; ss(box);`,
        `const { box: big } = { box: { md: "p-8" } }; ss(big);`,
        `const { card: { root } } = { card: { root: { md: "p-8" } } }; ss(root);`,
        `const { "my-card": big } = { "my-card": { md: "p-8" } }; ss(big);`,
        // In a later place of the list, where the word before the pattern is not `const`.
        `const n = 1, { a: box } = { a: { md: "p-8" } }; ss(box);`,
        `const [open, setOpen] = useState(false), [box] = [{ md: "p-8" }]; ss(box);`,
        `for (let i = 0, { box } = { box: { md: "p-8" } }; i < 1; i += 1) ss(box);`,
        // Whichever way TypeScript is told what it is.
        `const box = <Styles>{ md: "p-8" }; ss(box);`,
        `const box = <Record<Key, string>>{ md: "p-8" }; ss(box);`,
        `const box = open ? new Map<Key, string>() : { md: "p-8" }; ss(box);`,
        `const box = styles.box = { md: "p-8" }; ss(box);`,
        // A `var` is its function's, whatever block it is written in.
        `if (open) { var box = { md: "p-8" }; } ss(box);`,
        `try { f(); } catch { var box = { md: "p-8" }; } ss(box);`,
        // What a parameter or a loop falls back on is in view, whatever it is given instead.
        `const f = ({ box = { md: "p-8" } }) => ss(box);`,
        `const f = ({ card: { box } = { box: { md: "p-8" } } }) => ss(box);`,
        `const f = ({ box } = { box: { md: "p-8" } }) => ss(box);`,
        `function f(box: Record<string, string> = { md: "p-8" }) { return ss(box); }`,
        `for (const { box = { md: "p-8" } } of list) ss(box);`,
        `const $box = { md: "p-8" }; ss($box);`,
        `const größe = { md: "p-8" }; ss(größe);`,
      ],
    );
  });

  it("is read however it is taken", () => {
    reads(
      ["md:p-8"],
      [
        `const styles = { card: { md: "p-8" }, plain: "p-1" }; ss(styles.card);`,
        `const styles = { "my-card": { md: "p-8" } }; ss(styles["my-card"]);`,
        `const styles = { a: { b: { md: "p-8" } } }; ss(styles?.a!.b);`,
        `const box = { md: "p-8" }; ss(open && box);`,
        `const box = { md: "p-8" }; ss(own ?? box);`,
        `const box = { md: "p-8" }; ss(open?box:undefined);`,
        `const box = { md: "p-8" }; ss((box));`,
        `const box = { md: "p-8" }; ss(box as Styles);`,
        `const box = { md: "p-8" }; ss(box!);`,
        `const box = { md: "p-8" }; ss(\n  // the box\n  box, // and\n  "p-1" /* one */,\n);`,
        `const box = { md: "p-8" }; ss({ ...box });`,
        `const box = { md: "p-8" }; ss({ ...(open && box) });`,
        `const list = [{ md: "p-8" }]; ss(...list);`,
        `const list = [{ md: "p-8" }]; ss(list[0]);`,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
        'const box = { md: "p-8" }; const html = `<div class="${ss(box)}">`;',
        `const box = { md: "p-8" }; const a = <p className={ss(box)}>it's (</p>;`,
        // Beside a call whose types have a comma in them: `Set<Tone>>(` looked like a method.
        `const box = { md: "p-8" }; ss({ base: pick<Tone, Set<Tone>>(tone, "p-1"), ...box });`,
        `const box = { md: "p-8" }; ss(open ? pick<Tone, Set<Tone>>(tone, "p-1") : box);`,
      ],
    );
    // A spread written in the call was never read either, map in a variable or not.
    reads(["md:p-8"], [`ss({ ...{ md: "p-8" } });`, `ss({ ...(open && { md: "p-8" }) });`]);
    // What is written after a spread is what counts, as it does on the page.
    reads(["md:p-2"], [`const box = { base: "p-1", md: "p-8" }; ss({ ...box, md: "p-2" });`]);
    // Either one, for all the file says.
    reads(
      ["lg:p-1", "md:p-8"],
      [
        `const sizes = { sm: { lg: "p-1" }, lg: { md: "p-8" } }; ss(sizes[size]);`,
        `const sizes = { sm: { lg: "p-1" }, lg: { md: "p-8" } }; ss(sizes[size as keyof typeof sizes]);`,
        `const a = { lg: "p-1" }, b = { md: "p-8" }; ss(open ? a : b);`,
        `const box = open ? { lg: "p-1" } : { md: "p-8" }; ss(box);`,
        `ss({ sm: { lg: "p-1" }, lg: { md: "p-8" } }[size]);`,
        `const a = { variants: { s: { x: { lg: "p-1" } } } }, b = { base: { md: "p-8" } }; variants(dense ? a : b);`,
        `variants(dense ? { base: { lg: "p-1" } } : { base: { md: "p-8" } });`,
        // Two configs written in the call: only the first one was ever read.
        `variants(dense ? { variants: { s: { x: { lg: "p-1" } } } } : { variants: { s: { x: { md: "p-8" } } } });`,
        `variants({ compound: dense ? [{ class: { lg: "p-1" } }] : [{ class: { md: "p-8" } }] });`,
      ],
    );
  });

  it("is read with what later lines put in it", () => {
    reads(
      ["md:p-8"],
      [
        `const box = { base: "p-1" }; box.md = "p-8"; ss(box);`,
        `const box = {}; box["md"] = "p-8"; ss(box);`,
        `const styles = { card: {} }; styles.card.md = "p-8"; ss(styles.card);`,
        `let box; if (open) box = { md: "p-8" }; ss(box);`,
        `let box: Styles\nif (open) {\n  box = { md: "p-8" }\n}\nss(box)`,
        `let size, box\nbox = { md: "p-8" }\nss(box)`,
        `let box; box ??= { md: "p-8" }; ss(box);`,
        `let box = {}; const set = () => { box = { md: "p-8" }; }; ss(box);`,
        // Of a parameter too, and of a function.
        `function f(box) { box = { ...box, md: "p-8" }; return ss(box); }`,
        `function f(box) { box.md = "p-8"; return ss(box); }`,
        `const f = ({ box }) => { box ??= { md: "p-8" }; return ss(box); };`,
        `function Card() { return ss(Card.box); }\nCard.box = { md: "p-8" };`,
      ],
    );
    reads(["lg:p-1", "md:p-8"], [`let box = { lg: "p-1" }; box = { md: "p-8" }; ss(box);`]);
    // All there is of it is in view, so there is nothing to report under a prefix.
    reads(
      ["md:hover:p-8"],
      [`function Card() {}\nCard.hov = { hover: "p-8" };\nss({ md: Card.hov });`],
    );
    // Set on a line of its own, `slots` still says how the options are to be read.
    reads(
      ["md:p-8"],
      [
        `const config = { variants: { size: { lg: { root: { md: "p-8" } } } } };
         config.slots = { root: "p-1" };
         variants(config);`,
      ],
    );
  });

  it("is read in the files that are not JavaScript all through", () => {
    reads(
      ["md:p-8"],
      [
        `<script setup lang="ts">\nconst box = { md: "p-8" };\n</script>\n` +
          `<template><p>It's a (box) :)</p><div :class="ss(box, 'p-1')" /></template>`,
        // `setup()` hands it to a template that stands outside it.
        `<template><div :class="ss(box)" /></template>\n<script>\n` +
          `export default { setup() { const box = { md: "p-8" }; return { ss, box }; } };\n</script>`,
        `<script>\n  $: box = open ? { md: "p-8" } : {};\n</script>\n<div class={ss(box)} />`,
        `{#if open}\n  {@const box = { md: "p-8" }}\n  <div class={ss(box)} />\n{/if}`,
        `---\nconst box = { md: "p-8" };\n---\n<p>Don't</p>\n<div class={ss(box)} />`,
      ],
    );
  });

  it("builds the same class through another helper around it", () => {
    expect(classes(`const box = { md: "p-8" }; on("hover", ss(box));`)).toContain("hover:md:p-8");
    expect(classes(`const box = { md: on("hover", "p-8") }; ss(box);`)).toContain("md:hover:p-8");
  });
});

describe("a name that is not that map", () => {
  // Read by mistake, each of these is `primary:bg-blue-600`, and a failed build.
  const lookup = `const box = { primary: "bg-blue-600" };`;

  it("is a parameter of the same name", () => {
    reads(
      [],
      [
        `${lookup} const f = (box) => ss(box);`,
        `${lookup} const f = box => ss(box);`,
        `${lookup} const f = async (box: Styles) => ss(box);`,
        `${lookup} const f = ({ box }: Props) => ss(box);`,
        `${lookup} const f = ({ styles: { box }, ...rest }) => ss(box);`,
        `${lookup} const f = ([first, box]) => ss(box);`,
        `${lookup} const f = (size, ...box) => ss(...box);`,
        `${lookup} const f = (size: number) => (box: Styles) => ss(box);`,
        `${lookup} const f = () => { return (box: Styles) => ss(box); };`,
        `${lookup} function f(size: number, box: Styles): string { return ss(box); }`,
        `${lookup} function f<T extends Styles>(box: T): string { return ss(box); }`,
        `${lookup} function f(box: Styles): (more: string) => string { return (more) => ss(box, more); }`,
        `${lookup} const o = { f(box) { return ss(box); } };`,
        `${lookup} class C { constructor(private box: Styles) { ss(box); } }`,
        `${lookup} const list = maps.map((box) => <li>Yes, {ss(box)}</li>);`,
      ],
    );
  });

  it("is a variable of the block it is used in", () => {
    reads(
      [],
      [
        `${lookup} function f() { const box = make(); return ss(box); }`,
        `${lookup} for (const box of maps) ss(box);`,
        `${lookup} for (const box of maps) { ss(box); }`,
        `${lookup}\nfor (const box of maps)\n  for (const size of sizes)\n    if (size) ss(box);`,
        `${lookup} try { f(); } catch (box) { ss(box); }`,
        `${lookup} function f() { function box() {} return ss(box()); }`,
        `${lookup} function f() { const { box } = props; return ss(box); }`,
        `${lookup} function f() { const open = true, { box } = props; return ss(open && box); }`,
        `${lookup} function f() { const [on, set] = useState(false), { box } = useTheme(); return ss(box); }`,
        `${lookup} function f() { const a = 1, [box] = useState(); return ss(box); }`,
        `${lookup} for (let i = 0, { box } = props; i < 1; i += 1) ss(box);`,
        `${lookup} function f() { if (open) { var box = make(); } return ss(box); }`,
        `${lookup}\n<li v-for="(box, i) in boxes" :class="ss(box)" />`,
        `${lookup}\n{#each boxes as box, i (i)}\n  <div class={ss(box)} />\n{/each}`,
      ],
    );
    // And the other way about: the block's own is not what the rest of the file means.
    reads(
      ["md:p-8"],
      [
        `const box = { md: "p-8" }; { const box = { primary: "bg-blue-600" }; } ss(box);`,
        `const box = { md: "p-8" };\nfor (const box of list) if (box) f(box);\nss(box);`,
        `const box = { md: "p-8" }; const f = ({ box = { primary: "bg-blue-600" } }) => box; ss(box);`,
        `function f() { const box = { primary: "bg-blue-600" }; return box; }
         function g() { const box = { md: "p-8" }; return ss(box); }`,
        `function f() { var box = { primary: "bg-blue-600" }; return box; }
         function g() { if (open) { var box = { md: "p-8" }; } return ss(box); }`,
        `var box = { md: "p-8" }; function f(): { a: string } { var box = { primary: "bg-blue-600" }; } ss(box);`,
      ],
    );
  });

  it("is not declared by the last branch of a ternary", () => {
    // Its `:` stands in a pattern as a key's does, and `card` is no name of that pattern.
    reads(
      ["md:p-8"],
      [
        `const card = { md: "p-8" };
         function f(props) { const { tone = props.dark ? "p-1" : card } = props; return ss(card, tone); }`,
        `const card = { md: "p-8" }; const f = ({ tone = dark ? "p-1" : card }) => ss(card, tone);`,
        `const card = { md: "p-8" }; const f = ({ tone = dark ? "p-1" : { card } }) => ss(card);`,
        `const card = { md: "p-8" }; const f = ([tone = dark ? "p-1" : card]) => ss(card);`,
        `const card = { md: "p-8" }; const { a: { tone = dark ? "p-1" : card } } = props; ss(card);`,
      ],
    );
    // The names beside it still are.
    reads(
      [],
      [
        `${lookup} const f = ({ tone = dark ? "p-1" : plain, box }) => ss(box, tone);`,
        `${lookup} const f = ({ tone = dark ? "p-1" : plain, own: box }) => ss(box, tone);`,
        `${lookup} const f = ({ tone: box = dark ? "p-1" : undefined }) => ss(box);`,
        `${lookup} const f = ({ "my-box": box, [key]: tone }) => ss(box, tone);`,
      ],
    );
  });

  it("is at another place of the list it is taken from", () => {
    const look = `{ primary: "bg-blue-600" }`;
    reads(
      ["md:p-8"],
      [
        `const list = [{ md: "p-8" }, ${look}]; ss(list[0]);`,
        `const list = [${look}, { md: "p-8" },]; ss(list[1]);`,
        `const list = [, { md: "p-8" }, ${look}]; ss(list[1]);`,
        `const list = [{ md: "p-8" }, ...more, ${look}]; ss(list[0]);`,
        `const steps = { 0: { md: "p-8" }, 1: ${look} }; ss(steps[0]);`,
        `const [box, look] = [{ md: "p-8" }, ${look}]; ss(box);`,
        `const [, box] = [${look}, { md: "p-8" }]; ss(box);`,
        `const [a = new Map<Key, string>(), box] = [${look}, { md: "p-8" }]; ss(box);`,
        `const { list: [, { box }] } = { list: [{ box: ${look} }, { box: { md: "p-8" } }] }; ss(box);`,
        `const f = ([box, look] = [{ md: "p-8" }, ${look}]) => ss(box);`,
      ],
    );
    // Beside a function, as a state and what sets it are, the map is still all there is.
    reads(
      ["lg:md:p-8"],
      [`const [box, setBox] = [{ md: "p-8" }, () => {}]; ss({ lg: { ...box } });`],
    );
    // Any of them, where nothing says which: a spread moves what stands after it.
    reads(
      ["lg:p-1", "md:p-8"],
      [
        `const list = [{ lg: "p-1" }, { md: "p-8" }]; ss(list[i]);`,
        `const list = [...more, { lg: "p-1" }, { md: "p-8" }]; ss(list[0]);`,
        `const more = [{ md: "p-8" }], list = [...more, { lg: "p-1" }]; ss(list[0]);`,
      ],
    );
    // A line that fills a place in it makes no `0:md:p-8`.
    reads([], [`const list = [{ base: "p-1" }]; list[0] = { md: "p-8" }; ss(list);`]);
  });

  it("is a method's parameter, and not the argument of a call with a block below it", () => {
    reads(
      ["md:p-8"],
      [
        `const box = { md: "p-8" }\nss(box)\n{\n  f()\n}`,
        `function f() {\n  const box = { md: "p-8" }\n  ss(box)\n  {\n    g()\n  }\n}`,
      ],
    );
    reads(
      [],
      [
        `${lookup} class C {\n  f(box)\n  {\n    return ss(box)\n  }\n}`,
        `${lookup} class C extends Base<{ a: 1 }> {\n  f(box)\n  {\n    return ss(box)\n  }\n}`,
        `${lookup} const o = {\n  f(box)\n  {\n    return ss(box)\n  }\n}`,
        `${lookup} function f(box)\n{\n  return ss(box)\n}`,
      ],
    );
  });

  it("is a member, a key, an attribute or a type that shares it", () => {
    reads([], [`${lookup} ss(props.box);`, `${lookup} ss({ base: styles.box });`]);
    reads(
      ["md:p-8"],
      [
        `const box = { md: "p-8" }; props.box = { primary: "bg-blue-600" }; ss(box);`,
        `const box = { md: "p-8" }; const card = { box: { primary: "bg-blue-600" } }; ss(box);`,
        `let box = { md: "p-8" }; const a = <Card box={{ primary: "bg-blue-600" }} />; ss(box);`,
        `let box = { md: "p-8" }; class C { box = { primary: "bg-blue-600" }; } ss(box);`,
        `let box = { md: "p-8" }; class Subclass extends C<{ a: 1 }> { box = { primary: "bg-blue-600" }; } ss(box);`,
        `let box = { md: "p-8" }; class C { #box = {}; f() { this.#box = { primary: "bg-blue-600" }; } } ss(box);`,
        `const box = { md: "p-8" }; interface Props { box: string; other(box: string): void } ss(box);`,
        `const box = { md: "p-8" }; type Box = typeof box; ss(box);`,
        `const box = { md: "p-8" }; // const box = { primary: "bg-blue-600" };\nss(box);`,
        `const box = { md: "p-8" }; const s = "const box = { primary: 'bg-blue-600' };"; ss(box);`,
      ],
    );
  });

  it("still finds the map a parameter chooses from", () => {
    // `typeof sizes` in the list of parameters is a type, and declares nothing.
    reads(
      ["md:p-8"],
      [
        `const sizes = { lg: { md: "p-8" } }; const f = (size: keyof typeof sizes) => ss(sizes[size]);`,
        `const sizes = { lg: { md: "p-8" } };
         function Card({ size }: { size: keyof typeof sizes }) { return ss(sizes[size]); }`,
      ],
    );
    // None of these is a function: the `:` after the call is no return type.
    reads(
      ["md:p-8"],
      [
        `const box = { md: "p-8" }; const f = open ? ss(box) : (x) => x;`,
        `const box = { md: "p-8" }; const f = open ? on && ss(box) : (x) => x;`,
        `const box = { md: "p-8" }; f(open ? big ? on && ss(box) : "p-1" : { a: on });`,
        `const box = { md: "p-8" }; const o = { a: open ? on && ss(box) : big ? b : { c: 1 } };`,
        `const box = { md: "p-8" }; const f = open ? on && ss(box) : big ? b : function () { return 1; };`,
        `const box = { md: "p-8" }; switch (true) { case ss(box): { break; } case on: { break; } }`,
      ],
    );
    // Here it is, with a `?` and a `:` of the type's own.
    reads(
      [],
      [
        `${lookup} function f<T>(box: T): T extends string ? A : B { return ss(box); }`,
        `${lookup} class C { f<T>(box: T): T extends string ? A : { b: T } { return ss(box); } }`,
      ],
    );
  });

  it("is given to a function that only shares a helper's name", () => {
    // Read as a class map, each is `visibility:visible`: a class with no rule, for which
    // `check` fails a build that works.
    reads(
      [],
      [
        `const query = { visibility: "visible" }; client.variants(query);`,
        `const query = { visibility: "visible" }; await this.shop.variants(query);`,
        `const query = { visibility: "visible" }; $(table).responsive("fast", query);`,
        `import { shop } from "@/lib/shop"; const query = { visibility: "visible" }; shop.variants(query);`,
        `function f(variants, query = { visibility: "visible" }) { function variants(q) {} variants(query); }`,
        `const box = { visibility: "visible" }; { const responsive = (base, styles) => styles; responsive("", box); }`,
        `const box = { visibility: "visible" }; const variants = <T,>(list: T) => list; variants(box);`,
        `const box = { visibility: "visible" }; const variants = ((list) => list); variants(box);`,
        `const box = { visibility: "visible" }; const variants = (list: Fade, done: () => void) => list; variants(box);`,
        // Its definition is no call of it.
        `const query = { visibility: "visible" }; class Shop { variants(query) { return go(query); } }`,
      ],
    );
    // A minified bundle, which names one of its functions so sooner or later.
    expect(extractClasses(`function ss(e){return e}var t={position:"absolute"};ss(t);`)).toEqual(
      [],
    );
    expect(extractClasses(`const a=1,ss=e=>e,t={position:"absolute"};ss(t);`)).toEqual([]);
    // These can be tailess's, by the whole module or by a name nothing else has.
    reads(
      ["md:p-8"],
      [
        `import * as t from "tailess"; const config = { base: { md: "p-8" } }; t.variants(config);`,
        `const t = require("tailess"); const box = { md: "p-8" }; t.responsive("p-1", box);`,
        `import * as ui from "@/lib/ui"; const config = { base: { md: "p-8" } }; ui.variants(config);`,
        `const box = { md: "p-8" }; this.ss(box);`,
        `const box = { md: "p-8" }; const card = styled(({ ss }) => ss(box));`,
        // One of the same name inside another function is not the one called here.
        `const box = { md: "p-8" }; function f() { const ss = (x) => x; return ss(1); } ss(box);`,
        `const box = { md: "p-8" }; function f() { function variants(x) {} } variants(box);`,
        `const box = { md: "p-8" }; class Card { ss(map) { return map; } render() { return ss(box); } }`,
      ],
    );
  });

  it("stops being that map once it is one of its members", () => {
    // From the second line on `tone` is a string or a map, and no longer the map of them.
    reads([], [`let tone = { primary: { md: "p-8" } }; tone = tone[name]; ss(tone);`]);
  });
});

describe("a map in a variable, with a part the scanner cannot read", () => {
  it("is reported for a class it cannot read under a prefix, as one in the call is", () => {
    for (const code of [
      `const size = "p-8"; ss({ md: size });`,
      `const size = "p-8"; const box = { md: size }; ss(box);`,
      `const md = "p-8"; const box = { base: "p-1", md }; ss(box);`,
      `const size = "p-8"; const lg = { md: size }; variants({ variants: { size: { lg } } });`,
      `const size = "p-8"; const slots = { root: { md: size } }; variants({ slots });`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
  });

  it("is reported for anything it cannot read under a prefix", () => {
    // Under a prefix nothing is found by Tailwind itself, whatever it turns out to be.
    for (const code of [
      `const f = (box) => ss({ md: box });`,
      `const f = (box) => ss({ md: { ...box } });`,
      `const box = make(); ss({ md: box });`,
      `ss({ md: { [key]: "p-8" } });`,
      `const box = { hover: "p-1" }; Object.assign(box, more); ss({ md: box });`,
      `const box = { hover: "p-1" }; box[key] = "p-8"; ss({ md: box });`,
      `let box = { hover: "p-1" }; box = make(); ss({ md: box });`,
      `const list = [{ hover: "p-1" }]; list.push(more); ss({ md: list[0] });`,
      `const list = [{ hover: "p-1" }]; list[0] = more; ss({ md: list[0] });`,
      `const f = ({ box = { hover: "p-1" } }) => ss({ md: box });`,
      `const styles = { get card() { return make(); }, box: {} }; ss({ md: styles.card });`,
      // The map in one branch used to vouch for the other.
      `ss({ md: open ? { hover: "p-2" } : size });`,
      `const box = { hover: "p-2" }; ss({ md: open ? box : size });`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
  });

  it("is reported for a dictionary's keys it cannot read, in any helper", () => {
    // `on("hover", flags)` was, and the same flags spread into an object were not.
    for (const code of [
      `const flags = { underline: true }; on("hover", flags);`,
      `const flags = { underline: true }; on("hover", { ...flags });`,
      `on("hover", { [name]: true });`,
      `ss({ md: ["p-1", { ...flags }] });`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
    // These hold theirs, and each is enumerated.
    for (const code of [
      `on("hover", { ["underline"]: true });`,
      `on("hover", { [open ? "underline" : "italic"]: true });`,
      `on("hover", { "font-bold": true, ...(open && { underline: true }) });`,
      `ss({ md: ["p-1", { underline: open }] });`,
      `ss({ md: { ...(open && { hover: "p-8" }) } });`,
    ]) {
      expect(classes(code), code).not.toEqual([]);
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("names what it cannot read, and not the whole of a long map", () => {
    const long = Array.from({ length: 12 }, (_, i) => `"nth-${i + 1}": "p-${i}"`).join(", ");
    const [found] = diagnose(
      `${head}let box = { ${long} };\nbox = make();\nss({ md: box });\n`,
      "a.ts",
    );
    expect(found?.message).toContain('the "md" bucket has `make()` in it');
    expect(found?.message).not.toContain("nth-3");
  });

  it("says nothing of a recipe whose slots may be out of sight", () => {
    // `root` is a part's name if they are, and a class under it is Tailwind's own to find.
    const options = `{ variants: { size: { lg: { root: rootLarge } } } }`;
    for (const code of [
      `const config = ${options}; Object.assign(config, { slots }); variants(config);`,
      `const config = ${options}; config[key] = slots; variants(config);`,
      `const inner = ${options}; Object.assign(inner, more); const config = inner; variants(config);`,
      `const f = (card) => { const config = { ...card, ...${options} }; return variants(config); };`,
      `const f = ({ config = ${options} }) => variants(config);`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });
});

/**
 * What still builds a class nobody enumerated without a word: the shapes the README and
 * `AGENTS.md` name. Each looks the same as code that works — `ss({ … }, className)` is how
 * a component takes its caller's class, `ss(styles.root)` a CSS module's — so a report here
 * would fire on that. A change that starts to read one belongs in those lists too.
 */
describe("what cannot be told from working code", () => {
  it("is neither read nor reported", () => {
    reads(
      [],
      [
        `const f = (box) => ss(box);`,
        `const f = ({ className, styles }) => ss(styles.root, className);`,
        `const f = (box) => ss({ ...box });`,
        `items.map((item) => ss(item.classes));`,
        `ss(makeBox());`,
        `const box = useMemo(() => ({ md: "p-8" }), []); ss(box);`,
        `const box = ref({ md: "p-8" }); ss(box.value);`,
        `ss({ [key]: "p-8" });`,
        `ss(this.box);`,
        `import { box } from "some-package"; ss(box);`,
        `const recipe = (config) => variants(config);`,
      ],
    );
    // The known part of one is read all the same.
    reads(
      ["md:p-8"],
      [
        `const box = { md: "p-8" }; Object.assign(box, more); ss(box);`,
        `const box = { md: "p-8" }; box[key] = "p-9"; ss(box);`,
        `let box = { md: "p-8" }; ({ box } = more); ss(box);`,
        `const f = (box) => ss({ ...box, md: "p-8" });`,
        `const f = ({ box = { md: "p-8" } }) => ss(box);`,
      ],
    );
  });

  it("leaves alone what works without any of this", () => {
    // Tailwind finds an unprefixed literal wherever it is, so none of these needs a word.
    reads(
      [],
      [
        `const box = { base: "p-4" }; ss(box);`,
        `const base = "p-4"; ss(base);`,
        `const sizes = { sm: "p-2", md: "p-4", lg: "p-8" }; ss(sizes[size]);`,
        `const sizes = { sm: "p-2", md: "p-4", lg: "p-8" }; ss({ base: sizes[size] });`,
        `const sizes = { sm: "p-2", md: "p-4", lg: "p-8" }; variants({ variants: { size: sizes } });`,
        `import styles from "./card.module.css"; ss(styles.root);`,
        `const list = ["p-1", "p-2"]; ss(list);`,
        `const card = variants({ base: "p-1" }); ss(card(), "p-2");`,
        // A function is dropped by a class value, and so is one held in a map.
        `const box = { base: "p-4", md: () => "p-8", size() { return "p-1"; } }; ss(box);`,
        `const box = (open) => open && { primary: "bg-blue-600" }; ss(box);`,
      ],
    );
  });
});

describe("a file nobody wrote by hand", () => {
  it("is read to the end, however its names lead to each other", () => {
    for (const code of [
      `const a = b, b = a; ss(a, b);`,
      `const box = { ...box, md: "p-8" }; ss(box, { ...box });`,
      `const a = { ...b, md: "p-8" }, b = { ...a }; ss(a, b);`,
      `const list = [{ md: "p-8" }]; list.push(list); const more = [...more, ...list]; ss(more);`,
      `const box = { md: ss(box), lg: { md: box } }; ss(box);`,
    ]) {
      expect(() => classes(code), code).not.toThrow();
      expect(() => kinds(code), code).not.toThrow();
    }
  });

  it("does not grow without end, or overflow", () => {
    const doubling = Array.from(
      { length: 40 },
      (_, i) => `const a${i + 1} = { md: a${i}, lg: a${i} };`,
    );
    // Each of these runs out of stack before 3,500. Deeper only makes the test slower.
    const deep = 5_000;
    const chain = Array.from({ length: deep }, (_, i) => `const b${i + 1} = b${i};`);
    for (const code of [
      `const a0 = { md: "p-8" };\n${doubling.join("\n")}\nss(a40);`,
      `const b0 = { md: "p-8" };\n${chain.join("\n")}\nss(b${deep});`,
      `const box = ${"(".repeat(deep)}{ md: "p-8" }${")".repeat(deep)}; ss(box);`,
      `const box = { md: "p-8" }${"!".repeat(deep)}; ss(box);`,
    ]) {
      expect(() => classes(code)).not.toThrow();
    }
    // What stops it is the one call: the others of that file are read as they are written.
    expect(
      classes(`const b0 = {};\n${chain.join("\n")}\nss(b${deep});\nss({ md: "p-8" });`),
    ).toEqual(["md:p-8"]);
  });

  it("still has its names followed in every call but the one that goes too deep", () => {
    const deep = `${"[".repeat(10_000)}size${"]".repeat(10_000)}`;
    expect(classes(`const box = { md: "p-8" };\nss({ lg: ${deep} });\nss(box);`)).toEqual([
      "md:p-8",
    ]);
  });

  it("is read in a time that follows its size", () => {
    // The best of three, since a busy machine can stop for a second in any of them.
    const timed = (body: (i: number) => string): number => {
      const file = Array.from({ length: 1_000 }, (_, i) => `function f${i}(size) { ${body(i)} }`);
      const code = `const styles = { a: { lg: "p-1" }, b: { lg: f1 } };\n${file.join("\n")}`;
      const times = [1, 2, 3].map(() => {
        const started = performance.now();
        expect(classes(code)).toHaveLength(1_001);
        return performance.now() - started;
      });
      return Math.min(...times);
    };
    // Beside the same calls with each map written in them, since a slow machine misses any
    // limit in seconds. Following the names takes 3 to 7 times as long, and took over 100
    // times when every use of a name looked for it in the file again.
    const written = timed((i) => `return ss({ md: "p-${i}" }, { lg: "p-1" });`);
    const named = timed((i) => `const box = { md: "p-${i}" }; return ss(box, styles[size]);`);
    expect(named / written).toBeLessThan(40);
  });
});

describe("a map in a file that is not all code", () => {
  // `src/*` in the text of a page opens no comment, and a lone backtick no template. Read as
  // one, each hid every declaration below it: no class on the list, and nothing said.
  const box = `const box = { md: "p-8" };`;

  it("is found below text that looks like a comment", () => {
    for (const text of ["src/*", "a ` b", "http://x.io", "it's 1) :("]) {
      for (const [file, code] of [
        ["a.tsx", `${head}const A = () => <p>${text}</p>; ${box}\nss(box);`],
        [
          "a.vue",
          `<template><p>${text}</p><b :class="ss(box)" /></template>\n` +
            `<script setup>\n${head}${box}\n</script>`,
        ],
        ["a.svelte", `<p>${text}</p><b class={ss(box)} />\n<script>\n${head}${box}\n</script>`],
        ["a.astro", `---\n${head}${box}\n---\n<p>${text} <b class={ss(box)} /></p>`],
      ] as const) {
        expect(classesIn(sourceOf(code, file)), code).toEqual(["md:p-8"]);
        expect(diagnose(code, file), code).toEqual([]);
      }
    }
  });

  it("is found past a bracket in the text that has no partner", () => {
    reads(
      ["md:p-8"],
      [
        // It ends with the block it is in, and so does that block: this `box` is the last one.
        `const A = () => { const box = { md: "p-1" }; return <p>:(</p>; }; ${box} <p className={ss(box)} />;`,
        `const a = () => { return <p>:(</p>; }, box = { md: "p-8" }; <p className={ss(box)} />;`,
        `function A() { const a = <p>:)</p>, box = { md: "p-8" }; return <p className={ss(box)} />; }`,
      ],
    );
  });

  it("is none in a comment", () => {
    for (const [file, code] of [
      ["a.tsx", `${head}const A = <p>http://x.io</p>; // ${box}\nss(box);`],
      ["a.vue", `<!-- ${box} -->\n<script setup>\n${head}/* ${box} */ ss(box);\n</script>`],
    ] as const) {
      expect(classesIn(sourceOf(code, file)), code).toEqual([]);
    }
  });
});
