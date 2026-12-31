import { rankOf } from "../constants.js";
import { escapeCondition } from "../internal/condition.js";
import { readCalls, type Source, sourceOf } from "./names.js";
import { recipeValues } from "./recipe.js";
import {
  argCount,
  arrayBody,
  arrayLiterals,
  dictionaryEntries,
  extractStrings,
  functionValue,
  isObjectLiteral,
  maskLiterals,
  objectLiterals,
  operands,
  outerCalls,
  parseObject,
  type RawCall,
  splitArgs,
  valueStrings,
  yesOrNo,
} from "./scan.js";

/**
 * Characters that can't appear in a candidate we hand to Tailwind via
 * `@source inline(…)`:
 *
 * - whitespace would split one candidate into two (and a newline makes Tailwind
 *   throw `Unterminated string`),
 * - `{` / `}` would trigger Tailwind's brace expansion,
 * - `\` would start an escape.
 *
 * Anything containing them is dropped rather than risking a broken stylesheet — and
 * the build check names a prefixed one, since its literal in the source is not the
 * class the runtime builds and Tailwind never sees that class either. A `"` is carried:
 * such a candidate goes in a single-quoted directive (see `sourceLiterals`), so only one
 * holding both kinds of quote is dropped.
 *
 * A `;` is carried as well. It was on this list, on the reading that it would end the
 * declaration, but the directive's payload is a quoted string and Tailwind reads a `;`
 * inside one as part of it: `md:bg-[url(data:image/svg+xml;base64,…)]` gets its rule,
 * through Tailwind's compiler and through PostCSS, and so do the classes around it in the
 * same directive (`test/integration/end-to-end.test.ts` compiles one on every Tailwind
 * version CI runs). Dropping it left the class that inlines an image unstyled, while
 * `check` said there was nothing to check.
 */
const unsafe = /[\s{}\\]/;

/**
 * How deep nested buckets are followed. Real compound variants are two or three
 * deep; the bound is here because this walks whatever bytes happen to be in a file.
 *
 * It matches `ss`' own limit exactly, and has to: a level the runtime still emits
 * but the scanner stops at is a class with no CSS behind it — the silent failure
 * this whole module exists to rule out.
 */
const maxNesting = 10;

/**
 * How many times following a helper call found *inside* a bucket may itself lead
 * to following another one.
 *
 * Separate from {@link maxNesting}, and far smaller, because it bounds a different
 * cost. Map nesting descends into text already carved out; following a call
 * re-scans the whole value, and the top-level sweep hands *every* call in the file
 * to {@link enumerate} — so without a bound a chain of nested calls is re-walked
 * once per ancestor, which is quadratic in how deep the chain runs.
 *
 * A bound is what keeps that linear: each call is followed at most this many hops,
 * however long the chain. It was two, on the argument that nothing deeper is written —
 * but `ss({ dark: on("hover", data("state", "open", aria("selected", …))) })` is, and
 * the third helper was where following stopped, so the one class the runtime builds,
 * the innermost stack, had no rule and nothing said so. Six covers any composition of
 * the helpers a person would type, at a constant cost per call. A nested `ss` or
 * `responsive` is a hop like any other, since {@link objectLiterals} stays out of calls.
 */
const maxFollow = 6;

/**
 * A JavaScript numeric literal, minus any sign: decimal with an optional leading or
 * trailing dot, an exponent, digit separators, and the three radix prefixes.
 *
 * Enumerating the spellings rather than matching digits is the point. A value the
 * scanner cannot read falls back to the attribute-presence form, which is right for
 * something genuinely dynamic and wrong for `0x10` — the runtime resolves that to
 * `16` and builds `data-[n=16]:`, so a narrower pattern quietly loses the class.
 */
