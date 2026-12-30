import {
  containerKeys,
  maxContainerKeys,
  maxScreenKeys,
  screenKeys,
  stateKeys,
} from "../constants.js";
import { builtBy, builtByTailess, type CollectResult } from "../extract/collect.js";
import type { Counts } from "../extract/extract.js";
import { argCount, helperNames, maskLiterals } from "../extract/scan.js";
import { hasSelector } from "../internal/selector.js";
import { splitCandidate, utilitySentinel } from "./verify.js";

/**
 * Leaving out of the gate's answer the classes tailess never built.
 *
 * The scanner finds calls by name, so another library's `client.variants({ visibility:
 * "visible" })` yields `visibility:visible`. Handed to Tailwind, that is one candidate too
 * many and costs nothing. Judged, it looks exactly like a class that lost its rule —
 * `visible` resolves on its own, `visibility:visible` does not — and the gate failed code
 * that works and has nothing to do with tailess.
 *
 * Whose call it was cannot always be told: `ui.ss(…)`, through a wrapper of the project's,
 * reads like `crypto.ss(…)`. So a class counts when a call known to be tailess's builds
 * it, whatever its variant. From any other call it counts when its variant can only be one:
 * a size, a key the project declares, a `group-hover`. `md:p-4` without a rule is a failure
 * wherever it came from, and `mdd:p-4` one where the call is known. The exception is an
 * `on` that may wait for an event, which can be called `md` as well.
 *
 * And only code that runs builds a class. `// was: ss({ md: "p-4" })`, the example in a doc
 * comment and the one in a README's code fence are read by the scanner like any other call,
 * and no element is waiting for what they would have built.
 */

/** A stylesheet's compiler once the check is done with it, and the prefix it answers to. */
export interface Compiled {
  compiler: { build(candidates: string[]): string };
  prefix: string;
}

const sizes = new Set<string>([
  ...screenKeys,
  ...maxScreenKeys,
  ...containerKeys,
  ...maxContainerKeys,
]);
const states = new Set<string>(stateKeys);

/**
 * A variant that takes whatever text it is given, so that being one says nothing:
 * `supports-[display]` from `CSS.supports("display", "grid")`, `has-[tab]` from
 * `params.has("tab", "table")`.
 */
const takesAnything = /\[|^(?:(?:group|peer|has|in|not)-)*(?:aria|data|nth|supports)-/;

/**
 * A variant whose name other libraries use too: `open` and `focus` are events, `*` is any
 * of them. The name is the word the call was given. In `group-open/users`, from
 * `api.group("users", "open", "table")`, that is `open`, while a `group-open` with no label
 * is a key somebody wrote out.
 */
const everyday = /^(?:(?:group|peer)-(?=[a-z]+\/))?(?:[a-z]+|\*+)(?:\/.*)?$/;

/** The functions of tailess whose result is a class value. */
const ownFunctions = new Set<string>([...helperNames, "cn", "match"]);

/**
 * Whether a call may wait for an event, as every emitter's `on` does. It shows in what the
 * call is handed besides classes: a function, what another call returns, a third argument.
 * `breakpoints.on("md", debounce(() => …))` does, and `$(document).on("md", "table", refresh)`.
 *
 * It takes a class without a rule to ask. The scanner leaves none of these out, since
 * `ui.on("md", useMemo(() => "p-4", []))` does build one.
 */
const mayWait: Counts = ({ name, args }) => {
  if (name !== "on") return false;
  const classes = maskLiterals(args[1] ?? "", true);
  if (argCount(args) > 2 || /=>|\bfunction\b/.test(classes)) return true;
  const called = classes.matchAll(/([\w$]+|[)\]])\s*(?:\?\.\s*)?\(/g);
  return [...called].some(([, callee = ""]) => !ownFunctions.has(callee));
};

/** Every other call: what it is handed are classes, whoever it belongs to. */
const takesClasses: Counts = (call) => !mayWait(call);

/** The segments of a class's variant: `dark` and `md` in `dark:md:p-4`. */
export function variantsOf(candidate: string): string[] {
  const out: string[] = [];
  let split = splitCandidate(candidate);
  while (split !== null) {
    const { prefix } = split;
    split = splitCandidate(prefix);
    out.unshift(split === null ? prefix : split.utility);
  }
  return out;
}

