import { twMerge } from "tailwind-merge";
import {
  containerKeys,
  maxContainerKeys,
  maxScreenKeys,
  screenKeys,
  stateKeys,
} from "../constants.js";
import { type Counts, findsClass, staticValue, uncarriedClasses } from "./extract.js";
import { inertCode, maskFile } from "./language.js";
import { blankOf, readCalls, type Source, sourceOf } from "./names.js";
import { recipeValues } from "./recipe.js";
import {
  anyTailessImport,
  argCount,
  argumentText,
  arrayBody,
  arrayLiterals,
  callOpens,
  closing,
  dictionaryEntries,
  entriesOf,
  entryValue,
  extractStrings,
  functionValue,
  helperNames,
  isArrayLiteral,
  maskLiterals,
  namespaceNames,
  objectLiterals,
  operandRanges,
  operands,
  outOfStack,
  parseObject,
  type RawCall,
  scanUnprefixingCalls,
  specifiers,
  splitArgs,
  summands,
  tooDeep,
  yesOrNo,
} from "./scan.js";

/**
 * Problems the scanner can prove from the source alone, reported while the project
 * builds rather than when a component happens to render.
 *
 * The runtime warns about most of these too, but only once the line executes, only
 * in a browser, and only with a console open — so a call on a branch that did not
 * run during development ships unnoticed. Everything here is visible statically, so
 * it is checked for every call site on every build, and shows up in CI.
 *
 * The bar is deliberately high: a diagnostic is emitted only when the code *cannot*
 * work, never when it merely looks unusual. A warning that fires on working code
 * teaches people to ignore warnings.
 */
export interface Diagnostic {
  /**
   * Machine-readable category, so a caller can group or filter. A later version can prove
   * more, and adds to these.
   */
  kind:
    | "dead-class"
    | "empty-range"
    | "blank-prefix"
    | "spaced-prefix"
    | "unusable-query"
    /** Not from a source file: the project's CSS redefines `--breakpoint-*`. */
    | "theme-drift"
    /**
     * Not from a source file either: Tailwind is imported with a `prefix(…)` that no
     * `configure({ prefix })` the build can read names.
     */
    | "unconfigured-prefix"
    /** A helper imported under another name, which the scanner cannot follow. */
    | "renamed-import"
    /** An `ss` map handed to a helper whose class argument is a clsx value. */
    | "bucket-as-dictionary"
    /**
     * A prefixed bucket, or an argument of a helper that builds a variant, whose value
     * the scanner cannot read.
     */
    | "dynamic-value"
    /**
     * A prefixed class with a `{`, `}` or `\` in it, or both kinds of quote, which
     * cannot reach Tailwind.
     */
    | "uncarried-class"
    /**
     * Not from a source file: a class the project's CSS adds — a theme token, a
     * `@utility` — that the default `tailwind-merge` files under another group.
     */
    | "merge-misread";
  /** One line, written for whoever has to fix it. */
  message: string;
  /**
   * For a `dead-class` finding about two classes in one string: the one that is dropped,
   * and the one that replaces it when there is one. A build that has read the CSS uses
   * them to tell a misread theme token from a class that is really unused.
   *
   * @internal
   */
  classes?: { dropped: string; winner?: string | undefined } | undefined;
  /**
   * A note about CSS that works — a breakpoint or variant the theme adds, a width it
   * moves — rather than a class that cannot. Printed like the rest, but it never fails a
   * build under `diagnostics: "error"` or `check --strict`.
   */
  informational?: true;
}

const whitespace = /\s/;

/**
 * Characters no variant's value can hold: the build cannot carry `{`, `}` or `\`, and
 * Tailwind refuses a `;` in a variant, so either way the class gets no rule.
 */
const unusableInClassName = /[{}\\;]/;

/**
 * True when an arbitrary value cannot reach a rule. A lone `"` can: the plugin carries
 * such a class in a single-quoted `@source inline`, and reporting it failed
 * `--strict` over `has('[data-state="open"]', …)`, which works. An unclosed quote, or
 * both kinds together, cannot be carried at all. The runtime's copy is in
 * `internal/arbitrary.ts`; the runtime bundle cannot import from here.
 */
function unusableValue(value: string): boolean {
  const singles = value.split("'").length - 1;
  const doubles = value.split('"').length - 1;
  return (
    unusableInClassName.test(value) ||
    singles % 2 === 1 ||
    doubles % 2 === 1 ||
    (singles > 0 && doubles > 0)
  );
}

/** Normalize a class string to a stable token list, so comparison ignores spacing. */
function tokens(literal: string): string[] {
  return literal.split(/\s+/).filter(Boolean);
}

/**
 * The classes in `literal` that `tailwind-merge` removes.
 *
 * Only ever called on a *single* string literal, which is what makes the finding
 * safe to report: every token in one literal is unconditionally present, so a token
 * the merge drops can never reach the element — no prop, no branch and no argument
 * order can bring it back. Two literals in an array, or a later argument, are a
 * different matter entirely: there the override is the point, and this never looks
 * at them.
 */
function droppedBy(literal: string): string[] {
  const written = tokens(literal);
  if (written.length < 2) return [];
  const kept = new Set(tokens(twMerge(written.join(" "))));
  return written.filter((cls) => !kept.has(cls));
}

/**
 * The kept class that displaced `dropped`.
 *
 * `tailwind-merge` reports what survives, not what beat what, so ask it pairwise:
 * the winner is the one class that still swallows `dropped` on its own. Naming it
 * is the difference between a message you can act on and one you have to decode.
 */
function replacedBy(dropped: string, kept: readonly string[]): string | undefined {
  return kept.find((candidate) => twMerge(`${dropped} ${candidate}`) === candidate);
}

/** Report every class in `text`'s own string literals that the merge would discard. */
function deadClasses(text: string | undefined, report: (d: Diagnostic) => void): void {
  if (!text) return;
  for (const literal of extractStrings(text)) {
    const dropped = droppedBy(literal);
    if (dropped.length === 0) continue;
    const kept = tokens(twMerge(tokens(literal).join(" ")));
    for (const cls of dropped) {
      const winner = replacedBy(cls, kept);
      report({
        kind: "dead-class",
        message:
          `"${cls}" never reaches the element` +
          (winner ? ` — "${winner}" replaces it in the same string` : "") +
          `. Drop the unused one, or move the override into its own argument.`,
        classes: { dropped: cls, winner },
      });
    }
  }
}

/**
 * Every key `ss` knows, for telling a bucket map from a `clsx` dictionary.
 *
 * The container keys belong here as much as the breakpoints do. They were left out when
 * the family was added, so `on("hover", { "@md": "grid-cols-2" })` — the same mistake as
 * `{ md: … }`, building the class `hover:@md` — was the one spelling of it not reported.
 */
const everyKey = new Set<string>([
  "base",
  ...screenKeys,
  ...maxScreenKeys,
  ...containerKeys,
  ...maxContainerKeys,
  ...stateKeys,
]);

/**
 * The keys that are also plausible class names of someone's own.
 *
 * A dash rules it out: nobody writes a class called `group-hover` or `max-md`, and a
 * breakpoint is not a class name either, nor are `*` and `**`, the child variants. What
 * is left — `first`, `last`, `open`,
 * `checked`, `disabled`, `active` — is exactly the vocabulary of a `clsx` dictionary
 * (`.active` in Bootstrap, `.open` in a CSS module), so for those the report has to name
 * both readings instead of asserting the one that happens to be more common.
 */
const ambiguousAsClass = new Set<string>(
  stateKeys.filter(
    (key) => /^[a-z]+$/.test(key) && !(screenKeys as readonly string[]).includes(key),
  ),
);

/**
 * Whether what a dictionary's key holds shows it was meant as a bucket: classes, another map,
 * a list, or a call that returns classes. A clsx dictionary's value is a condition —
 * `{ active: isActive }` — and every one of these is a condition that is always met, which
 * nobody writes. So it is a bucket's, and never reaches the element.
 */
