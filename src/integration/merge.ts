import { twMerge } from "tailwind-merge";
import type { Diagnostic } from "../extract/diagnose.js";
import type { ThemeDecl, UtilityDecl } from "./theme.js";

/**
 * Classes the project's CSS adds that the default merge files under the wrong group.
 *
 * `tailwind-merge` knows Tailwind's own utilities and nothing else, so it reads a name it
 * does not know by its shape. Any `text-<x>` that is not a t-shirt size is a text color
 * to it, any unknown `shadow-<x>` a shadow color, any unknown `font-<x>` a font family —
 * which is right for `--color-brand` and wrong for `--text-hero`, a font size. Two
 * classes it puts in one group are two it keeps only one of, so `cn("text-hero",
 * "text-red-500")` returns `"text-red-500"`, and a heading recipe whose size is "hero"
 * and whose tone is red renders with no size at all. Nothing anywhere says so.
 *
 * The build cannot run the project's merge, but it can read the CSS and ask the default
 * one: a class it drops for a class of another group, when the two set no property in
 * common, is one it has misread. Every table below was compiled with Tailwind before it
 * was written down, and `test/integration/merge.test.ts` compiles it again.
 */
export interface Misread {
  /** The class as the project writes it: `text-hero`. */
  cls: string;
  /** What the default merge takes it for: `a text color`. */
  readsAs: string;
  /** A class of that group, which the default merge keeps in its place: `text-red-500`. */
  rival: string;
  /** The properties the class really sets, custom ones left out: `font-size`. */
  sets: string[];
  /** The classes it applies, for a `@utility` that only does that. */
  applies: string[];
  /**
   * The `tailwind-merge` group it belongs in. Undefined when it sets nothing a group of
   * Tailwind's own covers — it then needs a group of its own.
   */
  group?: string | undefined;
}

/** A theme namespace, and what the utilities its tokens become set. */
interface Namespace {
  /** The variable's name up to the token: `text-` in `--text-hero`. */
  variable: string;
  /** The class's name up to the token: `font-` for `--font-weight-heavy`. */
  utility: string;
  /** The `tailwind-merge` group its utilities belong in. */
  group: string;
  /** What its utilities set, as Tailwind compiles them. */
  sets: readonly string[];
}

/**
 * The namespaces whose tokens become utilities with a name the default merge reads as
 * another group's.
 *
 * Longest first: `--text-shadow-glow` is a text shadow, never a font size named
 * "shadow-glow", and `--font-weight-heavy` is a weight. A font-family token
 * (`--font-display`) is read right, as is a color, so neither is here.
 */
const namespaces: readonly Namespace[] = [
  {
    variable: "text-shadow-",
    utility: "text-shadow-",
    group: "text-shadow",
    sets: ["text-shadow"],
  },
  {
    variable: "inset-shadow-",
    utility: "inset-shadow-",
    group: "inset-shadow",
    sets: ["--tw-inset-shadow", "box-shadow"],
  },
  {
    variable: "drop-shadow-",
    utility: "drop-shadow-",
    group: "drop-shadow",
    sets: ["--tw-drop-shadow-size", "--tw-drop-shadow", "filter"],
  },
  {
    variable: "font-weight-",
    utility: "font-",
    group: "font-weight",
    sets: ["--tw-font-weight", "font-weight"],
  },
  { variable: "shadow-", utility: "shadow-", group: "shadow", sets: ["--tw-shadow", "box-shadow"] },
  { variable: "text-", utility: "text-", group: "font-size", sets: ["font-size"] },
];

/** A class of a group the default merge files unknown names under. */
interface Rival {
  cls: string;
  /** What the default merge makes of an unknown name it files with this class. */
  readsAs: string;
  /** What the class sets, as Tailwind compiles it. */
  sets: readonly string[];
}

/**
 * One class from each group the default merge files an unknown name under. The colors
 * take any value — `isAny` — and the font families any name, which is where every
 * misreading comes from.
 */
