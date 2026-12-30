import { blanking, isSpace, regexAfter, regexEnd, skipComment, skipString } from "./scan.js";

/**
 * What in a file is code, by the language the file is written in.
 *
 * `//` opens a comment in code, and in the text of markup it is most of a URL. Read as one
 * language, `<a>http://x.io {ss({ md: size })}</a>` had its call commented out by the link
 * before it, and `src/*.ts` in a Vue template commented out the rest of the file, the import
 * of tailess in the `<script>` below it included. A lone backtick in a sentence took what
 * followed for a template.
 *
 * So a file is read by its kind. A page (Vue, Svelte, Astro, HTML, Markdown) is text and
 * tags with code inside them, and a script is code that may hold elements, whose children
 * are text again. Each language says where its code starts: `{…}`, `{{ … }}`, `:class="…"`,
 * a `<script>`, the `---` of an Astro component.
 *
 * What is called a comment here is one to the language's own compiler. Text is left alone:
 * nothing in it runs either, but taking code for text would hide a call that does, and
 * taking text for code is what this file is here to stop.
 */

/** What a stretch of a file is, where it is neither plain code nor text. A hole is a template's. */
type Kind = "comment" | "string" | "template" | "hole" | "regex";
type Part = [kind: Kind, from: number, to: number];

/** A script without markup, scripts with it, and the pages. */
type Language = "script" | "jsx" | "astro" | "vue" | "svelte" | "html" | "mdx" | "svx" | "markdown";

const languages: Readonly<Record<string, Language>> = {
  ts: "script",
  mts: "script",
  cts: "script",
  // JavaScript may hold JSX whatever its extension.
  tsx: "jsx",
  jsx: "jsx",
  js: "jsx",
  mjs: "jsx",
  cjs: "jsx",
  vue: "vue",
  svelte: "svelte",
  astro: "astro",
  html: "html",
  htm: "html",
  mdx: "mdx",
  // Markdown and Svelte in one, as mdsvex reads it.
  svx: "svx",
  md: "markdown",
  markdown: "markdown",
};

/** A line that starts with a tag, which is the group, or with a statement. */
const tagOrStatement = /^[ \t]*(?:(<)|(?:import|export|const|let|var|function|class)\b)/m;

/**
 * The language of `code`, by its file's extension. A project can scan others than these, as
 * `.erb`, and `diagnose` can be handed code with no file at all. Then the code has to tell: a
 * page starts with a tag, and a module has its imports before any.
 */
function languageOf(code: string, file = ""): Language {
  const named = languages[/\.(\w+)$/.exec(file)?.[1]?.toLowerCase() ?? ""];
  if (named === "markdown") return markdownOf(code);
  return named ?? (tagOrStatement.exec(code)?.[1] === undefined ? "jsx" : "html");
}

interface Reader {
  /** What is being read: a file, or one script or attribute of it. */
  text: string;
  /** Where `text` starts in the file. */
  offset: number;
  language: Language;
  /** What has been found, in the file's own positions. */
  parts: Part[];
  /** Each `<` that was read as an element's and turned out to open none. */
  operators: Set<number>;
  /** What `text` does not hold from where on, so that a search in vain is made once. */
  missing: Map<string, number>;
  /** How deep in elements, holes and templates `text` is being read. */
  nesting: number;
  /** How many more characters to look at before guessing no further; see {@link readElement}. */
  budget: { left: number };
}

/**
 * How deep elements, holes and templates may nest. Every file of a project comes through
 * here, and a run of a hundred thousand backticks has to end in a wrong answer rather than a
 * `RangeError` that fails the build. Code written by a person nests ten deep.
 */
const maxNesting = 200;

/** `reader` one level further in, where the code is in `language`. */
function inside(reader: Reader, language: Language = reader.language): Reader {
  return { ...reader, language, nesting: reader.nesting + 1 };
}

function note(reader: Reader, kind: Kind, from: number, to: number): void {
  reader.parts.push([kind, reader.offset + from, reader.offset + to]);
}

/** Read `text` from `from` to `to` as a script of its own, whose end is known beforehand. */
function readPiece(reader: Reader, from: number, to: number, language: Language): void {
  const piece: Reader = {
    ...inside(reader, language),
    text: reader.text.slice(from, to),
    offset: reader.offset + from,
    operators: new Set(),
    missing: new Map(),
  };
  readCode(piece, 0, "end");
}

