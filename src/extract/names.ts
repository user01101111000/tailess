import { maskFile } from "./language.js";
import {
  argumentText,
  closing,
  functionValue,
  isSpace,
  maskLiterals,
  normalizeKey,
  operandRanges,
  outOfStack,
  type RawCall,
  scanCalls,
  skipTypes,
  specifiers,
  splitArgs,
  tooDeep,
} from "./scan.js";

/**
 * Class maps and recipe configs that stand in a variable rather than in the call.
 *
 * `const box = { base: "p-4", md: "p-8" }; ss(box)` puts `md:p-8` on the element exactly as
 * the map written in the call does, and a scanner that reads a call by its own text saw
 * three letters: no candidate, so no rule, and nothing for `check --strict` to fail.
 *
 * So before anything reads a call of `ss`, `variants` or `responsive`, each name in it that
 * stands where a map can is replaced by the map it holds. The enumeration and the checks
 * then both see the call as if the map had been written there, which is the one reading
 * they cannot disagree about, and neither has to know there ever was a name.
 *
 * Only an object is put in a name's place. A string under a prefix — `ss({ md: size })` —
 * and a dictionary given to another helper — `on("hover", flags)` — are reported instead,
 * as they always were: neither was ever silent.
 *
 * Nothing here is evaluated. A name is followed to where the file declares it, through
 * other names, members and spreads, and into the project's own modules when the caller can
 * open them. What arrives from outside that — a parameter, what a function returns, a
 * package — stays a name. As an argument of its own it cannot be reported either:
 * `ss({ md: "p-4" }, className)` is how a component takes its caller's class, and looks no
 * different.
 */

/** Opens the module of the project `specifier` names, or `undefined` when it names none. */
export type Open = (specifier: string) => Source | undefined;

/** One file, and what has been worked out about it so far. */
export interface Source {
  readonly code: string;
  /** Its path, which says what in `code` is code: a page is mostly text. */
  readonly file: string | undefined;
  /**
   * The modules a name standing where a map can was imported from, opened or not. What
   * tells `collect` that a file has to be read together with another one.
   */
  readonly imports: Set<string>;
  readonly open: Open | undefined;
  readonly memo: Memo;
}

/** Everything about a file that is worked out once, and only when something asks. */
interface Memo {
  written?: RawCall[];
  calls?: RawCall[];
  blank?: string;
  brackets?: Brackets;
  words?: Map<string, number[]>;
  modules?: Map<string, Imported>;
  /** The names its template declares, each for a part of itself. */
  template?: Set<string>;
  names: Map<string, Binding[]>;
  /** By the index of a call's `(`, or by {@link keyOf} for a map or a list. */
  edits: Map<number | string, Edit[]>;
  resolved: Map<string, Held[]>;
  entries: Map<string, Entry[]>;
  taken: Map<string, Taken>;
  exports: Map<string, Taken | undefined>;
  maps: Map<string, boolean>;
  /** Characters put in place of names so far; see {@link maxInlined}. */
  spent: number;
}

/** A stretch of a file. `blank` is its text with strings, comments and templates masked. */
interface Piece {
  source: Source;
  at: number;
  blank: string;
  /** The bracket it is one group of, worked out when it is first asked for. */
  group?: "{" | "[" | "";
}

/** `box.md = "p-8"`: what a line further down puts in an object, and under which key. */
interface Member {
  keys: string[];
  value: Piece;
}

/** `import * as styles from "./styles"`: a module, whose exports are the members. */
interface Exports {
  exports: Source;
}

/** That a name can hold more than what was found for it: `Object.assign(box, more)`. */
interface Unseen {
  unseen: Piece;
}

/** One thing a name can stand for. */
type Held = Piece | Member | Exports | Unseen;

/** What something can be, and whether that is everything it can be. */
interface Taken {
  found: Held[];
  whole: boolean;
}

/** `text`, to stand where the file has `[from, to)`. */
interface Edit {
  from: number;
  to: number;
  text: string;
}

/** A module, and the name something has in it: `default`, or `*` for all of it. */
interface Imported {
  specifier: string;
  name: string;
}

/** One declaration of a name, and the part of the file it is seen from. */
interface Binding {
  from: number;
  to: number;
  /** What it is given. Absent for a parameter, a function, a loop's variable. */
  value?: Piece | undefined;
  /** What it takes of `value`: `card` and `root` in `const { card: { root } } = styles`. */
  path?: Path | undefined;
  /**
   * It can hold anything else as well: a parameter, whose `value` is only a default, or a
   * loop's variable.
   */
  partial?: boolean;
  module?: Imported;
  /** Declared with `let` or `var`, so a later line can give it something else. */
  mutable?: boolean;
  exported?: boolean;
  /** A function or a class: no map, but its members can be: `Card.sizes = { … }`. */
  own?: boolean;
  /** The lines that change what it holds. */
  writes: Write[];
}

/** `box = { … }`, or `box.md = "p-8"` with a key. No `value` is one that cannot be read. */
interface Write {
  at: number;
  keys: string[];
  value?: Piece | undefined;
}

/** What a file says of one name: every declaration, and every line that changes it. */
interface Names {
  bindings: Binding[];
  writes: Write[];
}

/** Every bracket of a file, in order: where each opens and closes, and the one around it. */
interface Brackets {
  opens: number[];
  closes: number[];
  parents: number[];
  /** Which one is at an index, for an opening and a closing bracket alike. */
  at(i: number): number | undefined;
}

/**
 * How much text one file's names may be replaced by. Two maps that each name the next one
 * twice double with every step, so what a few lines describe has no bound of its own.
 */
const maxInlined = 1_000_000;

/** `code` of `file`, to be read as {@link readCalls} does. `open` gives it the rest of the project. */
export function sourceOf(code: string, file?: string, open?: Open): Source {
  return {
    // A byte order mark survives `readFile(…, "utf8")`, and an import on the first line
    // starts after it.
    code: code.startsWith("\uFEFF") ? code.slice(1) : code,
    file,
    imports: new Set(),
    open,
    memo: {
      names: new Map(),
      edits: new Map(),
      resolved: new Map(),
      entries: new Map(),
      taken: new Map(),
      exports: new Map(),
      maps: new Map(),
      spent: 0,
    },
  };
}

/** Every helper call in the file, with each map it was given by name written out in it. */
export function readCalls(source: Source): RawCall[] {
  const { memo } = source;
  if (memo.calls) return memo.calls;
  try {
    memo.calls = writtenOut(source);
  } catch (error) {
    // This follows whatever is in a file as deep as it goes, and a generated one can go
    // deeper than the stack. It must not fail the build: the calls stay as written.
    if (!outOfStack(error)) throw error;
    memo.calls = writtenCalls(source);
  }
  return memo.calls;
}

function writtenOut(source: Source): RawCall[] {
  const calls = writtenCalls(source);
  // Nearly every file ends here: nothing in it is given a map by name.
  if (calls.every((call) => editsOf(source, call).length === 0)) return calls;
  return calls.map((call) => {
    // Its own names, and those of a call nested in it: `on("hover", ss(box))`.
    const from = (call.at ?? 0) + 1;
    const to = from + argumentText(source.code, call.name, from - 1).length;
    const edits = editsWithin(source, from, to);
    if (edits.length === 0) return call;
    return { ...call, args: splitArgs(applied(source, from, to, edits)) };
  });
}

function writtenCalls(source: Source): RawCall[] {
  source.memo.written ??= scanCalls(source.code);
  return source.memo.written;
}

/** What is put in place of the names in every call between `from` and `to`. */
function editsWithin(source: Source, from: number, to: number): Edit[] {
  const calls = writtenCalls(source);
  // The first call whose arguments start at `from` or later: calls are in the order they
  // open in.
  let low = 0;
  let high = calls.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((calls[middle]?.at ?? 0) < from - 1) low = middle + 1;
    else high = middle;
  }
  const edits: Edit[] = [];
  for (; low < calls.length; low += 1) {
    const call = calls[low] as RawCall;
    if ((call.at ?? 0) >= to) break;
    append(edits, editsOf(source, call));
  }
  return edits.sort(inOrder);
}

/** By where they start, one that holds another first. */
const inOrder = (a: Edit, b: Edit): number => a.from - b.from || b.to - a.to;