const rivals: readonly Rival[] = [
  { cls: "text-red-500", readsAs: "a text color", sets: ["color"] },
  { cls: "bg-red-500", readsAs: "a background color", sets: ["background-color"] },
  { cls: "border-red-500", readsAs: "a border color", sets: ["border-color"] },
  { cls: "ring-red-500", readsAs: "a ring color", sets: ["--tw-ring-color"] },
  { cls: "inset-ring-red-500", readsAs: "an inset ring color", sets: ["--tw-inset-ring-color"] },
  { cls: "ring-offset-red-500", readsAs: "a ring offset color", sets: ["--tw-ring-offset-color"] },
  { cls: "outline-red-500", readsAs: "an outline color", sets: ["outline-color"] },
  { cls: "decoration-red-500", readsAs: "a decoration color", sets: ["text-decoration-color"] },
  { cls: "shadow-red-500", readsAs: "a shadow color", sets: ["--tw-shadow-color"] },
  {
    cls: "inset-shadow-red-500",
    readsAs: "an inset shadow color",
    sets: ["--tw-inset-shadow-color"],
  },
  { cls: "drop-shadow-red-500", readsAs: "a drop shadow color", sets: ["--tw-drop-shadow-color"] },
  { cls: "text-shadow-red-500", readsAs: "a text shadow color", sets: ["--tw-text-shadow-color"] },
  { cls: "divide-red-500", readsAs: "a divide color", sets: ["border-color"] },
  { cls: "fill-red-500", readsAs: "a fill color", sets: ["fill"] },
  { cls: "stroke-red-500", readsAs: "a stroke color", sets: ["stroke"] },
  { cls: "accent-red-500", readsAs: "an accent color", sets: ["accent-color"] },
  { cls: "caret-red-500", readsAs: "a caret color", sets: ["caret-color"] },
  { cls: "placeholder-red-500", readsAs: "a placeholder color", sets: ["color"] },
  {
    cls: "from-red-500",
    readsAs: "a gradient color",
    sets: ["--tw-gradient-from", "--tw-gradient-stops"],
  },
  {
    cls: "via-red-500",
    readsAs: "a gradient color",
    sets: ["--tw-gradient-via", "--tw-gradient-via-stops", "--tw-gradient-stops"],
  },
  {
    cls: "to-red-500",
    readsAs: "a gradient color",
    sets: ["--tw-gradient-to", "--tw-gradient-stops"],
  },
  { cls: "font-sans", readsAs: "a font family", sets: ["font-family"] },
];

/** A `tailwind-merge` group a custom `@utility` can be filed in. */
interface Group {
  group: string;
  /** The property that files a utility here. */
  sets: string;
  /** One of Tailwind's own classes in the group, to file an `@apply`'d class by. */
  member: string;
}

/**
 * The groups a custom `@utility` is filed in, by the first one in this list whose
 * property it sets. A typography preset sets a font size before anything else, so
 * `text-sm` replaces it the way it replaces `text-lg`. Exact property names only: a
 * side's border width has a group of its own in `tailwind-merge`, and filing it under
 * every side's would be a new misreading.
 */
const groups: readonly Group[] = [
  { group: "font-size", sets: "font-size", member: "text-sm" },
  { group: "bg-image", sets: "background-image", member: "bg-none" },
  { group: "border-w", sets: "border-width", member: "border-2" },
  { group: "shadow", sets: "box-shadow", member: "shadow-md" },
  { group: "font-weight", sets: "font-weight", member: "font-bold" },
  { group: "font-family", sets: "font-family", member: "font-mono" },
  { group: "tracking", sets: "letter-spacing", member: "tracking-tight" },
  { group: "leading", sets: "line-height", member: "leading-tight" },
  { group: "text-alignment", sets: "text-align", member: "text-center" },
  { group: "text-wrap", sets: "text-wrap", member: "text-balance" },
  { group: "text-overflow", sets: "text-overflow", member: "text-ellipsis" },
  { group: "text-shadow", sets: "text-shadow", member: "text-shadow-sm" },
  { group: "bg-size", sets: "background-size", member: "bg-cover" },
  { group: "bg-position", sets: "background-position", member: "bg-center" },
  { group: "bg-repeat", sets: "background-repeat", member: "bg-no-repeat" },
  { group: "border-style", sets: "border-style", member: "border-dashed" },
  { group: "rounded", sets: "border-radius", member: "rounded-md" },
  { group: "outline-w", sets: "outline-width", member: "outline-2" },
  { group: "outline-style", sets: "outline-style", member: "outline-dashed" },
  { group: "stroke-w", sets: "stroke-width", member: "stroke-2" },
  { group: "text-decoration-thickness", sets: "text-decoration-thickness", member: "decoration-2" },
  { group: "text-decoration-style", sets: "text-decoration-style", member: "decoration-wavy" },
];