/** Where `what` next stands, from `i` on, or -1. */
function find({ text, missing }: Reader, what: RegExp, i: number): number {
  if (i >= (missing.get(what.source) ?? text.length)) return -1;
  const at = text.slice(i).search(what);
  if (at === -1) missing.set(what.source, i);
  return at === -1 ? -1 : i + at;
}

/**
 * Read code from `i` to where it ends, which is the end of the text or, as `until` says, the
 * `}` nothing in the code opened, the first blank line outside every bracket, or a `---`.
 * Returns the index of that, or the text's length.
 */
function readCode(reader: Reader, i: number, until: "end" | "}" | "blank line" | "---"): number {
  const { text, budget } = reader;
  let braces = 0;
  let others = 0;
  // The last code character, for telling a regular expression from a division and an element
  // from a comparison, and where the last element ended: another may follow it in Astro.
  let last = -1;
  let element = -1;
  while (i < text.length) {
    budget.left -= 1;
    const c = text[i] as string;
    let end = -1;
    if (c === "'" || c === '"') {
      end = skipString(text, i, c);
      if (end !== -1) note(reader, "string", i, end);
    } else if (c === "`") {
      end = readTemplate(reader, i);
    } else if (c === "/") {
      const comment = skipComment(text, i);
      if (comment !== i) {
        note(reader, "comment", i, comment);
        i = comment;
        continue;
      }
      end = regexEnd(text, i, last);
      if (end !== -1) note(reader, "regex", i, end);
    } else if (c === "<") {
      if ((element !== -1 && element === last) || regexAfter(text, last)) {
        end = readElement(reader, i);
        if (end !== -1) element = end - 1;
      }
    } else if (c === "{") {
      braces += 1;
    } else if (c === "}") {
      if (braces === 0 && until === "}") return i;
      braces -= 1;
    } else if (c === "(" || c === "[") {
      others += 1;
    } else if (c === ")" || c === "]") {
      others -= 1;
    } else if (c === "-") {
      if (until === "---" && text.startsWith("---", i)) return i;
    } else if (c === "\n" && until === "blank line") {
      if (braces <= 0 && others <= 0 && blankLine(text, i + 1)) return i;
    }
    if (end !== -1) {
      last = end - 1;
      i = end;
      continue;
    }
    if (!isSpace(c)) last = i;
    i += 1;
  }
  return text.length;
}

/** {@link readCode} up to an end that has to come. Without it, returns -1 and finds nothing. */
function readTo(reader: Reader, i: number, until: "}" | "---"): number {
  const found = reader.parts.length;
  const end = readCode(reader, i, until);
  if (end < reader.text.length) return end;
  reader.parts.length = found;
  return -1;
}

/** Whether `pattern`, which is sticky, matches `text` at `i`. */
function startsAt(pattern: RegExp, text: string, i: number): boolean {
  pattern.lastIndex = i;
  return pattern.test(text);
}

/** Whether nothing but space is on the line starting at `i`. */
function blankLine(text: string, i: number): boolean {
  while (text[i] === " " || text[i] === "\t" || text[i] === "\r") i += 1;
  return i >= text.length || text[i] === "\n";
}

/** Read the template starting at `start`, and the code in its `${…}`. Returns its end. */
function readTemplate(reader: Reader, start: number): number {
  const { text } = reader;
  // One level too many is stepped over, as {@link maxNesting} says.
  if (reader.nesting > maxNesting) return start + 1;
  const within = inside(reader);
  let i = start + 1;
  while (i < text.length && text[i] !== "`") {
    if (text[i] === "\\") i += 2;
    else if (text[i] === "$" && text[i + 1] === "{") {
      const from = i + 1;
      i = readCode(within, i + 2, "}") + 1;
      note(reader, "hole", from, Math.min(i, text.length));
    } else i += 1;
  }
  const end = Math.min(i + 1, text.length);
  note(reader, "template", start, end);
  return end;
}

/** Something in markup that is not text: where it ends, and for a tag what it opens or closes. */
interface Met {
  end: number;
  opens: -1 | 0 | 1;
  name?: string;
}

