/**
 * A tailess helper call discovered in source code, reduced to its name and the
 * raw text of each top-level argument. This is a *syntactic* view — no values
 * are evaluated. {@link extractClasses} turns it into concrete class candidates.
 */
export interface RawCall {
  /** The called helper's name (e.g. `ss`, `on`), even for method calls like `st.ss`. */
  name: string;
  /** Raw source text of each top-level argument, trimmed. */
  args: string[];
  /**
   * What the call was reached through — `st` in `st.ss(...)` — or `""` for a bare call.
   *
   * Enumeration ignores it: a method call on anything might be a namespace import, and an
   * extra candidate is free. The diagnostics cannot afford that reading, because `on`,
   * `data`, `group`, `has` and `inside` are ordinary names in any codebase and
   * `socket.on(...)` is not a tailess call.
   */
  receiver: string;
  /** Index of the call's `(` in the scanned text, for `inertCode` to say whether it runs. */
  at?: number;
}

/**
 * Helper names whose output contains variant prefixes built at runtime, matched
 * bare or as a method (`st.ss(...)`).
 *
 * A lookbehind rather than `\b` so `$ss(` and `_on(` — legal, distinct
 * identifiers — don't match, while `st.ss(` still does.
 */
export const helperNames = [
  "ss",
  "variants",
  "responsive",
  "on",
  "until",
  "between",
  "data",
  "aria",
  "withPrefix",
  "supports",
  "notSupports",
  "group",
  "peer",
  "container",
  "has",
  "notHas",
  "inside",
  "nth",
  "nthLast",
  "nthOfType",
  "nthLastOfType",
] as const;

// Built from the list rather than written twice: the diagnostics ask the same
// question about the same names, and two copies only have to disagree once.
//
// Between the name and its `(` a call may carry whitespace and block comments, an
// optional-call `?.` and TypeScript type arguments: `t.ss?.(`, `ss /* why */ (`,
// `variants<Props>(`. Each of those is a call the runtime makes, and requiring the paren
// right after the name left every prefixed class it built unenumerated and unstyled.
// The comment and the type arguments are bounded, so prose like "turn on <b>" in a
// Markdown file cannot send each match on a walk to the end of the file.
const callOf = (names: string): RegExp =>
  new RegExp(
    `(?<![\\w$])(${names})(?:\\s|\\/\\*[\\s\\S]{0,200}?\\*\\/)*` +
      "(?:\\?\\.\\s*)?(?:<(?:[^<>()]|<[^<>()]{0,100}>){0,200}>\\s*)?\\(",
    "g",
  );
const callPattern = callOf(helperNames.join("|"));

/**
 * A second instance of {@link callPattern} for {@link outerCalls}.
 *
 * A `lastIndex` is state, and the two scans interleave: following a bucket value
 * re-enters the search while an outer one is still walking. Sharing one regex
 * would let the inner scan rewind the outer one.
 */
const outerCallPattern = callOf(helperNames.join("|"));

/**
 * How far an argument list may run before we stop reading it.
 *
 * Only reached when the `(` didn't really open a call — prose like "turn it
 * on (or off)" matches the pattern too. The cap keeps such a match from
 * dragging the rest of the file in as one giant argument.
 */
const maxArgsLength = 20_000;

/**
 * The same, for an argument list that plainly starts as code — an object, an array or
 * a string, which prose after "on (" does not.
 *
 * A design system's recipe is one `variants({ … })` call, and one the size of a
 * tailwind-variants port passes 20k characters. Under the prose cap its every prefixed
 * class was dropped, silently: `check` saw "nothing to check" and the build shipped the
 * lot unstyled.
 */
const maxCodeArgsLength = 1_000_000;

/** How deep a template may nest inside its own interpolations. See {@link skipTemplate}. */
const maxTemplateNesting = 64;

/** How many class values deep a dictionary is still read, for the same reason. */
const maxValueNesting = 64;

/** How far type arguments may run, since a `<` with no partner would be walked to the end. */
const maxTypesLength = 2000;

/**
 * Skip a `'...'` or `"..."` string starting at `i`.
 *
 * Returns the index past the closing quote, or `-1` when the literal never
 * closes *on its line*. JavaScript string literals cannot contain a raw
 * newline, so a quote with no partner before the line ends was never a string
 * to begin with — it's an apostrophe in prose (`Let's`, `don't`) or a stray
 * quote in markup. Reporting that instead of consuming to the next quote is
 * what keeps a contraction in JSX text from swallowing the code after it.
 */
export function skipString(code: string, i: number, quote: string): number {
  i += 1;
  while (i < code.length) {
    const c = code[i];
    if (c === "\\") {
      // A line continuation is a backslash and a line break, and CRLF is one break:
      // stepping over two characters left the LF behind to end the "string" as prose.
      i += code[i + 1] === "\r" && code[i + 2] === "\n" ? 3 : 2;
      continue;
    }
    if (c === quote) return i + 1;
    // A real string literal never spans a raw line break, so this is prose, not code.
    if (c === "\n" || c === "\r") return -1;
    i += 1;
  }
  return -1;
}