const numericBody =
  /^(?:0[xX][0-9a-fA-F][0-9a-fA-F_]*|0[oO][0-7][0-7_]*|0[bB][01][01_]*|(?:\d[\d_]*)?\.?(?:\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)$/;

/**
 * The text a static {@link data} value interpolates to at runtime, or `null` when it
 * is not a literal that can be resolved without running the code.
 *
 * Template interpolation stringifies the *number*, not the source text, so the answer
 * has to go through `Number` — `1e3` is `"1000"` on the element, never `"1e3"`.
 */
export function staticValue(literal: string): string | null {
  if (literal === "true" || literal === "false") return literal;
  const negative = literal.startsWith("-");
  const body = negative || literal.startsWith("+") ? literal.slice(1) : literal;
  if (!numericBody.test(body)) return null;
  const digits = body.replace(/_/g, "");
  // Every part of the decimal form is optional, so `.` and `+` reach here as well.
  if (!/\d/.test(digits)) return null;
  const value = Number(digits);
  if (!Number.isFinite(value)) return null;
  return String(negative ? -value : value);
}

/**
 * Anything that could open a numeric literal, taken as far as it runs. Validating the
 * token afterwards is what keeps `0x10` and `1e3` whole while `item2` and `a.length`
 * are never mistaken for numbers at all.
 */
const numericToken = /(?<![\w$.])(?:\d[\w.]*|\.\d[\w.]*)/g;

/** A decimal literal up to its exponent's sign, which ends {@link numericToken}'s run. */
const beforeExponentSign = /^[\d_.]*[eE]$/;

/**
 * The end of something a `-` after it subtracts from — a name, a number, a closing
 * bracket. A `-` after anything else is the sign of the literal that follows it.
 */
const operandEnd = /[\w$.)\]]$/;

/**
 * Every numeric literal in a fragment of source — the counterpart of `extractStrings`,
 * and needed for the same reason.
 *
 * A ternary is the shape that makes it necessary. `on(cond ? "hover" : "focus", …)`
 * enumerates both branches because the string sweep finds both literals; a helper that
 * reads its argument only when the *whole* argument is one literal enumerates neither,
 * and a class the runtime builds lands with no rule behind it.
 *
 * Each literal keeps its sign. The sweep read unsigned tokens, so `forward ? 1 : -1` was
 * `1` twice: `data-[dir=-1]:` was built and never enumerated, and `check` passed on the
 * class it had enumerated instead. A `-` is the literal's own when there is nothing before
 * it to subtract from; `n - 1` stays a subtraction. An exponent's sign is part of the
 * literal too, so `2e-2` is `0.02` rather than `2e` and `2`.
 */
function staticValues(text: string): string[] {
  const out: string[] = [];
  let skip = 0;
  for (const match of text.matchAll(numericToken)) {
    const at = match.index;
    if (at < skip) continue;
    let token = match[0];
    const exponent = beforeExponentSign.test(token)
      ? /^[+-][\d_]+/.exec(text.slice(at + token.length))
      : null;
    if (exponent) {
      token += exponent[0];
      skip = at + token.length;
    }
    const before = text.slice(Math.max(0, at - 64), at).trimEnd();
    if (before.endsWith("-") && !operandEnd.test(before.slice(0, -1).trimEnd())) {
      token = `-${token}`;
    }
    const value = staticValue(token);
    if (value !== null && !out.includes(value)) out.push(value);
  }
  return out;
}

/**
 * True if `word` (`true`, `null`, …) appears as a bare keyword in `text`, not as part of
 * an identifier or a property access (`isTrue`, `x.null`).
 */
function literalWord(text: string, word: string): boolean {
  return new RegExp(`(?<![\\w$.])${word}(?![\\w$])`).test(text);
}

/**
 * Every `data-[…]` / `aria-[…]` prefix one name-and-value pair of arguments can build.
 *
 * Both helpers take `string | number | boolean | null | undefined` for the value. A
 * number or a boolean is every bit as static as a string — it just isn't a string
 * *literal*, so the string sweep finds nothing and the presence form would be emitted
 * for a call the runtime builds the value form for. That is wrong twice:
 * `data-[checked=true]:` never gets CSS, and the `data-[checked]:` that does is a
 * selector matching whenever the attribute is merely present. `data-checked={true}` is
 * what React writes, so this is a mainstream path.
 *
 * And not only when it is the whole argument: `open ? 1 : 2`, `on ? true : false` and
 * `state ? "open" : null` are each two values, and reading only the strings left one
 * branch — or both — with no rule. So the non-string literals are swept for with the
 * strings blanked, which is how `nth` reads the same shape. A whole-argument literal
 * first, since only it resolves a sign and an exponent (`-1.5`, `2e-2`) — the sweep
 * reads unsigned tokens, which is what a ternary's branches almost always are.
 */
