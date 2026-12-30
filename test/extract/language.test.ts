import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { inertCode, maskFile, runningCode } from "../../src/extract/language.js";

/**
 * What is a comment, in each language a file can be written in. Every line here was settled
 * by that language's own compiler, and the reader has been run beside the compilers over a
 * few million files made at random.
 *
 * A comment taken for text fails a build over a line that never runs. Text taken for a
 * comment is worse: it hides the call after it, and an unstyled element goes out green.
 */

/** `code` with every stretch that does not run between « and ». */
function marked(code: string, file: string): string {
  const inert = inertCode(code, file);
  let out = "";
  for (let i = 0; i <= code.length; i += 1) {
    if (inert[i] === 1 && inert[i - 1] !== 1) out += "«";
    if (inert[i] !== 1 && inert[i - 1] === 1) out += "»";
    out += code[i] ?? "";
  }
  return out;
}

/** With the marks taken out, the reader has to put them back where they were. */
const expectMarks = (file: string, expected: string): void =>
  expect(marked(expected.replace(/[«»]/g, ""), file)).toBe(expected);

describe("elements in a script", () => {
  it.each([
    ["a URL", "<a>http://x.io {a}</a>; «// b»"],
    ["a glob", "<p>src/*.ts {a} and dist/*/x</p>; «/* b */»"],
    ["a lone backtick", "<p>a ` b</p>; «// c»"],
    ["an apostrophe", "<p>it's // a</p>; «// it's»"],
    ["a hole", "<p>one {«/* two */»} three // four {a «// }»\n} // five</p>"],
    ["attributes", `<b\n  «// c»\n  d="//x" «/* e */» f={g «/* h */»}\n  i='/*'>// j</b>`],
    ["an element for a value", "<a b=<i>// c</i> d={<i>/* e</i>}>// f</a>; «// g»"],
    ["a fragment", "<>// a <b /> {«/* c */»} /* </>; «// d»"],
    ["elements in elements", `(<ul>// {a.map((b) => <li c="//">/* {b}</li>)} //</ul>); «// d»`],
    ["an element in a template", "`// $" + "{<b>// a</b>} /*`; «// c»"],
    ["one that takes type arguments", "<List<string> a={1}>// b</List>; «// c»"],
    ["one after return", "return <b>// a</b>; «// c»"],
  ])("knows the text of %s", (_, expected) => {
    expectMarks("a.tsx", expected);
  });

  it.each([
    ["a generic arrow", "const id = <T,>(a: T) => a; «// b»"],
    ["a generic arrow that extends", "const id = <T extends A>(a: T) => a; «// b»"],
    ["a function's type", "type F = <T>(a: T) => T; «// b»"],
    ["a call signature", "interface I { <T>(a: T): T; «/* </U> */» b: 1 }"],
    ["type arguments", "f<A>(a); new Map<string, B>(); «// c»"],
    ["comparisons", "a < b && c > d; e<f; «// g»"],
  ])("does not take %s for one", (_, expected) => {
    expectMarks("a.tsx", expected);
  });

  it("knows there are none in a .ts, where <T> is a type", () => {
    expectMarks("a.ts", "const a = <A>b; «// c»\nconst d = <E>f; «/* </A> */»");
  });

  it("expects them in a .js, whichever it is", () => {
    for (const file of ["a.js", "a.jsx", "a.mjs", "a.cjs"]) expectMarks(file, "<a>//</a>; «// b»");
  });
});

describe("a file whose name does not say what is in it", () => {
  const files = ["", "a.html.erb"];

  it.each([
    [
      "a component",
      `<script setup>\nimport a from "b"; «// c»\n</script>\n<p>// d</p> «<!-- e -->»`,
    ],
    ["a server's page", `<% it's %>\n<a :b="c «/* d */»">http://e</a>\n<script>«// f»\n</script>`],
    ["one that starts otherwise", `{% extends "a" %}\n<p>// it's</p>\n<script>«// b»\n</script>`],
  ])("is a page when a tag comes first: %s", (_, expected) => {
    for (const file of files) expectMarks(file, expected);
  });

  it.each([
    ["a module", `import a from "b"; «// c»\nconst d = () => (\n  <p>// e</p>\n);`],
    ["one line", "ss({ md: a }); «// b»"],
  ])("is a script otherwise: %s", (_, expected) => {
    for (const file of files) expectMarks(file, expected);
  });
});

