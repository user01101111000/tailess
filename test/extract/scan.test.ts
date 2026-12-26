import { describe, expect, it } from "vitest";
import {
  argCount,
  extractStrings,
  isArrayLiteral,
  operands,
  parseObject,
  scanCalls,
  splitArgs,
  summands,
  yesOrNo,
} from "../../src/extract/scan.js";

describe("scanCalls", () => {
  it("finds a bare helper call and its args", () => {
    expect(scanCalls(`on("hover", "bg-blue-600")`)).toEqual([
      { name: "on", args: ['"hover"', '"bg-blue-600"'], receiver: "", at: 2 },
    ]);
  });

  it("finds method calls on any receiver, and says which one", () => {
    // Enumeration takes the call either way — a namespace import is a method call, and
    // an extra candidate is free. The receiver is recorded because the diagnostics
    // cannot be that generous: `socket.on(...)` is not a tailess call.
    expect(scanCalls(`st.ss({ md: "text-2xl" })`)).toEqual([
      { name: "ss", args: ['{ md: "text-2xl" }'], receiver: "st", at: 5 },
    ]);
    expect(scanCalls(`socket.on("presence", handler)`)).toEqual([
      { name: "on", args: ['"presence"', "handler"], receiver: "socket", at: 9 },
    ]);
  });

  it("ignores identifiers that only share a suffix", () => {
    expect(scanCalls(`process(); myss("x"); across("y")`)).toEqual([]);
  });

  // Matching a call inside a string or comment is the deliberate cost of never
  // desyncing on markup — see the note on `scanCalls`.
  it("matches calls inside strings and comments too", () => {
    expect(scanCalls(`// on("hover", "a")`)).toEqual([
      { name: "on", args: ['"hover"', '"a"'], receiver: "", at: 5 },
    ]);
    expect(scanCalls(`/* ss({ md: "b" }) */`)).toEqual([
      { name: "ss", args: ['{ md: "b" }'], receiver: "", at: 5 },
    ]);
  });

  it("finds a call inside a quoted markup attribute", () => {
    expect(scanCalls(`<div :class="ss({ md: 'grid' })">`)).toEqual([
      { name: "ss", args: ["{ md: 'grid' }"], receiver: "", at: 15 },
    ]);
  });

  it("does not let an apostrophe in prose swallow the next call", () => {
    expect(scanCalls(`<p>Let's go</p>\n<b class={on("hover", "a")} />`)).toEqual([
      { name: "on", args: ['"hover"', '"a"'], receiver: "", at: 28 },
    ]);
  });

  it("stops an unclosed argument list at the end of input", () => {
    expect(scanCalls(`ss({ md: "b"`)).toEqual([
      { name: "ss", args: ['{ md: "b"'], receiver: "", at: 2 },
    ]);
  });

  it("finds multiple and nested calls", () => {
    const code = `cn(on("hover", "a"), ss({ md: "b" }))`;
    expect(scanCalls(code).map((c) => c.name)).toEqual(["on", "ss"]);
  });

  it("handles a property key named like a helper without matching it", () => {
    expect(scanCalls(`const o = { ss: 1, on: 2 };`)).toEqual([]);
  });
});

describe("splitArgs", () => {
  it("splits at the top level only", () => {
    expect(splitArgs(`"a", { b: 1, c: 2 }, ["d", "e"]`)).toEqual([
      '"a"',
      "{ b: 1, c: 2 }",
      '["d", "e"]',
    ]);
  });

  it("ignores commas inside strings", () => {
    expect(splitArgs(`"a,b", 'c,d'`)).toEqual(['"a,b"', "'c,d'"]);
  });

  it("ignores commas between type arguments", () => {
    // Each was two arguments, the second of them `string>` or `B>`: a class nobody can
    // read, and a breakpoint's classes one place further on than they were looked for.
    for (const typed of [
      `{ a: "p-1" } satisfies Record<Tone, string>`,
      `{ a: "p-1" } as const satisfies Partial<Record<Tone, string>>`,
      `x as Map<"a" | "b", () => void>[]`,
      `x as Pair<\n  A,\n  Pair<B, C>\n> satisfies D`,
      `open ? (x as Pair<A, B>) : y as Pair<A, B>`,
      `pick<A, B>("a", "b")`,
      `pick?.<{ a: A, b: B }, Map<A, (b: B) => A>>("a", "b")`,
      `pick<"a>", /* , */ B>("a", "b")`,
    ]) {
      expect(splitArgs(`${typed}, "p-2"`), typed).toEqual([typed, '"p-2"']);
    }
  });

  it("still splits at the comma between two comparisons", () => {
    for (const [left, right] of [
      ["a < b", "c > d"],
      ["a<b", "c>d"],
      ["a<b", "c>=d"],
      ["a<b", '"p-1"'],
      ['a<b&&"p-1"', 'c>(d)&&"p-2"'],
      ['a<b?"p-1":"p-3"', 'c>(d)?"p-2":"p-4"'],
      ["a<b", "(c)=>d"],
    ]) {
      expect(splitArgs(`${left},${right}`)).toEqual([left, right]);
    }
  });

  it("returns an empty array for empty input", () => {
    expect(splitArgs("")).toEqual([]);
  });
});