/** Exported for the tests, which compile every one of these. */
export const tables = { namespaces, rivals, groups };

/** The value Tailwind reads as "remove this". */
const isRemoval = (value: string): boolean => value.toLowerCase() === "initial";

/** The namespace a theme variable is a token of, if it is one this reads. */
const namespaceOf = (name: string): Namespace | undefined =>
  namespaces.find((space) => name.startsWith(space.variable));

/**
 * The tokens left once the declarations are replayed in order, as utility class names
 * with their namespace.
 *
 * `initial` removes what precedes it: on a name, that token; on `<namespace>-*`, the
 * namespace — `--text-*` leaves the text shadows alone, as Tailwind does; on `--*`,
 * everything. A name with a `--` in it is a token's sub-key (`--text-hero--line-height`),
 * not a token.
 */
function liveTokens(declared: readonly ThemeDecl[]): Map<string, Namespace> {
  const live = new Map<string, Namespace>();
  for (const { name, value } of declared) {
    if (isRemoval(value)) {
      if (name === "*") {
        live.clear();
        continue;
      }
      const space = namespaceOf(name);
      if (space === undefined) continue;
      if (!name.endsWith("*")) {
        live.delete(name);
        continue;
      }
      const prefix = name.slice(0, -1).replace(/-$/, "");
      for (const [key, of] of [...live]) {
        if (of === space && key.startsWith(prefix)) live.delete(key);
      }
      continue;
    }
    if (name.includes("*")) continue;
    const space = namespaceOf(name);
    const key = space === undefined ? "" : name.slice(space.variable.length);
    if (space === undefined || key === "" || key.includes("--")) continue;
    live.set(name, space);
  }
  return live;
}

/** True when `twMerge(dropped + " " + kept)` keeps only `kept`. */
const drops = (dropped: string, kept: string): boolean => twMerge(`${dropped} ${kept}`) === kept;

/** True when the two replace each other both ways round: the same group. */
const sameGroup = (a: string, b: string): boolean => drops(a, b) && drops(b, a);

/**
 * `border-top-color` is a border color, `border-inline-start-width` a border width, and
 * `border-top` the border shorthand for one side.
 */
const sideless = (property: string): string =>
  property.startsWith("border-")
    ? property.replace(/-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?(?=-|$)/g, "")
    : property;

/** Shorthands, each of which sets every longhand that starts with its name. */
const shorthands = new Set(["background", "border", "outline", "font", "text-decoration"]);

/**
 * True when declaring `property` sets `longhand` too. A custom property is only ever
 * itself: `--tw-shadow` has nothing to do with `--tw-shadow-color`.
 */
function covers(property: string, longhand: string): boolean {
  if (property === "all") return true;
  if (property.startsWith("--") || longhand.startsWith("--")) return property === longhand;
  const own = sideless(property);
  const other = sideless(longhand);
  return own === other || (shorthands.has(own) && other.startsWith(`${own}-`));
}

/** The real properties, for a message: the custom ones are Tailwind's plumbing. */
const visible = (properties: readonly string[]): string[] => [
  ...new Set(properties.filter((property) => !property.startsWith("--"))),
];

/**
 * Every class `tokens` and `utilities` add that the default merge files under a group
 * whose properties it does not set, each once, in the order the CSS declares them.
 *
 * Silent on what it cannot judge: a token whose name the merge reads right (`text-2xs`,
 * `font-display`, `--color-brand` in any utility), a functional `@utility`, and one whose
 * body declares nothing and applies nothing. A `@utility` that also sets the group's own
 * property — `color: transparent` in a gradient-text utility — is one the merge reads
 * right enough: a color after it replacing it is what a color does.
 */