/** Skip a `` `...` `` template starting at `i`, including balanced `${ ... }`; returns index past the backtick. */
function skipTemplate(code: string, i: number, nesting = 0): number {
  i += 1;
  while (i < code.length) {
    const c = code[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "`") return i + 1;
    if (c === "$" && code[i + 1] === "{") {
      i += 2;
      let depth = 1;
      // The last code character, for telling a regular expression from a division.
      let last = i - 1;
      while (i < code.length && depth > 0) {
        const d = code[i];
        if (d === "'" || d === '"') {
          const end = skipString(code, i, d);
          if (end !== -1) {
            last = end - 1;
            i = end;
            continue;
          }
        } else if (d === "/") {
          // A comment or a regular expression can hold a `}`, which is not this one's.
          const end = skipComment(code, i);
          if (end !== i) {
            i = end;
            continue;
          }
          const close = regexEnd(code, i, last);
          if (close !== -1) {
            last = close - 1;
            i = close;
            continue;
          }
        } else if (d === "`") {
          // A template nested inside an interpolation recurses. This function is fed
          // arbitrary bytes from every file in the project, so the nesting has to be
          // bounded: without it a pathological run of backticks overflows the stack,
          // and a `RangeError` here escapes the whole CSS transform and fails the
          // build. At the bound we step over the backtick instead, degrading to the
          // over-approximation this module already accepts everywhere else. Real code
          // nests three or four deep.
          i = nesting < maxTemplateNesting ? skipTemplate(code, i, nesting + 1) : i + 1;
          last = i - 1;
          continue;
        }
        if (d === "{") depth += 1;
        else if (d === "}") depth -= 1;
        if (!isSpace(d as string)) last = i;
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return i;
}

/** Skip `//` and block comments; returns the index past the comment, or `i` if none. */
export function skipComment(code: string, i: number): number {
  if (code[i] === "/" && code[i + 1] === "/") {
    i += 2;
    // Either newline character ends the comment. `\r` matters on its own because a
    // lone CR still terminates a line in some sources, and treating it as ordinary
    // text would let one `//` swallow the rest of the file — and every call in it.
    while (i < code.length && code[i] !== "\n" && code[i] !== "\r") i += 1;
    return i;
  }
  if (code[i] === "/" && code[i + 1] === "*") {
    i += 2;
    while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) i += 1;
    return Math.min(i + 2, code.length);
  }
  return i;
}

/** Whitespace, which neither ends a value nor starts one. */
export function isSpace(c: string): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v";
}

/** A character a name can end in: `größe` as well as `size`, and digits. */
const nameChar = /[\p{ID_Continue}$‌‍]/u;

/** The words a `/` starts a regular expression after: `return /x/.test(s)`. */
const regexKeywords = new Set([
  "await",
  "case",
  "default",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

/**
 * True when a `/` after the code character at `last` starts a regular expression rather
 * than dividing. `last` is -1 when no code comes before it.
 *
 * A division follows a value: a name, a number, a closing bracket, a literal, `i++`.
 * Anything else expects a value, and a `/` there starts one: an operator, an opening
 * bracket, a comma, `=>`, or a word such as `return`. That is how JavaScript itself tells
 * them apart, except after `)` and `}`, which end a statement as well as a value:
 * `if (ok) /x/.test(s)` is still read as a division.
 *
 * A `<` or a bare `>` is read as markup. `</div>` and JSX text after a tag stay text.
 */
export function regexAfter(text: string, last: number): boolean {
  if (last < 0) return true;
  const c = text[last] as string;
  if (nameChar.test(c)) {
    let start = last;
    while (start > 0 && nameChar.test(text[start - 1] as string)) start -= 1;
    // `x.return / 2` divides a property that shares a keyword's name.
    return text[start - 1] !== "." && regexKeywords.has(text.slice(start, last + 1));
  }
  if (c === ">") return text[last - 1] === "=";
  if ((c === "+" || c === "-") && text[last - 1] === c) return false;
  return !")]}'\"`.<".includes(c);
}

/**
 * Skip the regular expression starting at `i`, flags included. Returns the index past
 * it, or -1 when it does not close on its line: a regular expression, like a string,
 * cannot span a line break, so that `/` was something else. A `/` inside a character
 * class does not close it.
 */
function skipRegex(code: string, i: number): number {
  // `//` and `/*` open comments, which every caller has tried first.
  if (code[i + 1] === "/" || code[i + 1] === "*") return -1;
  let inClass = false;
  for (let j = i + 1; j < code.length; j += 1) {
    const c = code[j];
    if (c === "\n" || c === "\r") return -1;
    if (c === "\\") {
      j += 1;
      if (code[j] === "\n" || code[j] === "\r") return -1;
    } else if (inClass) {
      if (c === "]") inClass = false;
    } else if (c === "[") {
      inClass = true;
    } else if (c === "/") {
      let end = j + 1;
      while (end < code.length && /[a-z]/i.test(code[end] as string)) end += 1;
      return end;
    }
  }
  return -1;
}

/**
 * Where the regular expression starting at `i` ends, or -1 when no regular expression
 * starts there. `last` is the last code character before `i`, as {@link regexAfter} takes
 * it.
 *
 * A regular expression is skipped like a string, and for the same reason. Read as code,
 * `/"/` opened a string that ran to the next quote and `/\/\//` opened a comment that ran
 * to the end of the line. Either one, in a bucket's condition, took the rest of the call
 * with it, and `ss({ md: /"/.test(s) ? "p-1" : "p-2" })` enumerated `md:,` and `md:?` in
 * place of both classes while `check --strict` passed.
 */
export function regexEnd(code: string, i: number, last: number): number {
  return code[i] === "/" && regexAfter(code, last) ? skipRegex(code, i) : -1;
}

/**
 * Skip whitespace and comments starting at `i`; returns the index of the first
 * character that is neither.
 */
export function skipTrivia(text: string, i: number): number {
  while (i < text.length) {
    const c = text[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v") {
      i += 1;
      continue;
    }
    const j = skipComment(text, i);
    if (j === i) break;
    i = j;
  }
  return i;
}

/** Any import of the package itself: ESM, CommonJS, or a dynamic `import()`. */
export const anyTailessImport =
  /(?:^|;)[ \t]*import\b[^;]*?["']tailess["']|\b(?:require|import)\(\s*["']tailess["']\s*\)/m;

/**
 * A name the whole package is bound to, whose members are helper calls:
 * `import * as tl from "tailess"`, `const tl = require("tailess")`, and
 * `const tl = await import("tailess")`. The last two were never read, so every check in a
 * CommonJS file that used one was off.
 */
const namespaceImports = [
  /(?:^|;)[ \t]*import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s*from\s*["']tailess["']/gm,
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:require|await\s+import)\(\s*["']tailess["']\s*\)/g,
];

/**
 * Every name `masked` binds the whole package to — `tl` in `import * as tl from
 * "tailess"` — so that `tl.on(…)` is known to be a call of ours. `masked` is the file
 * through {@link maskLiterals}, so a commented-out import binds nothing.
 */
export function namespaceNames(masked: string): Set<string> {
  const names = new Set<string>();
  for (const pattern of namespaceImports) {
    pattern.lastIndex = 0;
    for (let m = pattern.exec(masked); m !== null; m = pattern.exec(masked)) {
      names.add(m[1] as string);
    }
  }
  return names;
}

/** Each entry of an import or export list, as `[name it had, name it gets]`. */
export function specifiers(list: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const raw of list.split(",")) {
    const entry = raw.trim();
    if (entry === "" || entry.startsWith("type ")) continue;
    const [had = "", gets = had] = entry.split(/\s+as\s+/).map((part) => part.trim());
    if (/^[A-Za-z_$][\w$]*$/.test(had) && /^[A-Za-z_$][\w$]*$/.test(gets)) {
      out.push([had, gets]);
    }
  }
  return out;
}

const [space, lineFeed, carriageReturn] = [32, 10, 13];

/** A text with stretches of it blanked; see {@link blanking}. */
interface Blanking {
  blank(from: number, to: number): void;
  /** Puts back what the text had there. */
  restore(from: number, to: number): void;
  text(): string;
}

/**
 * `code`, to put spaces in place of stretches of. Line breaks stay, so an index into the
 * result is an index into `code`, and so is a line.
 *
 * It is held as bytes. As a list, `code.split("")`, every character takes eight of them, and
 * a whole file goes through here more than once: one minified library of 4 MB in the folder
 * that is scanned had a scan take 400 MB.
 */
export function blanking(code: string): Blanking {
  let bytes: Buffer | undefined;
  // One byte holds a character up to `ÿ`. A text with any other has two for each.
  let size = 1;
  let encoding: "latin1" | "utf16le" = "latin1";
  /** Made when it is first needed: most pieces of code have nothing to blank. */
  const copy = (): Buffer => {
    if (/[\u0100-\uffff]/.test(code)) [size, encoding] = [2, "utf16le"];
    return Buffer.from(code, encoding);
  };
  return {
    blank(from, to) {
      bytes ??= copy();
      for (let k = Math.max(from, 0); k < to && k < code.length; k += 1) {
        const char = code.charCodeAt(k);
        if (char === lineFeed || char === carriageReturn) continue;
        bytes[k * size] = space;
        if (size === 2) bytes[k * size + 1] = 0;
      }
    },
    restore(from, to) {
      bytes?.write(code.slice(from, to), from * size, encoding);
    },
    text: () => bytes?.toString(encoding) ?? code,
  };
}

/**
 * `code` with comment bodies and template contents blanked out, same length, every
 * newline kept — so an index into the result is an index into the original.
 *
 * Everything that walks a file goes through the skip helpers above and so never reads a
 * line *about* code as code. Two checks read for a shape rather than a call and cannot
 * afford a full walk — whether a config wires the plugin in, and whether an import was
 * renamed — and a plain regex over raw source gets both wrong in the same way: a
 * commented-out line is the most likely leftover of the very edit they exist to catch.
 *
 * This reads JavaScript. A scanned file can be a page, or hold elements, whose text is not
 * code: `maskFile` in `language.ts` does the same for one of those.
 *
 * Plain strings keep their contents by default. A PostCSS config wires the plugin by
 * naming it in one, and an import's module specifier is one, so blanking those would
 * blind the callers to the thing they are looking for. `alsoStrings` blanks them too, for
 * the one caller that wants the *expression* around them: the `nth` sweep reads bare
 * numbers as positions and must not read the digits inside `"3n+1"` as one.
 *
 * A regular expression's body is blanked either way, between its slashes. It is neither
 * code nor a specifier, and read as code its `?` was a ternary and its `merge:` a key of
 * the `configure()` call it sat in.
 */
export function maskLiterals(code: string, alsoStrings = false): string {
  const out = blanking(code);
  let i = 0;
  // The last code character, for telling a regular expression from a division.
  let last = -1;
  while (i < code.length) {
    const c = code[i];
    if (c === "'" || c === '"') {
      const end = skipString(code, i, c);
      if (end === -1) {
        last = i;
        i += 1;
        continue;
      }
      if (alsoStrings) out.blank(i + 1, end - 1);
      last = end - 1;
      i = end;
      continue;
    }
    if (c === "`") {
      const end = skipTemplate(code, i);
      out.blank(i + 1, end - 1);
      last = end - 1;
      i = end;
      continue;
    }
    if (c === "/") {
      const end = skipComment(code, i);
      if (end !== i) {
        out.blank(i, end);
        i = end;
        continue;
      }
      const close = regexEnd(code, i, last);
      if (close !== -1) {
        out.blank(i + 1, code.lastIndexOf("/", close - 1));
        last = close - 1;
        i = close;
        continue;
      }
    }
    if (!isSpace(c as string)) last = i;
    i += 1;
  }
  return out.text();
}

/**
 * Read a parenthesized argument list; `open` points at the `(`. Returns the text
 * between the parens.
 *
 * Running to the end of the input still yields what was read: that is a file the
 * dev server caught mid-keystroke, and its finished calls should keep their
 * styles. Running past {@link maxArgsLength} yields nothing instead — that much
 * text is not an argument list, so the `(` belonged to something else and
 * whatever follows would only add noise. An argument list that starts as code gets
 * {@link maxCodeArgsLength} instead, since a large one is a real recipe.
 */
function readParen(code: string, open: number, recipe = false): string {
  const start = open + 1;
  const first = skipTrivia(code, start);
  // A recipe is the one call that grows past the prose cap, and it opens however its
  // author likes — a comment, a template-literal or shared-constant base, an `ss()` call —
  // so a `variants(` always gets the larger cap. Testing only for `{ [ ' "` read the
  // object-first spelling and dropped every other one past 20,000 characters, whole.
  const startsAsCode = recipe || "{['\"`".includes(code[first] ?? " ");
  const capped = start + (startsAsCode ? maxCodeArgsLength : maxArgsLength);
  const limit = Math.min(code.length, capped);
  let i = start;
  let depth = 1;
  // The last code character, for telling a regular expression from a division.
  let last = open;
  while (i < limit) {
    const c = code[i] as string;
    if (c === "'" || c === '"') {
      const end = skipString(code, i, c);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    } else if (c === "`") {
      i = skipTemplate(code, i);
      last = i - 1;
      continue;
    } else {
      const j = skipComment(code, i);
      if (j !== i) {
        i = j;
        continue;
      }
      const end = regexEnd(code, i, last);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    }
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(start, i);
    }
    if (!isSpace(c)) last = i;
    i += 1;
  }
  // `>=`, not `===`: a template skipped as a whole can jump past the cap, and an
  // unterminated one used to carry the rest of the file into a single call.
  return i >= capped ? "" : code.slice(start, i);
}

/** What stands in no type arguments, so that a `<` before it compares: `a<b && c>d`. */
const notInTypes = /^(?:&&|\|\||=(?!>)|[!%*+\-/:;?^~])/;

/** What follows type arguments and no `>` that compares: `Record<Tone, string>)`, `<A, B>(`. */
const afterTypes = /^(?:$|[()[\]},:;?|&>`]|(?:as|satisfies)\s)/;

/**
 * Skip the type arguments that open at `i`, as in `match<Tone, Record<Tone, string>>(…)` and
 * `as Record<Tone, { md: string }>`; returns the index past them, or `i` if the `<` there
 * compares. They hold no value, so no comma in them ends an argument and no `{` opens a map.
 */
export function skipTypes(text: string, i: number): number {
  // Right behind a name, or behind the `?.` of `pick?.<Tone>(…)`.
  if (text[i] !== "<" || !(text[i - 1] === "." || nameChar.test(text[i - 1] ?? ""))) return i;
  const limit = Math.min(text.length, i + maxTypesLength);
  let nested = 0;
  let angles = 0;
  for (let j = i; j < limit; j += 1) {
    const c = text[j] as string;
    const quoted = c === "'" || c === '"' ? skipString(text, j, c) : -1;
    const past = quoted !== -1 ? quoted : c === "`" ? skipTemplate(text, j) : skipComment(text, j);
    if (past !== j) j = past - 1;
    else if (c === "(" || c === "[" || c === "{") nested += 1;
    else if (c === ")" || c === "]" || c === "}") {
      nested -= 1;
      if (nested < 0) return i;
    } else if (nested > 0) continue;
    else if (c === "<") angles += 1;
    else if (c === ">" && text[j - 1] !== "=") {
      angles -= 1;
      if (angles > 0) continue;
      const next = skipTrivia(text, j + 1);
      return afterTypes.test(text.slice(next, next + 10)) ? j + 1 : i;
    } else if (notInTypes.test(text.slice(j, j + 2))) return i;
  }
  return i;
}

/**
 * Split a comma-separated argument list at the top level, ignoring commas inside
 * strings, templates, comments, and nested `()`/`[]`/`{}`.
 *
 * So is one between type arguments: `{ a: "p-1" } satisfies Record<Tone, string>` is one
 * argument, not one and a `string>` that is nobody's.
 */
export function splitArgs(text: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  let sawContent = false;
  // The last code character, for telling a regular expression from a division.
  let last = -1;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "'" || c === '"') {
      const end = skipString(text, i, c);
      if (end !== -1) {
        last = end - 1;
        i = end;
        sawContent = true;
        continue;
      }
    } else if (c === "`") {
      i = skipTemplate(text, i);
      last = i - 1;
      sawContent = true;
      continue;
    } else {
      const j = skipTypes(text, skipComment(text, i));
      if (j !== i) {
        i = j;
        continue;
      }
      const end = regexEnd(text, i, last);
      if (end !== -1) {
        last = end - 1;
        i = end;
        sawContent = true;
        continue;
      }
    }
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") depth -= 1;
    else if (c === "," && depth === 0) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
      last = i;
      i += 1;
      continue;
    }
    if (!isSpace(c)) {
      sawContent = true;
      last = i;
    }
    i += 1;
  }
  const tail = text.slice(start).trim();
  if (tail !== "" || (sawContent && args.length > 0)) args.push(tail);
  return args;
}

/**
 * How many arguments a call really has.
 *
 * {@link splitArgs} keeps the empty slot a trailing comma leaves behind, and a formatter
 * adds that comma to every call it wraps across lines. For a helper read by *position*
 * that is harmless. For one whose meaning turns on the *count* — `aria` — it is not: the
 * two-argument form, wrapped, would be read as the three-argument one, with its classes
 * taken for the value and nothing left to enumerate.
 */
export function argCount(args: readonly string[]): number {
  let count = args.length;
  while (count > 0 && args[count - 1] === "") count -= 1;
  return count;
}

/**
 * Collect the contents of every string literal in `text`: `'...'`, `"..."`, and
 * interpolation-free `` `...` `` templates. Templates containing `${` are dynamic
 * and skipped.
 */
export function extractStrings(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  // The last code character, for telling a regular expression from a division.
  let last = -1;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "'" || c === '"') {
      const end = skipString(text, i, c);
      // Unterminated on its line: an apostrophe in prose, not a literal.
      if (end === -1) {
        last = i;
        i += 1;
        continue;
      }
      out.push(unescapeString(text.slice(i + 1, end - 1)));
      last = end - 1;
      i = end;
      continue;
    }
    if (c === "`") {
      const end = skipTemplate(text, i);
      const inner = text.slice(i + 1, end - 1);
      if (!inner.includes("${")) out.push(unescapeString(inner));
      last = end - 1;
      i = end;
      continue;
    }
    const j = skipComment(text, i);
    if (j !== i) {
      i = j;
      continue;
    }
    // A regular expression holds no class, and its quotes open no string.
    const end = regexEnd(text, i, last);
    if (end !== -1) {
      last = end - 1;
      i = end;
      continue;
    }
    if (!isSpace(c)) last = i;
    i += 1;
  }
  return out;
}

