import { twMerge } from "tailwind-merge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configure, configured, firstTime } from "../../src/internal/settings.js";
import { cn } from "../../src/utils/cn.js";
import { withPrefix } from "../../src/utils/prefix.js";
import { ss } from "../../src/utils/ss.js";

/**
 * The two things a project may need to change, and the one that keeps a dev server
 * from leaking. Everything else about tailess is deliberately fixed.
 */

afterEach(() => {
  // Back to the shipped behaviour, so one test cannot change another's answer.
  configure({
    merge: twMerge,
    keys: [],
    prefix: "",
    onWarn: (message) => {
      console.warn(message);
    },
  });
});

describe("configure({ prefix })", () => {
  // With `@import "tailwindcss" prefix(tw)` only `tw:md:p-4` has a rule, and every class
  // the project writes is `tw:…` already — so the variant goes after the prefix.
  it("puts the prefix in front of the variants tailess adds", () => {
    configure({ prefix: "tw" });
    expect(withPrefix("md", "tw:p-4 tw:hover:underline")).toBe("tw:md:p-4 tw:md:hover:underline");
    expect(ss({ base: "tw:flex", md: "tw:p-4", lg: { hover: "tw:p-6" } })).toBe(
      "tw:flex tw:md:p-4 tw:lg:hover:p-6",
    );
    expect(withPrefix("max-md", withPrefix("has-[:checked]", "tw:p-2"))).toBe(
      "tw:max-md:has-[:checked]:p-2",
    );
  });

  it("leaves a class written without the prefix as it is", () => {
    // Not Tailwind's to read, or a mistake the build reports: either way not this call's to
    // rename.
    configure({ prefix: "tw" });
    expect(withPrefix("md", "p-4 swiper-slide")).toBe("md:p-4 md:swiper-slide");
  });

  it("is off again with an empty prefix", () => {
    configure({ prefix: "tw" });
    configure({ prefix: "" });
    expect(withPrefix("md", "tw:p-4")).toBe("md:tw:p-4");
  });

  it("warns about a prefix Tailwind refuses, which no class can start with", () => {
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    for (const prefix of ["tw:", "tw-", "TW", "tw2"]) configure({ prefix });
    expect(seen).toHaveLength(4);
    expect(seen[0]).toContain('configure({ prefix: "tw:" })');
    expect(seen[0]).toContain('{ prefix: "tw" }');
    configure({ prefix: "tw" });
    configure({ prefix: "" });
    expect(seen).toHaveLength(4);
  });

  it("warns through an onWarn set in the same call", () => {
    const seen: string[] = [];
    configure({ prefix: "tw:", onWarn: (message) => seen.push(message) });
    expect(seen).toHaveLength(1);
  });

  it("reads as none from a shared object an older copy created without it", () => {
    const shared = (globalThis as unknown as Record<symbol, Record<string, unknown>>)[
      Symbol.for("tailess.settings.1")
    ] as Record<string, unknown>;
    delete shared.prefix;
    delete shared.lead;
    expect(withPrefix("md", "tw:p-4")).toBe("md:tw:p-4");
    // And this copy's configure() still sets it there.
    configure({ prefix: "tw" });
    expect(withPrefix("md", "tw:p-4")).toBe("tw:md:p-4");
  });
});

describe("configure({ merge })", () => {
  it("merges with tailwind-merge until told otherwise", () => {
    expect(cn("px-2", "px-4")).toBe("px-4");
  });

  it("takes a configured instance, which is what a custom @utility needs", () => {
    // tailwind-merge only knows Tailwind's own utilities, so `text-hero` from a
    // project's own theme does not displace `text-sm` — the winner ends up decided by
    // CSS source order rather than by argument order, which is cn's one guarantee.
    expect(cn("text-sm", "text-hero")).toBe("text-sm text-hero");
    configure({ merge: (classes) => classes.split(" ").slice(-1).join(" ") });
    expect(cn("text-sm", "text-hero")).toBe("text-hero");
  });

  it("can skip merging entirely", () => {
    configure({ merge: (classes) => classes });
    expect(cn("px-2", "px-4")).toBe("px-2 px-4");
  });

  it("applies to ss too, since everything ends there", () => {
    configure({ merge: (classes) => classes });
    expect(ss({ base: "p-2 p-4" })).toBe("p-2 p-4");
  });

  it("reaches a recipe built before it, but not a string built before it", async () => {
    // What "call it before anything renders" leaves out. A styles file that exports
    // `ss(…)` builds that string when it is imported, and imports run before the
    // importing module's own code — so a `configure` in the body of an entry file runs
    // after every such string is already merged. A recipe only builds when it is called.
    const { variants } = await import("../../src/utils/variants.js");
    const heading = ss({ base: "text-sm text-hero" });
    const title = variants({ base: "text-sm text-hero" });

    configure({ merge: (classes) => classes.split(" ").slice(-1).join(" ") });

    expect(heading).toBe("text-sm text-hero");
    expect(title()).toBe("text-hero");
  });
});