function holdsClasses(value: string, own: Counts): boolean {
  return operands(value, true).some((part) => {
    if (summands(part).some(spelledOut)) return true;
    // `["sm", "md"].includes(size)` starts with a list too, and is no list.
    const held = /^[{[]/.test(part) ? heldIn(part) : undefined;
    if (held !== undefined) return !held.lookedUp;
    const call = callIn(part);
    return call !== undefined && own(call);
  });
}

/** Whether what a dictionary's key holds is a condition whatever it is: `!open`, `true`. */
const holdsCondition = (value: string): boolean =>
  operands(value).every((part) => contributesNothing.has(part) || yesOrNo(part));

/** What a part of a value says when it is one string literal, or `undefined`. */
function stringIn(part: string): string | undefined {
  const value = withoutTypes(part);
  // A template with `${…}` in it looks the same masked, but is no string to extract.
  return /^(["'`])\s*\1$/.test(maskLiterals(value, true)) ? extractStrings(value)[0] : undefined;
}

/** A piece of a value that is one string, `${…}` in it or not, and has text in it — not `""`. */
function spelledOut(piece: string): boolean {
  const value = withoutTypes(piece);
  return /^(["'`])\s*\1$/.test(maskLiterals(value, true)) && /\S/.test(value.slice(1, -1));
}

/** Where an object was found, for {@link bucketMapAsDictionary}. */
interface Place {
  /** The rewrite to offer, given the key as code spells it. The default nests the other way round. */
  fix?: (key: string) => string;
  /**
   * What is put in front of the class: the helper itself, unless it is said here, or `null`
   * for nothing. A key of `ss` can be a class of the project's own only with nothing there.
   */
  prefix?: string | null;
  /**
   * Whether a dictionary is what the place is for, as `cn` and a list are. Any key can be a
   * class there, a breakpoint too, and only what it holds says it was meant as a bucket.
   */
  dictionary?: boolean;
  /** Whether an object is a map here unless it stands in a list or a `cn(…)`, as `ss` has it. */
  map?: boolean;
}

/**
 * Report an `ss` map handed to a helper that takes a flat class value.
 *
 * Composition here runs one way: a helper nests *inside* an `ss` bucket, not the other
 * way round. `on`, `until`, `supports` and the rest take a class value, where an object
 * is a `clsx` dictionary — `until("md", { hidden: !open })` is the documented shape — so
 * an `ss` map handed to one is read as a dictionary and its *keys* become the classes:
 * `on("hover", { base: "underline", md: "font-bold" })` builds `"hover:base hover:md"`.
 *
 * The types refuse the plain case, but not one in `cn` or in a list, and JavaScript has
 * none. The runtime is silent, which is why it is worth a build check. The test is exact:
 * `base`, `md` and `hover` are `ss` keys and none of them is a Tailwind utility, so a
 * dictionary key that is one of them, behind a variant, was meant as a bucket — or is a class
 * of the project's own, which a variant leaves with no rule.
 *
 * With no variant in front a key can be the project's own class, which works when its CSS
 * has one: `{ active: isActive }` is Bootstrap's `.active`, `{ dark: true }` the class
 * Tailwind's class strategy for dark mode looks for. Holding classes — `{ hover: "underline" }` —
 * is what shows it was meant as a bucket. In an option of `match` and the first argument of
 * `responsive`, a key that is no word for a class is one unless it plainly holds a condition.
 */
function bucketMapAsDictionary(
  name: string,
  text: string | undefined,
  report: Report,
  own: Counts,
  place: Place = {},
): void {
  if (!text) return;
  const { prefix = `${name}()`, dictionary = false, map = false } = place;
  const { fix = (key: string) => `Nest the other way round: ss({ ${key}: ${name}(…) }).` } = place;
  // Spelled-out entries only. `({ open, dark }) => …` is a destructuring parameter, not a
  // dictionary, and it is the commonest object literal in a component file.
  for (const { key, value } of dictionaryEntries(text, !map, false)) {
    if (!everyKey.has(key)) continue;
    const ownClass = ambiguousAsClass.has(key);
    if (prefix === null) {
      if (ownClass || dictionary ? !holdsClasses(value, own) : holdsCondition(value)) continue;
    }
    report(
      {
        kind: "bucket-as-dictionary",
        message:
          (map
            ? `${name}() was given an object with the key "${key}" inside a list or a cn(), ` +
              "where an object is a clsx dictionary and not a map of buckets, "
            : `${name}() was given an object with the key "${key}", which is an ss bucket — but ` +
              "its class argument is a clsx value, ") +
          `so "${key}" becomes the class name. ` +
          fix(identifier.test(key) ? key : `"${key}"`) +
          // `first`, `last`, `open`, `checked`, `disabled` are ordinary conditional class
          // names — Bootstrap's `.active`, a CSS module's `.open` — so the nesting mistake
          // is not the only way to land here, and only one of the two readings has the rewrite
          // above as its fix. Asserting the wrong one sends the reader to change code that was
          // doing what they meant. Such a class is dead here unless it is an `@utility`. Public
          // projects have a few of those, `active` and `disabled` among them, and the CSS is
          // not in view. A key that holds classes leaves nothing to ask, and where no variant
          // goes in front, no other comes this far.
          (ownClass && !holdsClasses(value, own)
            ? ` If "${key}" is a class of your own, it still takes the ${prefix} prefix, and ` +
              `only an "@utility ${key}" in your CSS gives that a rule. With one, write the ` +
              "class as a string and not as a key."
            : ""),
      },
      undefined,
      `${key}: ${value}`,
    );
    return;
  }
}

/**
 * {@link bucketMapAsDictionary} for an argument of `ss`, or a value of a recipe, which is one.
 *
 * An object there is a map, and its buckets hold maps in turn. In a list it is a dictionary,
 * as it is to any other helper: `ss({ md: ["p-1", { hover: "p-4" }] })` builds `md:p-1` and
 * `md:hover`. `bucket` is the one `text` is the value of, when that puts a variant in front.
 */
function mapsInLists(
  name: string,
  text: string | undefined,
  report: Report,
  own: Counts,
  bucket?: string,
): void {
  // A dictionary has to stand in one of these to be one.
  if (!text || !/\[|\bcn\b|\bclsx\b/.test(text)) return;
  bucketMapAsDictionary(name, text, report, own, {
    map: true,
    dictionary: true,
    prefix: bucket === undefined ? null : `"${bucket}:"`,
    fix: (key) => {
      const entry = `{ ${key}: "…" }`;
      const bucketKey = bucket && (identifier.test(bucket) ? bucket : `"${bucket}"`);
      return `Take the map out of it: ${bucketKey ? `{ ${bucketKey}: ${entry} }` : entry}.`;
    },
  });
  for (const map of objectLiterals(text)) {
    for (const { key, value } of parseObject(map)) {
      mapsInLists(name, value, report, own, key === "base" ? bucket : key);
    }
  }
}

/** Values that contribute no class at all, so being unreadable costs nothing. */
const contributesNothing = new Set([
  "true",
  "false",
  "null",
  "undefined",
  "void 0",
  "0",
  '""',
  "''",
  "``",
]);

/** A bare identifier: a shorthand property, `{ md }`, is `md: md`. */
const identifier = /^[A-Za-z_$][\w$]*$/;

/**
 * Report a bucket whose value the scanner cannot read.
 *
 * The README lists these as things the scanner cannot see — a variable, an interpolated
 * template, a class put together with `+` — and every one of them is silent: the runtime
 * builds `md:p-4` from whatever the value turns out to be, and no candidate was ever
 * enumerated for it, so the class lands with no rule. It is the package's most common
 * support case and the type system cannot express any of it, because `ss({ md: size })`
 * is perfectly well typed.
 *
 * Only a *prefixed* bucket is reported. `base` adds no prefix, so its value passes
 * through unchanged and Tailwind finds the literal wherever it really lives — which is
 * why the same shape there is fine, and reporting it would be a warning on working code.
 * A `base` inside a prefixed map is prefixed all the same — `{ md: { base: size } }` is
 * `md:<size>` — and a value that is itself a map is walked, since the bucket that cannot
 * be read may be the one nested inside it. So may the other branch: `{ md: open ? { hover:
 * "p-2" } : size }` is a map and a variable, and the map used to vouch for both.
 *
 * A spread and a computed key are reported by the same rule: under a prefix, what they
 * bring in is a class nothing enumerated, whatever it turns out to be. In the map `ss` is
 * given they may bring in a `base`, or nothing, and say nothing about it.
 *
 * `nested` is false where a value is a flat class value rather than an `ss` argument —
 * `responsive`'s breakpoints — since an object there is a clsx dictionary, whose
 * `{ hidden: !open }` is a condition, not a bucket. `prefix` is the bucket the map in
 * `text` is the value of, when that adds a prefix.
 */
function dynamicBuckets(
  text: string | undefined,
  report: (d: Diagnostic) => void,
  own: Counts,
  nested = true,
  prefix?: string,
): void {
  if (!text) return;
  const unreadable = (key: string, trimmed: string, part: string) =>
    report({
      kind: "dynamic-value",
      message:
        // A map held in a variable is written out here, and can be longer than any line.
        (part !== trimmed && trimmed.length > 80
          ? `the "${key}" bucket has ${quoted(part)} in it`
          : `the "${key}" bucket is set to ${quoted(trimmed)}` +
            (part === trimmed ? "" : `, and ${quoted(part)} in it`)) +
        ", which the scanner cannot read — so nothing enumerates the class it builds and it " +
        `reaches the element with no rule. ${readable(part, own)}`,
    });
  for (const map of objectLiterals(text)) {
    // `{ … } as { md: string }` and `(x: { md: string }) => …`: a type, whose `string` is
    // not a value, let alone an unreadable one. The colon has to follow a parameter name:
    // `cond ? { … } : { md: size }` is the other branch of a ternary, and is read.
    const before = text.slice(0, text.indexOf(map));
    if (/(?:\bas|\bsatisfies|[(,]\s*[\w$]+\??\s*:)\s*$/.test(before)) continue;
    for (const { key, value } of parseObject(map)) {
      const under = key === "base" ? prefix : key;
      const trimmed = value.trim();
      if (nested && !isArrayLiteral(trimmed)) dynamicBuckets(value, report, own, nested, under);
      if (under === undefined) continue;
      // A map is looked at above, bucket by bucket; in a list it is a clsx dictionary.
      const classes = operands(trimmed, true).filter((part) => !nested || !objectIn(part));
      const part = firstIn(classes, (value) => unreadableClass(value, own, nested));
      if (part !== undefined) unreadable(key, trimmed, part);
    }
    // `parseObject` skips shorthand, and `{ base: "p-1", md }` is `md: md` — a variable
    // under a prefix, as unreadable as any other. It skips what has no key to read, too.
    for (const entry of entriesOf(map)) {
      if (prefix !== undefined && unnamed.test(entry)) unreadable(prefix, map, entry);
      if (!identifier.test(entry) || !everyKey.has(entry)) continue;
      if (entry !== "base" || prefix !== undefined) unreadable(entry, entry, entry);
    }
  }
}

/** What `read` finds in the first of `items` that it finds anything in. */
function firstIn(
  items: readonly string[],
  read: (item: string) => string | undefined,
): string | undefined {
  for (const item of items) {
    const found = read(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The object literal `part` is, unless something is looked up in it: `{ … }[key]`. */
const objectIn = (part: string): string | undefined =>
  part.startsWith("{") ? objectLiterals(part)[0] : undefined;

/**
 * The first part of a class value that the scanner cannot read, or `undefined`.
 *
 * Each part that becomes a class has to be readable on its own — a literal in the other
 * branch builds a different class, and says nothing about this one. An object is a clsx
 * dictionary, whose keys are the classes, so each of them has to be there to read:
 * `on("hover", { ...rest })` is as certain a miss as `on("hover", rest)`.
 *
 * What a call hands on is such a part too, wherever the call puts no prefix of its own in
 * front: every argument of `cn`, the `base` of an `ss` map, the options of `match`, the
 * first argument of `responsive`. It takes the prefix this value is under and is judged as
 * if it stood here. A string beside it used to vouch for it, so `cn("p-1", className)` and
 * `match(tone, { a: "p-1", b: size })` passed, and any call of a helper passed on its name,
 * so `on("hover", ss(size))` did — each with a class that has no rule. What a call does put
 * a prefix on is that call's own to report, which keeps one mistake at one report.
 *
 * `own` tells those calls from another library's. Of a call nobody here knows, a class in it
 * is all there is to go by: it may be what the call returns, and is listed. The `" "` of
 * `names.join(" ")` is none, and used to vouch for the names.
 */
function unreadableClass(value: string, own: Counts, inBucket = false): string | undefined {
  return firstIn(operands(value), (part) => {
    if (part === "" || contributesNothing.has(part) || functionValue.test(part)) return undefined;
    const pieces = summands(part);
    if (pieces.length > 1) return unreadableSum(part, pieces, own);
    const dictionary = objectIn(part);
    if (dictionary !== undefined) {
      return entriesOf(dictionary).find((entry) => unreadableKey(entry, own));
    }
    if (part.startsWith("...")) return unreadableSpread(part, own, unreadableClass);
    const held = /^[({]/.test(part) ? heldIn(part) : undefined;
    if (held !== undefined) {
      return held.lookedUp ? unreadableOption(held.text, own) : unreadableClass(held.text, own);
    }
    const call = callIn(part);
    if (call !== undefined && (call.name === "cn" || call.name === "clsx" || own(call))) {
      const handed = handedOn(call, own);
      if (handed !== null) return handed;
    }
    // The scanner is asked whether it finds a class, since one can stand in a call without
    // quotes, as a key: `useMemo<Classes>(() => [{ hidden: !open }], [open])`.
    return stringIn(part) !== undefined || yesOrNo(part) || findsClass(part, inBucket)
      ? undefined
      : part;
  });
}

/**
 * {@link unreadableClass} for what `+` puts together, where any string used to vouch for all
 * of it: `"text-" + size`. Each piece is judged as if it stood there alone. Where two of them
 * meet in one class, that class is in neither, and it is the whole that nobody can read.
 */
function unreadableSum(sum: string, pieces: readonly string[], own: Counts): string | undefined {
  const unread = firstIn(pieces, (piece) => unreadableClass(piece, own));
  // A number is there to read, as a piece of a class: `"grid-cols-" + 3`.
  if (unread !== undefined && staticValue(unread) === null) return unread;
  return classAcross(pieces, own) === undefined ? unread : sum;
}

/** The texts a value can be, with `undefined` for each that is not written out. */
type Texts = Array<string | undefined>;

/**
 * A class that runs from one of `pieces` into the next, or `undefined`: the `p-4` of
 * `"p-" + (open ? "4" : "2")`, the `p-1m-2` of `"p-1" + "m-2"`.
 *
 * Only one that a text of a piece makes whatever the others are. Conditions can go together:
 * `"p-1" + (open ? " " : "") + (open ? "m-2" : "")` never puts `p-1` next to `m-2`.
 */
function classAcross(pieces: readonly string[], own: Counts): string | undefined {
  const texts = pieces.map((piece) => textsOf(piece, own));
  const first = (text: string) => text.split(/\s/, 1)[0] ?? "";
  const last = (text: string) => text.split(/\s/).at(-1) ?? "";
  const hasBlank = (text: string) => /\s/.test(text);
  const before = touching(texts, (text, here) => (hasBlank(text) ? last(text) : here + text));
  const after = touching([...texts].reverse(), (text, here) =>
    hasBlank(text) ? first(text) : text + here,
  ).reverse();
  for (const [i, ways] of texts.entries()) {
    const [left = "", right = ""] = [before[i], after[i]];
    for (const text of ways) {
      if (text === undefined) continue;
      const [start, end] = [first(text + right), last(text)];
      if (left !== "" && start !== "") return left + start;
      if (end !== "" && right !== "") return end + right;
    }
  }
  return undefined;
}

/**
 * What of a class each piece has right beside it, coming from one side: `""` where it may
 * have nothing. `edge` is what `text` ends in on the far side, with `here` beside it.
 */
function touching(texts: readonly Texts[], edge: (text: string, here: string) => string): string[] {
  let next = "";
  return texts.map((ways) => {
    const here = next;
    const edges = ways.map((text) => (text === undefined ? "" : edge(text, here)));
    next = edges.includes("") ? "" : (edges[0] ?? "");
    return here;
  });
}

/**
 * How far down {@link textsOf} goes. A sum in a sum is judged on its own as well, with all it
 * holds, so with no end to it the time would grow with the cube of the depth.
 */
const deepest = 4;

/** Every text `value` can be: `4` and `2` for `open ? "4" : "2"`, and for `match(…)` of them. */
function textsOf(value: string, own: Counts, depth = 0): Texts {
  if (depth > deepest) return [undefined];
  // With an `||` for each `&&`, what `open && "m-2"` can stop at is a part of it too.
  const blank = maskLiterals(value, true).replaceAll("&&", "||");
  return operandRanges(blank).flatMap(([from, to]): Texts => {
    const part = value.slice(from, to);
    const pieces = summands(part);
    if (pieces.length > 1) return sumsOf(pieces.map((piece) => textsOf(piece, own, depth + 1)));
    const held = /^[[({]/.test(part) ? heldIn(part) : undefined;
    if (held?.lookedUp) return optionTexts(held.text, own, depth + 1);
    if (held && part.startsWith("(")) return textsOf(held.text, own, depth + 1);
    const call = callIn(part);
    if (call?.name === "match" && own(call)) {
      const [, options = "", fallback = ""] = call.args;
      const picked = optionTexts(options, own, depth + 1);
      if (fallback) picked.push(...textsOf(fallback, own, depth + 1));
      // Through `cn`, which leaves no space around it.
      return picked.map((text) => text?.trim());
    }
    const bare = withoutTypes(part);
    return [
      stringIn(part) ?? staticValue(bare) ?? (/^(?:null|undefined)$/.test(bare) ? bare : undefined),
    ];
  });
}

/** {@link textsOf} for what a lookup picks from: the options of `match`, `{ … }[key]`, `[ … ][step]`. */
function optionTexts(text: string, own: Counts, depth: number): Texts {
  return operands(text, true).flatMap((part): Texts => {
    const isList = isArrayLiteral(part);
    const object = objectIn(part);
    if (!isList && object === undefined) return [undefined];
    const options = isList ? splitArgs(arrayBody(part)) : entriesOf(object ?? "");
    return options
      .filter((option) => option !== "")
      .flatMap((option) => {
        const value = isList ? option : entryValue(option);
        return value === undefined ? [undefined] : textsOf(value, own, depth);
      });
  });
}

/** What pieces come to together. Where two of them vary, which go together is not known. */
function sumsOf(pieces: readonly Texts[]): Texts {
  if (pieces.filter((texts) => texts.length > 1).length > 1) return [undefined];
  return pieces.reduce<Texts>(
    (sums, texts) =>
      sums.flatMap((sum) =>
        texts.map((text) => (sum === undefined || text === undefined ? undefined : sum + text)),
      ),
    [""],
  );
}

/**
 * The first part the scanner cannot read of what a call hands on with no prefix of its own,
 * `undefined` when there is none, or `null` for a call that is not one of these.
 */
function handedOn(call: ValueCall, own: Counts): string | null | undefined {
  const { name, args, calledWith } = call;
  switch (name) {
    case "cn":
    case "clsx":
      return firstIn(args, (arg) => unreadableClass(arg, own));
    case "ss":
      return firstIn(args, (arg) => unreadableArgument(arg, own));
    case "responsive":
      return (
        unreadableClass(args[0] ?? "", own) ??
        firstIn(args.slice(1), (map) => unreadableArgument(map, own))
      );
    case "match": {
      if (args.length < 2) return null;
      const [, options = "", fallback = ""] = args;
      const unread = unreadableOption(options, own);
      // Options kept somewhere else are out of sight whole, and so is all this call can be.
      return unread === options ? call.text : (unread ?? unreadableClass(fallback, own));
    }
    // A recipe called where it is built: its classes, and what the call adds to them. A map
    // there is a mistake of its own, since no recipe's call is read for one.
    case "variants": {
      if (calledWith === undefined) return undefined;
      const values = fieldsInView(args) ? recipeValues(args) : [];
      const extras = calledWith
        .slice(1)
        .flatMap((extra) => operands(extra, true))
        .filter((part) => objectIn(part) === undefined);
      return (
        firstIn(values, (value) => unreadableArgument(value, own)) ??
        firstIn(extras, (part) => unreadableClass(part, own))
      );
    }
    default:
      return variantArguments[name] === undefined ? null : undefined;
  }
}

/**
 * {@link unreadableClass} for an argument of `ss`, where an object is a map. Its `base` is
 * handed on, and so is what has no key to read: `{ ...rest }` may bring in anything.
 */
function unreadableArgument(text: string, own: Counts): string | undefined {
  return firstIn(operands(text, true), (part) => {
    const map = objectIn(part);
    if (map === undefined) return unreadableClass(part, own, true);
    const entry = entriesOf(map).find((entry) => entry === "base" || unnamed.test(entry));
    if (entry !== undefined) return entry;
    const bases = parseObject(map).filter(({ key }) => key === "base");
    return firstIn(
      bases.map(({ value }) => value),
      (value) => unreadableArgument(value, own),
    );
  });
}

/**
 * {@link unreadableClass} for what a lookup picks from: the options of `match`, the object
 * in `{ … }[key]`. Its keys are what is asked for and never a class, so `[key]: "p-1"` is as
 * good as any other entry.
 */
function unreadableOption(text: string, own: Counts): string | undefined {
  return firstIn(operands(text, true), (part) => {
    const options = objectIn(part);
    if (options === undefined) return unreadableClass(part, own);
    return firstIn(entriesOf(options), (entry) => {
      if (entry.startsWith("...")) return unreadableSpread(entry, own, unreadableOption);
      if (identifier.test(entry)) return entry;
      return unreadableClass(entryValue(entry) ?? "", own);
    });
  });
}

/** What `read` finds in `...held`: the spread itself, when `held` is out of sight whole. */
function unreadableSpread(
  spread: string,
  own: Counts,
  read: (text: string, own: Counts) => string | undefined,
): string | undefined {
  const held = spread.slice(3).trim();
  const unread = read(held, own);
  return unread === held ? spread : unread;
}

/** Whether a dictionary's entry brings in classes the scanner cannot read. */
function unreadableKey(entry: string, own: Counts): boolean {
  if (entry.startsWith("...")) return unreadableClass(entry.slice(3), own) !== undefined;
  // `["font-bold"]: true` and `[on ? "underline" : "italic"]: true` hold theirs.
  const [key] = entry.startsWith("[") ? arrayLiterals(entry) : [];
  return key !== undefined && unreadableClass(key, own) !== undefined;
}

/** An entry of an object without a key to read: `...rest`, `[key]: "p-8"`. */
const unnamed = /^(?:\.\.\.|\[)/;

/** What can follow a value and leaves it what it was: `!`, `as const`, `satisfies T`. */
const typesOnly = /^[\s!]*(?:(?:as|satisfies)\s[\s\S]*)?$/;

/** `text` cut where the bracket it opens with closes: `(size)` and ` as T`. */
function cutAtClose(text: string): [bracketed: string, rest: string] | undefined {
  const end = closing(maskLiterals(text, true)) + 1;
  return end === 0 ? undefined : [text.slice(0, end), text.slice(end)];
}

/**
 * What stands in the brackets a part opens with, where the part is nothing else but a type
 * for it, `(open ? size : "p-1") as string`, or a lookup in it: `({ … } as const)[key]`.
 */
function heldIn(part: string): { text: string; lookedUp: boolean } | undefined {
  const [text, rest] = cutAtClose(part) ?? ["", part];
  const index = /^\s*(?:\?\.\s*)?(?=\[)/.exec(rest)?.[0].length;
  const after = index === undefined ? rest : cutAtClose(rest.slice(index))?.[1];
  if (after === undefined || !typesOnly.test(after)) return undefined;
  return { text, lookedUp: index !== undefined };
}

/** A call that is all of a part. */
interface ValueCall extends RawCall {
  text: string;
  /** What the function it returns is called with, right there: `variants(…)(props)`. */
  calledWith?: string[] | undefined;
}

/** A name and what it is reached through: `ss`, `t.ss`, `props.t?.ss`. */
const namePath = /^(?:[\w$]+\s*\??\.\s*)*[\w$]+/;

function callIn(part: string): ValueCall | undefined {
  const [path] = namePath.exec(part) ?? [];
  const open = path === undefined ? -1 : callOpens(part, path.length);
  const made = open === -1 ? undefined : cutAtClose(part.slice(open));
  if (!path || !made) return undefined;
  const [name = "", receiver = ""] = path.split(/\s*\??\.\s*/).reverse();
  const given = (list: string) => splitArgs(list.slice(1, -1));
  const again = name === "variants" && made[1].startsWith("(") ? cutAtClose(made[1]) : undefined;
  if (!typesOnly.test((again ?? made)[1])) return undefined;
  return { name, receiver, args: given(made[0]), text: part, calledWith: again && given(again[0]) };
}

/** The two ends of a text that a message has no room for. */
const short = (text: string): string =>
  text.length > 80 ? `${text.slice(0, 38)} … ${text.slice(-38)}` : text;

/** `text` the way a message shows it: class strings joined by `+` can run over many lines. */
const quoted = (text: string): string =>
  `\`${summands(text).length > 1 ? short(text.replace(/\s+/g, " ")) : text}\``;

/** The name a component has for the classes its caller passes: `className`, `props.class`. */
const callersClass = /(?:^|\.)class(?:Name)?$/;

/** What to write in place of `part`, which the scanner cannot read. */
function readable(part: string, own: Counts): string {
  const across = classAcross(summands(part), own);
  if (across !== undefined) {
    return (
      `The \`+\` makes "${short(across)}", which none of its strings holds. Write each class whole in ` +
      "one of them, with a space before the next."
    );
  }
  if (unnamed.test(part)) return "Write its entries out, each under a key that is a literal.";
  // Whoever uses the component picks it, in any file, so no list can hold it.
  if (callersClass.test(withoutTypes(part))) {
    return `Take a caller's class where nothing prefixes it: ss({ … }, ${part}).`;
  }
  const call = callIn(part);
  if (call?.name === "match" && own(call) && call.args.length > 1) {
    return `Write its options out where it is called: match(${call.args[0]}, { … }).`;
  }
  return (
    `Keep the class literal at the call site: match(${part}, { … }) for a lookup, or ` +
    "vars() when the value is a number."
  );
}

/** `x as const`, `x satisfies T` and `x!` all hold the value `x`. */
function withoutTypes(part: string): string {
  return part
    .replace(/\s+(?:as|satisfies)\s[\s\S]*$/, "")
    .replace(/!+$/, "")
    .trim();
}

/**
 * The first part of an argument that builds a variant — a state, a breakpoint, a selector
 * — that the scanner cannot read, or `undefined`.
 *
 * Read the way the scanner reads it: a string literal in each branch of a ternary, each
 * side of `||` and `??`, each element of a state list. An attribute's value and a position
 * may be a number, `true` or `false` as well, and an attribute's value an answer —
 * `a === b`, `!closed` — which the scanner reads as `true` and `false`.
 *
 * What `+` puts together is one variant, and the scanner reads each of its pieces as one, so
 * `"op" + "en"` is as far out of sight as `"op" + tone`.
 */
function unreadableVariant(value: string, role: string): string | undefined {
  const numbers = role === "value" || role === "position";
  for (const part of operands(value)) {
    if (isSum(part)) return part;
    if (part === "" || contributesNothing.has(part) || extractStrings(part).length > 0) continue;
    if (numbers && staticValue(withoutTypes(part)) !== null) continue;
    if (role === "value" && yesOrNo(part)) continue;
    return part;
  }
  return undefined;
}

/** Whether `+` puts a value together, behind a type as well: `("row-" + id) as Name`. */
function isSum(value: string): boolean {
  return operands(value).some((part) => {
    if (summands(part).length > 1) return true;
    const held = part.startsWith("(") ? heldIn(part) : undefined;
    return held !== undefined && !held.lookedUp && isSum(held.text);
  });
}

/** The strings an argument can be. A piece of one is none of them: `"op"` in `"op" + tone`. */
const wholeStrings = (text: string): string[] =>
  operands(text).flatMap((part) => (isSum(part) ? [] : extractStrings(part)));

/**
 * What each helper builds a variant from, argument by argument, ahead of its classes.
 * `aria` with two arguments has no value; {@link dynamicArguments} says so.
 */
const variantArguments: Record<string, readonly string[]> = {
  on: ["state"],
  until: ["breakpoint"],
  between: ["lower breakpoint", "upper breakpoint"],
  data: ["attribute", "value"],
  aria: ["attribute", "value"],
  withPrefix: ["prefix"],
  supports: ["feature query"],
  notSupports: ["feature query"],
  has: ["selector"],
  notHas: ["selector"],
  inside: ["selector"],
  nth: ["position"],
  nthLast: ["position"],
  nthOfType: ["position"],
  nthLastOfType: ["position"],
  group: ["name", "state"],
  peer: ["name", "state"],
  container: ["name", "size"],
};

/** What else an attribute's value can be, when it is only ever on or off. */
const presenceHint: Record<string, string> = {
  data: " To match the attribute merely being present, pass null: data(name, null, classes).",
  aria:
    " An ARIA state that is either true or false needs no value: aria(name, classes) " +
    'matches it being "true".',
};

/** An argument that is empty, so the call adds no variant: `""`, or `[]` for `on`. */
const emptyArgument = /^(?:""|''|``|\[\s*\])$/;

/**
 * Report a helper argument the scanner cannot read.
 *
 * The failure a bucket the scanner cannot read has, one step removed. `on("hover", size)`
 * builds `hover:<size>` and `on(state, "p-4")` builds `<state>:p-4`, and in neither case
 * did anything enumerate the class. Only `ss`, `responsive` and recipes were looked at, so
 * every other helper built its class out of view — and `check`, which verifies what was
 * enumerated, passed with nothing to fail. `data("state", state, …)` was the quietest of
 * them: for a value it cannot read the scanner enumerates the presence form,
 * `data-[state]:`, which the call builds only for `null` or `undefined`, and `check`
 * found that class styled.
 *
 * One report per call: a variant that cannot be read leaves every class under it
 * unenumerated, so the classes are looked at only once each variant can be. A call whose
 * classes contribute nothing builds nothing, and one whose variants are all empty
 * prefixes nothing, so Tailwind finds its literals wherever they live.
 */
function dynamicArguments(call: RawCall, report: Report, own: Counts): void {
  const { name, args } = call;
  const variant = variantArguments[name];
  if (variant === undefined) return;
  const roles = name === "aria" && argCount(args) < 3 ? variant.slice(0, 1) : variant;
  if (args.length <= roles.length) return;
  const classes = (args[roles.length] ?? "").trim();
  if (classes === "" || contributesNothing.has(classes)) return;
  const given = roles.map((_, index) => (args[index] ?? "").trim());
  const unreadable = (role: string, text: string, part: string, builds: string, fix: string) =>
    report({
      kind: "dynamic-value",
      message:
        // A call in it can run over any number of lines.
        (part !== text && text.length > 80
          ? `${name}() is given ${quoted(part)} in its ${role}`
          : `${name}() is given ${quoted(text)} for its ${role}` +
            (part === text ? "" : `, and ${quoted(part)} in it`)) +
        `, which the scanner cannot read — so nothing enumerates the ${builds} with no ` +
        `rule. ${fix}`,
    });
  for (const [index, role] of roles.entries()) {
    const text = given[index] as string;
    const part = unreadableVariant(text, role);
    if (part === undefined) continue;
    unreadable(
      role,
      text,
      part,
      "variant it builds, and every class under it reaches the element",
      `Write the ${role} as a literal — both branches of a ternary are read — or choose ` +
        `between whole calls with match(${part}, { … }).` +
        (role === "value" ? (presenceHint[name] ?? "") : ""),
    );
    return;
  }
  if (given.every((text) => emptyArgument.test(text))) return;
  const part = unreadableClass(classes, own);
  if (part === undefined) return;
  unreadable(
    "classes",
    classes,
    part,
    "class it builds, and it reaches the element",
    readable(part, own),
  );
}

/** What each helper that writes into `…-[…]` calls the text it puts there. */
const arbitraryNoun: Record<string, string> = {
  supports: "feature query",
  notSupports: "feature query",
  has: "selector",
  notHas: "selector",
  inside: "selector",
  nth: "position",
  nthLast: "position",
  nthOfType: "position",
  nthLastOfType: "position",
};

/**
 * Report an arbitrary value that cannot survive the trip into a class name.
 *
 * The candidate list is written into a stylesheet, so a value carrying one of these
 * cannot be enumerated at all — while the runtime still builds the class. That is the
 * failure this package exists to prevent, and it is the one case `tailess check` cannot
 * catch either: the candidate never reaches the compiler to be found missing. A `;` is
 * the exception: it is carried, and Tailwind refuses it in a variant, so `check` finds
 * that class missing as well.
 */
function unusableValues(name: string, arg: string, report: Report): void {
  const noun = arbitraryNoun[name] as string;
  for (const literal of wholeStrings(arg)) {
    const value = literal.trim();
    if (value === "") {
      report({
        kind: "unusable-query",
        message:
          `${name}("", …) has an empty ${noun}, so it builds "…-[]:" — a class nothing ` +
          "generates a rule for.",
      });
    } else if (name.startsWith("nth") && /["']/.test(value)) {
      // A position is a number or `An+B`, never a string: `:nth-of-type("2n")` is a
      // rule the browser throws away.
      report({
        kind: "unusable-query",
        message: `${name}(${literal}, …) quotes its position, so it builds a selector the browser discards.`,
      });
    } else if (unusableValue(value)) {
      report(
        {
          kind: "unusable-query",
          message:
            `${name}("${value}", …) has a ${noun} containing one of \`{ } \\ ;\`, an unclosed ` +
            "quote or both kinds of quote, so the class is built but no rule is ever " +
            "generated for it.",
        },
        value,
      );
    }
  }
}

/**
 * Report whitespace in the name or the value of a `data` / `aria` attribute variant.
 *
 * A space in either half lands inside `data-[name=value]`, which then reads as two
 * class names — the same failure a spaced prefix has. Only what the value can be: the
 * `" "` in `text.includes(" ")` is what it looks for, and the value is `true` or `false`.
 */
function spacedAttribute(
  name: string,
  args: readonly string[],
  report: (d: Diagnostic) => void,
): void {
  const values = operands(args[1] ?? "").filter((part) => !yesOrNo(part));
  const valueLiterals = values.flatMap(wholeStrings);
  for (const strings of [wholeStrings(args[0] ?? ""), valueLiterals]) {
    for (const value of strings) {
      if (!whitespace.test(value)) continue;
      report({
        kind: "spaced-prefix",
        message:
          `${name}(…, "${value}", …) puts whitespace inside the variant, so the class ` +
          `splits in two and neither half matches. Write the space as "_": ` +
          `"${value.replace(/\s+/g, "_")}".`,
      });
    }
  }
}

/** Report a prefix that cannot form a working class name. */
function checkPrefix(text: string | undefined, report: (d: Diagnostic) => void): void {
  if (!text) return;
  for (const prefix of wholeStrings(text)) {
    if (prefix === "") {
      report({
        kind: "blank-prefix",
        message:
          "withPrefix() was given an empty prefix. The classes come back unprefixed, " +
          'since ":class" would match nothing.',
      });
      continue;
    }
    if (whitespace.test(prefix)) {
      report({
        kind: "spaced-prefix",
        message:
          `the variant prefix "${prefix}" contains whitespace, so it is read as two ` +
          `class names and neither means anything. Tailwind spells a space inside an ` +
          `arbitrary value as "_" — "${prefix.replace(/\s+/g, "_")}".`,
      });
    }
  }
}

/**
 * Where a check sends what it found. `value` is an arbitrary value already reported as
 * one no rule is generated for, so the class built from it is not reported a second time.
 * `entry` is the same for the entry of a dictionary, which a `cn(…)` that stands in the
 * classes of another call would be reported for again.
 */
type Report = (d: Diagnostic, value?: string, entry?: string) => void;

/** `text` without whitespace or underscores, the two spellings of a space in a class. */
const squash = (text: string): string => text.replace(/[\s_]/g, "");

/**
 * Inspect one call: what it was given, then what of it the scanner cannot read — which
 * comes last, since a call can be wrong in a way that matters more than that.
 */
function check(call: RawCall, report: Report, own: Counts): void {
  if (call.args.some(tooDeep)) return;
  try {
    checkArguments(call, report, own);
    dynamicArguments(call, report, own);
  } catch (error) {
    // What was found on the way down is still reported.
    if (!outOfStack(error)) throw error;
  }
}

/**
 * Whether a recipe's config has every field in view. A spread among them can bring in
 * `slots`, which makes `root` further down a part's name rather than a bucket. One inside a
 * field cannot: `hover: match(tone, { a: "p-1", ...sizes })` is a bucket all the same.
 */
const fieldsInView = (args: readonly string[]): boolean =>
  !args.some((arg) =>
    operands(arg, true)
      .flatMap((part) => [part, ...entriesOf(objectIn(part) ?? "")])
      .some((text) => text.startsWith("...")),
  );

/** What one call was given, helper by helper. */
function checkArguments(call: RawCall, report: Report, own: Counts): void {
  const { name, args } = call;

  switch (name) {
    case "between": {
      if (args.length < 3) return;
      const order = screenKeys as readonly string[];
      const breakpoints = (arg: string | undefined) => [
        ...new Set(wholeStrings(arg ?? "").filter((key) => order.includes(key))),
      ];
      const lower = breakpoints(args[0]);
      const upper = breakpoints(args[1]);
      const empty = (min: string, max: string) => order.indexOf(min) >= order.indexOf(max);
      // Two arguments that both branch may branch together: `wide ? "lg" : "sm"` beside
      // `wide ? "2xl" : "md"` never pairs "lg" with "md". A pair is certain when either
      // argument has one value; otherwise only a breakpoint that makes no range with any
      // value of the other argument is.
      const certain = lower.length < 2 || upper.length < 2;
      for (const min of lower) {
        for (const max of upper) {
          if (!empty(min, max)) continue;
          if (!certain && upper.some((m) => !empty(min, m)) && lower.some((m) => !empty(m, max))) {
            continue;
          }
          report({
            kind: "empty-range",
            message:
              `between("${min}", "${max}", …) describes an empty range: "${min}" is not ` +
              `narrower than "${max}", so "${min}:max-${max}:" can never match a viewport.` +
              (min === max ? "" : ` Did you mean between("${max}", "${min}", …)?`),
          });
        }
      }
      deadClasses(args[2], report);
      bucketMapAsDictionary(name, args[2], report, own);
      return;
    }

    case "withPrefix": {
      if (args.length < 2) return;
      checkPrefix(args[0], report);
      // No conflict check here: withPrefix() merges nothing. It is the primitive the
      // merging helpers wrap, so both of two conflicting classes reach the element and the
      // stylesheet decides between them, in Tailwind's order rather than the one they are
      // written in: `withPrefix("[&>svg]", "p-4 p-2")` gets the padding of `p-4`, the class
      // this check called dead. Nor is the merge's idea of a conflict the cascade's: it
      // drops `px-2` before `p-4`, while the stylesheet applies both, one to each axis.
      bucketMapAsDictionary(name, args[1], report, own);
      return;
    }

    // Every helper whose first argument becomes the inside of a `…-[…]`, and whose
    // second is the class value. One shape, one pair of checks.
    case "supports":
    case "notSupports":
    case "has":
    case "notHas":
    case "inside":
    case "nth":
    case "nthLast":
    case "nthOfType":
    case "nthLastOfType": {
      if (args.length < 2) return;
      unusableValues(name, args[0] ?? "", report);
      deadClasses(args[1], report);
      bucketMapAsDictionary(name, args[1], report, own);
      return;
    }

    // The named variants: the name is checked at runtime, where the rules differ per
    // helper; the class value is the same everywhere.
    case "group":
    case "peer":
    case "container": {
      if (args.length < 3) return;
      deadClasses(args[2], report);
      bucketMapAsDictionary(name, args[2], report, own);
      return;
    }

    case "data": {
      if (args.length < 3) return;
      spacedAttribute(name, args, report);
      deadClasses(args[2], report);
      bucketMapAsDictionary(name, args[2], report, own);
      return;
    }

    // Two shapes, told apart by the count exactly as the runtime tells them:
    // aria("expanded", classes) and aria("current", "page", classes). Reading the
    // second by the first's positions would take the value for the class list.
    case "aria": {
      const valued = argCount(args) >= 3;
      if (valued) spacedAttribute(name, args, report);
      const classes = args[valued ? 2 : 1];
      deadClasses(classes, report);
      bucketMapAsDictionary(name, classes, report, own);
      return;
    }

    case "on": {
      if (args.length < 2) return;
      // A state array joins with `:`, so an empty entry yields `dark::underline`.
      if (isArrayLiteral(args[0] ?? "")) {
        for (const state of wholeStrings(args[0] ?? "")) {
          if (state !== "") continue;
          report({
            kind: "blank-prefix",
            message:
              "on([…]) contains an empty state, so the prefixes join into `::` and the " +
              "class matches nothing. Remove the empty entry.",
          });
        }
      }
      deadClasses(args[1], report);
      bucketMapAsDictionary(name, args[1], report, own);
      return;
    }

    case "until": {
      deadClasses(args[1], report);
      bucketMapAsDictionary(name, args[1], report, own);
      return;
    }

    case "ss": {
      // Every argument of this is (or contains) class values; the literals inside
      // are what matter, and `extractStrings` reaches them wherever they sit.
      // An object argument really is a bucket map, which is the whole point of `ss` — and
      // is what makes it the one place a bucket the scanner cannot read is worth reporting.
      for (const arg of args) {
        deadClasses(arg, report);
        mapsInLists(name, arg, report, own);
        dynamicBuckets(arg, report, own);
      }
      return;
    }

    case "responsive": {
      for (const arg of args) deadClasses(arg, report);
      // Only the second argument is a map of buckets. The first is a class value with no
      // prefix, as an option of `match` is, so `responsive({ hidden: !open }, …)` holds a
      // dictionary. Read as a map, it was reported for a "hidden" bucket nobody can read.
      bucketMapAsDictionary(name, args[0], report, own, {
        prefix: null,
        fix: (key) => `Write it as a map for ss(): ss({ ${key}: "…" }).`,
      });
      dynamicBuckets(args[1], report, own, false);
      // A breakpoint's value is a flat class value, not another map:
      // `responsive("p-2", { md: { hover: "p-4" } })` builds `md:hover`, which no
      // utility matches, so `check` skips it as junk and nothing else says a word.
      for (const map of objectLiterals(args[1] ?? "")) {
        for (const { key, value } of parseObject(map)) {
          bucketMapAsDictionary(name, value, report, own, {
            fix: (inner) => `Write the stack as a map: ss({ ${key}: { ${inner}: "…" } }).`,
          });
        }
      }
      return;
    }

    // The same mistake in a lookup: `match(size, { sm: { md: "p-4" } })` builds `md`.
    // match() adds no prefix, so `{ active: isActive }` there is a class of the
    // project's own, and is reported only when its value is a class list.
    case "match": {
      for (const map of objectLiterals(args[1] ?? "")) {
        for (const { value } of parseObject(map)) {
          bucketMapAsDictionary(name, value, report, own, {
            prefix: null,
            fix: (inner) => `Wrap the option in ss(): { …: ss({ ${inner}: "…" }) }.`,
          });
        }
      }
      bucketMapAsDictionary(name, args[2], report, own, {
        prefix: null,
        fix: (key) => `Wrap the fallback in ss(): ss({ ${key}: "…" }).`,
      });
      return;
    }

    // And in the helper with nothing but class values to take. A dictionary is what `cn` is
    // for, so a key says nothing here, and only what it holds does.
    case "cn": {
      for (const arg of args) {
        bucketMapAsDictionary(name, arg, report, own, {
          prefix: null,
          dictionary: true,
          fix: (key) => `Give the map to ss(), which reads one: ss(…, { ${key}: "…" }).`,
        });
      }
      return;
    }

    // A recipe keeps its class values in four places — base, slots, each option, each
    // compound rule — and each is an `ss` argument, or with slots a map of them. They
    // were never looked at, so `{ lg: { md: size } }`, the shape a responsive option
    // naturally takes, shipped `md:<size>` with no rule and no word.
    //
    // Where those places are is `recipeValues`' to say — the same walk the scanner
    // enumerates from. It was written out a second time here, and the copy read each
    // value only for a bucket it could not read: a conflict inside one string, the
    // oldest check there is, was reported in `ss` and passed over in a recipe.
    case "variants": {
      // A spread can bring in anything — a `slots` field above all, which moves every
      // option's classes one level down and turns what reads as a bucket key into a
      // part's name: `{ ...card, variants: { size: { lg: { root: rootLarge } } } }` was
      // reported for a `root` bucket that is no bucket, on code that works. A conflict
      // inside one string is dead whatever the shape turns out to be, but "this bucket
      // cannot be read" is only provable for a recipe with every field in view.
      const inView = fieldsInView(args);
      for (const value of recipeValues(args)) {
        deadClasses(value, report);
        if (!inView) continue;
        mapsInLists(name, value, report, own);
        dynamicBuckets(value, report, own);
      }
      return;
    }
  }
}

/**
 * How many problems one file may report before the rest are summarised.
 *
 * A hand-written file never comes close. A generated one can: a single string holding
 * a few thousand utilities is almost entirely conflicting, and naming each would bury
 * the build output — and every other file's findings with it. The count still gets
 * through, so nothing is hidden, only shortened.
 */
const maxPerFile = 20;

/**
 * Files where an `import` line is prose rather than code.
 *
 * The scanner reads Markdown and HTML because a class can appear in either, but the
 * import statements there are examples — a README documenting `import { ss as tw }` as
 * the thing *not* to do would otherwise be reported for doing it. `.mdx` is excluded
 * from this list on purpose: its imports really do run.
 */
const proseFile = /\.(?:md|markdown|html?)$/i;

/**
 * Each way a file can bind a tailess helper under a name of its own: the statement, how
 * one specifier in its list renames, and what the message calls it.
 *
 * A statement starts a line or follows a `;` — `"use client"; import { ss as tw } …` and
 * a minified `import{ss as t}from"tailess"` are both imports. `import type` binds nothing
 * callable, so it is not one of these.
 */
const renamings: [statement: RegExp, specifier: RegExp, verb: string][] = [
  [
    /(?:^|;)[ \t]*(import)\s*\{([^}]*)\}\s*from\s*["']tailess["']/gm,
    /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/,
    "imported",
  ],
  [
    /(?:^|;)[ \t]*(export)\s*\{([^}]*)\}\s*from\s*["']tailess["']/gm,
    /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/,
    "re-exported",
  ],
  [
    /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(require)\(\s*["']tailess["']\s*\)/g,
    /^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)$/,
    "required",
  ],
];
const scannedHelpers = new Set<string>(helperNames);
/** An export list that renames a scanned helper: `export { ss as tw }`, read loosely. */
const exportRenamesHelper = new RegExp(
  `\\bexport\\s*\\{[^}]*\\b(?:${helperNames.join("|")})\\s+as\\b`,
);

/**
 * Report a helper imported under another name.
 *
 * The scanner finds calls by identifier, so `import { ss as tw } from "tailess"` is one
 * line that removes *every* class in the file from the candidate list. Nothing else
 * notices: the file compiles, type-checks, renders the right `class` attribute, and
 * every variant on it is unstyled. It is the largest silent failure the package has and
 * the only one provable from the import statement alone.
 *
 * `code` here is the masked source, and `blank` the same with strings blanked too: a
 * commented-out import, one quoted inside a docs sample and one inside a string are all
 * what they are — text about code. This check asserts the strongest failure the package
 * reports, and asserting it about a line that does not run — in the same output that says
 * every class has CSS — is how a build gate teaches people to stop reading it.
 *
 * A re-export is the form the old message recommended, and renaming there is worse, not
 * better: every file that imports the new name loses its classes, and none of them has a
 * rename in it to be reported.
 */
function renamedImports(code: string, blank: string, report: (d: Diagnostic) => void): void {
  for (const [statement, specifier, verb] of renamings) {
    statement.lastIndex = 0;
    for (let m = statement.exec(code); m !== null; m = statement.exec(code)) {
      const keyword = m[1] === "import" || m[1] === "export" ? m[1] : "const";
      const list = (keyword === "const" ? m[1] : m[2]) as string;
      // Inside a string, the keyword is blanked: `"…; import { ss as tw } from …"` is data.
      const at = m.index + m[0].indexOf(keyword === "const" ? "{" : keyword);
      if (blank[at] !== code[at]) continue;
      for (const entry of list.split(",")) {
        const found = specifier.exec(entry.trim());
        if (!found) continue;
        const original = found[1] as string;
        const local = found[2] as string;
        if (!scannedHelpers.has(original) || original === local) continue;
        report(
          verb === "re-exported"
            ? reexported(original, local)
            : {
                kind: "renamed-import",
                message:
                  `${original}() is ${verb} as "${local}", and the scanner finds calls by ` +
                  `name — so every class ${local}() builds in this file reaches the element ` +
                  `with no rule behind it. Import it under its own name, or re-export a ` +
                  `wrapper the scanner also knows.`,
              },
        );
      }
    }
  }
  // `import { ss } from "tailess"; export { ss as tw };` is the same rename as
  // `export { ss as tw } from "tailess"`, made in two statements — and a project's barrel is
  // written that way as often as the other. Nearly every file has no such list, and finds
  // that out in one pass.
  if (!exportRenamesHelper.test(code)) return;
  const fromPackage = new Map<string, string>();
  for (const m of code.matchAll(importFrom)) {
    if (m[2] !== "tailess") continue;
    for (const [had, gets] of specifiers(m[1] ?? "")) fromPackage.set(gets, had);
  }
  if (fromPackage.size === 0) return;
  for (const m of code.matchAll(exportList)) {
    const at = m.index + m[0].indexOf("export");
    if (blank[at] !== code[at]) continue;
    for (const [had, gets] of specifiers(m[1] ?? "")) {
      if (had !== gets && fromPackage.get(had) === had && scannedHelpers.has(had)) {
        report(reexported(had, gets));
      }
    }
  }
}

/** A helper handed on under another name: every file that imports the new one loses it. */
function reexported(original: string, local: string): Diagnostic {
  return {
    kind: "renamed-import",
    message:
      `${original}() is re-exported as "${local}", and the scanner finds calls by name — so ` +
      `every class ${local}() builds, in every file that imports it from here, reaches the ` +
      "element with no rule behind it. Re-export it under its own name.",
  };
}

/** `import { ss, on } from "tailess"`, the names a bare call has to be. */
const namedImport =
  /\bimport\s*(?:type\s+)?(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*["']tailess["']/g;
/** `const { ss, on } = require("tailess")` or `= await import("tailess")`: the same. */
const namedRequire =
  /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:require|await\s+import)\(\s*["']tailess["']\s*\)/g;

/**
 * The local names an import or a destructuring `require` of tailess binds.
 *
 * Type-only entries bind nothing callable. A renamed one binds its new name, which is
 * not a helper name the scanner looks for — and the renamed-import check reports it.
 */
function boundNames(list: string, out: Set<string>): void {
  for (const raw of list.split(",")) {
    const entry = raw.trim();
    if (entry === "" || entry.startsWith("type ")) continue;
    const local = entry
      .split(/\s+as\s+|\s*:\s*/)
      .at(-1)
      ?.trim();
    if (local && /^[A-Za-z_$][\w$]*$/.test(local)) out.add(local);
  }
}

/** The bare names a file can call a helper by: what it imported from tailess by name. */
function importedNames(masked: string): Set<string> {
  const names = new Set<string>();
  for (const pattern of [namedImport, namedRequire]) {
    pattern.lastIndex = 0;
    for (let m = pattern.exec(masked); m !== null; m = pattern.exec(masked)) {
      boundNames(m[1] as string, names);
    }
  }
  return names;
}

/**
 * The names a call has to be reached through in this file to be one of ours, or `null`
 * when the file does not import tailess at all.
 *
 * Enumeration is deliberately loose — a helper name in a string or on any receiver yields
 * candidates, because an extra candidate costs a moment of compile time and a missing one
 * costs a broken layout. Reporting cannot borrow that looseness. `on`, `data`, `group`,
 * `has`, `inside`, `between` and `responsive` are ordinary identifiers in any codebase,
 * and `socket.on("presence", ({ open, dark }) => …)` in a file that has never heard of
 * this package was being told one of its classes is unstyled — failing the build under
 * `check --strict` or `diagnostics: "error"`.
 *
 * A project that reaches the helpers through its own re-export is the one this cannot see
 * from the file alone, and `collect` supplies it: it reads which of the project's modules
 * hand the helpers on (see {@link linksOf}) and passes `diagnose` the names a file took from
 * one. What it cannot pin to exactly one barrel stays a false negative — a warning that
 * fires on working code is worse, because it teaches people to stop reading them.
 */
function callableHere(masked: string): Set<string> | null {
  if (!anyTailessImport.test(masked)) return null;
  return new Set(["", ...namespaceNames(masked)]);
}

/**
 * Whether a call is tailess's own, by how the file came to its name — or `undefined` when
 * nothing in the file can be. `through` is what it took from one of the project's barrels.
 *
 * A bare call is ours only under a name the file imported from tailess: Solid's `on`
 * beside tailess's `ss` is a file that imports the package, and its
 * `on(accessor, (c) => ({ open: c > 0 }))` was checked as a class map.
 */
function ownCalls(masked: string, through?: ReadonlySet<string>): Counts | undefined {
  const receivers = callableHere(masked) ?? (through?.size ? new Set([""]) : null);
  if (!receivers) return undefined;
  const bare = importedNames(masked);
  for (const name of through ?? []) bare.add(name);
  return ({ name, receiver }) => (receiver === "" ? bare.has(name) : receivers.has(receiver));
}

/**
 * The calls in a file that are tailess's as far as anyone can tell, for a gate that has
 * found a class without a rule and has to know whose it is. `handsOn` says whether a module
 * the file imports from may hand a helper on.
 *
 * Wider than what {@link diagnose} goes by, since a call left out here is a class the gate
 * lets through. A barrel imported whole counts, and so does a name the file neither imports
 * nor declares: that is what auto-import leaves in the source, Nuxt's or
 * `unplugin-auto-import`'s, and a module cannot call a name it got from nowhere. Code a
 * global reaches can: see {@link globalsReach}.
 */
export function knownCalls(
  code: string,
  file: string,
  handsOn: (specifier: string, name: string) => boolean,
): Counts {
  const masked = maskFile(code, file);
  const through = new Set<string>();
  for (const [, list = "", from = ""] of masked.matchAll(importFrom)) {
    for (const [had, gets] of specifiers(list)) {
      if (had === gets && scannedHelpers.has(had) && handsOn(from, had)) through.add(had);
    }
  }
  const whole = new Map<string, string>();
  for (const [, name = "", from = ""] of masked.matchAll(importAllFrom)) whole.set(name, from);

  const own = ownCalls(masked, through);
  let unbound: Set<string> | undefined;
  return (call) => {
    if (own?.(call)) return true;
    const { name, receiver } = call;
    if (receiver !== "") {
      const from = whole.get(receiver);
      return from !== undefined && handsOn(from, name);
    }
    if (unbound === undefined) {
      const blank = maskFile(code, file, true);
      const names = globalsReach(code, blank, file) ? [] : helperNames;
      unbound = new Set(names.filter((helper) => !binds(blank, helper)));
    }
    return unbound.has(name);
  };
}

/**
 * Whether a bare name in the file may be anybody's: in a page's inline handler or an example
 * in prose, in a bundle, whose names a minifier gave out, and in a script that is no module,
 * which calls the functions of the script before it. `blank` is `code` with its strings and
 * comments blanked.
 */
function globalsReach(code: string, blank: string, file: string): boolean {
  if (proseFile.test(file) || bundled(code)) return true;
  return /\.js$/i.test(file) && !/(?:^|[;}])[ \t]*(?:import|export)\b/m.test(blank);
}

/**
 * Whether a file gives `name` a meaning of its own: an import, a declaration, a parameter,
 * a method or a property that a template can call. `blank` has its strings and comments
 * blanked.
 *
 * Read by its shape rather than its scope, and on the loose side: `[ss, on]` counts as
 * well. A name wrongly taken for the file's own costs the gate a misspelled variant, and
 * one wrongly taken for tailess's fails a build over code that works. Prose is not code,
 * though, and a template is full of it: the `on` of "turn it on now" gives nothing a
 * meaning.
 */
function binds(blank: string, name: string): boolean {
  return new RegExp(
    [
      // `function on(`, `const on =`, `import on from`, `{ listen as on }`
      `\\b(?:function(?:\\s*\\*\\s*|\\s+)|(?:const|let|var|import|as)\\s+)${name}(?![\\w$])`,
      // `on => …`
      `(?<![\\w$.])${name}\\s*=>`,
      // One of a list or an object's own: `{ on }`, `(el, on = noop)`, `[on]`, `on: fn`. Not
      // `<g on="…">` or `on={…}`, an attribute.
      `(?:[{[(,;:]|\\.\\.\\.)\\s*${name}\\s*(?:[,;:?)}\\]]|=(?![=>]|\\s*["'\`{]))`,
      // `on(event, fn) { … }`, with a return type or without
      `(?:[{},;]\\s*|^[ \\t]*)(?:async\\s+)?${name}\\s*\\([^()]*(?:\\([^()]*\\)[^()]*)*\\)\\s*(?::[^(){};]*)?\\{`,
    ].join("|"),
    "m",
  ).test(blank);
}

/**
 * What one file says about passing tailess along: what it re-exports from the package, what
 * it re-exports from another file, and which helpers it imports from where.
 *
 * `collect` reads every file's, works out which of the project's own modules are barrels —
 * `@/lib/utils` handing on `ss` and `cn` from "tailess" — and checks a call reached through
 * one like a call imported from the package. Without that, a project that kept its helpers
 * in a barrel, as a shadcn/ui one keeps `cn`, got class enumeration and none of the checks.
 */
export interface Links {
  /** Names this file hands on from "tailess" under their own names. */
  fromTailess: string[];
  /** `export { a } from "./x"` and `export * from "./x"`: what it hands on from where. */
  passes: Array<{ from: string; names: string[] | "*" }>;
  /** `import { ss, on as when } from "./x"`: the helpers it takes from where, and as what. */
  takes: Array<{ from: string; names: Array<{ imported: string; local: string }> }>;
}

/**
 * The names a barrel can hand on that make a file worth reading for them: each helper the
 * checks read a call of — `match` too, scanned apart — and `configure`, for whether the
 * project has a merge of its own. Not `cn`: nearly every component of a shadcn/ui project
 * takes one from its own `@/lib/utils`, and reading them all to find that out is what a cold
 * scan spends most on.
 */
const linking = [...helperNames, "match", "configure"];
/** What a file that is read hands on, or takes. A `cn` that comes along is tailess's as well. */
const passable = new Set<string>([...linking, "cn"]);

/** `import { a, b as c } from "x"`: the list, and where from. */
const importFrom =
  /(?:^|;)[ \t]*import\s+(?!type\b)(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm;
/** `import * as ui from "x"`: the name, and where from. */
const importAllFrom =
  /(?:^|;)[ \t]*import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s*from\s*["']([^"']+)["']/gm;
/** `export { a, b as c } from "x"`. */
const exportFrom = /(?:^|;)[ \t]*export\s+(?!type\b)\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm;
/** `export * from "x"`, and not `export * as ns from "x"`, which hands on a namespace. */
const exportAllFrom = /(?:^|;)[ \t]*export\s*\*\s*from\s*["']([^"']+)["']/gm;
/** `export { a, b }`, handing on what the file itself has in scope. */
const exportList = /(?:^|;)[ \t]*export\s+(?!type\b)\{([^}]*)\}\s*(?=;|$)/gm;

/**
 * Every statement that can link a file to a barrel, read loosely and in one pass:
 * `export * from`, or an import or export list that names a passable helper — with the
 * module, when a `from` follows. Groups: `*`, then `import`, then the module.
 *
 * Only a list with such a name matches at all, so an ordinary file builds no match to throw
 * away. Matching every list and asking about each afterwards cost a cold scan nearly what
 * masking did.
 */
const linkHint = new RegExp(
  "\\b(?:export\\s*(\\*)\\s*from\\b|(?:(import)\\b[^;{}]*|export\\s*)" +
    `\\{[^}]*\\b(?:${linking.join("|")})\\b[^}]*\\}(?:\\s*from\\s*["']([^"']*)["'])?)`,
  "g",
);

/**
 * Whether `code` can hand a helper on, or take one from anywhere but the package — tested
 * on the raw text, before paying to mask it. Most files can do neither: a component that
 * imports its helpers from "tailess" and ends in `export { Button, buttonVariants }`
 * included. Masking each of them to find nothing took a cold scan of 2,000 ordinary
 * components from ~190 ms to ~440 ms.
 *
 * The test is looser than the patterns that decide, so a file it lets through is read
 * properly, and one it turns away had nothing to find — short of a comment wedged inside
 * one of its statements, which costs only that file its checks.
 */
function mayLink(code: string): boolean {
  let fromPackage = false;
  let bareList = false;
  for (const [, all, isImport, module] of code.matchAll(linkHint)) {
    if (all !== undefined) return true;
    if (isImport === undefined) {
      // A re-export can hand on whatever it names; a bare list only what the file imported
      // from the package, which may come later in the file.
      if (module !== undefined) return true;
      bareList = true;
    } else if (module !== undefined) {
      if (module !== "tailess") return true;
      fromPackage = true;
    }
  }
  return fromPackage && bareList;
}

/** What `source` says about passing tailess along; see {@link Links}. */
export function linksOf(source: string, file?: string): Links {
  const links: Links = { fromTailess: [], passes: [], takes: [] };
  const code = source.startsWith("﻿") ? source.slice(1) : source;
  if (!mayLink(code) || (file !== undefined && proseFile.test(file)) || bundled(code)) {
    return links;
  }
  const masked = maskFile(code, file);
  const handed = new Set<string>();
  const fromPackage = new Map<string, string>();

  for (const m of masked.matchAll(importFrom)) {
    const [, list = "", from = ""] = m;
    const names = specifiers(list)
      .filter(([had]) => passable.has(had))
      .map(([imported, local]) => ({ imported, local }));
    if (from === "tailess") {
      for (const { imported, local } of names) fromPackage.set(local, imported);
    } else if (names.length > 0) {
      links.takes.push({ from, names });
    }
  }
  for (const m of masked.matchAll(exportFrom)) {
    const [, list = "", from = ""] = m;
    // Renamed on the way out is not handed on under a name the scanner looks for — and
    // when it is tailess's own, the renamed-import check already says so.
    const kept = specifiers(list)
      .filter(([had, gets]) => had === gets && passable.has(had))
      .map(([had]) => had);
    if (from === "tailess") for (const name of kept) handed.add(name);
    else if (kept.length > 0) links.passes.push({ from, names: kept });
  }
  for (const m of masked.matchAll(exportAllFrom)) {
    const from = m[1] ?? "";
    if (from === "tailess") for (const name of passable) handed.add(name);
    else links.passes.push({ from, names: "*" });
  }
  // `import { ss } from "tailess"; export { ss };` hands it on as surely as `export … from`.
  for (const m of masked.matchAll(exportList)) {
    for (const [had, gets] of specifiers(m[1] ?? "")) {
      if (had === gets && fromPackage.get(had) === had) handed.add(had);
    }
  }
  links.fromTailess = [...handed].sort();
  return links;
}

/**
 * Whether `code` can call `configure`: tested on the raw text, before paying to mask it.
 * Between the name and its `(` the masked text may have had a comment. Nearly every file has
 * no such call, a component that imports `ss` and a library with a `configure` key among them.
 */
const mayConfigure = (code: string): boolean => /\bconfigure\s*[(/]/.test(code);

/**
 * True when `source` calls `configure({ …, merge: … })`, wherever `configure` came from.
 * `collect` counts it when the name came through a barrel, which {@link configuresMerge}
 * cannot see from one file.
 */
export function callsConfigureMerge(source: string, file?: string): boolean {
  if (!mayConfigure(source)) return false;
  return configureMerge.test(maskFile(source, file)) || mergeKeyed(source, file);
}

/** `configure({ …, merge: … })`, within reach of the call's opening brace. */
const configureMerge = /\bconfigure\s*\(\s*\{[\s\S]{0,2000}?\bmerge\s*:/;

/**
 * True when a `configure({` call in `source` has `merge` among its own keys, written any
 * way: `merge: …`, the shorthand `{ merge }`, or a method `merge(classes) { … }`.
 *
 * The shorthand is how a merge built a line earlier is usually handed over, and
 * {@link configureMerge} — which needs the colon — read it as no merge at all: every
 * class the project's own merge keeps was reported dead, and `check --strict` failed on
 * working code. Read off the call's own object here, so a `merge(a, b)` from lodash a
 * few lines further down is not taken for one.
 */
function mergeKeyed(source: string, file: string | undefined): boolean {
  const blank = maskFile(source, file, true);
  for (const call of blank.matchAll(configureCall)) {
    const open = call.index + call[0].length - 1;
    if (topLevelKeys(blank, open).some((key) => key.name === "merge")) return true;
  }
  return false;
}

/**
 * True when `source` hands tailess a merge of its own.
 *
 * The dead-class check runs the default `tailwind-merge`, because the build cannot run
 * the project's. With `configure({ merge: extendTailwindMerge(…) })` — the README's own
 * recipe for a custom `@utility` font size — the runtime keeps `text-hero text-white` and
 * the check called one of them dead, failing `check --strict` on working code. A project
 * that configures its merge gets no dead-class reports rather than wrong ones.
 */
export function configuresMerge(source: string, file?: string): boolean {
  const code = source.startsWith("﻿") ? source.slice(1) : source;
  if (!code.includes("tailess") || !mayConfigure(code)) return false;
  const masked = maskFile(code, file);
  return anyTailessImport.test(masked) && (configureMerge.test(masked) || mergeKeyed(code, file));
}

/** A `configure({` call, and the object it is a member of when it is one. */
const configureCall = /(?:([A-Za-z_$][\w$]*)\s*\.\s*)?\bconfigure\s*\(\s*\{/g;

/**
 * The property names at the top level of the object a `configure({` call opens at `open`,
 * each with where it starts. `blank` has its strings blanked, so a quoted `"merge:"` or a
 * brace inside one cannot pass for code. A spread, a quoted or a computed key is nothing
 * this can name, and is left out.
 */
function topLevelKeys(blank: string, open: number): Array<{ name: string; at: number }> {
  const keys: Array<{ name: string; at: number }> = [];
  let depth = 0;
  let atKey = false;
  for (let i = open; i < blank.length; i += 1) {
    const ch = blank[i] as string;
    if (ch === "{" || ch === "(" || ch === "[") {
      depth += 1;
      atKey = depth === 1;
    } else if (ch === "}" || ch === ")" || ch === "]") {
      depth -= 1;
      if (depth === 0) break;
    } else if (depth !== 1) {
      // Inside a value — a call, an array, a nested object.
    } else if (ch === ",") {
      atKey = true;
    } else if (atKey && /[A-Za-z_$]/.test(ch)) {
      const name = /^[A-Za-z_$][\w$]*/.exec(blank.slice(i, i + 64))?.[0] ?? "";
      keys.push({ name, at: i });
      atKey = false;
      i += name.length - 1;
    } else if (atKey && !/\s/.test(ch)) {
      atKey = false;
    }
  }
  return keys;
}

/**
 * The string a property's `:` is followed by, when the value is that string and nothing
 * else — `prefix: "tw"`, `prefix: "tw" as const`, or a template with no `${}` in it.
 * `from` is just past the name.
 *
 * `as const`, `as Prefix` and `satisfies string` change the type and not the value.
 * Stopping at them told a TypeScript project that spells its literals that way that no
 * file hands `configure()` its prefix, and enumerated every class with the prefix behind
 * the variants.
 */
function literalValue(code: string, blank: string, from: number): string | undefined {
  const open = /^\s*:\s*(["'`])/.exec(blank.slice(from, from + 200));
  if (!open) return undefined;
  const quote = open[1] as string;
  const start = from + open[0].length;
  const end = blank.indexOf(quote, start);
  const after = blank.slice(end + 1, end + 200);
  if (end === -1 || !/^\s*(?:(?:as|satisfies)\s+[\w$.]+\s*)*[,}]/.test(after)) {
    return undefined;
  }
  const value = code.slice(start, end);
  return quote === "`" && value.includes("${") ? undefined : value;
}

/**
 * The `configure({` calls in `code`, where each object opens in `blank` (`code` with its
 * strings blanked), and whether each is tailess's own or a plain call to a `configure`
 * from somewhere else.
 *
 * Tailess's own is the name taken from `"tailess"` — by `import`, a destructuring
 * `require` or `await import()` — or a member of a name the whole package is bound to,
 * the same three ways. Only the `import` spellings were read, so a CommonJS app's
 * `const { configure } = require("tailess")` set a prefix the build never saw: every
 * class it enumerated had the variants in front of the prefix, and the message blamed
 * the project for calling `configure()` nowhere.
 */
function configureCalls(
  code: string,
  blank: string,
  file: string | undefined,
): Array<{ own: boolean; bare: boolean; open: number }> {
  const masked = maskFile(code, file);
  const named = importedNames(masked).has("configure");
  const namespaces = namespaceNames(masked);
  const calls: Array<{ own: boolean; bare: boolean; open: number }> = [];
  for (const call of blank.matchAll(configureCall)) {
    const member = call[1];
    const bare = member === undefined;
    const own = bare ? named : namespaces.has(member);
    calls.push({ own, bare, open: call.index + call[0].length - 1 });
  }
  return calls;
}

/**
 * True when `source` calls tailess' `configure()` with a merge, keys or a prefix of its
 * own — the settings a render depends on, so the ones a browser that never ran the call
 * renders differently. Read off the top level of the call's object: `configure({ onWarn
 * })` next to some other object's `merge:` is not one, and a shorthand `{ merge }` is.
 * `prefix: ""` is the default spelled out, and changes nothing a render does.
 *
 * Narrower than {@link configuresMerge} on purpose. A mistake there silences a check; a
 * mistake here has the browser report that a call never ran, so it has to be the call —
 * `configure` imported from `"tailess"`, not another library's — and a property name
 * this cannot read, quoted or spread, counts as none.
 */
export function configuresRender(source: string, file?: string): boolean {
  const code = source.startsWith("﻿") ? source.slice(1) : source;
  if (!mayConfigure(code)) return false;
  const blank = maskFile(code, file, true);
  const calls = configureCalls(code, blank, file).filter((call) => call.own);
  for (const { open } of calls) {
    for (const { name, at } of topLevelKeys(blank, open)) {
      if (name === "merge" || name === "keys") return true;
      if (name === "prefix" && literalValue(code, blank, at + name.length) !== "") return true;
    }
  }
  return false;
}

/**
 * The prefixes `source` hands `configure()` as a string — `configure({ prefix: "tw" })`
 * is `"tw"` — which `collect` puts first in every class it enumerates, as the runtime
 * does. A prefix in a variable is not one this can read, and the build says so where the
 * CSS imports Tailwind with one.
 *
 * `own` is from a `configure` imported from `"tailess"`, by name or through `import * as`.
 * `bare` is from any plain `configure({ … })` call, which is tailess's own when the file
 * takes `configure` from a barrel of the project's — something one file cannot tell, so
 * `collect` decides.
 */
export function configuredPrefixes(
  source: string,
  file?: string,
): { own: string[]; bare: string[] } {
  const found = { own: [] as string[], bare: [] as string[] };
  const code = source.startsWith("﻿") ? source.slice(1) : source;
  if (!mayConfigure(code) || !code.includes("prefix")) return found;
  const blank = maskFile(code, file, true);
  for (const { own, bare, open } of configureCalls(code, blank, file)) {
    if (!own && !bare) continue;
    for (const { name, at } of topLevelKeys(blank, open)) {
      if (name !== "prefix") continue;
      const value = literalValue(code, blank, at + name.length);
      if (value === undefined || value === "") continue;
      if (own) found.own.push(value);
      if (bare) found.bare.push(value);
    }
  }
  return found;
}

/** The array in `configure({ … keys: [ … ] })`. Bounded like {@link configureMerge}. */
const configureKeys = /\bconfigure\s*\(\s*\{[\s\S]{0,2000}?\bkeys\s*:\s*\[([^\]]{0,2000})\]/g;

/** `declare module "tailess"` — where a `CustomKeys` that adds to the package's lives. */
const tailessAugmentation = /\bdeclare\s+module\s*["']tailess["']/;

/** The body of `interface CustomKeys { … }`, whose property names are the keys. */
const customKeysBody = /\binterface\s+CustomKeys\b[^{]{0,200}\{([^}]{0,4000})\}/g;

/** One property name in that body — quoted or bare — before its `:` or `?:`. */
const propertyName = /(?:^|[\s;,{])(?:"([^"\n]+)"|'([^'\n]+)'|([A-Za-z_$][\w$]*))\s*\??\s*:/g;

/**
 * The keys `source` declares for the project's own CSS: named in `configure({ keys })`,
 * or in a `CustomKeys` augmentation of tailess's types.
 *
 * The build reads the project's CSS and notes every breakpoint or `@custom-variant` it
 * adds, with the way to declare a key for it. For a key that *is* declared, that note asks
 * the project to do what it has already done, on every build and every dev start. So the
 * declaration is read back here, and the note goes quiet for that key. Either half is
 * enough: the other one is reported anyway, by the compiler or by the runtime.
 */
export function declaredKeys(source: string, file?: string): string[] {
  const code = source.startsWith("﻿") ? source.slice(1) : source;
  if (!code.includes("tailess")) return [];
  if (!mayConfigure(code) && !code.includes("CustomKeys")) return [];
  const masked = maskFile(code, file);
  const keys = new Set<string>();
  if (anyTailessImport.test(masked)) {
    for (const [, list = ""] of masked.matchAll(configureKeys)) {
      for (const key of extractStrings(list)) keys.add(key);
    }
  }
  if (tailessAugmentation.test(masked)) {
    for (const [, body = ""] of masked.matchAll(customKeysBody)) {
      for (const [, double, single, bare] of body.matchAll(propertyName)) {
        const key = double ?? single ?? bare;
        if (key) keys.add(key);
      }
    }
  }
  return [...keys];
}

/**
 * True for a file a bundler wrote rather than a person: it carries a source-map comment,
 * or a minified line — long and dense with statements, where an inline SVG path is long
 * but has none.
 *
 * A bundle runs, but every class in it came from source that is scanned in its own right,
 * so reporting on it can only repeat or invent. It invented: Qwik's `server/` and vinxi's
 * `.vinxi/build` hold `import{ss as s}from"tailess"`, and each helper there was reported
 * as a renamed import — failing `check --strict` and `diagnostics: "error"` after a
 * successful build. Enumeration still reads such a file; only the checks skip it.
 */
function bundled(code: string): boolean {
  if (/^\/[/*][#@] sourceMappingURL=/m.test(code)) return true;
  for (let start = 0; start < code.length; ) {
    const end = code.indexOf("\n", start);
    const stop = end === -1 ? code.length : end;
    if (stop - start > 1000 && code.slice(start, stop).split(";").length > 20) return true;
    start = stop + 1;
  }
  return false;
}

/** Whether `inner` is a call in the arguments of `outer`. */
function standsIn(inner: RawCall, outer: RawCall, code: string): boolean {
  const { at: from = 0, name } = outer;
  const { at = 0 } = inner;
  return from < at && at < from + argumentText(code, name, from).length;
}

/**
 * Every problem the scanner can prove from the text of one file.
 *
 * `file` is its path. It says which language the code is in, and with it what is a comment
 * there and whether an import statement is code. For a caller with no path in hand the code
 * itself has to tell a page from a script.
 *
 * `collect` proves more, since it reads the rest of the project too: a class map, or a helper,
 * that this file imports from another one.
 */
export function diagnose(code: string, file?: string): Diagnostic[] {
  return diagnosticsIn(sourceOf(code, file), file);
}

/**
 * {@link diagnose}, for a file that may be read together with what it imports. `through` names
 * what the file imported from one of the project's own barrels that hands it on from tailess —
 * which `collect` alone can tell, since it takes reading the barrel.
 */
export function diagnosticsIn(
  source: Source,
  file?: string,
  through?: ReadonlySet<string>,
): Diagnostic[] {
  // `sourceOf` took off the byte order mark that survives `readFile(…, "utf8")`. The
  // import patterns are anchored at the start of a line — so on a file saved with one, the
  // first-line import matched nothing and every check in the file went quiet, the
  // renamed-import one included.
  const { code } = source;
  // Every check needs the file to import tailess, by that name or through a barrel — and
  // most scanned files do neither. Masking each of them twice first doubled the cost of a
  // cold scan.
  const viaBarrel = through !== undefined && through.size > 0;
  if ((!viaBarrel && !code.includes("tailess")) || bundled(code)) return [];
  const found: Diagnostic[] = [];
  const seen = new Set<string>();
  let suppressed = 0;
  const uncarriable: string[] = [];

  const report: Report = (d, value) => {
    if (value !== undefined) uncarriable.push(value);
    // One call site written twice in a file is one problem, not two.
    const key = `${d.kind} ${d.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (found.length >= maxPerFile) {
      suppressed += 1;
      return;
    }
    found.push(d);
  };

  const masked = maskFile(code, file);
  if (file === undefined || !proseFile.test(file)) {
    renamedImports(masked, blankOf(source), report);
  }

  const own = ownCalls(masked, through);
  if (own) {
    // Nor a call that does not run: in a comment, or in a README's code fence.
    const inert = inertCode(code, file);
    const counts: Counts = (call) => (call.at === undefined || inert[call.at] !== 1) && own(call);
    const misread: { call: RawCall; entry: string }[] = [];
    for (const call of [...readCalls(source), ...scanUnprefixingCalls(code, "match")]) {
      if (!counts(call)) continue;
      const send: Report = (d, value, entry) => {
        if (entry !== undefined) misread.push({ call, entry });
        report(d, value);
      };
      check(call, send, own);
    }
    // Last, for what is left to say: `on("hover", cn({ md: "p-4" }))` is one mistake, and
    // `on` was reported for it.
    for (const call of scanUnprefixingCalls(code, "cn")) {
      if (!counts(call)) continue;
      const send: Report = (d, value, entry) => {
        if (!misread.some((of) => of.entry === entry && standsIn(call, of.call, code))) {
          report(d, value);
        }
      };
      check(call, send, own);
    }
    for (const cls of uncarriedClasses(source, counts)) {
      // `nth("3n{1}", …)` is already named, by the helper that took the value — which the
      // class may spell with `_` for a space: `supports('(content: "it\'s")', …)` builds
      // `supports-[(content:_"it's")]:…`.
      if (uncarriable.some((value) => squash(cls).includes(squash(value)))) continue;
      report({
        kind: "uncarried-class",
        message: /[{}\\]/.test(cls)
          ? `"${cls}" is built at runtime, but its "{", "}" or "\\" cannot be handed to ` +
            "Tailwind — @source inline(…) reads them as brace expansion or an escape — so it " +
            "has no rule. Write the class out as a literal somewhere in your source, where " +
            "Tailwind's own scan finds it (one with a backslash in String.raw`…`), or use a " +
            "value without the character."
          : `"${cls}" is built at runtime, but it holds both kinds of quote, and the ` +
            "@source inline(…) string that hands a class to Tailwind can hold only one — so " +
            "it has no rule. Use one kind of quote in the value, or move the text into a CSS " +
            "variable with vars().",
      });
    }
  }

  if (suppressed > 0) {
    found.push({
      kind: "dead-class",
      message:
        `and ${suppressed} more problem${suppressed === 1 ? "" : "s"} in this file, not ` +
        "listed. Fixing the ones above usually clears the rest.",
    });
  }
  return found;
}