/**
 * The escape sequences that stand for whitespace, which is what separates one class
 * from the next. Everything else — `\\`, `\"`, `\'` — is the character itself.
 */
const controlEscapes: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  f: "\f",
  v: "\v",
};

/**
 * Minimal unescaping of the common escapes that appear inside class strings.
 *
 * The whitespace escapes have to be decoded rather than merely stripped of their
 * backslash. `"p-4\tp-2"` is two classes, and dropping the backslash alone yields
 * the single token `p-4tp-2` — a candidate that matches no utility, while the
 * runtime splits the real tab and emits both classes. That is the parity break this
 * scanner exists to avoid, and it applies to every helper, not just the ones that
 * take a value.
 */
function unescapeString(s: string): string {
  return s.replace(
    /\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{([\da-fA-F]{1,6})\}|(\r\n|[\s\S]))/g,
    (_, x?: string, u?: string, braced?: string, ch?: string) => {
      // `"p-4\x20text-lg"` is two classes at runtime, and read as `x20` it was one
      // class that matched nothing — the same break as the whitespace escapes above.
      const hex = x ?? u ?? braced;
      if (hex !== undefined) {
        const point = Number.parseInt(hex, 16);
        return point <= 0x10ffff ? String.fromCodePoint(point) : "";
      }
      // A line continuation contributes nothing to the string.
      if (ch === "\n" || ch === "\r" || ch === "\r\n" || ch === "\u2028" || ch === "\u2029") {
        return "";
      }
      return controlEscapes[ch as string] ?? (ch as string);
    },
  );
}