/**
 * Where the element starting at `start` ends, or -1 when the `<` there opens none: it
 * compares two values, or opens type parameters.
 *
 * Whether it does is settled by reading on, as `<T>(value: T) => value` starts like an
 * element named `T`. An element that its own closing tag does not end is not one, nor is one
 * with a `}` or, after a `(`, an arrow in its text. What was found on the way is then dropped
 * and the code read again, which a file made of `<a>` alone would turn into hours:
 * {@link Reader.budget} is what that may cost.
 */
function readElement(reader: Reader, start: number): number {
  const { language, parts, operators, budget } = reader;
  if (language !== "jsx" && language !== "astro") return -1;
  if (operators.has(start) || reader.nesting > maxNesting || budget.left < 0) return -1;
  const found = parts.length;
  const end = elementEnd(inside(reader), start);
  if (end === -1) {
    parts.length = found;
    operators.add(start);
  }
  return end;
}

function elementEnd(reader: Reader, start: number): number {
  const { text, language, budget } = reader;
  const tag = readTag(reader, start);
  if (tag === undefined || tag.opens === -1) return -1;
  let { end: i, opens: open }: { end: number; opens: number } = tag;
  let after = i;
  while (isSpace(text[after] ?? "")) after += 1;
  const parameters = text[after] === "(";
  while (open > 0) {
    budget.left -= 1;
    const c = text[i];
    if (c === undefined || c === "}" || (parameters && text.startsWith("=>", i))) return -1;
    const met = readMarkup(reader, i);
    // In JSX these two open something wherever they stand. Astro lets a `<` be text.
    if (met === undefined && (c === "{" || (c === "<" && language === "jsx"))) return -1;
    i = met?.end ?? i + 1;
    open += met?.opens ?? 0;
    if (open === 0 && met?.name !== tag.name) return -1;
  }
  return i;
}

/** The comment, tag or hole starting at `i`, read to its end. Undefined when that is text. */
function readMarkup(reader: Reader, i: number): Met | undefined {
  const { text, language } = reader;
  if (text[i] === "{") {
    if (language === "svelte" && startsAt(svelteEnd, text, i)) {
      return { end: svelteEnd.lastIndex, opens: 0 };
    }
    const end = readHole(reader, i);
    return end === -1 ? undefined : { end, opens: 0 };
  }
  if (text[i] !== "<") return undefined;
  if (language === "jsx" || !text.startsWith("<!--", i)) return readTag(reader, i);
  const close = text.indexOf("-->", i + 4);
  const end = close === -1 ? text.length : close + 3;
  note(reader, "comment", i, end);
  return { end, opens: 0 };
}

/** The language of what a page holds in `{…}`. The others hold a script in `{{ … }}`. */
const holeLanguage: Readonly<Partial<Record<Language, Language>>> = {
  jsx: "jsx",
  mdx: "jsx",
  astro: "astro",
  svelte: "script",
};

/** `{#if`, `{:else if`, `{@html`: the word before the code in Svelte. */
const svelteBlock = /\s*[#:@]\s*\w+(?:\s+if\b)?/y;
/** `{/if}`, which has no code. In an attribute, that `/` opens a regular expression. */
const svelteEnd = /\{\s*\/\w+\s*\}/y;

/** Read the code in the braces opening at `i`. Returns the index past them, or -1. */
function readHole(reader: Reader, i: number): number {
  const { text, language } = reader;
  const inner = holeLanguage[language];
  if (inner === undefined) {
    // Vue ends it at the first `}}`, whatever that is inside.
    const close = text[i + 1] === "{" ? find(reader, /}}/, i + 2) : -1;
    if (close === -1) return -1;
    readPiece(reader, i + 2, close, "script");
    return close + 2;
  }
  if (reader.nesting > maxNesting || reader.budget.left < 0) return -1;
  let from = i + 1;
  if (language === "svelte") {
    svelteBlock.lastIndex = from;
    from += svelteBlock.exec(text)?.[0].length ?? 0;
  }
  // Never closed, it was a brace in a sentence, or the file is half written.
  const close = readTo(inside(reader, inner), from, "}");
  return close === -1 ? -1 : close + 1;
}