describe("a page", () => {
  it.each([
    ["text and holes", `<a href="//x">// a {{ b «/* c */» }} /* d</a> «<!-- // e -->»`],
    ["directives", `<a :b="c «/* d */»" @e='f «// g»' v-if="h" title="/* i */">//</a>`],
    ["values without quotes", `<a href=http://x.io :b="c">/*</a>`],
    ["a script", `<p>/*</p>\n<script setup>\nconst a = "<p>"; «// b»\n</script>\n<p>// c</p>`],
    ["a script in TSX", `<script lang="tsx">\nconst a = <b>// c</b>; «// d»\n</script>`],
    ["a stylesheet", "<style scoped>«\n.a { background: url(//x) }\n»</style>// b"],
    ["Pug", `<template lang="pug">\n«  //- b(:class="c")»\n  a http://x.io\n</template>`],
  ])("in Vue: %s", (_, expected) => {
    expectMarks("a.vue", expected);
  });

  it.each([
    ["blocks", "{#if a «/* b */»}// c{:else if d}/* e{/if} // {@html f «/* g */»} //"],
    ["holes", "{«/* a */» b}{\n«// c»\nd} } // e"],
    ["attributes", `<a href="//{b «/* c */»}/*" {...d} «// e»\n f={g «/* h */»}>//</a>`],
    ["a regular expression for a value", `<a b={/c\\/*d/.test(e) ? f : «/* g */» h}>*/</a>`],
    ["a value of several parts", "<a href=/b/{c «/* d */»}/e/>// f"],
  ])("in Svelte: %s", (_, expected) => {
    expectMarks("a.svelte", expected);
  });

  it.each([
    ["the component's script", `---\nconst a = "---"; «// ---»\n---\n<a>// b {c «/* d */»}</a>`],
    ["a rule that opens no script", "---\n// a"],
    ["elements in a hole", "{a && <b>// c <br> /* </b> «// d»\n} // e «<!-- f -->»"],
    ["attributes", `<a «/* b */» c="//d" e=\`//$` + "{f «/* g */»}` h={i «/* j */»}/>// k"],
    ["a script in a hole", "{a && <script>«// it's } <b>»\nb(); «/* { */»</script>} // c"],
  ])("in Astro: %s", (_, expected) => {
    expectMarks("a.astro", expected);
  });

  it("in HTML: handlers, scripts and what Alpine takes", () => {
    expectMarks(
      "a.html",
      `<b onclick="a() «/* b */»" title="// c" x-data="{ d: 1 «/* e */» }">// f</b>\n` +
        "<script>«// g»\n</script>«<!-- h -->»",
    );
  });

  it("in HTML: a template that a script holds", () => {
    expectMarks(
      "a.html",
      `<script type="text/x-template" id="a">\n<a :b="c «/* d */»">http://x.io</a>\n</script>\n` +
        `<script type="text/javascript">«// e»\n</script>`,
    );
  });

  it.each([
    ["text and holes", "See http://x.io {a «/* b */»} and <b c={d «/* e */»}>// f</b>"],
    ["an import", `import a from "b" «// c»\n\n// d\n\nimporting /* e`],
    ["an export", "export const a = () => {\n  «// b»\n\n  return <b>// c</b>;\n}\n\n// d"],
    ["code", "a «`// b`» // c «``d ` e``»\n\n«```ts\nf // g\n```\n»// h"],
    ["an indented line, which is text", "a\n\n    // b {c «/* d */»}"],
  ])("in MDX: %s", (_, expected) => {
    expectMarks("a.mdx", expected);
  });

  it.each([
    ["a span", "a «`b // c`» // d \\` e // f ` g"],
    ["a span over two lines", "a «`b\nc`» d\n\n` e\n\n` f"],
    ["a fence", "«```ts\na // b\n```\n»// c\n«~~~\n```\n~~~\n»// d"],
    ["a fence in a longer one", "«````md\n```\na\n```\n````\n»// b"],
    [
      "a fence in a list and in a quote",
      "1. a\n\n«   ```\n   b\n   ```\n»\n«> ```\n> c\n> ```\n»d",
    ],
    ["a fence nothing closes", "a\n\n«```ts\nb»"],
    ["an indented block", "a // b\n\n«    c // d\n\n\te\n»\nf // g"],
    ["a paragraph's next line", "a\n    b // c"],
    ["a list's own lines", "- a\nb\n\n    c // d\n\n    e // f\n\ng\n\n«    h»"],
    ["metadata", "---\ntitle: it's `a\n---\n\n«`b`» // c"],
    [
      "the markup of a component",
      `<a :b="c «/* d */»">// {{ e «/* f */» }}</a> «<!-- \` -->» «\`g\`»`,
    ],
  ])("in Markdown: %s", (_, expected) => {
    expectMarks("a.md", expected);
  });

  const svelte =
    "<script>\nlet a; «// b»\n</script>\n\n{#if a «/* c */»}\n\n    <b d={a} />// e\n\n{/if}\n\n" +
    "«```\nf\n```\n»";

  it.each([
    [
      "MDX where an import is a line of the text, as in Docusaurus",
      `---\ntitle: a\n---\nimport { a } from "b"; «// c»\n\n<D>\n\n    <b e={a} /> {«/* f */»}// g\n\n</D>`,
    ],
    ["Svelte where a script is not Vue's, as in mdsvex", svelte],
    [
      "Vue where the script says so, and an indented line is code",
      '<script lang="ts" setup>\nlet a; «// b»\n</script>\n\n// {{ a «/* c */» }}\n\n«    a(); // d\n»',
    ],
    [
      "plain Markdown whatever its examples and its sentences say",
      '«```ts\nimport { a } from "b";\n```\n»\n«    <script>\n»\nimport a from there.\n\n«    a(); // b\n»',
    ],
  ])("and a .md is %s", (_, expected) => {
    expectMarks("a.md", expected);
  });

  it("in Markdown with Svelte in it, which has an extension of its own", () => {
    expectMarks("a.svx", svelte);
  });
});