describe("extractStrings", () => {
  it("collects single, double, and plain template literals", () => {
    expect(extractStrings("'a' + \"b\" + `c`")).toEqual(["a", "b", "c"]);
  });

  it("skips interpolated templates", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal is the test input.
    expect(extractStrings("`x-${y}`")).toEqual([]);
  });

  it("decodes a whitespace escape rather than just dropping its backslash", () => {
    // `"p-4\tp-2"` is two classes. Stripping the backslash alone leaves the single
    // token `p-4tp-2`, which matches no utility — while the runtime splits the real
    // tab and emits both. Every helper reads its strings through here, so that gap
    // costs the style on any class written with an escape.
    expect(extractStrings(String.raw`"p-4\tp-2"`)).toEqual(["p-4\tp-2"]);
    expect(extractStrings(String.raw`"a\nb"`)).toEqual(["a\nb"]);
    expect(extractStrings(String.raw`"a\rb"`)).toEqual(["a\rb"]);
  });

  it("leaves an escape that is not whitespace as the character itself", () => {
    // Tailwind spells a literal underscore in an arbitrary value as `\_`.
    expect(extractStrings(String.raw`"supports-[--my\_var:1]"`)).toEqual(["supports-[--my_var:1]"]);
    expect(extractStrings(String.raw`"a\\b"`)).toEqual(["a\\b"]);
  });

  it("unescapes escaped quotes", () => {
    expect(extractStrings(`"a\\"b"`)).toEqual(['a"b']);
  });
});

describe("parseObject", () => {
  it("parses identifier, quoted, and numeric-like keys", () => {
    expect(parseObject(`{ md: "a", "3xl": "b", hover: "c" }`)).toEqual([
      { key: "md", value: '"a"' },
      { key: "3xl", value: '"b"' },
      { key: "hover", value: '"c"' },
    ]);
  });

  it("skips spread and computed keys", () => {
    expect(parseObject(`{ ...rest, [dyn]: "a", md: "b" }`)).toEqual([{ key: "md", value: '"b"' }]);
  });

  it("keeps ternary colons inside values", () => {
    expect(parseObject(`{ md: cond ? "a" : "b" }`)).toEqual([
      { key: "md", value: 'cond ? "a" : "b"' },
    ]);
  });

  it("returns empty for non-object text", () => {
    expect(parseObject(`"just a string"`)).toEqual([]);
  });
});

describe("isArrayLiteral", () => {
  it("detects array literals ignoring leading whitespace", () => {
    expect(isArrayLiteral(`  ["dark", "hover"]`)).toBe(true);
    expect(isArrayLiteral(`"hover"`)).toBe(false);
  });
});

describe("argCount", () => {
  it("counts the arguments a call was written with", () => {
    expect(argCount(splitArgs(`"a", "b"`))).toBe(2);
    expect(argCount(splitArgs(`"a", "b", "c"`))).toBe(3);
    expect(argCount(splitArgs(""))).toBe(0);
  });

  it("does not count the slot a trailing comma leaves behind", () => {
    // What a formatter writes for any call it wraps across lines. `splitArgs` keeps the
    // empty slot, which is right for a helper read by position and wrong for one whose
    // meaning turns on how many arguments there are.
    expect(splitArgs(`"a", "b",`)).toEqual(['"a"', '"b"', ""]);
    expect(argCount(splitArgs(`"a", "b",`))).toBe(2);
    expect(argCount(splitArgs(`\n  "a",\n  "b",\n`))).toBe(2);
  });

  it("still counts an empty slot in the middle, which is a position", () => {
    expect(argCount(splitArgs(`"a", , "c"`))).toBe(3);
  });
});