function attributePrefixes(
  kind: "data" | "aria",
  nameArg: string | undefined,
  valueArg = "",
): string[] {
  // Only the parts the value can be: `v === 0 ? "empty" : "set"` is `empty` or `set`,
  // and the `0` it is compared with is no value of it. A part that answers yes or no is
  // `true` or `false`, whatever it compares: `tab === "home"` is never `home`.
  const parts = operands(valueArg);
  const answers = parts.filter((part) => yesOrNo(part));
  const literals = parts.filter((part) => !yesOrNo(part));
  const masked = literals.map((part) => maskLiterals(part, true));
  const values = literals.flatMap((part) => extractStrings(part));
  const whole = staticValue(valueArg.trim());
  if (whole !== null) {
    if (!values.includes(whole)) values.push(whole);
  } else {
    for (const text of masked) {
      for (const value of staticValues(text)) if (!values.includes(value)) values.push(value);
    }
  }
  for (const word of ["true", "false"]) {
    const given = answers.length > 0 || masked.some((text) => literalWord(text, word));
    if (given && !values.includes(word)) values.push(word);
  }
  // `null`/`undefined` (or a non-literal value) means the presence form — in any
  // branch, not only as the whole argument. So does an answer reached through `?.`:
  // `label?.includes(" ")` is `undefined` when there is no label.
  const presence =
    values.length === 0 ||
    masked.some((text) => literalWord(text, "null") || literalWord(text, "undefined")) ||
    answers.some((part) => maskLiterals(part, true).includes("?."));
  const prefixes: string[] = [];
  for (const name of valueStrings(nameArg ?? "")) {
    if (presence) prefixes.push(`${kind}-[${name}]`);
    for (const value of values) prefixes.push(`${kind}-[${name}=${value}]`);
  }
  return prefixes;
}

/**
 * How many stacks one `on([…])` list may enumerate. Each conditional element doubles
 * them; a real one has one or two, and this only keeps generated code from exploding.
 */
const maxStacks = 256;

/** Helper name to the variant it builds, for the four `nth-*` families. */
const nthVariants: Record<string, string> = {
  nth: "nth",
  nthLast: "nth-last",
  nthOfType: "nth-of-type",
  nthLastOfType: "nth-last-of-type",
};

/**
 * Records the classes one bucket produces. `prefix` is `""` for unprefixed ones.
 *
 * `counts` says which calls to read at all, a nested one as much as the one around it. It
 * rides on the sink because every call the walk follows needs it, and the sink is the one
 * thing each step already hands on.
 *
 * So does `nested`: the call stands in another one's classes, whose prefix goes in front of
 * all that is recorded here. An empty prefix is then no reason to pass anything over.
 *
 * And `isKey`, for the entries of an object that may be a map or a lookup's options; see
 * {@link mapEntries}.
 */
interface Add {
  (prefix: string, tokens: string[]): void;
  counts: Counts;
  nested: boolean;
  isKey: IsKey;
}

/** Whether to read a call, for a caller that wants only some of a file's. */
export type Counts = (call: RawCall) => boolean;

const everyCall: Counts = () => true;

/** Whether a name is one of the keys an `ss` map can have. */
export type IsKey = (name: string) => boolean;

/** One of tailess's own. A project can declare more, in another file. */
export const isOwnKey: IsKey = (name) => rankOf(name) !== undefined;

/**
 * True if every bracket and quote in `candidate` closes.
 *
 * `@source inline("…")` is CSS, parsed by matching parentheses and by tracking string
 * delimiters, so one malformed candidate swallows the rest of the directive — and with
 * it every later class in the same chunk, *including ones from files that have nothing
 * to do with it*. Measured: one bad candidate at the head of a chunk cost all 60 that
 * followed it.
 *
 * Both shapes are reachable because the sweep reads every string literal at a call
 * site, not only the ones that are classes. An ordinary `calc(100% - 2rem)` in a helper
 * argument splits on whitespace into the token `calc(100%`; an apostrophe anywhere in
 * any string a matched call touches — `console.group("user's session")` will do it —
 * opens a CSS string that runs to the end of the payload.
 *
 * The test is *balance*, not absence, because `content-['x']` is a real utility and
 * banning the character outright would drop it. A real utility always closes what it
 * opens, so requiring that costs nothing and confines the damage to the junk token.
 */