describe("a file nothing can compile", () => {
  it("is read to its end", () => {
    // Each of these sends a reader back to where it was, over and over.
    const code = ["<a>", "<a ", "<a x={", "<a>{<b>", "{", "/*", "<style>", "{{ }", "{/"];
    const lines = ["```\n", "`` ` ", "-  ", "    a\n\n b\n\n", "import a\n", "---\n"];
    for (const piece of [...code, ...lines]) {
      for (const file of ["a.tsx", "a.vue", "a.svelte", "a.astro", "a.mdx", "a.md"]) {
        const text = piece.repeat(200);
        expect(inertCode(text, file), `${piece} in ${file}`).toHaveLength(text.length);
      }
    }
  });

  it("is read no deeper than the stack goes", () => {
    // A `RangeError` here would fail the build of whoever has such a file.
    const pieces = { "<a>{<b>": 2_000, "<a x={": 2_000, ["`$" + "{"]: 6_000 };
    for (const [piece, times] of Object.entries(pieces)) {
      const text = piece.repeat(times);
      expect(inertCode(text, "a.tsx"), piece).toHaveLength(text.length);
    }
  });

  it("keeps what is whole in it", () => {
    expectMarks("a.tsx", `const a = <b>; «// c»\nconst d = "e"; «/* f */»`);
    expectMarks("a.astro", "{a // b <c>// d</c> {e «/* f */»}");
    expectMarks("a.astro", "{<a> && <script>b «// c»\n</script> && <script>}");
  });
});