export function misreadClasses(
  tokens: readonly ThemeDecl[],
  utilities: readonly UtilityDecl[],
): Misread[] {
  const found = new Map<string, Misread>();

  for (const [name, space] of liveTokens(tokens)) {
    const cls = `${space.utility}${name.slice(space.variable.length)}`;
    if (found.has(cls)) continue;
    const rival = rivals.find(
      (r) => drops(cls, r.cls) && !space.sets.some((p) => r.sets.some((s) => covers(p, s))),
    );
    if (rival === undefined) continue;
    found.set(cls, {
      cls,
      readsAs: rival.readsAs,
      rival: rival.cls,
      sets: visible(space.sets),
      applies: [],
      group: space.group,
    });
  }

  // Merged by name first: the same `@utility` written twice is one class with both bodies.
  const merged = new Map<string, UtilityDecl>();
  for (const utility of utilities) {
    const seen = merged.get(utility.name);
    merged.set(
      utility.name,
      seen === undefined
        ? utility
        : {
            name: utility.name,
            properties: [...seen.properties, ...utility.properties],
            applies: [...seen.applies, ...utility.applies],
          },
    );
  }

  for (const { name: cls, properties, applies } of merged.values()) {
    if (found.has(cls) || (properties.length === 0 && applies.length === 0)) continue;
    // A class it applies counts as what it really is: a misread token applied stays one.
    const applied = applies.map((a) => bare(a));
    const rival = rivals.find(
      (r) =>
        drops(cls, r.cls) &&
        !properties.some((p) => r.sets.some((s) => covers(p, s))) &&
        !applied.some((a) => !found.has(a) && sameGroup(a, r.cls)),
    );
    if (rival === undefined) continue;
    const group =
      groups.find((g) => properties.includes(g.sets))?.group ??
      applied
        .map((a) => found.get(a)?.group ?? groups.find((g) => sameGroup(a, g.member))?.group)
        .find((g) => g !== undefined);
    found.set(cls, {
      cls,
      readsAs: rival.readsAs,
      rival: rival.cls,
      sets: visible([...properties, ...applied.flatMap((a) => found.get(a)?.sets ?? [])]),
      applies,
      group,
    });
  }

  return [...found.values()];
}

/**
 * The class with its variants and `!` taken off: `md:hover:text-hero!` is `text-hero`.
 * A colon inside `[…]` or `(…)` is part of a value, not a variant's end.
 */
export function bare(cls: string): string {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < cls.length; i += 1) {
    const ch = cls[i];
    if (ch === "[" || ch === "(") depth += 1;
    else if (ch === "]" || ch === ")") depth -= 1;
    else if (ch === ":" && depth === 0) cut = i + 1;
  }
  return cls.slice(cut).replace(/^!|!$/g, "");
}

/**
 * The `extendTailwindMerge` argument that files every class in `misread` where it
 * belongs, and the group names a TypeScript project has to pass as its type parameter —
 * one for each class that needs a group of its own.
 */
export function mergeExtension(misread: readonly Misread[]): {
  own: string[];
  extend: { classGroups: Record<string, string[]> };
} {
  const classGroups: Record<string, string[]> = {};
  const own: string[] = [];
  for (const { cls, group } of misread) {
    const id = group ?? cls;
    if (group === undefined && !own.includes(cls)) own.push(cls);
    const list = classGroups[id] ?? [];
    if (!list.includes(cls)) list.push(cls);
    classGroups[id] = list;
  }
  return { own, extend: { classGroups } };
}

const quote = (text: string): string => JSON.stringify(text);
const key = (id: string): string => (/^[A-Za-z_$][\w$]*$/.test(id) ? id : quote(id));

/** The `configure()` call to paste, written out. */
export function configureLine(misread: readonly Misread[]): string {
  const { own, extend } = mergeExtension(misread);
  const entries = Object.entries(extend.classGroups)
    .map(([id, classes]) => `${key(id)}: [${classes.map(quote).join(", ")}]`)
    .join(", ");
  const typeArgs = own.length === 0 ? "" : `<${own.map(quote).join(" | ")}>`;
  return `configure({ merge: extendTailwindMerge${typeArgs}({ extend: { classGroups: { ${entries} } } }) })`;
}