/**
 * Parse the top-level `key: value` properties of an object-literal argument.
 * Spread (`...x`), shorthand (`{ md }`), and computed (`[k]:`) keys are skipped —
 * they carry no statically-known class strings for their key.
 */
export function parseObject(text: string): Array<{ key: string; value: string }> {
  const t = text.trim();
  if (!t.startsWith("{")) return [];
  // A missing `}` means the file was read mid-save, or the arg list hit the cap.
  // Parse what is there rather than dropping the whole object.
  const close = t.lastIndexOf("}");
  const inner = close > 0 ? t.slice(1, close) : t.slice(1);

  const props: Array<{ key: string; value: string }> = [];
  for (const raw of splitArgs(inner)) {
    // A comment ahead of the key belongs to neither — and gluing it on would turn
    // `lg` into `// note\n lg`, whose candidate has whitespace and is dropped. That
    // is a silent style loss for the very common habit of annotating a breakpoint.
    const entry = raw.slice(skipTrivia(raw, 0));
    if (entry === "" || entry.startsWith("...")) continue;
    const colon = topLevelColon(entry);
    if (colon === -1) continue;
    // Likewise a comment between the key and its colon: `lg /* desktops */: "p-3"` made
    // the candidate `lg /* desktops */:p-3`.
    const key = normalizeKey(
      entry
        .slice(0, colon)
        .replace(/(?:\s|\/\*[\s\S]*?\*\/)+$/, "")
        .trim(),
    );
    if (key == null) continue;
    props.push({ key, value: entry.slice(colon + 1).trim() });
  }
  return props;
}

/** Index of the first `:` at bracket depth 0 (outside strings and comments), or -1. */
function topLevelColon(entry: string): number {
  let depth = 0;
  let i = 0;
  // The last code character, for telling a regular expression from a division.
  let last = -1;
  while (i < entry.length) {
    const c = entry[i] as string;
    if (c === "'" || c === '"') {
      const end = skipString(entry, i, c);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    } else if (c === "`") {
      i = skipTemplate(entry, i);
      last = i - 1;
      continue;
    } else {
      // A `:` inside a comment must not be mistaken for the key separator.
      const j = skipComment(entry, i);
      if (j !== i) {
        i = j;
        continue;
      }
      const end = regexEnd(entry, i, last);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    }
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") depth -= 1;
    else if (c === ":" && depth === 0) return i;
    if (!isSpace(c)) last = i;
    i += 1;
  }
  return -1;
}

/** Unquote a property key; returns null for computed keys, which we can't resolve statically. */
export function normalizeKey(raw: string): string | null {
  if (raw.startsWith("[")) return null;
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'")) ||
    (raw.startsWith("`") && raw.endsWith("`"))
  ) {
    return raw.slice(1, -1);
  }
  return raw;
}

/**
 * Index just past the `}` that closes the `{` at `open`, or the end of `text`.
 *
 * Running to the end still counts as a match: that is a file the dev server read
 * mid-keystroke, and the buckets already written in it should keep their styles.
 */
function matchBrace(text: string, open: number): number {
  let i = open + 1;
  let depth = 1;
  // The last code character, for telling a regular expression from a division.
  let last = open;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "'" || c === '"') {
      const end = skipString(text, i, c);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    } else if (c === "`") {
      i = skipTemplate(text, i);
      last = i - 1;
      continue;
    } else {
      const j = skipComment(text, i);
      if (j !== i) {
        i = j;
        continue;
      }
      const end = regexEnd(text, i, last);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    }
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    if (!isSpace(c)) last = i;
    i += 1;
  }
  return text.length;
}

/**
 * Every `{ … }` region in `text` that is a bucket map rather than an array
 * element, in source order.
 *
 * An `ss` argument — or a bucket's value — is often not the object itself:
 * `cond && { md: "p-6" }` and `cond ? { md: "p-6" } : { md: "p-2" }` are ordinary
 * ways to write one, and reading only text that *starts* with `{` drops their
 * classes. Silently, too: the class still reaches the element, there is just no
 * CSS behind it. So every brace group is taken, and both branches of a ternary
 * are enumerated, as everywhere else in this module.
 *
 * Braces inside `[ … ]` are skipped, because at runtime an object inside an array
 * is a `clsx` dictionary, not a nested map — its keys are class names, and the
 * caller reads them as such.
 *
 * Braces inside another *call* are skipped for the reason {@link dictionaryEntries}
 * skips them: `match(tone, { danger: "bg-red-50" })` is a lookup whose keys are
 * discriminant values, not breakpoints, and `ss(…, match(tone, {…}), …)` is the
 * documented way to write one. Reading it as a bucket map safelists `danger:bg-red-50`
 * — which nothing generates a rule for, so `tailess check` fails a healthy build. A
 * call this module *does* know is found by `scanCalls` on its own, and reaches here as
 * its own argument text, so nothing is lost by not descending into calls here.
 *
 * One of a function nobody here knows was long taken for a group when it had types on it, and
 * `ss(useMemo<Box>(() => ({ md: "p-4" }), []))` has its CSS that way. So an object that a
 * function in such a call returns is found all the same. One that the call is given may as
 * well be the options of a lookup: it goes to `given`, for a caller that can tell.
 */
