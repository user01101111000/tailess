import { describe, expect, it } from "vitest";
import {
  atRulesIn,
  importRulesIn,
  isReference,
  withoutComments,
  withoutText,
} from "../../src/integration/css.js";

describe("withoutComments", () => {
  it("knows a comment from the text of a string, whichever opens first", () => {
    expect(withoutComments(`a /* "b" */ c`)).toBe("a   c");
    expect(withoutComments(`@source "../ui/*.tsx"; /* x */ b`)).toBe(`@source "../ui/*.tsx";   b`);
    expect(withoutComments(`content: "a\\"/* b"; /* c */`)).toBe(`content: "a\\"/* b";  `);
    // An apostrophe in a comment opens no string, and one that ends with its line is no string.
    expect(withoutComments(`/* it's */ a { b: 'c' }`)).toBe("  a { b: 'c' }");
    expect(withoutComments(`a: it's\n/* b */ c`)).toBe("a: it's\n  c");
    // One that is never closed goes on to the end.
    expect(withoutComments("a /* b")).toBe("a  ");
  });

  it("takes the strings too, for whoever reads what is left as declarations", () => {
    expect(withoutText(`a: "/*"; b: 'x\\'y'; /* c */ d`)).toBe("a:  ; b:  ;   d");
  });
});

describe("atRulesIn", () => {
  it("reads each with what stands before its end or its block, in order", () => {
    const css = `@charset "utf-8";@layer a, b;
      @media (width > 40rem) { @import "a;{b}.css" layer(x) screen; }
      @CONFIG "./c.js";`;
    expect(atRulesIn(css)).toEqual([
      { name: "charset", params: '"utf-8"' },
      { name: "layer", params: "a, b" },
      { name: "media", params: "(width > 40rem)" },
      { name: "import", params: '"a;{b}.css" layer(x) screen' },
      { name: "CONFIG", params: '"./c.js"' },
    ]);
  });

  it("finds none in a comment or in a string", () => {
    const css = `/* @import "a"; */ .b { content: "@import 'c';" } a[href="@import"] { top: 0 }`;
    expect(atRulesIn(css)).toEqual([]);
  });

  it("reads a stylesheet with a font of 16 MB in it", () => {
    // Fonts of that size are Chinese, Japanese and Korean ones. The stack ran out on the string.
    const font = `@font-face { src: url("data:font/woff2;base64,${"A".repeat(16 << 20)}") }`;
    const css = `@import "tailwindcss" prefix(tw);\n${font}\n/* end */`;
    expect(atRulesIn(css).map(({ name }) => name)).toEqual(["import", "font-face"]);
    expect(withoutText(css).length).toBeLessThan(200);
  });
});

describe("importRulesIn", () => {
  it("reads every form of one, with its options", () => {
    const css = `
      @import "tailwindcss";
      @import 'it"s.css';
      @import url("b.css") screen;
      @import url( 'c.css' );
      @IMPORT "d.css" layer(base) prefix(tw);
      @import"e.css";
      @import /* why */ "f.css"
    `;
    expect(importRulesIn(css)).toEqual([
      { specifier: "tailwindcss", options: "" },
      { specifier: 'it"s.css', options: "" },
      { specifier: "b.css", options: "screen" },
      { specifier: "c.css", options: "" },
      { specifier: "d.css", options: "layer(base) prefix(tw)" },
      { specifier: "e.css", options: "" },
      { specifier: "f.css", options: "" },
    ]);
  });

  it("leaves out a path with no quotes, which Tailwind does not read either", () => {
    const css = "@import url(https://fonts.example.com/css2?family=Inter);";
    expect(importRulesIn(css)).toEqual([]);
  });
});

describe("isReference", () => {
  it("is told by the word alone", () => {
    expect(isReference("reference")).toBe(true);
    expect(isReference("layer(x) reference prefix(tw)")).toBe(true);
    expect(isReference("layer(reference)")).toBe(false);
    expect(isReference("prefix(tw)")).toBe(false);
    expect(isReference("")).toBe(false);
  });
});