/**
 * Whether a segment can only be a variant, may be one, or is none that anybody knows.
 * `keys` are the ones the project declares, and `compiled` those its CSS turned out to have.
 */
function reading(
  segment: string,
  keys: ReadonlySet<string>,
  compiled: ReadonlySet<string>,
): "variant" | "either" | "unknown" {
  if (takesAnything.test(segment)) return "either";
  const key = segment.replace(/\/.*$/, "");
  if (sizes.has(key) || keys.has(key) || keys.has(key.replace(/^max-/, ""))) return "variant";
  if (!states.has(key) && !compiled.has(segment)) return "unknown";
  return everyday.test(segment) ? "either" : "variant";
}

/** Which of `variants` the CSS has, each asked for on a utility every stylesheet has. */
function compiledVariants(variants: string[], sheets: readonly Compiled[]): Set<string> {
  const found = new Set<string>();
  for (const { compiler, prefix } of sheets) {
    const asked = (variant: string): string =>
      `${prefix === "" ? "" : `${prefix}:`}${variant}:${utilitySentinel}`;
    const css = compiler.build(variants.map(asked));
    for (const variant of variants) if (hasSelector(css, asked(variant))) found.add(variant);
  }
  return found;
}

/**
 * Whether tailess builds any class of the scan. In a project that takes only `cn` from it,
 * `socket.on("open", "hidden")` can be all the scanner finds, or an example in a README, and
 * neither is a reason to ask for the plugin or for a `configure({ prefix })`.
 *
 * Asked before anything is compiled, so a variant nobody knows may still be the CSS's own,
 * and one segment that can only be a variant is enough, unless it may be an event's name.
 */
export async function buildsAny(scan: CollectResult): Promise<boolean> {
  const keys = new Set(scan.keys);
  const none = new Set<string>();
  const certain = scan.classes.filter((cls) =>
    variantsOf(cls).some((segment) => reading(segment, keys, none) === "variant"),
  );
  // One is enough, and in a project that uses tailess the first file has it.
  if ((await builtBy(scan, new Set(certain), takesClasses, 1)).size > 0) return true;
  return (await builtByTailess(scan, new Set(scan.classes))).size > 0;
}

/**
 * The classes of `broken` that are tailess's to answer for, and where each class of the
 * scan is built. A class in doubt is placed only in the files where a call known to be
 * tailess's builds it, and any other of `broken` where code that runs does.
 *
 * A variant leaves it open when a segment is unknown, and also when none of them can only
 * be a variant. Behind `prefix(tw)` a class that is all `open` or `has-[tab]` has no rule
 * because it lacks the `tw:`, as another library's would. A class is as open, whatever its
 * variant, when all that builds it is an `on` that may wait for an event, and when nothing
 * that runs builds it at all.
 */
export async function ownBroken<T extends { candidate: string }>(
  broken: readonly T[],
  scan: CollectResult,
  prefixes: readonly string[],
  sheets: readonly Compiled[],
): Promise<{ broken: readonly T[]; sources: ReadonlyMap<string, string[]> }> {
  const variants = new Map(
    broken.map(({ candidate }) => [
      candidate,
      variantsOf(candidate).filter((segment) => !prefixes.includes(segment)),
    ]),
  );
  const compiled = compiledVariants([...new Set([...variants.values()].flat())], sheets);
  const keys = new Set(scan.keys);
  const doubtful = new Set<string>();
  for (const [candidate, segments] of variants) {
    const read = segments.map((segment) => reading(segment, keys, compiled));
    if (read.includes("unknown") || !read.includes("variant")) doubtful.add(candidate);
  }

  const settled = new Set([...variants.keys()].filter((candidate) => !doubtful.has(candidate)));
  const built = await builtBy(scan, settled, takesClasses);
  // A class the scan places nowhere has no file to ask, and counts by its variant alone.
  for (const cls of settled) if (!built.has(cls) && scan.sources?.has(cls)) doubtful.add(cls);

  const ours = await builtByTailess(scan, doubtful);
  return {
    broken: broken.filter(({ candidate }) => !doubtful.has(candidate) || ours.has(candidate)),
    sources: new Map([...(scan.sources ?? []), ...built, ...ours]),
  };
}