export function objectLiterals(text: string, given: string[] = []): string[] {
  const found: Array<{ object: string; isGiven: boolean }> = [];
  // One entry per open paren: `null` when it opens a call, and how much was found before it
  // when it only groups, or opens a call that was taken for a group. A grouping paren is
  // transparent, so `ss((cond ? { md: "p-6" } : { md: "p-2" }))` still reads both.
  const frames: Array<{ before: number; isGiven: boolean } | null> = [];
  let calls = 0;
  let brackets = 0;
  let i = 0;
  // The last code character, for telling a regular expression from a division.
  let last = -1;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "'" || c === '"') {
      const end = skipString(text, i, c);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    } else if (c === "`") {
      i = skipTemplate(text, i);
      last = i - 1;
      continue;
    } else {
      const j = skipTypes(text, skipComment(text, i));
      if (j !== i) {
        i = j;
        continue;
      }
      const end = regexEnd(text, i, last);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    }
    if (c === "[") brackets += 1;
    else if (c === "]") {
      if (brackets > 0) brackets -= 1;
    } else if (c === "(") {
      const { callee, gives } = callAt(text, last, i);
      const isCall = callee !== "" && !gives;
      // A paren in such a call only groups what the call is given, unless a `=>` is before it.
      const isBody = text[last] === ">" && text[last - 1] === "=";
      const isGiven = gives || (!isBody && !!frames.at(-1)?.isGiven);
      frames.push(isCall ? null : { before: found.length, isGiven });
      if (isCall) calls += 1;
    } else if (c === ")") {
      const frame = frames.pop();
      if (frame === null) calls -= 1;
      // `({ … } as const)[tone]` is as much of a lookup as the one below.
      else if (frame !== undefined && lookupFollows(text, i + 1)) found.length = frame.before;
    } else if (c === "{" && brackets === 0 && calls === 0) {
      const end = matchBrace(text, i);
      // `{ primary: "bg-blue-600", danger: "bg-red-600" }[tone]` is a lookup that picks
      // one value, not a map: its keys are discriminants, and reading them as variants
      // put `primary:bg-blue-600` in the candidate list for `check` to fail. The values
      // are string literals, which the sweep over this text already reads.
      const isGiven = !!frames.at(-1)?.isGiven;
      if (!lookupFollows(text, end)) found.push({ object: text.slice(i, end), isGiven });
      last = end - 1;
      i = end;
      continue;
    }
    if (!isSpace(c)) last = i;
    i += 1;
  }
  const out: string[] = [];
  for (const { object, isGiven } of found) (isGiven ? given : out).push(object);
  return out;
}

/** True when what ends at `end` is indexed straight away: `{…}[key]`, `({…})?.[key]`. */
function lookupFollows(text: string, end: number): boolean {
  let j = end;
  while (j < text.length && /\s/.test(text[j] as string)) j += 1;
  return text[j] === "[" || (text[j] === "?" && text[j + 1] === "." && text[j + 2] === "[");
}

/**
 * The name a `(` behind `last` calls, or `""` where that only groups. `last` is the last
 * code character before it, so a comment and type arguments in between have been stepped
 * over; `pick?.(…)` and `pick!(…)` call `pick` as well.
 */
function calleeBefore(text: string, last: number): string {
  let end = last;
  if (text[end] === "." && text[end - 1] === "?") end = skipSpaceBack(text, end - 2);
  if (text[end] === "!") end = skipSpaceBack(text, end - 1);
  let start = end;
  while (start >= 0 && nameChar.test(text[start] as string)) start -= 1;
  return text.slice(start + 1, end + 1);
}

/**
 * What the `(` at `i` calls, if anything, given the last code character before it. `gives`
 * is for a call that was long taken for a group, since it is written `pick<Tone>(…)`,
 * `pick?.(…)` or `pick!(…)`. See {@link objectLiterals}.
 */
function callAt(text: string, last: number, i: number): { callee: string; gives: boolean } {
  const callee = calleeBefore(text, last);
  const plain = /[\w$]/.test(text[last] ?? "") && text.slice(last + 1, i).trim() === "";
  return { callee, gives: !plain && !/^(?:|match|cn|clsx)$/.test(callee) };
}

/** The last character at `i` or before it that is no whitespace, or -1. */
function skipSpaceBack(text: string, i: number): number {
  while (i >= 0 && isSpace(text[i] as string)) i -= 1;
  return i;
}

/**
 * {@link calleeBefore} the other way round: where the `(` is that calls the name ending
 * before `i`, or -1 when nothing does.
 */
export function callOpens(text: string, i: number): number {
  let j = skipTrivia(text, i);
  if (text[j] === "!") j = skipTrivia(text, j + 1);
  if (text.startsWith("?.", j)) j += 2;
  j = skipTrivia(text, skipTypes(text, j));
  return text[j] === "(" ? j : -1;
}

/** A key of a `clsx` dictionary, and the text of what it holds: `hidden` for `{ hidden }`. */
export interface DictionaryEntry {
  key: string;
  value: string;
}

/**
 * Every statically-known entry of the `{ … }` groups in `text` that sit where a
 * *class value* goes.
 *
 * A `clsx` dictionary spells a class as a **key** — `{ hidden: !open }` — so the
 * class never appears as a string literal and the sweep that collects those cannot
 * see it, while the runtime emits it like any other class. Shorthand counts too:
 * `{ hidden }` is `{ hidden: hidden }` and produces the same class.
 *
 * Which groups qualify is exactly the runtime's own rule, because the same syntax
 * means different things in different places:
 *
 * - inside an array, or inside `cn(…)` / `clsx(…)`, an object is always a
 *   dictionary — that is the documented way to write one;
 * - the options of `match(size, { sm: "p-1" })` are a lookup, whose keys are discriminant
 *   values, and reading them as classes would safelist a rule for every variant name in
 *   the project. What it picks is a class value, so an object *in* an option is a
 *   dictionary, and so is one for the fallback. `{ sm: "p-1" }[size]` picks the same way;
 * - inside any *other* call it is not;
 * - standing on its own it depends on the caller, which is what `bare` says. For
 *   `on`/`until`/`data`/… the argument is a class value, so it is a dictionary;
 *   in an `ss` bucket the same object is a nested bucket map, and
 *   {@link parseObject} reads those keys as variants instead.
 *
 * `listing` is false for the check that asks what an object was *meant* as. It takes no
 * shorthand for an answer (see {@link collectEntries}), and leaves the options of a `match`
 * out: that call is checked by itself. `depth` is how many others this value stands in.
 */
export function dictionaryEntries(
  text: string,
  bare: boolean,
  listing = true,
  depth = 0,
): DictionaryEntry[] {
  const out: DictionaryEntry[] = [];
  if (depth > maxValueNesting) return out;
  // `regions` counts enclosing class-value scopes, `foreign` enclosing calls that are
  // neither. A group is read by itself, and is transparent to both.
  const frames: string[] = [];
  let regions = 0;
  let foreign = 0;
  let i = 0;
  // The last code character, for telling a regular expression from a division, and the one
  // the last call ended in: a `(` right after that calls what came of it.
  let last = -1;
  let called = -1;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "'" || c === '"') {
      const end = skipString(text, i, c);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    } else if (c === "`") {
      i = skipTemplate(text, i);
      last = i - 1;
      continue;
    } else {
      const j = skipTypes(text, skipComment(text, i));
      if (j !== i) {
        i = j;
        continue;
      }
      const end = regexEnd(text, i, last);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    }

    const { callee, gives } = c === "(" ? callAt(text, last, i) : { callee: "", gives: false };
    const isMatch = callee === "match" && listing;
    if (c === "{" || (c === "(" && (callee === "" || isMatch || gives))) {
      const end = matchBrace(text, i);
      // An object in such a call is no dictionary: `variants(…)({ tone })` hands on no `tone`.
      const isCall = called !== -1 && called === last;
      if (foreign === 0) {
        const group = gives ? butObjects(text.slice(i, end)) : text.slice(i, end);
        const inValue = (regions > 0 || bare) && !isCall;
        const entries = isMatch
          ? matchEntries(group, listing, depth + 1)
          : lookupFollows(text, end) && !isCall
            ? optionEntries(group, inValue, listing, depth + 1)
            : groupEntries(group, inValue, listing, depth + 1);
        for (const entry of entries) out.push(entry);
      }
      last = end - 1;
      if (isCall || isMatch || gives) called = last;
      i = end;
      continue;
    }

    if (c === "[") {
      frames.push("region");
      regions += 1;
    } else if (c === "(") {
      const region = callee === "cn" || callee === "clsx";
      frames.push(region ? "region" : "foreign");
      if (region) regions += 1;
      else foreign += 1;
    } else if (c === "]" || c === ")") {
      const frame = frames.pop();
      if (frame === "region") regions -= 1;
      else if (frame === "foreign") foreign -= 1;
      if (c === ")") called = i;
    }
    if (!isSpace(c)) last = i;
    i += 1;
  }
  return out;
}

