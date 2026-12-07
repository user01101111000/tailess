import { describe, expect, it } from "vitest";
import { prefixFirst } from "../../src/internal/tailwind-prefix.js";

/**
 * The one rule a `prefix(tw)` project needs, shared by the runtime and the build: whatever
 * variants were put in front of a class, Tailwind's prefix ends up first, once.
 */
describe("prefixFirst", () => {
  it("moves the prefix in front of a variant put ahead of it", () => {
    expect(prefixFirst("md:tw:p-4", "tw")).toBe("tw:md:p-4");
    expect(prefixFirst("md:hover:tw:p-4", "tw")).toBe("tw:md:hover:p-4");
  });

  it("leaves a class that already leads with it alone", () => {
    expect(prefixFirst("tw:md:p-4", "tw")).toBe("tw:md:p-4");
    expect(prefixFirst("tw:p-4", "tw")).toBe("tw:p-4");
  });

  it("gives the same class however many times it was composed", () => {
    // `withPrefix("md", withPrefix("hover", c))` fronts the inner result, then the outer;
    // the build fronts the whole stack once. Both have to land on the same string.
    const once = prefixFirst("md:hover:tw:p-4", "tw");
    const twice = prefixFirst(`md:${prefixFirst("hover:tw:p-4", "tw")}`, "tw");
    expect(twice).toBe(once);
    // And with the prefix written into a variant as well, where the rule keeps one.
    expect(prefixFirst("tw:md:hover:tw:p-4", "tw")).toBe("tw:md:hover:p-4");
    expect(prefixFirst(`tw:md:${prefixFirst("hover:tw:p-4", "tw")}`, "tw")).toBe("tw:md:hover:p-4");
  });

  it("does nothing without a prefix, or to a class that has none", () => {
    expect(prefixFirst("md:tw:p-4", "")).toBe("md:tw:p-4");
    expect(prefixFirst("md:p-4", "tw")).toBe("md:p-4");
    expect(prefixFirst("p-4", "tw")).toBe("p-4");
  });

  it("never reads the utility, after the last colon, as the prefix", () => {
    expect(prefixFirst("md:tw", "tw")).toBe("md:tw");
  });

  it("reads only whole variant segments", () => {
    // `group-tw`, `tw-x` and a named group are variants that merely contain the letters.
    expect(prefixFirst("group-tw:p-4", "tw")).toBe("group-tw:p-4");
    expect(prefixFirst("md:tw-x:p-4", "tw")).toBe("md:tw-x:p-4");
    expect(prefixFirst("group-hover/tw:tw:p-4", "tw")).toBe("tw:group-hover/tw:p-4");
  });

  it("does not split an arbitrary value at its colons", () => {
    expect(prefixFirst("supports-[display:grid]:tw:grid", "tw")).toBe(
      "tw:supports-[display:grid]:grid",
    );
    expect(prefixFirst("[&:tw:hover]:tw:p-2", "tw")).toBe("tw:[&:tw:hover]:p-2");
    expect(prefixFirst("md:tw:bg-[url(a:b)]", "tw")).toBe("tw:md:bg-[url(a:b)]");
    expect(prefixFirst("md:tw:after:content-['a:tw:b']", "tw")).toBe(
      "tw:md:after:content-['a:tw:b']",
    );
  });
});