/** `<a`, `</a`, and the `<` and `</` of a fragment. */
const tagStart = /<(\/?)(?:([\p{ID_Start}$_][\p{ID_Continue}$.:-]*)|(?=>))/uy;
/** An attribute's name where any character but these makes one: `:class`, `@click.prevent`. */
const looseName = /[^\s/<>={]+/y;
/** The same in JSX, where a `,` or a `|` is proof that the `<` did not open a tag. */
const jsxName = /[\p{ID_Start}$_][\p{ID_Continue}$.:-]*/uy;
const equals = /\s*=\s*/y;
/** The languages whose tags may have comments between their attributes. */
const commentsInTags = new Set<Language>(["jsx", "astro", "svelte"]);
/** Elements with no closing tag, which JSX has none of. */
const voidElement = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;

/** Read the tag starting at `start`, or return undefined when there is none. */
function readTag(reader: Reader, start: number): Met | undefined {
  const { text, language, budget } = reader;
  tagStart.lastIndex = start;
  const opening = budget.left < 0 ? null : tagStart.exec(text);
  if (opening === null) return undefined;
  const [whole, slash, name = ""] = opening;
  const attribute = language === "jsx" ? jsxName : looseName;
  let i = start + whole.length;
  if (language === "jsx" && text[i] === "<") i = typeArgumentsEnd(reader, i);
  while (i < text.length) {
    budget.left -= 1;
    const c = text[i] as string;
    if (c === ">") {
      const end = i + 1;
      if (slash) return { end, opens: -1, name };
      if (language === "astro" && voidElement.test(name)) return { end, opens: 0 };
      return { end: readRawText(reader, name, start, end), opens: 1, name };
    }
    if (c === "/" && text[i + 1] === ">") return { end: i + 2, opens: 0 };
    const comment = commentsInTags.has(language) ? skipComment(text, i) : i;
    if (comment !== i) {
      note(reader, "comment", i, comment);
      i = comment;
      continue;
    }
    const hole = c === "{" ? readHole(reader, i) : -1;
    if (hole !== -1) {
      i = hole;
      continue;
    }
    attribute.lastIndex = i;
    const attributeName = isSpace(c) ? undefined : attribute.exec(text)?.[0];
    if (attributeName === undefined) {
      // A second `<` says that the first was a character of the text.
      if (c === "<" || (language === "jsx" && !isSpace(c))) return undefined;
      i += 1;
      continue;
    }
    i += attributeName.length;
    equals.lastIndex = i;
    const sign = equals.exec(text);
    if (sign === null) continue;
    i = readValue(reader, attributeName, i + sign[0].length);
    if (i === -1) return undefined;
  }
  return undefined;
}

/** Where the type arguments opening at `i` end: `<Option>` in `<Select<Option> multiple>`. */
function typeArgumentsEnd({ text, budget }: Reader, i: number): number {
  let depth = 0;
  for (; i < text.length; i += 1) {
    budget.left -= 1;
    if (text[i] === "<") depth += 1;
    else if (text[i] === ">" && text[i - 1] !== "=") depth -= 1;
    if (depth === 0) return i + 1;
  }
  return i;
}

/**
 * An attribute whose quoted value is code: Vue's `:class`, `@click`, `#item` and `v-if`,
 * Alpine's `x-data`, Angular's `[class]` and `(click)`, and `onclick`. In any other a `//` is
 * text, as in `href="http://x.io"`.
 */
const codeAttribute = /^(?:[:@#.[(*]|v-|x-|on[a-z])/i;

/** Read the value of the attribute `name` starting at `i`. Returns its end, or -1. */
function readValue(reader: Reader, name: string, i: number): number {
  const { text, language } = reader;
  const c = text[i];
  if (c === '"' || c === "'") {
    let close = i + 1;
    // Svelte puts code in a quoted value too, and that code may use the same quotes.
    while (close < text.length && text[close] !== c) {
      const hole = language === "svelte" && text[close] === "{" ? readHole(reader, close) : -1;
      close = hole === -1 ? close + 1 : hole;
    }
    if (close >= text.length) return -1;
    note(reader, "string", i, close + 1);
    if (holeLanguage[language] === undefined || language === "astro") {
      if (codeAttribute.test(name)) readPiece(reader, i + 1, close, "script");
    }
    return close + 1;
  }
  if (language === "svelte") {
    // `href=/users/{id}/edit`, all of it one value.
    while (i < text.length && !/^(?:\/?>|\s)/.test(text.slice(i, i + 2))) {
      const hole = text[i] === "{" ? readHole(reader, i) : -1;
      i = hole === -1 ? i + 1 : hole;
    }
    return i;
  }
  if (c === "{" && holeLanguage[language] !== undefined) return readHole(reader, i);
  if (language === "jsx") return readElement(reader, i);
  if (language === "astro" && c === "`") return readTemplate(reader, i);
  while (i < text.length && text[i] !== ">" && !isSpace(text[i] as string)) i += 1;
  return i;
}

/** The `lang` or `type` of a script whose code may hold JSX. */
const jsxScript = /\blang\s*=\s*["']?[jt]sx\b|\btext\/(?:babel|jsx)\b/i;
/** The `type` of one that holds a template, so that the browser leaves it to Vue or Angular. */
const templateScript = /\btype\s*=\s*["']?text\/(?:[\w-]*template|html)\b/i;
/** A comment in Pug, which is a line of its own: `//- div(:class="…")`. */
const pugComment = /^[ \t]*\/\/.*$/gm;

/**
 * Read what stands between a `<script>` or `<style>` and its closing tag, which is no markup
 * whatever it looks like. `name` is the tag's, which starts at `start` and ends at `end`.
 * Returns where the closing tag starts, or `end` for any other element.
 */
function readRawText(reader: Reader, name: string, start: number, end: number): number {
  const { text, language } = reader;
  if (language === "jsx" || language === "mdx") return end;
  const tag = name.toLowerCase();
  const attributes = text.slice(start, end);
  const pug = tag === "template" && /\blang\s*=\s*["']?(?:pug|jade)\b/i.test(attributes);
  if (tag !== "script" && tag !== "style" && !pug) return end;
  if (tag === "script" && templateScript.test(attributes)) return end;
  const close = find(reader, new RegExp(`</${tag}(?=[\\s/>])`, "i"), end);
  if (close === -1) return end;
  if (tag === "script") {
    readPiece(reader, end, close, jsxScript.test(attributes) ? "jsx" : "script");
  } else if (pug) {
    for (const line of text.slice(end, close).matchAll(pugComment)) {
      note(reader, "comment", end + line.index, end + line.index + line[0].length);
    }
  } else {
    // Nothing in a stylesheet runs.
    note(reader, "comment", end, close);
  }
  return close;
}

/** The metadata a Markdown file may start with: YAML or TOML, where a rule has no "key:". */
const frontMatter = /^\s*(---|\+\+\+)[ \t]*\r?\n(?=["'\w][^\n]*[:=])[\s\S]*?\n\1[ \t]*(?=\r?\n|$)/;
/** An `import` or `export` in MDX: a line of its own, and not a sentence that starts so. */
const moduleStatement =
  /import(?:\s*["'{*]|\s+(?:type\b|[\w$]+\s*(?:,|from\b)))|export(?:\s*[{*]|\s+(?:default|const|let|var|async|function|class|type|interface|enum)\b)/y;

/** What the lines read so far say about the next one in Markdown. */
interface Above {
  /** The last one was blank, so no paragraph goes on. */
  blank: boolean;
  /** They are in an item of a list, whose own lines are indented as code is. */
  item: boolean;
}

/** An `import` that is a statement. A sentence may start so too, and names no quoted module. */
const importStatement =
  /import\s*(?:["']|(?:[\w$]+\s*(?:,\s*)?)?(?:(?:\{[^{}]*\}|\*\s*as\s+[\w$]+)\s*)?from\s*["'])/y;
/** A `<script>` not indented so far that it is code. Group: the `setup` that makes it Vue's. */
const scriptTag = / {0,3}<script(?=[\s>])(?:[^>]*?\s(setup)\b)?/iy;

/**
 * What a `.md` file is to the tool that runs it. Docusaurus takes one for MDX, whose imports
 * are lines of the text, and mdsvex for Svelte, whose imports are in a `<script>`. In neither
 * is an indented line code, as it is to VitePress and on GitHub: it is markup, indented.
 */
function markdownOf(text: string): Language {
  for (let i = frontMatter.exec(text)?.[0].length ?? 0; i < text.length; ) {
    const block = fenceEnd(text, i);
    if (block === -1) {
      if (startsAt(importStatement, text, i)) return "mdx";
      scriptTag.lastIndex = i;
      const script = scriptTag.exec(text);
      if (script !== null) return script[1] === undefined ? "svx" : "markdown";
    }
    i = block !== -1 ? block : text.indexOf("\n", i) + 1 || text.length;
  }
  return "markdown";
}

function readPage(reader: Reader): void {
  const { text, language } = reader;
  const markdown = language === "mdx" || language === "svx" || language === "markdown";
  const markup: Reader = language === "svx" ? { ...reader, language: "svelte" } : reader;
  const above: Above = { blank: true, item: false };
  let i = markdown ? (frontMatter.exec(text)?.[0].length ?? 0) : 0;
  // An Astro component's script comes before its markup, with only comments before it.
  let first = language === "astro";
  while (i < text.length) {
    if (first && text.startsWith("---", i)) {
      first = false;
      const close = readTo(inside(reader), i + 3, "---");
      i = (close === -1 ? i : close) + 3;
      continue;
    }
    if (first) first = isSpace(text[i] as string) || text.startsWith("<!--", i);
    const end = markdown ? readMarkdown(reader, i, above) : -1;
    i = end !== -1 ? end : (readMarkup(markup, i)?.end ?? i + 1);
  }
}

/**
 * Read what Markdown gives a meaning at `i` that HTML does not: a block of code, a code span,
 * an escape and, in MDX, an `import`. Returns its end, or -1.
 */
function readMarkdown(reader: Reader, i: number, above: Above): number {
  const { text, language } = reader;
  if (i === 0 || text[i - 1] === "\n") {
    const { blank } = above;
    above.blank = blankLine(text, i);
    // An item goes on in a line that is indented, or that no blank line comes before.
    const goesOn = above.item && (!blank || isSpace(text[i] as string));
    above.item = goesOn || startsAt(listItem, text, i);
    let block = fenceEnd(text, i);
    // The markup of the other two is indented as code is, and that gives it no meaning.
    if (block === -1 && language === "markdown" && blank && !above.item) {
      block = indentedEnd(text, i);
    }
    if (block !== -1) {
      note(reader, "comment", i, block);
      return block;
    }
    if (language === "mdx" && startsAt(moduleStatement, text, i)) {
      return readCode(inside(reader, "jsx"), i, "blank line");
    }
  }
  if (text[i] === "\\") return i + 2;
  if (text[i] !== "`") return -1;
  let run = i;
  while (text[run] === "`") run += 1;
  const span = spanEnd(text, run, run - i);
  // Backticks that close nothing are backticks.
  if (span === -1) return run;
  note(reader, "comment", i, span);
  return span;
}

/** A line that opens a fence, in a list or a quote as well. Groups: what it stands in, and it. */
const fenceStart =
  /([ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t][ \t>]*)*)(`{3,}(?![^\n]*`)|~{3,})[^\n]*(?:\n|$)/y;

/** Where the fenced block opening on the line at `start` ends, or -1 when none opens there. */
function fenceEnd(text: string, start: number): number {
  fenceStart.lastIndex = start;
  const opening = fenceStart.exec(text);
  if (opening === null) return -1;
  const [line, before = "", marks = ""] = opening;
  const quoted = before.includes(">");
  // At most three deeper than it opened: a fence inside the block, in a list there, is text.
  const close = new RegExp(
    `[ \\t${quoted ? ">" : ""}]{0,${before.length + 3}}${marks[0]}{${marks.length},}[ \\t]*\\r?(?:\\n|$)`,
    "y",
  );
  for (let i = start + line.length; i < text.length; ) {
    close.lastIndex = i;
    const closing = close.exec(text);
    if (closing !== null) return i + closing[0].length;
    if (quoted && !/^[ \t]*>/.test(text.slice(i, i + 20))) return i;
    const next = text.indexOf("\n", i);
    if (next === -1) break;
    i = next + 1;
  }
  return text.length;
}

/** A line indented far enough to be code, and one that starts an item of a list. */
const indentedLine = /(?: {4}| {0,3}\t)[ \t]*[^\s]/y;
const listItem = /[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/y;

/** Where the code indented from the line at `start` on ends, or -1 when that is not indented. */
function indentedEnd(text: string, start: number): number {
  let end = -1;
  for (let i = start; i < text.length; ) {
    const next = text.indexOf("\n", i) + 1 || text.length;
    if (startsAt(indentedLine, text, i)) end = next;
    else if (end === -1 || !blankLine(text, i)) break;
    i = next;
  }
  return end;
}

/** Backticks, or the end of a paragraph: a blank line, or a line that starts something else. */
const spanStop = /`+|\n[ \t]*(?=\r?\n|[-*+][ \t]|\d{1,9}[.)][ \t]|#{1,6}[ \t]|[>|]|`{3}|~{3})/g;

/** Where the code span whose `ticks` backticks end at `from` closes, or -1. */
function spanEnd(text: string, from: number, ticks: number): number {
  spanStop.lastIndex = from;
  for (let stop = spanStop.exec(text); stop !== null; stop = spanStop.exec(text)) {
    if (!stop[0].startsWith("`")) return -1;
    if (stop[0].length === ticks) return spanStop.lastIndex;
  }
  return -1;
}

/** A file taken apart, and what {@link maskFile} has made of it so far. */
interface Reading {
  code: string;
  file: string | undefined;
  /** What in it is a comment, a string, a template or a regular expression. */
  parts: readonly Part[];
  masked: Map<string, string>;
}

/**
 * The last reading. Whoever scans a file asks about it several times in a row, without a
 * pause. Then it is let go of: a dev server would have the last file in memory for as long as
 * it runs, and with all of them read at once that is as a rule the largest.
 */
let lastRead: Reading | undefined;
const forget = (): void => {
  lastRead = undefined;
};

function readingOf(code: string, file: string | undefined): Reading {
  if (lastRead?.code === code && lastRead.file === file) return lastRead;
  const language = languageOf(code, file);
  const parts: Part[] = [];
  const reader: Reader = {
    text: code,
    offset: 0,
    language,
    parts,
    operators: new Set(),
    missing: new Map(),
    nesting: 0,
    budget: { left: 20 * code.length + 10_000 },
  };
  if (language === "script" || language === "jsx") readCode(reader, 0, "end");
  else readPage(reader);
  lastRead = { code, file, parts, masked: new Map() };
  queueMicrotask(forget);
  return lastRead;
}

/**
 * One flag per character of `code`: set where nothing runs, which is in a comment of the
 * file's own language and in a fenced block or a code span in Markdown.
 *
 * Enumeration reads all of it on purpose, since an extra candidate is free. Whoever reports
 * on a call must not: `// was: ss({ md: size })`, a JSDoc "do not write `ss({ md: size })`",
 * a commented-out Vue element or a README's code fence each failed `check --strict` and
 * `diagnostics: "error"` on a line that never runs.
 */
export function inertCode(code: string, file?: string): Uint8Array {
  const out = new Uint8Array(code.length);
  for (const [kind, from, to] of readingOf(code, file).parts) {
    if (kind === "comment") out.fill(1, from, to);
  }
  return out;
}

/** `code` with what does not run blanked: a comment, or a README's code fence. */
export function runningCode(code: string, file: string): string {
  const out = blanking(code);
  for (const [kind, from, to] of readingOf(code, file).parts) {
    if (kind === "comment") out.blank(from, to);
  }
  return out.text();
}

/**
 * What `maskLiterals` makes of a piece of code, for a whole file: comments, the contents of
 * templates and regular expressions blanked, and those of strings with `alsoStrings`, at the
 * same length. The text of markup is kept as it is.
 *
 * `holes` keeps the code in a template's `${…}`, between its braces. It is code like any
 * other to the one caller that looks for what a file declares.
 */
export function maskFile(
  code: string,
  file: string | undefined,
  alsoStrings = false,
  holes = false,
): string {
  const { parts, masked } = readingOf(code, file);
  const key = `${alsoStrings} ${holes}`;
  const known = masked.get(key);
  if (known !== undefined) return known;
  const out = blanking(code);
  // Backwards, since a template is found after what its holes have in them: each is blanked,
  // then its holes are put back, and then what is to be blanked in those.
  for (let n = parts.length - 1; n >= 0; n -= 1) {
    const [kind, from, to] = parts[n] as Part;
    if (kind === "comment") out.blank(from, to);
    else if (kind === "regex") out.blank(from + 1, code.lastIndexOf("/", to - 1));
    else if (kind === "template" || (kind === "string" && alsoStrings)) out.blank(from + 1, to - 1);
    else if (kind === "hole" && holes) out.restore(from, to);
  }
  const text = out.text();
  masked.set(key, text);
  return text;
}