/** What stands in `(…)`, which a file being typed may end without closing. */
const inParens = (group: string): string => group.slice(1, group.endsWith(")") ? -1 : undefined);

/** The `(…)` of a call without the objects it is given, which may be a lookup's options. */
const butObjects = (args: string): string =>
  `(${splitArgs(inParens(args))
    .flatMap((arg) => (functionValue.test(arg) ? arg : operands(arg, true)))
    .filter((part) => !part.startsWith("{"))
    .join()})`;

/** {@link dictionaryEntries} of a group: `(…)`, or an object, which is a dictionary if `bare`. */
function groupEntries(
  group: string,
  bare: boolean,
  listing: boolean,
  depth: number,
): DictionaryEntry[] {
  if (group.startsWith("(")) return dictionaryEntries(inParens(group), bare, listing, depth);
  return bare ? collectEntries(group, listing, depth) : [];
}

/**
 * {@link dictionaryEntries} of what `match(size, options, fallback)` may hand on, given its
 * arguments. Wherever it stands they are class values, and never a map.
 */
function matchEntries(args: string, listing: boolean, depth: number): DictionaryEntry[] {
  const [, options = "", fallback = ""] = splitArgs(inParens(args));
  return [
    ...optionEntries(options, true, listing, depth),
    ...dictionaryEntries(fallback, true, listing, depth),
  ];
}

/**
 * {@link dictionaryEntries} of what is picked from: the options of a `match`, or the object in
 * `{ … }[size]`. An option's own key is what is asked for, so it is its value that is read.
 */
function optionEntries(
  text: string,
  bare: boolean,
  listing: boolean,
  depth: number,
): DictionaryEntry[] {
  // A list is picked from by number, and what stands in one is read wherever it stands.
  const out = dictionaryEntries(text, false, listing, depth);
  if (depth > maxValueNesting) return out;
  for (const option of objectLiterals(text).flatMap(entriesOf)) {
    const entries = option.startsWith("...")
      ? optionEntries(option.slice(3), bare, listing, depth + 1)
      : dictionaryEntries(entryValue(option) ?? "", bare, listing, depth);
    for (const entry of entries) out.push(entry);
  }
  return out;
}

/** The entries of an object literal, each without the comments in front of it. */
export function entriesOf(object: string): string[] {
  return splitArgs(object.trim().replace(/^\{|\}$/g, "")).map((entry) =>
    entry.slice(skipTrivia(entry, 0)).trim(),
  );
}

/** What an entry of an object gives its key, whatever that is; not one with none: `{ md }`. */
export function entryValue(entry: string): string | undefined {
  const colon = topLevelColon(entry);
  return colon === -1 ? undefined : entry.slice(colon + 1).trim();
}

/**
 * The statically-known entries of one `{ … }` group.
 *
 * `listing` says whether `{ hidden }` counts. For enumeration it does — its key is also
 * its value, so `hidden` really is a class the runtime can build. For deciding whether an
 * object was *meant* as something else it does not: a destructuring parameter is written
 * `({ open, dark }) =>` and is the commonest object literal in a React file, while the
 * mistake being looked for always spells its entries out.
 */
function collectEntries(group: string, listing: boolean, depth: number): DictionaryEntry[] {
  const out: DictionaryEntry[] = [];
  for (const entry of entriesOf(group)) {
    if (entry === "") continue;
    if (entry.startsWith("...")) {
      // `...(dense && { hidden: true })` adds the keys of an object written right there.
      for (const own of dictionaryEntries(entry.slice(3), true, listing, depth)) out.push(own);
      continue;
    }
    const colon = topLevelColon(entry);
    // No colon is shorthand — `{ hidden }` — whose key is also its value.
    if (colon === -1 && !listing) continue;
    const key = normalizeKey(colon === -1 ? entry : entry.slice(0, colon).trim());
    if (key !== null) out.push({ key, value: entry.slice(colon + 1).trim() });
  }
  return out;
}