describe("configure({ onWarn })", () => {
  it("sends warnings where it is told", () => {
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    withPrefix("has-[data-x=a b]", "p-4");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("contains whitespace");
    // And not to the console, which is the point of redirecting them.
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("can be made fatal, for a CI run that should not ship an unstyled class", () => {
    configure({
      onWarn: (message) => {
        throw new Error(message);
      },
    });
    expect(() => withPrefix("has-[data-y=a b]", "p-4")).toThrow(/contains whitespace/);
  });

  it("can be silenced", () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    configure({ onWarn: () => {} });
    withPrefix("has-[data-z=a b]", "p-4");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("sees a warning that already fired, which is what makes it usable in a test", () => {
    // Warnings are reported once per process, so a collector installed after the code
    // under test had already warned stayed empty — and the assertion passed while
    // asserting nothing, which is worse than failing. The three tests above only avoid it
    // by using a different value each; a real suite has no such luxury.
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    withPrefix("has-[data-same=a b]", "p-4");
    expect(spy).toHaveBeenCalledTimes(1);

    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    withPrefix("has-[data-same=a b]", "p-4");
    expect(seen).toHaveLength(1);
    spy.mockRestore();
  });

  it("still reports a repeated warning only once for the collector it was given", () => {
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    withPrefix("has-[data-twice=a b]", "p-4");
    withPrefix("has-[data-twice=a b]", "p-4");
    expect(seen).toHaveLength(1);
  });
});

describe("a merge function that does not return a string", () => {
  it('says so and falls back to the unmerged classes, rather than class="undefined"', () => {
    // `merge` is the consumer's code now, and one that falls off the end of a branch
    // hands React a class attribute with nothing to debug.
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    configure({ merge: (() => undefined) as unknown as (classes: string) => string });
    expect(cn("px-2", "px-4")).toBe("px-2 px-4");
    expect(seen[0]).toContain("not a string");
  });
});

describe("configure({ keys })", () => {
  it("emits declared keys in the order given, not the order they were written", () => {
    // The docs promise "after the built-in keys, in the order given ... a stable position
    // is what `tailwind-merge` needs". Every declared key shared one rank, and the sort is
    // stable, so the emitted order was the object literal's — two components declaring the
    // same two keys the other way round emitted them the other way round, and which won a
    // merge conflict depended on how someone typed an object.
    configure({ keys: ["aaa", "zzz"] });
    expect(ss({ base: "p-1", zzz: "p-2", aaa: "p-3" } as never)).toBe("p-1 aaa:p-3 zzz:p-2");
    expect(ss({ base: "p-1", aaa: "p-3", zzz: "p-2" } as never)).toBe("p-1 aaa:p-3 zzz:p-2");

    configure({ keys: ["zzz", "aaa"] });
    expect(ss({ aaa: "p-3", zzz: "p-2" } as never)).toBe("zzz:p-2 aaa:p-3");
  });

  it("still emits declared keys after every built-in one", () => {
    configure({ keys: ["zzz"] });
    expect(ss({ hover: "p-2", zzz: "p-3", base: "p-1" } as never)).toBe("p-1 hover:p-2 zzz:p-3");
  });

  it("leaves keys nobody declared in the order written", () => {
    configure({ keys: [] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(ss({ yyy: "p-2", xxx: "p-3" } as never)).toBe("yyy:p-2 xxx:p-3");
    warn.mockRestore();
  });

  it("never ties an undeclared key with the first declared one", () => {
    // The first declared key's rank was exactly the one every undeclared key got, so the
    // two kept their written order — and across nested buckets, which padding survived
    // the merge depended on how the object literal was typed.
    configure({ keys: ["aaa", "zzz"] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(ss({ yyy: "p-2", aaa: "p-3" } as never)).toBe(ss({ aaa: "p-3", yyy: "p-2" } as never));
    expect(ss({ aaa: { yyy: "p-2" }, yyy: { aaa: "p-4" } } as never)).toBe(
      ss({ yyy: { aaa: "p-4" }, aaa: { yyy: "p-2" } } as never),
    );
    // Undeclared keys go after every declared one, in the order written among themselves.
    expect(ss({ yyy: "p-1", zzz: "p-2", xxx: "p-3", aaa: "p-4" } as never)).toBe(
      "aaa:p-4 zzz:p-2 yyy:p-1 xxx:p-3",
    );
    warn.mockRestore();
  });
});

describe("the memo behind once-per-process warnings", () => {
  it("says yes once, then no", () => {
    const seen = new Set<string>();
    expect(firstTime(seen, "a")).toBe(true);
    expect(firstTime(seen, "a")).toBe(false);
    expect(firstTime(seen, "b")).toBe(true);
  });

  it("is bounded, so a long-lived dev server does not grow one warning at a time", () => {
    // `has(userInput)` on an SSR process in development is enough to see a fresh value
    // on every request; an unbounded set of every value ever seen grows with it.
    const seen = new Set<string>();
    for (let i = 0; i < 5_000; i += 1) firstTime(seen, `value-${i}`);
    expect(seen.size).toBeLessThanOrEqual(500);
  });

  it("keeps warning after a wrap rather than going quiet", () => {
    // Clearing rather than refusing to add: the worst that happens is one warning
    // prints a second time, which is far better than a real one never printing.
    const seen = new Set<string>();
    for (let i = 0; i < 600; i += 1) firstTime(seen, `value-${i}`);
    expect(firstTime(seen, "value-0")).toBe(true);
  });
});

describe("resetWarnings from the public entry", () => {
  it("lets the same warning report a second time", async () => {
    // The 0.12.0 changelog says it is exported; it was not, from any entry.
    const { resetWarnings } = await import("../../src/index.js");
    const seen: string[] = [];
    configure({ onWarn: (message) => seen.push(message) });
    withPrefix("has-[data-reset=a b]", "p-4");
    withPrefix("has-[data-reset=a b]", "p-4");
    expect(seen).toHaveLength(1);
    resetWarnings();
    withPrefix("has-[data-reset=a b]", "p-4");
    expect(seen).toHaveLength(2);
  });
});

describe("configured()", () => {
  // What the browser check reads to tell whether this side ran the app's configure(). The
  // shared object outlives a module reload — that is its point — and the afterEach above
  // configures a merge, so each case clears the record itself.
  const shared = (globalThis as unknown as Record<symbol, { configured?: true } | undefined>)[
    Symbol.for("tailess.settings.1")
  ];
  beforeEach(() => {
    if (shared) delete shared.configured;
  });

  it("is false until configure() sets a merge or keys", () => {
    expect(configured()).toBe(false);
    configure({ onWarn: () => {} });
    expect(configured()).toBe(false);
  });

  it("is true once configure() sets keys", () => {
    configure({ keys: ["3xl"] });
    expect(configured()).toBe(true);
  });

  it("is true once configure() sets a merge", () => {
    configure({ merge: (classes) => classes });
    expect(configured()).toBe(true);
  });

  it("is true once configure() sets a prefix", () => {
    configure({ prefix: "tw" });
    expect(configured()).toBe(true);
  });

  it("is true for a call whose setting is empty where it runs", () => {
    // The build sees `merge: ci ? strict : undefined` or `prefix: env.PREFIX` and expects
    // the call in the browser. Where the value is empty there, the call still ran, and
    // saying it had not would be a warning about working code.
    configure({ merge: undefined });
    expect(configured()).toBe(true);
    delete shared?.configured;
    configure({ prefix: "" });
    expect(configured()).toBe(true);
  });
});
