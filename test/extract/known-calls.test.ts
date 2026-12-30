import { describe, expect, it } from "vitest";
import { knownCalls } from "../../src/extract/diagnose.js";
import { runningCode } from "../../src/extract/language.js";
import { scanCalls } from "../../src/extract/scan.js";

/**
 * Whose a call is, for the gate. `check` answers for every class tailess builds, whatever
 * its variant, so a call taken for another library's hides a misspelled key, and one taken
 * for tailess's fails a build over code that works. The second is the worse mistake, and
 * the names are everybody's: `on`, `data`, `group`, `has`, `variants`, `container`.
 */

/** The calls of `code` known to be tailess's, in a project where `./ui` hands it on. */
function known(code: string, file = "src/App.tsx"): string[] {
  const counts = knownCalls(code, file, (specifier) => specifier === "./ui");
  return scanCalls(runningCode(code, file))
    .filter(counts)
    .map(({ receiver, name }) => (receiver === "" ? name : `${receiver}.${name}`));
}

describe("a call that is tailess's", () => {
  it.each([
    ["a named import", `import { cn, on, ss } from "tailess";\nss(on("a", "b"));`, ["ss", "on"]],
    ["a namespace import", `import * as t from "tailess";\nt.ss({});`, ["t.ss"]],
    ["a require", `const { ss } = require("tailess");\nss({});`, ["ss"]],
    ["a required namespace", `const t = require("tailess");\nt.ss({});`, ["t.ss"]],
    ["an awaited import", `const { ss } = await import("tailess");\nss({});`, ["ss"]],
    ["the project's barrel", `import { ss } from "./ui";\nss({});`, ["ss"]],
    ["a barrel imported whole", `import * as ui from "./ui";\nui.ss({});`, ["ui.ss"]],
  ])("through %s", (_, code, calls) => {
    expect(known(code)).toEqual(calls);
  });

  it("under a name the file never mentions otherwise, which is auto-import", () => {
    expect(known(`export const A = () => <b className={ss({ md: "p-4" })} />;`)).toEqual(["ss"]);
    // Each of these is a call and gives the name no meaning, whatever stands around it.
    expect(known(`const c = open ?\n  on("a", "b")\n  : on("c", "d");`)).toEqual(["on", "on"]);
    expect(known(`if (on("a", "b")) {\n  on("c", "d")\n}\n[on("e", "f")];`)).toHaveLength(3);
    expect(known(`socket.on = noop;\nlisten({ "on": 1 });\non("a", "b");`)).toEqual(["on"]);
  });

  it("in a template whose text and attributes use the same words", () => {
    const vue =
      `<script setup>\nconst open = ref(false)\n</script>\n<template>\n` +
      `  <p>Data has a group on it, on (or off), until it is turned on.</p>\n` +
      `  <path data="x" group='y' :on="z" />\n` +
      `  <b :class="[on('a', 'b'), data('c', 'd', 'e'), group('f', 'g', 'h')]" />\n</template>\n`;
    // The first is the text's "on (or off)", which reads as a call and builds nothing.
    expect(known(vue, "src/App.vue")).toEqual(["on", "on", "data", "group"]);
  });
});

describe("a call that is not", () => {
  it("reached through anything else", () => {
    const code =
      `import { ss } from "tailess";\nimport * as d3 from "d3";\n` +
      `client.variants({}); $(el).on("a", "b"); items[0].group("a", "b", "c"); this.on("a", "b");\n` +
      `api?.group("a", "b", "c"); a.b.ss({}); d3.group("a", "b", "c");`;
    expect(known(code)).toEqual([]);
  });

  it.each([
    ["another package", `import { on } from "solid-js";`],
    ["another package, on several lines", `import {\n  batch,\n  on,\n} from "solid-js";`],
    ["another package's default", `import on from "lodash/on";`],
    ["a default beside names", `import on, { off } from "./dom";`],
    ["a rename", `import { listen as on } from "./dom";`],
    ["a rename of a helper", `import { ss as on } from "./ui";`],
    ["a function", `function on(a, b) {}`],
    ["an exported function", `export default async function on(a, b) {}`],
    ["a generator", `function* on(a, b) {}`],
    ["a constant", `const on = (a, b) => a;`],
    ["a typed constant", `const on: Listen = listen;`],
    ["a later one of several", `let a = 1, on = listen;`],
    ["a minified one", `var e=1,on=c(5);`],
    ["a destructured one", `const { off, on } = mitt();`],
    ["a renamed one", `const { listen: on = noop } = props;`],
    ["one from a list", `const [state, on] = useBus();`],
    ["the rest", `const { a, ...on } = props;`],
    ["a parameter", `export const f = (on) => {};`],
    ["a parameter without parentheses", `export const f = on => {};`],
    ["a typed parameter", `export function f(el: Element, on?: Listen) {}`],
    ["a parameter with a default", `export function f(el, on = noop) {}`],
    ["a destructured parameter", `export function Row({ item, on }) {}`],
    ["a method, as a template sees one", `export default { methods: { on(a, b) { go(a); } } };`],
    [
      "a method that is typed",
      `export default { methods: {\n  async on(a: string): Promise<void> {} } };`,
    ],
    ["a property", `export default { methods: { on: debounce(go) } };`],
    ["a prop's type", `defineProps<{ on: (a: string, b: string) => void }>();`],
  ])("under a name that is the file's own: %s", (_, code) => {
    expect(known(`${code}\non("toggle", "hidden");`)).toEqual([]);
    // Beside tailess's own names it is the file's all the same.
    const beside = `import { ss } from "tailess";\n${code}\non("toggle", "hidden"); ss({});`;
    expect(known(beside)).toEqual(["ss"]);
  });

  it("that does not run", () => {
    const code = `import { ss } from "tailess";\n// ss({ mdd: "p-4" })\n/** on("a", "b") */\n`;
    expect(known(code)).toEqual([]);
    expect(known("Like `on('a', 'b')`:\n\n```js\non('a', 'b');\n```\n", "docs.mdx")).toEqual([]);
  });

  it("where a bare name can be a global, or a minifier's", () => {
    // The function is in `bus.js`, which the page loads first.
    expect(known(`on("menu", "hidden");`, "public/menu.js")).toEqual([]);
    expect(known(`export const a = on("b", "c");`, "src/menu.js")).toEqual(["on"]);
    expect(known(`import"./x.css";on("b", "c");`, "src/menu.js")).toEqual(["on"]);
    expect(known(`<b onclick="on('menu', 'hidden')">x</b>`, "index.html")).toEqual([]);
    expect(known(`Call on('menu', 'hidden') first.`, "README.md")).toEqual([]);
    const bundle = `!function(){${"var a=1;".repeat(150)}on("a","hidden")}();`;
    expect(known(bundle, "vendor.js")).toEqual([]);
    const mapped = `on("a", "hidden");\n//# sourceMappingURL=vendor.js.map\n`;
    expect(known(mapped, "vendor.js")).toEqual([]);
    // An import says whose it is there too.
    const page = `<script type="module">\nimport { ss } from "tailess";\nss({});\n</script>`;
    expect(known(page, "index.html")).toEqual(["ss"]);
  });

  it("reads a long file as quickly as a short one", () => {
    // Blanked, a long comment is a run of spaces under every line of it.
    const comment = `/*\n${"  a line of a comment that goes on\n".repeat(20_000)}*/\n`;
    const started = performance.now();
    expect(known(`${comment}ss({ mdd: "p-4" });`)).toEqual(["ss"]);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