describe("masking a file", () => {
  it("keeps the text of markup, and blanks in its code what a script's mask would", () => {
    const code = "<a b='c'>it's /* `d` {`e`} {/g/} {'h'} {/* i */}</a>;";
    expect(maskFile(code, "a.tsx")).toBe("<a b='c'>it's /* `d` {` `} {/ /} {'h'} {       }</a>;");
    expect(maskFile(code, "a.tsx", true)).toBe(
      "<a b=' '>it's /* `d` {` `} {/ /} {' '} {       }</a>;",
    );
  });

  it("keeps the code in a template's holes when asked to", () => {
    const code = "`a $" + "{b(`c $" + "{d} /* e */`, 'f')} g`; // h";
    expect(maskFile(code, "a.ts", true).trim()).toMatch(/^` *`;$/);
    expect(maskFile(code, "a.ts", true, true).trim()).toBe("`   {b(`   {d}        `, ' ')}  `;");
  });

  it("keeps every line where it was", () => {
    expect(maskFile("a; /* b\r\nc */\n`d\ne`;", "a.ts")).toBe("a;     \r\n    \n` \n `;");
  });

  it("goes by the kind of file, also for the next one with the same text", () => {
    expect(maskFile("a // b", "a.md")).toBe("a // b");
    expect(maskFile("a // b", "a.ts")).toBe("a     ");
  });

  // The text is held as one byte for each character, or as two where one is not enough.
  it.each([
    ["one byte", "\u00fc\u00ff"],
    ["two bytes", "\u0100\u2028"],
    ["an emoji", "\u{1f600}"],
    ["half an emoji", "\ud83d"],
  ])("blanks what it should and nothing else, with characters of %s", (_, char) => {
    const put = (text: string) =>
      text.replaceAll("#", char).replaceAll("_", " ".repeat(char.length));
    const code = put('a#("#") // #\r\n`# $' + '{b#("#")}`;');
    expect(maskFile(code, "a.ts")).toBe(put('a#("#")    _\r\n`_    _  _   `;'));
    expect(maskFile(code, "a.ts", true, true)).toBe(put('a#("_")    _\r\n`_  {b#("_")}`;'));
    expect(runningCode(code, "a.ts")).toBe(put('a#("#")    _\r\n`# $' + '{b#("#")}`;'));
  });

  it("is done once however often a scan asks, and is not kept after that", async () => {
    const code = "a(); // the only comment";
    const copies = vi.spyOn(Buffer, "from");
    const made = () => copies.mock.calls.filter(([text]) => Object.is(text, code)).length;
    try {
      const first = maskFile(code, "a.ts");
      expect(maskFile(code, "a.ts")).toBe(first);
      expect(made()).toBe(1);
      // The strings are blanked in this one, so it is another text.
      maskFile(code, "a.ts", true);
      expect(made()).toBe(2);
      // On to the next file. A dev server would have the last one in memory all day.
      await Promise.resolve();
      expect(maskFile(code, "a.ts")).toBe(first);
      expect(made()).toBe(3);
    } finally {
      copies.mockRestore();
    }
  });
});

describe("this repository's own scripts", () => {
  /** The comments of a script, as TypeScript finds them between its tokens. */
  function commentsOf(code: string, file: string): Uint8Array {
    const out = new Uint8Array(code.length);
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      const { kind } = node;
      if (kind >= ts.SyntaxKind.FirstJSDocNode && kind <= ts.SyntaxKind.LastJSDocNode) return;
      const children = node.getChildren(source);
      children.forEach(visit);
      if (children.length > 0 || kind === ts.SyntaxKind.JsxText) return;
      const at = node.getFullStart();
      const found = [ts.getTrailingCommentRanges(code, at), ts.getLeadingCommentRanges(code, at)];
      for (const { pos, end } of found.flatMap((ranges) => ranges ?? [])) out.fill(1, pos, end);
    };
    visit(source);
    return out;
  }

  const root = join(import.meta.dirname, "../..");
  const files = ["src", "test", "scripts"].flatMap((folder) =>
    readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(?:m?ts|tsx|mjs)$/.test(name))
      .map((name) => `${folder}/${name.replaceAll("\\", "/")}`),
  );

  it("are there to read", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  // A test for each: a slow machine takes a quarter of a minute over all of them.
  it.each(files)("have the comments TypeScript says they have: %s", (file) => {
    const code = readFileSync(join(root, file), "utf8");
    const theirs = commentsOf(code, file);
    const at = inertCode(code, file).findIndex((flag, i) => flag !== theirs[i]);
    expect(at === -1 ? "" : code.slice(at, at + 60)).toBe("");
  });
});