/**
 * `code` between `from` and `to` with `edits` made, which come {@link inOrder}. One inside
 * another is part of it.
 */
function applied({ code }: Source, from: number, to: number, edits: Edit[]): string {
  let out = "";
  let i = from;
  for (const edit of edits) {
    if (edit.from >= to) break;
    if (edit.from < i) continue;
    out += code.slice(i, edit.from) + edit.text;
    i = edit.to;
  }
  return out + code.slice(i, to);
}

/** The helpers that take a class map, or a config with class maps in it. */
const readers = new Set(["ss", "variants", "responsive"]);

const trivia = "(?:\\s|\\/\\/[^\\n]*(?:\\n|$)|\\/\\*(?:[^*]|\\*(?!\\/))*\\*\\/)*";
/** A name where a value can stand: not a key, whose `:` follows it. */
const valueName = new RegExp(
  `(?:^|[,({[:|&]|\\.\\.\\.)${trivia}[\\p{ID_Start}$_][\\p{ID_Continue}$]*` +
    `${trivia}(?:$|[,)}\\]|&?.[!]|as\\b|satisfies\\b)|\\?${trivia}[\\p{ID_Start}$_]`,
  "u",
);
/** A spread, or something taken out of a literal on the spot: `{ sm: …, lg: … }[size]`. */
const takenApart = /\.\.\.|[}\])]\s*!?\s*(?:\?\.\s*)?[[.]|\bObject\s*\.\s*freeze\b/;

/** What to put in place of the names one call is given. */
function editsOf(source: Source, call: RawCall): Edit[] {
  const { memo, code } = source;
  const at = call.at ?? 0;
  const known = memo.edits.get(at);
  if (known) return known;
  const edits: Edit[] = [];
  // Set before it is filled: a map holding a call that names the map again ends here.
  memo.edits.set(at, edits);
  if (!readers.has(call.name)) return edits;
  // Most calls are given literals and nothing else, which their text alone tells: a file
  // with no other call is not masked, and none of its declarations is looked for.
  const given = call.args.join("\n,");
  if (!valueName.test(given) && !takenApart.test(given)) return edits;
  if (!mayBeOurs(source, call) || call.args.some(tooDeep)) return edits;
  const blank = maskLiterals(argumentText(code, call.name, at), true);
  editItems(split({ source, at: at + 1, blank }).map(entryOf), edits);
  return edits;
}

/** `require("tailess")`, `await import("tailess")`: a module in a variable. */
const wholeModule = /^\s*(?:require|await\s+import)\s*\(/;

/**
 * Whether `call` can be one of tailess's. Any other is given something else by name: a
 * query in `client.variants(query)`, styles in a `responsive(styles)` the file has itself.
 * Read as a class map, `{ visibility: "visible" }` is a class with no rule, and `check`
 * fails code that works.
 *
 * So a call of a function the file has itself is left as it is written, and so is one of a
 * `variants` or a `responsive` of anything but a module: other code uses those words too.
 */
function mayBeOurs(source: Source, { name, receiver, at = 0 }: RawCall): boolean {
  const bound = (what: string) => seenFrom(bindingsOf(source, what), at);
  if (receiver === "") {
    // Only where that function is seen: one inside another function says nothing here.
    return !bound(name).some(
      (one) => isAround(one, at) && (one.own || isFunction(one.value?.blank ?? "")),
    );
  }
  return (
    name === "ss" ||
    bound(receiver).some(
      ({ module, value }) => module?.name === "*" || wholeModule.test(value?.blank ?? ""),
    )
  );
}

/** The words that declare a name on the spot, or in the list they open. */
const declaring = new Set(["const", "let", "var"]);

/** Where the one of them that ends at `i` starts, or -1. The one in `as const` is none. */
function keywordAt(blank: string, i: number): number {
  const word = wordEnding(blank, i);
  const at = i + 1 - word.length;
  return declaring.has(word) && wordEnding(blank, before(blank, at)) !== "as" ? at : -1;
}

const wordCharacter = /[\p{ID_Continue}$]/u;

/** The word whose last character is at `i`, or `""`. */
function wordEnding(text: string, i: number): string {
  let j = i;
  while (j >= 0 && wordCharacter.test(text[j] as string)) j -= 1;
  return text.slice(j + 1, i + 1);
}

/** The index of the last character before `i` that is no space, or -1. */
function before(text: string, i: number): number {
  let j = i - 1;
  while (j >= 0 && isSpace(text[j] as string)) j -= 1;
  return j;
}

/** The index of the first character at `i` or after it that is no space. */
function after(text: string, i: number): number {
  let j = i;
  while (j < text.length && isSpace(text[j] as string)) j += 1;
  return j;
}

const pieceOf = (source: Source, from: number, to: number): Piece => ({
  source,
  at: from,
  blank: blankOf(source).slice(from, to),
});

const part = ({ source, at, blank }: Piece, from: number, to = blank.length): Piece => ({
  source,
  at: at + from,
  blank: blank.slice(from, to),
});

const rawText = ({ source, at, blank }: Piece): string => source.code.slice(at, at + blank.length);

const keyOf = ({ at, blank }: Piece): string => `${at}+${blank.length}`;

/** The file with strings and comments masked, and with the code in a template's `${…}`. */
export function blankOf(source: Source): string {
  source.memo.blank ??= maskFile(source.code, source.file, true, true);
  return source.memo.blank;
}

/** The bracket `piece` is one group of, with nothing around it. */
function groupOf(piece: Piece): string {
  const { blank } = piece;
  const open = blank[0] ?? "";
  piece.group ??= (open === "{" || open === "[") && closing(blank) === blank.length - 1 ? open : "";
  return piece.group;
}

const isObject = (held: Held): held is Piece => "blank" in held && groupOf(held) === "{";
const isArray = (held: Held): held is Piece => "blank" in held && groupOf(held) === "[";

/** `more` at the end of `list`. No `push(...more)`, which a long enough list overflows. */
function append<T>(list: T[], more: readonly T[]): void {
  for (const one of more) list.push(one);
}

/** Where ` as const`, ` as BoxMap` or ` satisfies Record<…>` starts after a value, or -1. */
function typeSuffix(blank: string): number {
  let nested = 0;
  for (let i = 0; i < blank.length; i += 1) {
    const c = blank[i] as string;
    if ("([{".includes(c)) nested += 1;
    else if (")]}".includes(c)) nested -= 1;
    else if (nested === 0 && i > 0 && (c === "a" || c === "s")) {
      if (!/^(?:as|satisfies)\b/.test(blank.slice(i, i + 10))) continue;
      if (!wordCharacter.test(blank[i - 1] as string) && blank[i - 1] !== ".") return i;
    }
  }
  return -1;
}

/**
 * What `piece` can evaluate to, with a type assertion, a `!` and parentheses taken off. The
 * parts are the ones {@link operandRanges} finds, which is how the rest of the scanner
 * splits a value.
 */
function values(piece: Piece): Piece[] {
  return operandRanges(piece.blank).flatMap(([from, to]) => {
    const value = part(piece, from, to);
    const typed = typeSuffix(value.blank);
    if (typed !== -1) return values(part(value, 0, typed));
    let end = value.blank.length;
    while (value.blank[end - 1] === "!") end -= 1;
    if (end < value.blank.length) return values(part(value, 0, end));
    const asserted = pastType(value.blank, 0);
    return asserted > 0 && asserted < value.blank.length ? values(part(value, asserted)) : [value];
  });
}

/**
 * The end of the `<…>` at `i` when it holds a type, as in `<Styles>{ … }` and
 * `{ … } as Record<Size, string>`, or -1. Markup starts the same way, and `<p>{box}</p>` is
 * no object without its first tag either: it does not end with the brace.
 */
function pastType(blank: string, i: number): number {
  if (blank[i] !== "<") return -1;
  const lead = blank.slice(Math.max(0, i - 80), i).trimEnd();
  // After a value it compares, `a < b`, unless that is called: `match<Tone, Map<Tone>>(…)`.
  if (endsValue.test(lead) && !/\b(?:as|satisfies|new)\s+[\w$.]+$/.test(lead)) {
    const end = skipTypes(blank, i);
    return end === i ? -1 : end;
  }
  let nested = 0;
  let angles = 0;
  // Bounded, since a `<` with no partner would take the walk to the end of the file.
  for (let j = i; j < blank.length && j < i + 2000; j += 1) {
    const c = blank[j] as string;
    if ("([{".includes(c)) nested += 1;
    else if (")]}".includes(c)) nested -= 1;
    if (nested < 0 || (nested === 0 && c === ";")) return -1;
    if (nested > 0) continue;
    if (c === "<") angles += 1;
    else if (c === ">" && blank[j - 1] !== "=") {
      angles -= 1;
      if (angles === 0) return j + 1;
    }
  }
  return -1;
}

/** Whether a value is a function, whatever that returns: `(open) => open && { … }`. */
function isFunction(blank: string): boolean {
  const from = after(blank, 0);
  // `<K, V>(map) => …`, and not a `<Styles>{ … }` with such a function in it.
  const value = blank.slice(after(blank, Math.max(from, pastType(blank, from)))).trimEnd();
  const wrapped = value.startsWith("(") && closing(value) === value.length - 1;
  return wrapped ? isFunction(value.slice(1, -1)) : functionValue.test(value);
}

/**
 * `piece` cut at its top-level commas, each cut trimmed. A hole in a list is an empty one,
 * and what stands after a last comma is none.
 */
function split(piece: Piece): Piece[] {
  const { blank } = piece;
  const out: Piece[] = [];
  let nested = 0;
  let start = 0;
  for (let i = 0; i <= blank.length; i += 1) {
    const c = blank[i] ?? ",";
    const typed = nested === 0 ? pastType(blank, i) : -1;
    if (typed !== -1) i = typed - 1;
    else if ("([{".includes(c)) nested += 1;
    else if (")]}".includes(c)) nested -= 1;
    else if (c === "," && (nested === 0 || i === blank.length)) {
      const from = after(blank, start);
      const to = before(blank, i) + 1;
      if (from < to || i < blank.length) out.push(part(piece, from, Math.max(from, to)));
      start = i + 1;
    }
  }
  return out;
}

/**
 * One property of an object: `md: "p-8"`, `md`, or, with no key to read, `[key]: "p-8"`.
 * A method and a getter have no value to read.
 */
interface Property {
  key: string | null;
  value?: Piece;
  shorthand?: boolean;
  getter?: boolean;
}

const identifier = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;
/** `size() { … }`, `async size<T>(box: T): string { … }`, `get base() { … }`. */
const method =
  /^(?:(get|set|async)\s+)?(?:\*\s*)?([\p{ID_Start}$_][\p{ID_Continue}$]*)\s*(?:<[^()]*>\s*)?\(/u;

/**
 * The property `piece` spells, or `undefined` when it is none: the `string>` that
 * `{ … } as Record<Size, string>` leaves behind, cut at its comma.
 */
function propertyIn(piece: Piece): Property | undefined {
  const { blank } = piece;
  const [, kind, name] = method.exec(blank) ?? [];
  if (name !== undefined) return { key: name, getter: kind === "get" };
  let nested = 0;
  for (let i = 0; i < blank.length; i += 1) {
    const c = blank[i] as string;
    if ("([{".includes(c)) nested += 1;
    else if (")]}".includes(c)) nested -= 1;
    else if (c === ":" && nested === 0) {
      const key = normalizeKey(rawText(part(piece, 0, before(blank, i) + 1)));
      return { key, value: part(piece, i + 1) };
    }
  }
  return identifier.test(blank) ? { key: blank, value: piece, shorthand: true } : undefined;
}

/**
 * The members taken of something, one after another: a key, or the place in a list, which is
 * `"0"` for its first element. `null` is any of them.
 */
type Path = Array<string | null>;

/** A key that is a place in a list. */
const place = /^\d+$/;

/** One entry of an object or a list, or one argument of a call. */
interface Entry {
  piece: Piece;
  /** What stands after its `...`. */
  spread?: Piece;
  /** What it is in an object. */
  property?: Property | undefined;
}

const entryOf = (piece: Piece): Entry =>
  piece.blank.startsWith("...") ? { piece, spread: part(piece, 3) } : { piece };

/** The entries of an object or a list. */
function entriesIn(held: Piece): Entry[] {
  const { entries } = held.source.memo;
  let known = entries.get(keyOf(held));
  if (known === undefined) {
    known = split(part(held, 1, -1)).map(entryOf);
    if (isObject(held)) {
      for (const entry of known) if (!entry.spread) entry.property = propertyIn(entry.piece);
    }
    entries.set(keyOf(held), known);
  }
  return known;
}

/** `.md`, `?.md`, `["md"]` and `[size]` from `i` on, and where they stop. */
function pathFrom(piece: Piece, i: number): { path: Path; end: number } {
  const { blank } = piece;
  const path: Path = [];
  for (let end = i; ; ) {
    const rest = blank.slice(end, end + 500);
    const dot = /^\s*!?\s*\??\.\s*([\p{ID_Start}$_][\p{ID_Continue}$]*)/u.exec(rest);
    if (dot) {
      path.push(dot[1] as string);
      end += dot[0].length;
      continue;
    }
    const index = /^\s*!?\s*(?:\?\.\s*)?\[/.exec(rest);
    if (index === null) return { path, end };
    const open = end + index[0].length - 1;
    const close = open + closing(blank.slice(open));
    if (close < open) return { path, end };
    const key = rawText(part(piece, open + 1, close)).trim();
    if (/^(["'`])[^"'`$\\]*\1$/.test(key)) path.push(key.slice(1, -1));
    else path.push(place.test(key) ? key : null);
    end = close + 1;
  }
}

/** `styles.card.root`: where it starts from, and the members taken. */
interface Reference {
  base: string | Piece;
  path: Path;
}

/** What `piece` refers to: a name, a member of one, or something taken out of a literal. */
function referenceIn(piece: Piece): Reference | undefined {
  const { blank } = piece;
  const frozen = /^Object\s*\.\s*freeze\s*(?=\()/.exec(blank)?.[0].length;
  const name = /^[\p{ID_Start}$_][\p{ID_Continue}$]*/u.exec(blank)?.[0];
  let base: string | Piece;
  let start: number;
  if (frozen !== undefined || (name === undefined && /^[{[(]/.test(blank))) {
    const open = frozen ?? 0;
    const close = open + closing(blank.slice(open));
    if (close < open) return undefined;
    base = frozen === undefined ? part(piece, 0, close + 1) : part(piece, open + 1, close);
    start = close + 1;
  } else if (name !== undefined) {
    base = name;
    start = name.length;
  } else return undefined;
  const { path, end } = pathFrom(piece, start);
  const next = after(blank, end);
  // `const box = exports.box = { … }` is handed what is on the right.
  const sign = name && assigns.exec(blank.slice(next, next + 4))?.[0].length;
  if (sign) return { base: part(piece, next + sign), path: [] };
  // Something else follows: a call, an operator, the rest of an expression.
  if (next < blank.length) return undefined;
  // An object or a list by itself refers to nothing but itself.
  if (frozen === undefined && name === undefined && path.length === 0) return undefined;
  return { base, path };
}

/** Everything `piece` can be, with the names in it followed as far as they lead. */
function resolve(piece: Piece): Held[] {
  const { resolved } = piece.source.memo;
  const known = resolved.get(keyOf(piece));
  if (known) return known;
  const out: Held[] = [];
  // Set before it is filled: `const a = b` and `const b = a` hold nothing.
  resolved.set(keyOf(piece), out);
  for (const value of isFunction(piece.blank) ? [piece] : values(piece)) {
    for (const one of follow(value) ?? [value]) {
      if (!out.some((had) => same(had, one))) out.push(one);
    }
  }
  return out;
}

function same(a: Held, b: Held): boolean {
  if ("unseen" in a && "unseen" in b) return same(a.unseen, b.unseen);
  if (!("blank" in a && "blank" in b)) return a === b;
  return a.source === b.source && keyOf(a) === keyOf(b);
}

/** What `piece` refers to, or `undefined` when it refers to nothing that can be read. */
function follow(piece: Piece): Held[] | undefined {
  const reference = referenceIn(piece);
  if (reference === undefined) return undefined;
  const { base, path } = reference;
  const from =
    typeof base === "string"
      ? heldBy(piece.source, base, piece.at)
      : { found: resolve(base), whole: true };
  if (from === undefined) return undefined;
  const { found, whole } = along(from, path);
  if (found.length === 0) return undefined;
  return whole ? found : [{ unseen: piece }, ...found];
}

/** What is at the end of `path` in whatever `from` can be. */
function along(from: Taken, path: Path): Taken {
  let { found, whole } = from;
  for (const key of path) {
    const taken = take(found, key);
    found = taken.found;
    whole &&= taken.whole;
  }
  return { found, whole };
}

/** `key` of whatever `from` can be: any of its members, for `null`. */
function take(from: Held[], key: string | null): Taken {
  const out: Taken = { found: [], whole: true };
  for (const held of from) {
    const { found, whole } = takeFrom(held, key);
    append(out.found, found);
    out.whole &&= whole;
  }
  return out;
}

/** A value that is no object and no class: what `open && box` is when it is not `box`. */
const nothing = /^(?:null|undefined|false|true|void 0|0|""|''|``)$/;

function takeFrom(held: Held, key: string | null): Taken {
  if ("unseen" in held) return { found: [], whole: false };
  if ("exports" in held) {
    const exported = key === null ? undefined : exportedBy(held.exports, key);
    return exported ?? { found: [], whole: false };
  }
  if ("keys" in held) {
    const [first, ...rest] = held.keys;
    if (key !== null && key !== first) return { found: [], whole: true };
    const found = rest.length > 0 ? [{ keys: rest, value: held.value }] : resolve(held.value);
    return { found, whole: true };
  }
  const list = isArray(held);
  if (!list && !isObject(held)) return { found: [], whole: nothing.test(rawText(held)) };
  const { taken } = held.source.memo;
  const asked = `${keyOf(held)} ${key === null ? "*" : `.${key}`}`;
  const known = taken.get(asked);
  if (known) return known;
  const out: Taken = { found: [], whole: true };
  // Set before it is filled: an object spread into itself adds nothing to it.
  taken.set(asked, out);
  for (const { piece, spread, property } of list ? elementsAt(held, key) : entriesIn(held)) {
    if (spread) {
      const { found, whole } = take(resolve(spread), list ? null : key);
      append(out.found, found);
      out.whole &&= whole;
    } else if (list && piece.blank !== "") append(out.found, resolve(piece));
    else if (property === undefined) continue;
    else if (property.key === null && key !== null) out.whole = false;
    else if (key === null || property.key === key) {
      if (property.value) append(out.found, resolve(property.value));
      // What a getter returns cannot be told. A method builds no class whatever it returns.
      else out.whole &&= !property.getter;
    }
  }
  return out;
}

/** What `key` can be of the list `held`: the element at its place, or any for `null`. */
function elementsAt(held: Piece, key: string | null): Entry[] {
  const all = entriesIn(held);
  if (key === null) return all;
  // `list.length` is none of them.
  if (!place.test(key)) return [];
  const at = Number(key);
  // A spread moves what stands after it, by as much as nothing here says.
  const spread = all.findIndex((entry) => entry.spread !== undefined);
  return spread === -1 || at < spread ? all.slice(at, at + 1) : all.slice(spread);
}

/** Whether `held` is an object, or a list with one in it: what is put in a name's place. */
function holdsMap(held: Held): boolean {
  if ("keys" in held || isObject(held)) return true;
  if (!isArray(held)) return false;
  const { maps } = held.source.memo;
  const known = maps.get(keyOf(held));
  if (known !== undefined) return known;
  // Set before it is known: a list can hold itself.
  maps.set(keyOf(held), false);
  const holds = takeFrom(held, null).found.some(holdsMap);
  maps.set(keyOf(held), holds);
  return holds;
}

/** Adds to `out` what to put in place of each name in `piece`, a value or a config. */
function editValue(piece: Piece, out: Edit[]): void {
  for (const value of values(piece)) {
    const group = groupOf(value);
    if (group === "[") editItems(entriesIn(value), out);
    else if (group === "{") editEntries(entriesIn(value), out);
    else replace(value, functionValue.test(value.blank) ? "undefined" : mapFor(value), out);
  }
}

/** The same for the elements of a list, which a call's arguments are too. */
function editItems(items: Entry[], out: Edit[]): void {
  for (const { piece, spread } of items) {
    if (spread) replace(piece, spreadText(spread), out);
    else editValue(piece, out);
  }
}

/** The same for the entries of an object, without its methods: they hold no class. */
function editEntries(entries: Entry[], out: Edit[]): void {
  // The keys written after a spread, which are the ones that count.
  const later = new Set<string | null>();
  for (const { piece, spread, property } of [...entries].reverse()) {
    if (spread) replace(piece, spreadText(spread, later), out);
    if (property === undefined) continue;
    const { key, value, shorthand } = property;
    if (value === undefined) replace(piece, "", out);
    else if (shorthand) {
      const text = mapFor(value);
      replace(piece, text === undefined ? undefined : `${key}: ${text}`, out);
    } else editValue(value, out);
    if (key !== null) later.add(key);
  }
}

function replace({ at, blank }: Piece, text: string | undefined, out: Edit[]): void {
  if (text !== undefined) out.push({ from: at, to: at + blank.length, text });
}

/** The map `piece` names, written out, or `undefined` when it names none. */
function mapFor(piece: Piece): string | undefined {
  const held = follow(piece);
  if (held === undefined || !held.some(holdsMap)) return undefined;
  // `box.md = "p-8"` is one more entry of the object, whichever of these it is: a recipe
  // with `slots` set on a line of its own is read by them. What is out of sight is a
  // spread in it, which is how the checks know that the object is not all in view.
  const more = held.flatMap((one) => {
    if ("keys" in one) return [`${memberText(one)}, `];
    return "unseen" in one ? [`...${rawText(one.unseen)}, `] : [];
  });
  const texts: string[] = [];
  for (const one of held) {
    if (!("blank" in one)) continue;
    const text = textOf(one);
    const opened = more.length > 0 && isObject(one);
    texts.push(opened ? `{ ${more.join("")}${text.slice(1).trimStart()}` : text);
  }
  if (more.length > 0 && !held.some(isObject)) texts.push(`{ ${more.join("")}}`);
  // `sizes[size]` is any of its maps, and `||` is how the scanner reads "one of these".
  const text = texts.length === 1 ? (texts[0] as string) : `(${texts.join(" || ")})`;
  return afford(piece.source, text);
}

/**
 * What `...box` adds to an object, whose keys in `later` win over it, or `...rules` to a
 * list; `piece` is what follows the dots. What cannot be read stays a spread.
 */
function spreadText(piece: Piece, later?: ReadonlySet<string | null>): string | undefined {
  const spread = resolve(piece);
  const opens = (held: Held): held is Piece | Member =>
    later === undefined ? isArray(held) : "keys" in held || isObject(held);
  if (!spread.some((held) => opens(held) && holdsMap(held))) return undefined;
  const entries = spread.flatMap((held) => {
    if ("exports" in held) return [];
    if ("unseen" in held) return [`...${rawText(held.unseen)}`];
    if (!opens(held)) return nothing.test(rawText(held)) ? [] : [`...${rawText(held)}`];
    if ("keys" in held) return later?.has(held.keys[0] as string) ? [] : [memberText(held)];
    const edits = editsIn(held);
    return entriesIn(held)
      .filter(({ property }) => !later?.has(property?.key ?? null))
      .map(({ piece: { at, blank } }) => applied(held.source, at, at + blank.length, edits));
  });
  return afford(piece.source, entries.join(", "));
}

/** `text`, unless the file has had {@link maxInlined} characters written into it already. */
function afford({ memo }: Source, text: string): string | undefined {
  memo.spent += text.length;
  return memo.spent > maxInlined ? undefined : text;
}

/** `held` as source text, with the names in it written out too. */
const textOf = (held: Piece): string =>
  applied(held.source, held.at, held.at + held.blank.length, editsIn(held));

/** `styles.card.md = "p-8"` as an entry of `styles`: `"card": { "md": "p-8" }`. */
function memberText({ keys, value }: Member): string {
  const [first, ...rest] = keys.map((key) => `${JSON.stringify(key)}: `);
  return `${first}${rest.map((key) => `{ ${key}`).join("")}${textOf(value)}${" }".repeat(rest.length)}`;
}

/** What to put in place of the names in `held`, those of the calls in it included. */
function editsIn(held: Piece): Edit[] {
  const { edits } = held.source.memo;
  const known = edits.get(keyOf(held));
  if (known) return known;
  const out: Edit[] = [];
  // Set before it is filled: a map that names itself is written out once, name and all.
  edits.set(keyOf(held), out);
  append(out, editsWithin(held.source, held.at + 1, held.at + held.blank.length));
  if (isObject(held) || isArray(held)) editValue(held, out);
  return out.sort(inOrder);
}

/** What `name` holds at `at`, or `undefined` when nothing in the file says. */
function heldBy(source: Source, name: string, at: number): Taken | undefined {
  const out: Taken = { found: [], whole: true };
  for (const binding of seenFrom(bindingsOf(source, name), at)) {
    const { value, path, module, mutable, partial, own, writes } = binding;
    let given: Taken | undefined;
    if (module) {
      source.imports.add(module.specifier);
      given = exportOf(source, module);
    } else if (value) given = along({ found: resolve(value), whole: !partial }, path ?? []);
    // `let box;`, a parameter, a function: a later line can still give it a map.
    else if (mutable || partial || own) given = { found: [], whole: !partial };
    if (given === undefined) return undefined;
    append(out.found, given.found);
    out.whole &&= given.whole;
    for (const { keys, value } of writes) {
      if (value === undefined) out.whole = false;
      else if (keys.length > 0) out.found.push({ keys, value });
      else if (mutable || partial) append(out.found, resolve(value));
    }
  }
  return out.found.length > 0 ? out : undefined;
}

/**
 * The declarations a use at `at` means: those of the innermost block around it that has
 * one. A `box` that is a parameter there is that parameter, and not the map of the same
 * name at the top of the file.
 *
 * With none around it, every one that can be read: a Vue template uses what `setup()`
 * returns without standing inside it.
 */
function seenFrom(bindings: Binding[], at: number): Binding[] {
  const around = bindings.filter((binding) => isAround(binding, at));
  if (around.length === 0) {
    return bindings.filter(({ value, module, mutable }) => value || module || mutable);
  }
  const inner = Math.max(...around.map(({ from }) => from));
  return around.filter(({ from }) => from === inner);
}

const isAround = ({ from, to }: Binding, at: number): boolean => from <= at && at < to;

/** Every declaration of `name` in the file, each with the lines that change what it holds. */
function bindingsOf(source: Source, name: string): Binding[] {
  const known = source.memo.names.get(name);
  if (known) return known;
  const names: Names = { bindings: [], writes: [] };
  const { bindings, writes } = names;
  source.memo.names.set(name, bindings);
  if (templateNames(source).has(name)) return bindings;
  const module = importsIn(source).get(name);
  if (module) {
    const [from, to] = wholeFile(source);
    bindings.push({ from, to, module, writes: [] });
  }
  for (const at of wordsOf(source).get(name) ?? []) readUse(source, name, at, names);
  for (const write of writes) {
    for (const binding of seenFrom(bindings, write.at)) {
      if (isAround(binding, write.at)) binding.writes.push(write);
    }
  }
  return bindings;
}

/** Where each word of the file is, found in one walk however many names are looked up. */
function wordsOf(source: Source): Map<string, number[]> {
  const { memo } = source;
  if (memo.words) return memo.words;
  const blank = blankOf(source);
  const words = new Map<string, number[]>();
  // With `test`, which makes no object: a minified library has 600,000 words.
  const gap = /[^\p{ID_Continue}$]*/uy;
  const word = /[\p{ID_Continue}$]+/uy;
  while (gap.test(blank)) {
    const at = gap.lastIndex;
    word.lastIndex = at;
    if (!word.test(blank)) break;
    gap.lastIndex = word.lastIndex;
    const name = blank.slice(at, word.lastIndex);
    const seen = words.get(name);
    if (seen) seen.push(at);
    else words.set(name, [at]);
  }
  memo.words = words;
  return words;
}

/**
 * What a template declares names in, each for a part of itself: `v-for="box in boxes"`,
 * `{#each boxes as box}`, a slot's or a snippet's parameter.
 */
const templateHead =
  /\bv-for\s*=\s*["']([^"']*)\s(?:in|of)\s|\{#each\b[^}]*\sas\s([^}]*)|\{(?:#await|#snippet|:then|:catch)\b([^}]*)|\blet:([\w$]+)|(?:\bv-slot|\bslot-scope|\s#[\w-]+)[\w:.-]*\s*=\s*["']([^"']*)/g;

/**
 * The names such a head has in it. Where the part it declares them for ends is the template
 * language's to say, so none of them is followed anywhere in the file.
 */
function templateNames({ code, memo }: Source): Set<string> {
  if (memo.template) return memo.template;
  const names = new Set<string>();
  for (const [, ...heads] of code.matchAll(templateHead)) {
    for (const word of heads.join(" ").match(/[\p{ID_Continue}$]+/gu) ?? []) names.add(word);
  }
  memo.template = names;
  return names;
}

/** The names an import gives the file, and where each comes from. */
function importsIn(source: Source): Map<string, Imported> {
  const { memo } = source;
  if (memo.modules) return memo.modules;
  const out = new Map<string, Imported>();
  memo.modules = out;
  // The module is blanked in this text, and as long as its name is.
  const statement = /\bimport(?!\s+type\b)\s*([^"'`;()]+?)\s*from\s*(["'])( *)\2/g;
  for (const match of blankOf(source).matchAll(statement)) {
    const clause = match[1] as string;
    const specifier = quoted(source, match, match[3] as string);
    const all = /^\s*([\w$]+)\s*(?:,|$)/.exec(clause)?.[1];
    if (all) out.set(all, { specifier, name: "default" });
    const namespace = /\*\s*as\s+([\w$]+)/.exec(clause)?.[1];
    if (namespace) out.set(namespace, { specifier, name: "*" });
    for (const [name, local] of specifiers(/\{([^}]*)\}/.exec(clause)?.[1] ?? "")) {
      out.set(local, { specifier, name });
    }
  }
  return out;
}

/** The text of the string `match`, found in the masked file, ends in. */
function quoted({ code }: Source, match: RegExpMatchArray, blanked: string): string {
  const end = (match.index ?? 0) + match[0].length - 1;
  return code.slice(end - blanked.length, end);
}

/** What `name` is in the module `specifier` names, or `undefined` when that cannot be read. */
function exportOf(source: Source, { specifier, name }: Imported): Taken | undefined {
  const module = source.open?.(specifier);
  if (module === undefined) return undefined;
  return name === "*" ? { found: [{ exports: module }], whole: true } : exportedBy(module, name);
}

/** What the module exports as `name`, or `undefined` when that cannot be read. */
function exportedBy(source: Source, name: string): Taken | undefined {
  const { exports } = source.memo;
  if (exports.has(name)) return exports.get(name);
  // Set before it is known: two barrels can hand on everything the other one has.
  exports.set(name, undefined);
  const found = readExport(source, name);
  exports.set(name, found);
  return found;
}

function readExport(source: Source, name: string): Taken | undefined {
  const blank = blankOf(source);
  const standalone = name === "default" ? /\bexport\s+default\b/.exec(blank) : undefined;
  if (standalone) {
    const from = standalone.index + standalone[0].length;
    return { found: resolve(pieceOf(source, from, expressionEnd(source, from))), whole: true };
  }
  const own = bindingsOf(source, name).find((binding) => binding.exported);
  if (own) return heldBy(source, name, own.from);
  // `export { box, inner as card }` and `export * from "./card"`, with or without a module.
  const statement =
    /\bexport\s*(?:\{([^}]*)\}|\*(?:\s*as\s+([\w$]+))?)(?:\s*from\s*(["'])( *)\3)?/g;
  const rest: string[] = [];
  for (const match of blank.matchAll(statement)) {
    const [, list, namespace, , module] = match;
    const specifier = module === undefined ? undefined : quoted(source, match, module);
    if (list === undefined) {
      if (specifier === undefined) continue;
      if (namespace === name) return exportOf(source, { specifier, name: "*" });
      if (namespace === undefined) rest.push(specifier);
      continue;
    }
    const had = specifiers(list).find(([, gets]) => gets === name)?.[0];
    if (had === undefined) continue;
    return specifier === undefined
      ? heldBy(source, had, match.index)
      : exportOf(source, { specifier, name: had });
  }
  for (const specifier of rest) {
    const found = exportOf(source, { specifier, name });
    if (found) return found;
  }
  return undefined;
}

/**
 * Where the brackets of a file open and close.
 *
 * Most of these files are not JavaScript through and through, and the text in their markup
 * can hold a bracket with no partner: `:)`. So a `)` closes nothing past the `{` it stands
 * in, and a `}` closes whatever was left open inside its own block: the damage stays where
 * the stray one is.
 */
function bracketsOf(source: Source): Brackets {
  const { memo } = source;
  if (memo.brackets) return memo.brackets;
  const blank = blankOf(source);
  const opens: number[] = [];
  const closes: number[] = [];
  const parents: number[] = [];
  const around: number[] = [];
  for (let i = 0; i < blank.length; i += 1) {
    const c = blank[i] as string;
    if (c === "(" || c === "[" || c === "{") {
      parents.push(around.at(-1) ?? -1);
      around.push(opens.length);
      opens.push(i);
      closes.push(blank.length);
    } else if (c === ")" || c === "]" || c === "}") {
      const open = c === ")" ? "(" : c === "]" ? "[" : "{";
      const opened = (k: number) => blank[opens[around[k] as number] as number];
      let k = around.length - 1;
      while (k >= 0 && opened(k) !== open && (c === "}" || opened(k) !== "{")) k -= 1;
      if (k < 0 || opened(k) !== open) continue;
      while (around.length > k) closes[around.pop() as number] = i;
    }
  }
  const at = (i: number): number | undefined => {
    if (!"([{}])".includes(blank[i] ?? " ")) return undefined;
    let k = lastOpened(opens, i + 1);
    if (opens[k] === i) return k;
    while (k !== -1 && (closes[k] as number) < i) k = parents[k] as number;
    // It closes what was left open inside its own as well, and its own is around all of that.
    while (closes[k] === i && closes[parents[k] as number] === i) k = parents[k] as number;
    return closes[k] === i ? k : undefined;
  };
  memo.brackets = { opens, closes, parents, at };
  return memo.brackets;
}

/** The last bracket that opens before `i`, or -1. */
function lastOpened(opens: readonly number[], i: number): number {
  let low = 0;
  let high = opens.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((opens[middle] as number) < i) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** The innermost bracket around `i`, or -1. */
function enclosing({ opens, closes, parents }: Brackets, i: number): number {
  let k = lastOpened(opens, i);
  while (k !== -1 && (closes[k] as number) <= i) k = parents[k] as number;
  return k;
}

/** The end of a value: a name, a number, a bracket, a quote, `box!`, `i++`, `/…/`. */
const endsValue = /[\p{ID_Continue}$)\]}"'`!]$|\+\+$|--$|\/\s*\/$/u;
/** A line that goes on with the one before it, whatever that one ended in. */
const goesOn = /^(?:[.?:&|=*%^>([`]|[+-](?![+-])|!=|(?:in|instanceof)\b)/;

/**
 * Where the expression at `from` ends: at a `;`, a `,` or a bracket that is not its own, or
 * at the end of a line, by the rule JavaScript itself has for a missing semicolon.
 */
function expressionEnd(source: Source, from: number): number {
  const blank = blankOf(source);
  const { opens, closes, at } = bracketsOf(source);
  let last = from;
  for (let i = from; i < blank.length; i += 1) {
    const c = blank[i] as string;
    if (c === ";" || c === ",") return i;
    // The comma in `Record<Size, string>` is the type's own.
    const typed = pastType(blank, i);
    if (typed !== -1) {
      i = typed - 1;
      continue;
    }
    if (c === "\n" || c === "\r") {
      const next = after(blank, i);
      const line = blank.slice(Math.max(from, last - 200), last);
      if (endsValue.test(line) && !goesOn.test(blank.slice(next, next + 12))) return i;
      i = next - 1;
      continue;
    }
    if (isSpace(c)) continue;
    const bracket = at(i);
    if (bracket !== undefined) {
      if (opens[bracket] !== i) return i;
      i = closes[bracket] as number;
    }
    // A template goes over as many lines as it likes. The code in it is in brackets.
    if (c === "`") {
      for (i += 1; i < blank.length && blank[i] !== "`"; i += 1) {
        i = closes[at(i) ?? -1] ?? i;
      }
    }
    last = i + 1;
  }
  return blank.length;
}

/**
 * Where the statement at `from` ends: at its closing brace, or where its line does, once
 * past every `if (…)` and `for (…)` it starts with. An `else` is part of it.
 */
function statementEnd(source: Source, from: number): number {
  const blank = blankOf(source);
  const { closes, at } = bracketsOf(source);
  for (let i = after(blank, from); ; ) {
    const head = /^(?:if|for|while)\b(?:\s*await)?\s*\(/.exec(blank.slice(i, i + 40));
    if (head) {
      i = after(blank, (closes[at(i + head[0].length - 1) as number] as number) + 1);
      continue;
    }
    let to = blank[i] === "{" ? (closes[at(i) as number] as number) : expressionEnd(source, i);
    while (blank[to] === ",") to = expressionEnd(source, to + 1);
    // Past the end of the block it is in, an `else` is that one's.
    if (blank[i] !== "{" && blank[to] === "}") return to;
    const next = after(blank, to + 1);
    if (!/^else\b/.test(blank.slice(next, next + 5))) return to;
    i = after(blank, next + 4);
  }
}

/** How the parameters of a function start, and a type in parentheses does not. */
const parameters = /^\(\s*(?:\)|\.\.\.|[{[]|[\p{ID_Continue}$]+\s*[?:,)=])/u;

/**
 * Where a type starting at `from` stops: the index of what follows it, which is a `=`, a
 * function's `{` or its `=>`. -1 when it ends in anything else.
 */
function afterType(source: Source, from: number): number {
  const blank = blankOf(source);
  const { opens, closes, at } = bracketsOf(source);
  let angles = 0;
  // Whether what came so far is a type by itself, so that a `{` is no part of it.
  let whole = false;
  for (let i = from; i < blank.length; i += 1) {
    const c = blank[i] as string;
    if (c === "\n" && whole && angles === 0) {
      if (wordCharacter.test(blank[after(blank, i)] ?? " ")) return -1;
    }
    if (isSpace(c)) continue;
    if (angles === 0) {
      if (c === "=" || (c === "{" && whole)) return i;
      if (c === ";" || c === ",") return -1;
      // The branches of a ternary, as in `a ? b ? c && ss(box) : "p-1" : { … }`. The only
      // type with these two outside its brackets is `T extends string ? A : B`.
      if ((c === "?" || c === ":") && !/\bextends\b/.test(blank.slice(from, i))) return -1;
    }
    const bracket = at(i);
    if (bracket !== undefined) {
      if (opens[bracket] !== i) return -1;
      const next = after(blank, (closes[bracket] as number) + 1);
      // `(path: string) => void` is a type as well. In `(A | B) => …` it ends before that.
      const arrow = blank.startsWith("=>", next) && parameters.test(blank.slice(i, i + 200));
      i = arrow ? next + 1 : (closes[bracket] as number);
      whole = !arrow;
    } else if (c === "<") angles += 1;
    else if (c === ">" && blank[i - 1] !== "=") {
      angles -= 1;
      whole = true;
    } else whole = !"|&.?:".includes(c);
  }
  return -1;
}

/** `=`, and not `==` or `=>`. `||=`, `&&=`, `??=` and `+=` give a name something too. */
const assigns = /^(?:\|\||&&|\?\?|\+)?=(?![=>])/;

/** What stands after the `=` at `i`, or after a type at `i` and its `=`. */
function initialiser(source: Source, i: number): Piece | undefined {
  const blank = blankOf(source);
  const equals = blank[i] === ":" ? afterType(source, i + 1) : i;
  const sign = equals === -1 ? undefined : assigns.exec(blank.slice(equals, equals + 4))?.[0];
  if (sign === undefined) return undefined;
  const from = equals + sign.length;
  return pieceOf(source, from, expressionEnd(source, from));
}

/** Words that a parenthesis and a `{` follow without making a function. */
const control = new Set(["if", "for", "while", "switch", "with", "await"]);
/** Words that an arrow function can follow, and that name nothing it could be called by. */
const leading =
  /^(?:async|await|case|default|delete|do|else|in|of|return|throw|typeof|void|yield)$/;

/** Where the function whose parameters are the bracket `k` ends, or -1 when they are none. */
function functionEnd(source: Source, k: number): number {
  const blank = blankOf(source);
  const { opens, closes, parents, at } = bracketsOf(source);
  const left = before(blank, opens[k] as number);
  const callee = wordEnding(blank, left);
  const lead = blank[before(blank, left + 1 - callee.length)];
  // A call: `styles.of(box)`.
  if (callee !== "" && lead === ".") return -1;
  let next = after(blank, (closes[k] as number) + 1);
  const typed = blank[next] === ":";
  if (typed) {
    // `open ? ss(box) : …` is no method with a type for what it returns.
    if (lead === "?") return -1;
    next = afterType(source, next + 1);
  }
  if (next === -1) return -1;
  if (blank.startsWith("=>", next)) {
    // Nor is `open ? on && ss(box) : (x) => …` a function: no name stands before its `(`.
    return typed && callee !== "" && !leading.test(callee) ? -1 : arrowEnd(source, next + 2);
  }
  if (blank[next] !== "{" || control.has(callee)) return -1;
  // Without semicolons, `ss(box)` can have a block of its own on the line after it.
  const called = callee !== "" && !/^(?:function|catch)$/.test(callee) && lead !== "*";
  const named = wordEnding(blank, before(blank, left + 1 - callee.length)) === "function";
  if (called && !named && blank.slice(closes[k], next).includes("\n")) {
    if (!holdsMethods(source, parents[k] as number)) return -1;
  }
  return closes[at(next) as number] as number;
}

/** Whether a method can stand in the bracket `k`: a class or an object, and no block. */
function holdsMethods(source: Source, k: number): boolean {
  const blank = blankOf(source);
  const open = bracketsOf(source).opens[k] ?? -1;
  if (open === -1) return false;
  const left = before(blank, open);
  if (blank.startsWith("=>", left - 1)) return false;
  if ("=([,:?|&>".includes(blank[left] ?? ";")) return true;
  return /^(?:return|default)$/.test(wordEnding(blank, left)) || isClass(source, k);
}

/** Whether the bracket `k` is the body of a class, whatever that extends. */
function isClass(source: Source, k: number): boolean {
  const blank = blankOf(source);
  const { opens, at } = bracketsOf(source);
  const open = opens[k] ?? 0;
  let angles = 0;
  // Bounded, since in prose the walk would go back to the start of the file.
  for (let i = open - 1; i >= Math.max(0, open - 2000); i -= 1) {
    const c = blank[i] as string;
    const word = /^class[\s<{]/.test(blank.slice(i, i + 6));
    if (word && !wordCharacter.test(blank[i - 1] ?? " ")) return true;
    // The one `}` that a head can have in it is in a type: `extends Component<{ … }>`.
    if (";([{".includes(c) || (c === "}" && angles === 0)) return false;
    if (")]}".includes(c)) i = opens[at(i) ?? -1] ?? i;
    else if (c === "<") angles -= 1;
    else if (c === ">" && blank[i - 1] !== "=") angles += 1;
  }
  return false;
}

/**
 * Where the body of an arrow function ends, from just past its `=>`.
 *
 * An expression handed to a call — `.map((box) => <li>Yes, {ss(box)}</li>)` — is taken to
 * run to the end of the call: the text in its markup can hold a `,` that ends nothing.
 */
function arrowEnd(source: Source, from: number): number {
  const blank = blankOf(source);
  const brackets = bracketsOf(source);
  const { closes, at } = brackets;
  const start = after(blank, from);
  if (blank[start] === "{") return closes[at(start) as number] as number;
  const around = closes[enclosing(brackets, from)] ?? -1;
  // One without a partner is text as well: `<p>:(</p>`.
  return /[)\]]/.test(blank[around] ?? "") ? around : expressionEnd(source, start);
}

/** The block a declaration at `i` belongs to, as the stretch of file it is seen from. */
function blockAround(source: Source, i: number): [from: number, to: number] {
  const blank = blankOf(source);
  const brackets = bracketsOf(source);
  const { opens, closes, parents } = brackets;
  for (let k = enclosing(brackets, i); k !== -1; k = parents[k] as number) {
    const open = opens[k] as number;
    // Svelte's `{@const box = …}` declares it for the block that tag is in.
    if (blank[open] === "{" && blank[open + 1] !== "@") return [open, closes[k] as number];
    // `for (const box of boxes) …`: the head and the body.
    if (!/^(?:for|await)$/.test(wordEnding(blank, before(blank, open)))) continue;
    return [open, statementEnd(source, (closes[k] as number) + 1)];
  }
  return wholeFile(source);
}

/** Around everything in the file, a block that opens at its first character included. */
const wholeFile = (source: Source): [from: number, to: number] => [-1, source.code.length];

/** What the `const`, `let` or `var` at `i` declares names for: a `var`, its function. */
function scopeOf(source: Source, i: number): [from: number, to: number] {
  if (!blankOf(source).startsWith("var", i)) return blockAround(source, i);
  const brackets = bracketsOf(source);
  const { opens, closes, parents } = brackets;
  for (let k = enclosing(brackets, i); k !== -1; k = parents[k] as number) {
    if (!isBlock(source, k)) return [opens[k] as number, closes[k] as number];
  }
  return wholeFile(source);
}

/** Whether what the bracket `k` holds is part of the code around it, and no function's. */
function isBlock(source: Source, k: number): boolean {
  const blank = blankOf(source);
  const { opens, at } = bracketsOf(source);
  const open = opens[k] as number;
  if (blank[open] !== "{") return true;
  const left = before(blank, open);
  const head = at(left);
  const start = before(blank, opens[head ?? -1] ?? 0);
  // `if (…) {`, `catch (e) {`, and in code without semicolons `run()` with a `{` below it.
  if (blank[left] === ")") {
    if (head === undefined || wordEnding(blank, start) === "catch") return true;
    return functionEnd(source, head) === -1;
  }
  // A function's, behind the type of what it returns: `(): { a: string } {`.
  const lead = blank.slice(Math.max(0, start - 40), start + 1);
  if (blank[left] === "}" && /\)\s*:$|[|&]$/.test(lead)) return false;
  return (
    "{};:".includes(blank[left] ?? ";") ||
    /^(?:else|do|try|catch|finally)$/.test(wordEnding(blank, left))
  );
}

/** The `const`, `let` or `var` whose list the comma at `i` is in, or -1. */
function listKeyword(source: Source, i: number): number {
  const blank = blankOf(source);
  const { opens, at } = bracketsOf(source);
  // Bounded, since in prose the walk would go back to the start of the file.
  for (let j = i - 1, steps = 0; j >= 0 && steps < 2000; j -= 1, steps += 1) {
    const bracket = at(j);
    if (bracket !== undefined) {
      if (opens[bracket] === j) return -1;
      j = opens[bracket] as number;
    } else if (blank[j] === ";") return -1;
    else if (wordCharacter.test(blank[j] as string)) {
      const keyword = keywordAt(blank, j);
      if (keyword !== -1) return keyword;
      j -= wordEnding(blank, j).length - 1;
    }
  }
  return -1;
}

/** What can stand before a parameter: `constructor(private box: Box)`. */
const modifier = /^(?:public|private|protected|override|readonly)$/;

/** Works out what the use of `name` at `at` says about it, and adds that to `names`. */
function readUse(source: Source, name: string, at: number, names: Names): void {
  const blank = blankOf(source);
  const brackets = bracketsOf(source);
  const { opens } = brackets;
  const left = before(blank, at);
  const right = after(blank, at + name.length);
  const ch = blank[left] ?? "";
  const rest = ch === "." && blank.startsWith("...", left - 2);
  // A member of something else that shares the name: `props.box`, `this.#box`.
  if ((ch === "." && !rest) || ch === "#") return;
  const word = wordEnding(blank, left);

  /** A name given its value elsewhere, or none: a parameter, a function. */
  const bind = (from: number, to: number) => {
    const value = initialiser(source, right);
    names.bindings.push({ from, to, value, partial: true, writes: [] });
  };
  /** What the `const`, `let` or `var` at `keyword` says of each name it declares. */
  const declared = (keyword: number) => ({
    mutable: !blank.startsWith("const", keyword),
    exported: wordEnding(blank, before(blank, keyword)) === "export",
    writes: [],
  });
  const declare = (keyword: number) => {
    const [from, to] = scopeOf(source, keyword);
    const partial = /^(?:of|in)\b/.test(blank.slice(right, right + 3));
    const value = initialiser(source, right);
    names.bindings.push({ from, to, value, partial, ...declared(keyword) });
  };

  if (keywordAt(blank, left) !== -1) {
    declare(keywordAt(blank, left));
    return;
  }
  if (word === "type" || word === "interface") return;
  const generator = ch === "*" && wordEnding(blank, before(blank, left)) === "function";
  if (generator || /^(?:function|class|enum|namespace)$/.test(word)) {
    const [from, to] = blockAround(source, at);
    // A class can have static fields as well.
    const partial = !generator && word !== "function";
    names.bindings.push({ from, to, own: true, partial, writes: [] });
    return;
  }
  if (blank.startsWith("=>", right)) {
    bind(at, arrowEnd(source, right + 2));
    return;
  }

  const k = enclosing(brackets, at);
  const open = blank[opens[k] ?? -1] ?? "";
  const starts = ch === "(" || ch === "," || rest || modifier.test(word);
  if (open === "(" && starts && ",):?=".includes(blank[right] ?? " ")) {
    const to = functionEnd(source, k);
    if (to !== -1) {
      bind(opens[k] as number, to);
      return;
    }
  }
  const key = open === "{" ? keyBefore(source, left) : undefined;
  const listed = ch === open || ch === "," || rest || key !== undefined;
  const ends = /^(?:[,}\]]|=(?![=>]))/.test(blank.slice(right, right + 2));
  const pattern =
    listed && ends && "{[".includes(open || " ") ? patternAround(source, k) : undefined;
  if (pattern !== undefined) {
    // `const { box, card: big } = styles` takes a key of what is on the right. What
    // `...others` leaves out cannot be told, and a default is one more thing it can be.
    const { from, to, keyword, given, partial } = pattern;
    const own = open === "{" ? name : placeIn(source, k, at);
    const taken = key === undefined ? own : key;
    for (const { value, path } of rest ? [] : given) {
      names.bindings.push({ from, to, value, path: [...path, taken], ...declared(keyword) });
    }
    if (rest || partial || blank[right] === "=") bind(from, to);
    return;
  }
  const next = blank.slice(right, right + 2);
  const lineEnds = right === blank.length || blank.slice(at, right).includes("\n");
  if (ch === "," && (lineEnds || /^(?:[:;,}]|=(?![=>]))/.test(next))) {
    const keyword = listKeyword(source, left);
    if (keyword !== -1) {
      declare(keyword);
      return;
    }
  }
  // Svelte's `$: box = { … }`, which declares the name as well.
  if (ch === ":" && blank[left - 1] === "$" && blank[right] === "=") {
    const [from, to] = wholeFile(source);
    const value = initialiser(source, right);
    names.bindings.push({ from, to, value, mutable: true, writes: [] });
    return;
  }
  readWrite(source, name, at, names);
}

/** Reads `box = { … }` and `box.md = "p-8"`, for {@link readUse}. */
function readWrite(source: Source, name: string, at: number, names: Names): void {
  const blank = blankOf(source);
  const end = at + name.length;
  if (/\bObject\s*\.\s*assign\s*\(\s*$/.test(blank.slice(Math.max(0, at - 40), at))) {
    names.writes.push({ at, keys: [] });
    return;
  }
  const { path, end: stop } = pathFrom(pieceOf(source, 0, blank.length), end);
  const equals = after(blank, stop);
  if (blank[equals] === "(" && /^(?:push|unshift|splice|fill)$/.test(path.at(-1) ?? "")) {
    names.writes.push({ at, keys: [] });
    return;
  }
  if (blank[equals] === ":") return;
  const value = initialiser(source, equals);
  if (value === undefined || isFunction(value.blank)) return;
  // `<Card box={size}>` has a name, a `=` and a `{` too, with nothing between them.
  const lead = blank[before(blank, at)] ?? ";";
  if (path.length === 0 && !isSpace(blank[end] as string) && !";({,&|?".includes(lead)) return;
  // A field of a class is a member of what the class makes.
  if (path.length === 0 && isClass(source, enclosing(bracketsOf(source), at))) return;
  // `tone = tone[size]`: from here on it is one of its own members, and no longer the map
  // of them. What it holds where is more than can be told, so in this block nothing is.
  const narrowed = values(value)
    .map(referenceIn)
    .some((from) => from?.base === name && from.path.length > 0);
  if (path.length === 0 && narrowed) {
    const [from, to] = blockAround(source, at);
    names.bindings.push({ from, to, writes: [] });
    return;
  }
  // Nor is `list[0] = box` an entry of an object: it is put in like `list[i] = box`.
  const keys = path.filter((key) => key !== null && !place.test(key)) as string[];
  names.writes.push(keys.length === path.length ? { at, keys, value } : { at, keys: [] });
}

/**
 * The key that ends at `i` with its `:`, a word or a string, or `null` for a computed one.
 * `undefined` when there is none: `{ tone = dark ? "p-1" : card }` has the `:` of a ternary.
 */
function keyBefore(source: Source, i: number): string | null | undefined {
  const blank = blankOf(source);
  const { opens, at } = bracketsOf(source);
  if (blank[i] !== ":") return undefined;
  const end = before(blank, i);
  const last = blank[end] ?? "";
  const quoted = last === '"' || last === "'";
  let start = end + 1 - wordEnding(blank, end).length;
  if (quoted) start = blank.lastIndexOf(last, end - 1);
  else if (last === "]") start = opens[at(end) ?? -1] ?? start;
  if (start > end || !"{,".includes(blank[before(blank, start)] ?? " ")) return undefined;
  if (last === "]") return null;
  return quoted ? source.code.slice(start + 1, end) : blank.slice(start, end + 1);
}

/** The place in the list `k` of what stands at `at`, or `null` far into a long one. */
function placeIn(source: Source, k: number, at: number): string | null {
  const from = (bracketsOf(source).opens[k] as number) + 1;
  // Bounded, since each row of a table is asked about as well, before it is known for one.
  return at - from > 2000 ? null : String(split(pieceOf(source, from, at)).length);
}

/** What a pattern declares names for, and all it can take them from. */
interface Pattern {
  from: number;
  to: number;
  /** The `const` in front of it, or -1 for a function's parameters. */
  keyword: number;
  /** Each value it is given, and the members that lead from there to the names. */
  given: Array<{ value: Piece; path: Path }>;
  /** It can be given something else as well: by a caller, or by a loop. */
  partial: boolean;
}

/**
 * The pattern that has the bracket `k` in it, or `undefined` when that is an object, a list
 * or a block. Every part of a pattern can have a value of its own to fall back on:
 * `({ card: { root } = { root: … } } = { card: … }) =>`.
 */
function patternAround(source: Source, k: number): Pattern | undefined {
  const blank = blankOf(source);
  const { opens, closes, parents } = bracketsOf(source);
  const given: Pattern["given"] = [];
  let path: Path = [];
  for (let inner = k; ; ) {
    const left = before(blank, opens[inner] as number);
    const value = initialiser(source, after(blank, (closes[inner] as number) + 1));
    if (value) given.push({ value, path });
    // In `const open = true, { box } = props` the word is at the head of the list.
    const keyword =
      blank[left] === "," && value ? listKeyword(source, left) : keywordAt(blank, left);
    if (keyword !== -1) {
      const [from, to] = scopeOf(source, keyword);
      return { from, to, keyword, given, partial: value === undefined };
    }
    const outer = parents[inner] as number;
    if (outer === -1) return undefined;
    const ch = blank[left] as string;
    const around = blank[opens[outer] as number] as string;
    if (around === "(") {
      const to = "(,.".includes(ch) ? functionEnd(source, outer) : -1;
      if (to === -1) return undefined;
      return { from: opens[outer] as number, to, keyword, given, partial: true };
    }
    let key: string | null | undefined;
    if (around === "{") key = keyBefore(source, left);
    else if (ch === "[" || ch === ",") key = placeIn(source, outer, opens[inner] as number);
    if (key === undefined) return undefined;
    path = [key, ...path];
    inner = outer;
  }
}