function isBalanced(candidate: string): boolean {
  let round = 0;
  let square = 0;
  let quotes = 0;
  let doubles = 0;
  for (let i = 0; i < candidate.length; i += 1) {
    const ch = candidate.charCodeAt(i);
    if (ch === 40) {
      round += 1;
    } else if (ch === 41) {
      round -= 1;
      if (round < 0) return false;
    } else if (ch === 91) {
      square += 1;
    } else if (ch === 93) {
      square -= 1;
      if (square < 0) return false;
    } else if (ch === 39) {
      quotes += 1;
    } else if (ch === 34) {
      doubles += 1;
    }
  }
  return round === 0 && square === 0 && quotes % 2 === 0 && doubles % 2 === 0;
}

/**
 * Guards against feeding junk (or a whole expression) to Tailwind as a candidate.
 *
 * Length is not one of the guards. It was — 255 characters — and an arbitrary value is
 * often longer than that: a layered gradient, an inlined image. Such a class was dropped,
 * unstyled, and `check` said there was nothing to check. Tailwind generates its rule from
 * the directive like any other's, and ignores a long token that is no class, as it does a
 * short one.
 */
function isSafeCandidate(candidate: string): boolean {
  return (
    candidate.length > 0 &&
    !unsafe.test(candidate) &&
    !bothQuotes(candidate) &&
    isBalanced(candidate)
  );
}

/**
 * Class tokens in one argument: every string literal split on whitespace, plus the
 * keys of any `clsx` dictionary, which names its classes in the *keys* rather than
 * in a literal. `bare` says whether an object standing on its own here is one —
 * see {@link dictionaryEntries}.
 */
function tokensFrom(argText: string | undefined, bare: boolean): string[] {
  if (!argText) return [];
  const tokens: string[] = [];
  for (const literal of extractStrings(argText)) {
    for (const token of literal.split(/\s+/)) {
      if (token) tokens.push(token);
    }
  }
  // `{ hidden: !open }` is the idiomatic spelling and puts no string literal in the
  // source at all; quoting the key was the only reason the documented
  // `[{ "text-lg": on }]` form ever worked.
  for (const { key } of dictionaryEntries(argText, bare)) tokens.push(key);
  return tokens;
}

/** Tokens of an argument that is a class value, where a lone object is a dictionary. */
function classTokens(argText: string | undefined): string[] {
  return tokensFrom(argText, true);
}

/** Tokens of an `ss` bucket value, where a lone object is a nested map instead. */
function bucketTokens(argText: string | undefined): string[] {
  return tokensFrom(argText, false);
}

/**
 * Enumerate every Tailwind class a tailess call site in one file *could* produce, so they
 * can be handed to Tailwind's scanner — which only ever sees literal class strings and
 * therefore misses the prefixes tailess builds at runtime.
 *
 * The result deliberately over-approximates: both branches of a ternary and every
 * entry of a conditional object are emitted, since either may appear at runtime.
 * A few extra unused candidates cost nothing; a missing one costs you the style.
 *
 * Values that aren't statically knowable — a class in a variable, an interpolated template,
 * a parameter — cannot be recovered and are skipped. So is a map that the file imports, which
 * takes the other file to read: `collect` does.
 *
 * @param code Source text of a file (ts/tsx/js/jsx/vue/svelte/…).
 * @param file Its path, which says what language that is. Without it, the code has to.
 * @returns Sorted, de-duplicated, `@source inline`-safe class names.
 */
export function extractClasses(code: string, file?: string): string[] {
  return classesIn(sourceOf(code, file));
}

/**
 * {@link extractClasses}, for a file that may be read together with what it imports, and
 * reading only the calls `counts` accepts: what those alone build, so a class stacked by a
 * nested call takes both of them.
 *
 * It finds more than there is, except where the extra one is a variant. What a helper builds
 * a variant from is read from the parts its argument can be ({@link valueStrings}), not every
 * literal in it: a condition's `"touch"` in `on(mode === "touch" ? "active" : "hover", …)` made
 * `touch:underline`, a class whose utility resolves on its own, so `check` reported the
 * variant as one with no rule — and failed code that works.
 *
 * A map or a recipe's config held in a variable of the file is read as if it stood in the
 * call (`names.ts`).
 */