describe("operands", () => {
  it("returns the parts an expression can be, and none of its conditions", () => {
    expect(operands(`mode === "touch" ? "active" : "hover"`)).toEqual(['"active"', '"hover"']);
    expect(operands(`a ? "x" : b ? "y" : "z"`)).toEqual(['"x"', '"y"', '"z"']);
    expect(operands(`state ?? "hover"`)).toEqual(["state", '"hover"']);
    expect(operands(`ready || "hover"`)).toEqual(["ready", '"hover"']);
    expect(operands(`a && b && "active"`)).toEqual(['"active"']);
    expect(operands(`(open ? "a" : "b")`)).toEqual(['"a"', '"b"']);
    expect(operands(`["dark", c ? "hover" : "focus"]`)).toEqual(['"dark"', '"hover"', '"focus"']);
  });

  it("splits on an operator before it reads a list, which may only be the condition", () => {
    expect(operands(`["sm", "md"].includes(bp) ? "p-2" : "p-4"`)).toEqual(['"p-2"', '"p-4"']);
    // Without one, a list is read by its elements even with more after it: an inline
    // lookup by index is one of them.
    expect(operands(`["p-2", "p-4"][dense ? 0 : 1]`)).toEqual(['"p-2"', '"p-4"']);
  });

  it("hands a list back whole when asked to, for on(), where it is one stack", () => {
    expect(operands(`c ? ["dark", "hover"] : "focus"`, true)).toEqual([
      '["dark", "hover"]',
      '"focus"',
    ]);
  });

  it("is not split by an operator inside a string or a call", () => {
    expect(operands(`"a ? b : c"`)).toEqual(['"a ? b : c"']);
    expect(operands(`pick(a ? "x" : "y")`)).toEqual(['pick(a ? "x" : "y")']);
    expect(operands(`a?.b ?? "x"`)).toEqual(["a?.b", '"x"']);
  });
});

describe("summands", () => {
  it("takes apart what + puts together", () => {
    expect(summands(`"text-" + size`)).toEqual(['"text-"', "size"]);
    expect(summands(`"p-"+(open ? "4" : "2")+" flex"`)).toEqual([
      '"p-"',
      '(open ? "4" : "2")',
      '" flex"',
    ]);
    expect(summands(`sizes[tone]! + " p-1"`)).toEqual(["sizes[tone]!", '" p-1"']);
    expect(summands(`i++ + n`)).toEqual(["i++", "n"]);
    expect(summands(`"a" + +n`)).toEqual(['"a"', "+n"]);
  });

  it("leaves a sign, a number's exponent, an answer and what is in brackets alone", () => {
    for (const alone of [
      "+n",
      "- +n",
      "typeof +n",
      "i++",
      "1e+3",
      "1.5E+3",
      "size + tone === key",
      "n + 1 > 1",
      'pick("a" + b)',
      '["a" + b, c]',
      '"a + b"',
      "`a + b`",
      "/a+b/.source",
    ]) {
      expect(summands(alone), alone).toEqual([alone]);
    }
    // Only a digit has an exponent.
    expect(summands("size1e + tone")).toEqual(["size1e", "tone"]);
  });

  it("is no list, whatever it starts with", () => {
    expect(operands(`["p-1", x].join(" ") + size`)).toEqual([`["p-1", x].join(" ") + size`]);
  });
});

describe("yesOrNo", () => {
  it("recognises a comparison, a negation and a call that only answers yes or no", () => {
    for (const part of [
      `tab === "home"`,
      `a !== b`,
      `a == b`,
      `n > 3`,
      `n <= max`,
      `"k" in o`,
      `e instanceof Error`,
      `typeof v === "string"`,
      `!closed`,
      `!!state`,
      `!(a && b)`,
      `text.includes(" ")`,
      `label?.includes(" ")`,
      `name.trim().startsWith("x")`,
      `/\\s/.test(t)`,
      `selected.has(id)`,
      `Array.isArray(v)`,
      `Boolean(v)`,
    ]) {
      expect(yesOrNo(part), part).toBe(true);
    }
  });

  it("leaves alone a value that may be a string, and a type that looks like a comparison", () => {
    for (const part of [
      `"open"`,
      `state`,
      `-1`,
      `null`,
      `pick("open", "closed")`,
      `names.join(" ")`,
      `cast<string>(v)`,
      `<const>["dark", "hover"]`,
      `x as Array<string>`,
      `(v) => v`,
      `a.includes`,
      `"a === b"`,
      `fn(a === b)`,
      `myBoolean(v)`,
    ]) {
      expect(yesOrNo(part), part).toBe(false);
    }
  });
});