/** `a`, `a and b`, `a, b and c`. */
const list = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/**
 * The build's note about classes the CSS adds that the default merge misreads, with
 * the line that fixes them. None when the project hands `configure()` a merge of its
 * own (`CollectResult.ownMerge`): the build cannot run it, so it cannot judge it, and
 * says nothing rather than something wrong — as the dead-class check does.
 *
 * A note, not a failure. The class works on its own, and in a call that never pairs
 * it with its rival; a build under `diagnostics: "error"` or `check --strict` is not
 * failed over code that may be fine. A pair the source does put in one string is a
 * class that cannot reach the element, and the dead-class check fails on that — see
 * {@link explainMisreads}.
 */
export function mergeDiagnostics(misread: readonly Misread[], ownMerge = false): Diagnostic[] {
  if (ownMerge || misread.length === 0) return [];
  const byReading = new Map<string, string[]>();
  for (const { cls, readsAs } of misread) {
    byReading.set(readsAs, [...(byReading.get(readsAs) ?? []), quote(cls)]);
  }
  const readings = [...byReading].map(([readsAs, classes]) => `${list(classes)} as ${readsAs}`);
  const [first] = misread as [Misread];
  const them = misread.length === 1 ? "it" : "them";
  const typed = mergeExtension(misread).own.length > 0;
  return [
    {
      kind: "merge-misread",
      informational: true,
      message:
        `the default merge misreads ${misread.length === 1 ? "a class" : "classes"} your CSS ` +
        `adds: ${readings.join(", ")}. So cn(${quote(first.cls)}, ${quote(first.rival)}) keeps ` +
        `only ${quote(first.rival)}, and a recipe that pairs the two loses one without a word. ` +
        `Hand configure() a merge that knows ${them} — ${configureLine(misread)}, with ` +
        'extendTailwindMerge from "tailwind-merge" — where your app starts, on the server ' +
        "and in the browser." +
        (typed ? " In plain JavaScript, leave out the <…> after extendTailwindMerge." : ""),
    },
  ];
}

/** `sets font-size`, or `applies text-5xl and font-bold` for an `@apply`-only utility. */
const does = (m: Misread): string =>
  m.sets.length > 0 ? `sets ${list(m.sets)}` : `applies ${list(m.applies)}`;

/** Two misread classes really share a group only when they name the same one. */
const groupOf = (m: Misread): string => m.group ?? m.cls;

/**
 * The dead-class findings again, each one a misreading explains told so.
 *
 * `"text-hero text-red-500"` in one string is a class that cannot reach the element,
 * and the check is right to fail on it. Its advice is not: "drop the unused one" deletes
 * the font size the author meant to keep. Where the dropped class or the one that
 * replaces it is one the default merge misreads — and the two do not really share a
 * group — the message says what happened and what fixes it instead.
 */
export function explainMisreads<T extends Diagnostic>(
  diagnostics: readonly T[],
  misread: readonly Misread[],
): T[] {
  if (misread.length === 0) return [...diagnostics];
  const byClass = new Map(misread.map((m) => [m.cls, m]));
  const fix =
    "Hand configure() a merge that knows it — the build's note about your CSS lists every " +
    "class like it, with the line to paste.";
  return diagnostics.map((d) => {
    if (d.kind !== "dead-class" || d.classes === undefined) return d;
    const { dropped, winner } = d.classes;
    const lost = byClass.get(bare(dropped));
    const won = winner === undefined ? undefined : byClass.get(bare(winner));
    if (
      lost !== undefined &&
      winner !== undefined &&
      (won === undefined || groupOf(won) !== groupOf(lost))
    ) {
      return {
        ...d,
        message:
          `${quote(dropped)} never reaches the element — the default merge reads it as ` +
          `${lost.readsAs}, so ${quote(winner)} replaces it in the same string, though in your ` +
          `CSS it ${does(lost)}. ${fix}`,
      };
    }
    if (won !== undefined && winner !== undefined && lost === undefined) {
      return {
        ...d,
        message:
          `${quote(dropped)} never reaches the element — the default merge reads ` +
          `${quote(winner)} as ${won.readsAs}, so it replaces ${quote(dropped)} in the same ` +
          `string, though in your CSS ${quote(winner)} ${does(won)}. ${fix}`,
      };
    }
    return d;
  });
}