export function classesIn(
  source: Source,
  counts: Counts = everyCall,
  isKey: IsKey = () => true,
): string[] {
  const found = new Set<string>();

  const add: Add = Object.assign(
    (prefix: string, tokens: string[]) => {
      if (prefix === "") return;
      for (const token of tokens) {
        const candidate = `${prefix}:${token}`;
        if (isSafeCandidate(candidate)) found.add(candidate);
      }
    },
    { counts, nested: false, isKey },
  );

  for (const call of readCalls(source)) enumerate(call, add);

  return [...found].sort();
}

/**
 * The prefixed classes the runtime builds in `code` that cannot be handed to Tailwind:
 * an arbitrary value holding a `{`, `}` or `\`, which `@source inline(…)` reads as brace
 * expansion or an escape, or holding both kinds of quote, which the directive's string
 * cannot: Tailwind reads no escape inside it, and escaping the quote lost the classes
 * after it in the same directive.
 *
 * {@link extractClasses} drops them, rightly — one would break the directive — but
 * dropping one is a silent unstyled element, because the literal in the source is
 * `after:content-['{']` and the class on the element is `md:after:content-['{']`. This
 * is what lets the build check name them. Only a class with a `[` counts: that is the one
 * place those characters belong in a class, so a stray `"{"` in a handler is not one. The
 * prefix counts as much as the token — `withPrefix("has-[.my\_class]", "p-2")` is dropped
 * for its backslash all the same.
 *
 * Only in the calls `counts` accepts. This one is reported to a person, where
 * {@link extractClasses} hands Tailwind a list, so it cannot be as loose: next to an import
 * of tailess, `i18n.has("greeting", "{name}")` was said to build `has-[greeting]:{name}`.
 */
export function uncarriedClasses(source: Source, counts: Counts): string[] {
  const found = new Set<string>();
  const add: Add = Object.assign(
    (prefix: string, tokens: string[]) => {
      if (prefix === "") return;
      for (const token of tokens) {
        const cls = `${prefix}:${token}`;
        // A class with a space in it is two classes on the element, which the checks that
        // read the space name; a second report for its quotes would be noise.
        if (!cls.includes("[")) continue;
        if (/[{}\\]/.test(cls) || (bothQuotes(cls) && !/\s/.test(cls))) found.add(cls);
      }
    },
    { counts, nested: false, isKey: isOwnKey },
  );
  for (const call of readCalls(source)) enumerate(call, add);
  return [...found].sort();
}

/** True if `cls` holds both kinds of quote, which no `@source inline(…)` string carries. */
function bothQuotes(cls: string): boolean {
  return cls.includes('"') && cls.includes("'");
}

/** `inner` with `outer` in front of it. Either can be empty, and is no segment then. */
const under = (outer: string, inner: string): string =>
  outer === "" || inner === "" ? outer + inner : `${outer}:${inner}`;

/**
 * The entries of every bucket map `text` can be.
 *
 * An object that a call like `define<Box>({ md: "p-4" })` is given is one only by its keys:
 * `pick<Tone>(tone, { danger: "p-4" })` picks from its own. No file tells a `danger` from a
 * `3xl` that another one declares, so every entry is on the list for Tailwind, which costs
 * the CSS nothing. `check` knows the declared keys, and goes by `isKey`: failing over
 * `danger:p-4`, which has no rule, it would fail over code that works.
 */
function mapEntries(text: string, isKey: IsKey): Array<{ key: string; value: string }> {
  const given: string[] = [];
  const maps = objectLiterals(text, given);
  const known = given.flatMap(parseObject).filter(({ key }) => isKey(key));
  return [...maps.flatMap(parseObject), ...known];
}

/**
 * Stack `prefix` onto every class produced by a tailess helper called inside another
 * one's class argument.
 *
 * A helper's result is already a prefixed string by the time its caller sees it, so
 * the caller's own prefix goes in front: `until("md", on("hover", "p-2"))` is
 * `max-md:hover:p-2`, and `ss({ md: withPrefix("has-[:x]", "u") })` is
 * `md:has-[:x]:u`. The top-level sweep finds the inner call too, but only ever
 * unprefixed — this is the sole source of the stacked form.
 *
 * That sweep is why a call with an empty prefix in front is not followed, and a reason only
 * at the top level. In `on("hover", ss({ base: on("focus", "p-2") }))` the `base` adds
 * nothing and `hover` is still to come: skipped there as well, `hover:focus:p-2` was built
 * and never listed.
 *
 * `calls` is passed in rather than scanned here so a caller with several prefixes
 * for one argument (a `data` value written as a ternary, say) reads the text once.
 */