/** Leading whitespace and comments before a property's key. */
const leadingTrivia = /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/;
/** The keys read for their presence: bare, or quoted, at the start of a property. */
const declaredKey = {
  slots: /^(?:slots|["']slots["'])\s*(?::|$)/,
  extend: /^(?:extend|["']extend["'])\s*(?::|$)/,
  variants: /^(?:variants|["']variants["'])\s*(?::|$)/,
  compound: /^(?:compound|["']compound["'])\s*(?::|$)/,
  compoundVariants: /^(?:compoundVariants|["']compoundVariants["'])\s*(?::|$)/,
  defaults: /^(?:defaults|["']defaults["'])\s*(?::|$)/,
  defaultVariants: /^(?:defaultVariants|["']defaultVariants["'])\s*(?::|$)/,
} as const;

/**
 * The keys only a recipe's config has — what the types call `ConfigShaped` and the
 * runtime `configKeys`, in `utils/variants.ts`. The three have to name the same keys:
 * which of `variants()`' arguments is the config is one question, asked in three places.
 */
export const configKeys = Object.keys(declaredKey) as ReadonlyArray<keyof typeof declaredKey>;

/**
 * True when the object literal `config` declares `name` at all — including the shorthand
 * `{ slots }`, which {@link parseObject} skips.
 *
 * `parseObject` answers what a key's *value* is, and rightly ignores a property whose
 * value carries no readable class. One reading turns on whether the key is there at all:
 * a recipe with slots has option values one level deeper, whether or not the map was
 * written inline. Hoisted to a const, or built with a spread, the slot *names* are
 * invisible while the recipe is still slotted — and answering "not slotted" there emitted
 * `root:md:p-8`, a candidate matching no utility, in place of the `md:p-8` the runtime
 * really builds.
 */
export function declaresKey(config: string, name: keyof typeof declaredKey): boolean {
  const t = config.trim();
  if (!t.startsWith("{")) return false;
  const close = t.lastIndexOf("}");
  const inner = close > 0 ? t.slice(1, close) : t.slice(1);
  const pattern = declaredKey[name];
  return splitArgs(inner).some((raw) => pattern.test(raw.replace(leadingTrivia, "")));
}

/**
 * True if `text` is nothing but one object literal.
 *
 * Such a value is a bucket map and only a bucket map, so its own text carries no
 * classes — which is what lets the caller skip the over-approximating token sweep
 * and avoid emitting candidates the runtime can never produce.
 */
export function isObjectLiteral(text: string): boolean {
  const t = text.trim();
  return t.startsWith("{") && matchBrace(t, 0) === t.length;
}

/** True if `text` (trimmed) is an array literal. */
export function isArrayLiteral(text: string): boolean {
  return text.trim().startsWith("[");
}

/**
 * Every `[ … ]` group in `text` outside strings and comments, in source order.
 *
 * What `on(cond ? ["dark", "hover"] : "focus", …)` needs: each list is one stack of
 * states, and each string outside a list is a state of its own.
 */
export function arrayLiterals(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  // The last code character, for telling a regular expression from a division.
  let last = -1;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "'" || c === '"') {
      const end = skipString(text, i, c);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    } else if (c === "`") {
      i = skipTemplate(text, i);
      last = i - 1;
      continue;
    } else {
      const j = skipComment(text, i);
      if (j !== i) {
        i = j;
        continue;
      }
      const end = regexEnd(text, i, last);
      if (end !== -1) {
        last = end - 1;
        i = end;
        continue;
      }
    }
    if (c === "[") {
      const end = matchBrace(text, i);
      out.push(text.slice(i, end));
      last = end - 1;
      i = end;
      continue;
    }
    if (!isSpace(c)) last = i;
    i += 1;
  }
  return out;
}

/**
 * The inside of the array literal `text` holds, or `text` itself if it holds none.
 *
 * A list is not only ever written `[ … ]`: `[ … ] as const`, `[ … ] satisfies
 * ReadonlyArray<…>` and `([ … ])` are ordinary TypeScript, and testing for text that
 * starts and ends with a bracket dropped every entry of all three.
 */
export function arrayBody(text: string): string {
  const t = text.trim();
  let open = 0;
  while (t[open] === "(" || (t[open] !== undefined && /\s/.test(t[open] as string))) open += 1;
  if (t[open] !== "[") return t;
  const end = matchBrace(t, open);
  return t.slice(open + 1, t[end - 1] === "]" ? end - 1 : end);
}

/**
 * The index of every top-level `op` in `blank` — the value with its strings and comments
 * masked. Top level means outside every `()`, `[]` and `{}`.
 */
function topLevel(blank: string, op: RegExp): number[] {
  const found: number[] = [];
  let depth = 0;
  for (let i = 0; i < blank.length; i += 1) {
    const c = blank[i];
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") depth -= 1;
    else if (depth === 0) {
      // The longest one looked for is ` instanceof `.
      const [match = ""] = op.exec(blank.slice(i, i + 12)) ?? [];
      if (match === "") continue;
      found.push(i);
      i += match.length - 1;
    }
  }
  return found;
}

/**
 * How many brackets deep a value may go and still be followed to its parts. What follows one
 * calls itself for every level, and a generated value can go deeper than the stack. That must
 * not fail the build, and a `catch` alone cannot see to it: a pattern is compiled where it is
 * first used, and with no stack left for that, Node 22 ends the whole process. Code written by
 * a person nests ten deep.
 */
const maxBracketDepth = 200;

/** Whether `text` nests too deep to be followed: see {@link maxBracketDepth}. */
export function tooDeep(text: string): boolean {
  // Too short to hold that many, as nearly every value is.
  if (text.length <= 2 * maxBracketDepth) return false;
  let depth = 0;
  for (const [bracket] of maskLiterals(text, true).matchAll(/[([{}\])]/g)) {
    depth += "([{".includes(bracket) ? 1 : -1;
    if (depth > maxBracketDepth) return true;
  }
  return false;
}

/**
 * Whether `error` is the stack running out, for what goes deep with no bracket to count: a
 * ternary with thousands of branches, a name that stands for a name. Node 26 throws a
 * `SyntaxError` where it had a pattern to compile there.
 */
export const outOfStack = (error: unknown): boolean =>
  error instanceof RangeError ||
  (error instanceof SyntaxError && /stack overflow/i.test(error.message));

/** Where the bracket opening `blank` closes, or -1. */
export function closing(blank: string): number {
  let depth = 0;
  for (let i = 0; i < blank.length; i += 1) {
    const c = blank[i];
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if ((c === ")" || c === "]" || c === "}") && --depth === 0) return i;
  }
  return -1;
}

/**
 * The top-level `?` of a ternary in `blank` and the `:` that closes it, or `undefined`.
 * `?.` and `??` are not ternaries; a nested ternary's `:` is its own.
 */
function ternary(blank: string): [question: number, colon: number] | undefined {
  let depth = 0;
  let question = -1;
  let nested = 0;
  for (let i = 0; i < blank.length; i += 1) {
    const c = blank[i];
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") depth -= 1;
    else if (depth !== 0) continue;
    else if (c === "?") {
      if (blank[i + 1] === "." || blank[i + 1] === "?" || blank[i - 1] === "?") continue;
      if (question === -1) question = i;
      else nested += 1;
    } else if (c === ":" && question !== -1) {
      if (nested === 0) return [question, i];
      nested -= 1;
    }
  }
  return undefined;
}

/**
 * Where the parts of an expression that can be its value are: both branches of a ternary,
 * both sides of `||` and `??`, the last of an `&&` chain — the ones before it are
 * conditions. `blank` is the expression with its strings and comments masked.
 *
 * Positions rather than text, because {@link operands} is not alone in asking: what a name
 * stands for (`names.ts`) depends on where in the file it is written, and a second copy of
 * this would only have to disagree with it once.
 */
export function operandRanges(blank: string, from = 0, to = blank.length): [number, number][] {
  const start = from + (/\S/.exec(blank.slice(from, to))?.index ?? to - from);
  const text = blank.slice(start, to).trimEnd();
  const inner = (a: number, b: number) => operandRanges(blank, start + a, start + b);
  if (text.startsWith("(") && closing(text) === text.length - 1) return inner(1, text.length - 1);
  const split = ternary(text);
  if (split) return [...inner(split[0] + 1, split[1]), ...inner(split[1] + 1, text.length)];
  const either = topLevel(text, /^(?:\|\||\?\?)/);
  if (either.length > 0) {
    return [-2, ...either].flatMap((at, i) => inner(at + 2, either[i] ?? text.length));
  }
  const last = topLevel(text, /^&&/).at(-1);
  if (last !== undefined) return inner(last + 2, text.length);
  return [[start, start + text.length]];
}

/**
 * The parts of an expression that can be its value: those {@link operandRanges} finds, and
 * every element of an array.
 *
 * A literal anywhere used to vouch for the whole value, so `cond ? size : "p-2"`,
 * `[size, "flex"]` and `size ?? "p-2"` all read as fine while `size` built a class nothing
 * enumerated.
 *
 * An array is split into its elements only once no operator splits the text:
 * `["sm", "md"].includes(size) ? "p-2" : "p-4"` is a condition in front of a ternary, and
 * reading it as a list kept the condition's strings and lost both branches. `keepLists`
 * hands a list back whole, for `on`, where a list is one stack of states.
 *
 * What `+` puts together stays one part, whatever it starts with: {@link summands} takes it
 * apart. So does a value that is {@link tooDeep}.
 */
export function operands(value: string, keepLists = false): string[] {
  if (tooDeep(value)) return [value];
  return operandRanges(maskLiterals(value, true)).flatMap(([from, to]) => {
    const part = value.slice(from, to);
    if (keepLists || !isArrayLiteral(part) || summands(part).length > 1) return [part];
    return splitArgs(arrayBody(part)).flatMap((element) => operands(element));
  });
}

/** A numeric literal up to the sign of its exponent: the `1e` of `1e+3`. */
const beforeExponent = /(?<![\w$.])\.?\d[\d_.]*[eE]$/;

/**
 * The pieces `+` puts a part of {@link operands} together from, `"text-"` and `size` of
 * `"text-" + size`, or the part alone. A sign puts nothing together, nor does `i++` or
 * `1e+3`, and `size + tone === "ab"` is an answer: a comparison binds looser than a `+`.
 */
export function summands(part: string): string[] {
  const blank = maskLiterals(part, true);
  if (topLevel(blank, comparison).length > 0) return [part];
  const seams = topLevel(blank, /^\+[+=]?/).filter((at) => {
    if (blank[at + 1] === "+" || blank[at + 1] === "=") return false;
    let last = skipSpaceBack(blank, at - 1);
    // `sizes[tone]! + " p-1"`
    while (blank[last] === "!") last = skipSpaceBack(blank, last - 1);
    // A value ends right where a `/` would divide it.
    return !regexAfter(blank, last) && !beforeExponent.test(blank.slice(Math.max(0, at - 40), at));
  });
  return [-1, ...seams].map((at, i) => part.slice(at + 1, seams[i]).trim());
}

/**
 * The string literals `text` can evaluate to: those in the parts {@link operands} returns.
 *
 * A literal in a condition is not one of them. `on(mode === "touch" ? "active" : "hover",
 * …)` builds `active:` or `hover:`, and reading every literal in the argument put
 * `touch:underline` among the candidates — which nothing generates a rule for, so `check`
 * failed code that works. `data("words", name.includes(" ") ? "many" : "one", …)` was
 * the diagnostics' version of it: the `" "` it tests for, reported as whitespace inside
 * the variant.
 */
export function valueStrings(text: string): string[] {
  return operands(text).flatMap((part) => extractStrings(part));
}

/** A comparison at the start of the text: `===`, `!==`, `==`, `!=`, `<=`, `>=`, ` < `, ` > `, `in`, `instanceof`. */
const comparison = /^(?:[=!]==?|[<>]=|\s[<>]\s|\s(?:in|instanceof)\s)/;

/** Text that ends in the name of a call that only ever answers `true` or `false`. */
const predicateName =
  /(?:\.\s*(?:includes|startsWith|endsWith|test|has|hasOwn|hasOwnProperty|hasAttribute|some|every|isArray|matches|contains)|(?:^|[^\w$.])Boolean)\s*$/;

/**
 * Whether a value part answers yes or no — a comparison, a negation, or a call that only
 * ever returns `true` or `false` — so that it is one of those two, and never a literal in
 * it. A part of {@link operands}: a ternary or a `&&` has already been split.
 *
 * What an attribute's value needs. `data("active", tab === "home", …)` builds
 * `data-[active=true]:` or `data-[active=false]:`; reading its literal enumerated
 * `data-[active=home]:`, a class the call never builds, and `check` passed while both of
 * the call's own were unstyled. `data("multiword", text.includes(" "), …)` was reported as
 * whitespace inside the variant, with advice to write the space it tests for as `_`.
 *
 * A bare `<` or `>` counts only with whitespace on both sides, as a comparison is
 * written: `Array<string>` and `<const>[…]` are types.
 */
export function yesOrNo(part: string): boolean {
  const blank = maskLiterals(part.trim(), true);
  if (/^!(?!=)/.test(blank) || topLevel(blank, comparison).length > 0) return true;
  if (!blank.endsWith(")")) return false;
  // The parenthesis the last one closes, and the name in front of it.
  let depth = 0;
  for (let i = blank.length - 1; i >= 0; i -= 1) {
    const c = blank[i];
    if (c === ")" || c === "]" || c === "}") depth += 1;
    else if ((c === "(" || c === "[" || c === "{") && --depth === 0) {
      return predicateName.test(blank.slice(0, i));
    }
  }
  return false;
}

/**
 * Scan source code for tailess helper calls (bare or as a method, e.g. `st.ss`)
 * and return each with its raw top-level arguments. Nested calls are found too,
 * since the search covers the argument text as well.
 *
 * The search deliberately looks only at the call site, never at what surrounds
 * it. Tracking JavaScript context across a whole file cannot work here: the
 * files we scan are mostly *not* JavaScript. In `.vue`, `.svelte`, `.html`,
 * `.astro` and `.md` — and in the JSX half of a `.tsx` file — a quote is usually
 * an attribute delimiter or an apostrophe in prose, not a string literal. Read
 * as JavaScript, `<div>Let's go</div>` opens a string that runs to the next
 * apostrophe in the file, and every tailess call in between disappears. That is
 * a silent failure of exactly the kind this package exists to prevent: the class
 * still lands on the element, it just has no CSS.
 *
 * So a helper name inside a string or a comment is matched too, and yields
 * candidates. That is the trade this module already makes everywhere else —
 * `@source inline(...)` ignores a candidate that matches no utility, so an extra
 * one costs a moment of compile time, while a missing one costs the user a
 * broken layout they cannot debug.
 */
export function scanCalls(code: string): RawCall[] {
  return callsMatching(code, callPattern);
}

/**
 * A function, which a class value drops as it does `false`: `() => …`, `x => …`,
 * `function …`. `on("hover", ({ base }) => render(base))` builds nothing.
 */
export const functionValue =
  /^(?:async\s*)?(?:<[^()]*>\s*)?(?:function\b|\([^()]*(?:\([^()]*\)[^()]*)*\)\s*(?::[^=]*)?=>|[A-Za-z_$][\w$]*\s*=>)/;

/**
 * What stands between the parentheses of the call at `at`, as {@link scanCalls} read it:
 * its arguments before they were split and trimmed, so that an index into them is one into
 * the file.
 */
export function argumentText(code: string, name: string, at: number): string {
  return readParen(code, at, name === "variants");
}

/**
 * `match(` and `cn(` — which are not in {@link helperNames}: what they are given are literals
 * Tailwind reads itself, so there is nothing to enumerate, and renaming either loses nothing.
 * Only the diagnostics read them, for an `ss` map written where a class value goes.
 */
const unprefixingCalls = { match: callOf("match"), cn: callOf("cn") };

/** Every call of `name` in `code` with an object in it somewhere. See {@link unprefixingCalls}. */
export function scanUnprefixingCalls(code: string, name: keyof typeof unprefixingCalls): RawCall[] {
  return callsMatching(code, unprefixingCalls[name], true);
}

/** `withObject` leaves a call out that has no `{` between its parentheses. */
function callsMatching(code: string, pattern: RegExp, withObject = false): RawCall[] {
  const calls: RawCall[] = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(code); match !== null; match = pattern.exec(code)) {
    const name = match[1];
    if (name === undefined) continue;
    // The pattern ends at the `(`, so the match's last character is the paren.
    const open = match.index + match[0].length - 1;
    const args = readParen(code, open, name === "variants");
    if (withObject && !args.includes("{")) {
      // Nor has any call in there. Read one by one, a deep nest of them is read as often as
      // it is deep.
      pattern.lastIndex = open + 1 + args.length;
      continue;
    }
    calls.push({
      name,
      args: splitArgs(args),
      receiver: receiverBefore(code, match.index),
      at: open,
    });
  }
  return calls;
}

/**
 * `foo` in `foo.ss(`, at the end of the text before the name — or the `)` / `]` that
 * ends an expression, as in `$(el).on(` or `items[0].on(`, which no import can name.
 */
const memberReceiver = /([A-Za-z_$][\w$]*|[)\]])\s*\??\.\s*$/;

/**
 * The identifier a call was reached through, `")"` or `"]"` when it was reached through
 * an expression, or `""` when it was called bare.
 *
 * The lookback is bounded: an identifier and a dot are a few characters, and this runs
 * once per matched call across every file in the project.
 */
function receiverBefore(code: string, at: number): string {
  return memberReceiver.exec(code.slice(Math.max(0, at - 80), at))?.[1] ?? "";
}

/**
 * Like {@link scanCalls}, but skipping the calls that sit inside another matched
 * call's arguments.
 *
 * Reporting every descendant is right when the whole file is the input — that is
 * what makes a nested call yield its own candidates. Following a *bucket value* is
 * different: the walk recurses into each call it finds, so reporting descendants
 * alongside their ancestor would visit the same call once per ancestor, and a
 * chain of nested calls would cost exponentially more than it is long.
 */
export function outerCalls(code: string): RawCall[] {
  const calls: RawCall[] = [];
  outerCallPattern.lastIndex = 0;
  for (
    let match = outerCallPattern.exec(code);
    match !== null;
    match = outerCallPattern.exec(code)
  ) {
    const name = match[1];
    if (name === undefined) continue;
    const open = match.index + match[0].length - 1;
    const args = readParen(code, open, name === "variants");
    calls.push({ name, args: splitArgs(args), receiver: receiverBefore(code, match.index) });
    // Resume past this call's own arguments; the recursion reaches what is inside
    // them through this call rather than beside it.
    outerCallPattern.lastIndex = Math.max(outerCallPattern.lastIndex, open + 1 + args.length);
  }
  return calls;
}