function followCalls(
  calls: RawCall[],
  prefix: string,
  depth: number,
  add: Add,
  follow: number,
): void {
  const stacked: Add = Object.assign(
    (inner: string, tokens: string[]) => add(under(prefix, inner), tokens),
    { counts: add.counts, nested: true, isKey: add.isKey },
  );
  for (const call of calls) enumerate(call, stacked, depth, follow - 1);
}

/**
 * Emit one helper argument that is a class value, under each of `prefixes`.
 *
 * Every helper but `ss` and `responsive` funnels through here, so the rule that a
 * nested call stacks is applied in one place rather than restated per case.
 */
function emitValue(text: string, prefixes: string[], add: Add, follow: number): void {
  const fronts = add.nested ? prefixes : prefixes.filter((prefix) => prefix !== "");
  if (fronts.length === 0) return;
  const tokens = classTokens(text);
  const calls = follow > 0 ? outerCalls(text) : [];
  for (const prefix of fronts) {
    if (calls.length > 0) followCalls(calls, prefix, 0, add, follow);
    add(prefix, tokens);
  }
}

/**
 * Whether the scanner finds a class in `text`, which stands under a prefix. The report of
 * values it cannot read asks this, so that it names none a class of which is listed. In a
 * bucket that can be one of a map: `ss({ md: useMemo<Box>(() => ({ hover: [{ flex }] })) })`.
 */
export function findsClass(text: string, inBucket: boolean): boolean {
  let found = false;
  const add: Add = Object.assign(
    (_prefix: string, tokens: string[]) => {
      if (tokens.length > 0) found = true;
    },
    { counts: everyCall, nested: true, isKey: isOwnKey },
  );
  emitValue(text, ["md"], add, maxFollow);
  if (inBucket && !found) enumerateValue(text, "md", 0, add, maxFollow);
  return found;
}

/**
 * Whether an argument is a function. One called where it stands is what it returns instead,
 * and only `function` can be without parentheses around it: `function () { … }()`.
 */
function isFunction(text: string): boolean {
  const called = /^function\b/.test(text) && text.endsWith(")");
  return functionValue.test(text) && !called;
}

/** Walk one bucket's value, which is either classes, a nested map, or both. */
function enumerateValue(
  text: string,
  scope: string,
  depth: number,
  add: Add,
  follow: number,
): void {
  const nested = depth < maxNesting ? mapEntries(text, add.isKey) : [];

  // Every class in a map carries its key. `base` contributes no segment of its own, exactly
  // as at runtime.
  for (const { key, value } of nested) {
    enumerateValue(value, under(scope, key === "base" ? "" : key), depth + 1, add, follow);
  }

  // A value that is *only* a map carries no classes of its own, so stopping here
  // keeps us from emitting `md:p-8` alongside the `md:hover:p-8` that was meant —
  // a candidate that resolves, and would ship a rule nothing uses. Anything else
  // (`cond && {…}`, a ternary, an array holding a clsx dictionary) may still carry
  // classes at this level, and missing one of those is the failure that matters.
  const onlyMap = depth < maxNesting && isObjectLiteral(text);

  // With nothing in front, a call is what the top-level sweep already emitted, unless this
  // one stands in another. Then it is followed, but not out of a map: its key was just read.
  if (scope === "" && (!add.nested || onlyMap)) return;
  if (follow > 0) followCalls(outerCalls(text), scope, depth, add, follow);
  if (!onlyMap) add(scope, bucketTokens(text));
}

/**
 * Enumerate one argument of `ss`, or one value of a recipe, which is read like any other.
 *
 * `ss(x)` builds what `ss({ base: x })` does, so it is the value of that bucket, one level
 * further out than the maps in it.
 */
function enumerateArgument(text: string, depth: number, add: Add, follow: number): void {
  enumerateValue(text, "", depth - 1, add, follow);
}

function enumerate(call: RawCall, add: Add, depth = 0, follow = maxFollow): void {
  if (!add.counts(call)) return;
  const { name, args } = call;

  switch (name) {
    // ss({ base: "...", md: "..." }, cond && { hover: "..." }, className)
    // — the key *is* the prefix, and a nested map stacks onto it.
    case "ss": {
      for (const arg of args) enumerateArgument(arg, depth, add, follow);
      return;
    }

    // responsive(base, { md: "..." }) — args[0] has no prefix of its own.
    // Values here are plain class values; `responsive` has no nesting.
    case "responsive": {
      emitValue(args[0] ?? "", [""], add, follow);
      for (const { key, value } of mapEntries(args[1] ?? "", add.isKey)) {
        emitValue(value, [key], add, follow);
      }
      return;
    }

    // on("hover", "...") or on(["dark", "hover"], "...") — an array stacks.
    case "on": {
      if (args.length < 2) return;
      const stateArg = args[0] ?? "";
      const prefixes: string[] = [];
      const push = (prefix: string) => {
        if (prefix !== "" && !prefixes.includes(prefix)) prefixes.push(prefix);
      };
      // Each part the argument can be is a state, or a list that is one stack. Each of a
      // list's elements is a *position* that may hold alternatives — `["dark", c ? "hover"
      // : "focus"]` is two stacks, not the one `dark:hover:focus` that joining every string
      // in it produced. A literal in a condition is neither: `mode === "touch" ? "active" :
      // "hover"` builds `active:` or `hover:`, never the `touch:` that `check` then failed.
      // A list is found wherever it sits in its part, since `<const>["dark", "hover"]` is
      // a list as much as `["dark", "hover"] as const` is.
      for (const part of operands(stateArg, true)) {
        let rest = part;
        for (const list of arrayLiterals(part)) {
          let stacks = [""];
          for (const element of splitArgs(arrayBody(list))) {
            const options = valueStrings(element);
            if (options.length === 0) continue;
            stacks = stacks
              .flatMap((stack) => options.map((state) => (stack ? `${stack}:${state}` : state)))
              .slice(0, maxStacks);
          }
          for (const stack of stacks) push(stack);
          rest = rest.replace(list, " ");
        }
        // A state outside any list stands alone: `c ? ["dark", "hover"] : "focus"`.
        for (const state of extractStrings(rest)) push(state);
      }
      // `on` is the one helper name every event emitter shares, and nothing here tells
      // `stream.on("end", …)` from `ui.on("sidebar-open", …)`, a key of the project's own
      // through a wrapper of its own. Going by the state lost the second: built, never
      // listed, unstyled. So both are listed. An event costs the CSS nothing, since Tailwind
      // knows no `end:`, and `check` asks whose a class without a rule is.
      //
      // What an emitter is handed is a function, though, and the runtime drops that. Read
      // for its strings, the body of every listener was put on the list.
      const classes = args[1] ?? "";
      if (!isFunction(classes)) emitValue(classes, prefixes, add, follow);
      return;
    }

    case "until": {
      if (args.length < 2) return;
      const keys = valueStrings(args[0] ?? "");
      emitValue(
        args[1] ?? "",
        keys.map((key) => `max-${key}`),
        add,
        follow,
      );
      return;
    }

    case "between": {
      if (args.length < 3) return;
      const prefixes: string[] = [];
      for (const min of valueStrings(args[0] ?? "")) {
        for (const max of valueStrings(args[1] ?? "")) prefixes.push(`${min}:max-${max}`);
      }
      emitValue(args[2] ?? "", prefixes, add, follow);
      return;
    }

    case "data": {
      if (args.length < 3) return;
      emitValue(args[2] ?? "", attributePrefixes("data", args[0], args[1]), add, follow);
      return;
    }

    // aria("expanded", "…") is the bare `aria-expanded:`; aria("current", "page", "…")
    // is `aria-[current=page]:`, built the way `data` builds its own. Which one a call
    // is turns on how many arguments it has, exactly as it does at runtime.
    case "aria": {
      const count = argCount(args);
      if (count < 2) return;
      if (count >= 3) {
        emitValue(args[2] ?? "", attributePrefixes("aria", args[0], args[1]), add, follow);
        return;
      }
      const names = valueStrings(args[0] ?? "");
      emitValue(
        args[1] ?? "",
        names.map((name) => `aria-${name}`),
        add,
        follow,
      );
      return;
    }

    case "withPrefix": {
      if (args.length < 2) return;
      emitValue(args[1] ?? "", valueStrings(args[0] ?? ""), add, follow);
      return;
    }

    // supports("display: grid", "...") / notSupports(…) — the condition is escaped
    // through the very function the runtime uses, because a candidate that spells
    // the spaces differently is worse than no candidate at all: the class still
    // reaches the element, and `isSafeCandidate` drops the unescaped form outright.
    // group("row", "hover", "…") / peer("email", "invalid", "…") — the name is a
    // modifier on the variant, so the prefix is `group-<state>/<name>`.
    case "group":
    case "peer": {
      if (args.length < 3) return;
      const prefixes: string[] = [];
      for (const label of valueStrings(args[0] ?? "")) {
        for (const state of valueStrings(args[1] ?? "")) {
          prefixes.push(`${name}-${state}/${label}`);
        }
      }
      emitValue(args[2] ?? "", prefixes, add, follow);
      return;
    }

    // container("sidebar", "@md", "…") — the key already carries its own `@`.
    case "container": {
      if (args.length < 3) return;
      const prefixes: string[] = [];
      for (const label of valueStrings(args[0] ?? "")) {
        for (const key of valueStrings(args[1] ?? "")) prefixes.push(`${key}/${label}`);
      }
      emitValue(args[2] ?? "", prefixes, add, follow);
      return;
    }

    // has(":checked", "…") / notHas(…) / inside(".dark", "…") — an arbitrary selector,
    // escaped through the same function the runtime uses. The plain state spellings
    // (`has-checked`, `in-focus`) are keys and need no case here.
    case "has":
    case "notHas":
    case "inside": {
      if (args.length < 2) return;
      const variant = name === "has" ? "has" : name === "notHas" ? "not-has" : "in";
      const selectors = valueStrings(args[0] ?? "");
      emitValue(
        args[1] ?? "",
        selectors.map((selector) => `${variant}-[${escapeCondition(selector)}]`),
        add,
        follow,
      );
      return;
    }

    // variants({ base, variants: { name: { option: … } }, compound: [{ …, class }] })
    //
    // The one call site here whose object keys are *not* prefixes, so only its leaves
    // are read — and each of those is an `ss` argument like any other. Where the leaves
    // are is `recipeValues`' to say, because the diagnostics have to walk to exactly
    // the same places.
    case "variants": {
      for (const value of recipeValues(args)) enumerateArgument(value, depth, add, follow);
      return;
    }

    // nth(3, "…") / nth("3n+1", "…") and the three siblings. A number is a position
    // and goes in bare; a string is an expression and goes in brackets — the same
    // split the runtime makes, so the two agree on which spelling was built.
    case "nth":
    case "nthLast":
    case "nthOfType":
    case "nthLastOfType": {
      if (args.length < 2) return;
      const variant = nthVariants[name];
      const parts = operands(args[0] ?? "");
      const prefixes = parts
        .flatMap((part) => extractStrings(part))
        .map((value) => `${variant}-[${escapeCondition(value)}]`);
      // The sweep runs over each part with its strings blanked, rather than being
      // skipped whenever a string is present. `nth(cond ? 2 : "odd", …)` has both, and
      // the old gate dropped the numeric branch entirely and silently; blanking keeps the
      // digits inside `"3n+1"` from being read as a position while a bare `2` beside it
      // is still found. Only the parts: `i === 0 ? 1 : 2` is never `0`.
      for (const part of parts) {
        for (const value of staticValues(maskLiterals(part, true))) {
          prefixes.push(`${variant}-${value}`);
        }
      }
      emitValue(args[1] ?? "", prefixes, add, follow);
      return;
    }

    case "supports":
    case "notSupports": {
      if (args.length < 2) return;
      const kind = name === "supports" ? "supports" : "not-supports";
      const conditions = valueStrings(args[0] ?? "");
      emitValue(
        args[1] ?? "",
        conditions.map((condition) => `${kind}-[${escapeCondition(condition)}]`),
        add,
        follow,
      );
      return;
    }
  }
}
