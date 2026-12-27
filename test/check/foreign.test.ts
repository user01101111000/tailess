import { describe, expect, it } from "vitest";
import { ownBroken, variantsOf } from "../../src/check/foreign.js";
import type { CollectResult } from "../../src/extract/collect.js";

/**
 * Leaving other libraries' classes out of the gate's answer. `run.test.ts` proves it over
 * real projects and the real compiler; here is what those cannot show.
 */

describe("the segments of a variant", () => {
  it("splits where Tailwind does, and not inside a value", () => {
    expect(variantsOf("dark:md:p-4")).toEqual(["dark", "md"]);
    expect(variantsOf("md:supports-[display:_grid]:has-[a:hover]:p-4")).toEqual([
      "md",
      "supports-[display:_grid]",
      "has-[a:hover]",
    ]);
    expect(variantsOf("md:bg-[url(https://a.b/c)]")).toEqual(["md"]);
    expect(variantsOf("p-4")).toEqual([]);
  });

  it("counts a state tailess has a key for, whatever the compiler says of it", async () => {
    // This one knows no variant at all. The class is unstyled there, and `user-valid` is a
    // variant all the same, as `mode` is not.
    const compiler = { build: () => "" };
    const scan: CollectResult = {
      classes: [],
      files: [],
      roots: [],
      folders: [],
      extensions: [],
      diagnostics: [],
      keys: [],
      configures: false,
      prefixes: [],
      ownMerge: false,
    };
    const broken = ["user-valid:p-4", "mode:p-4"].map((candidate) => ({
      candidate,
      utility: "p-4",
    }));
    const { broken: ours } = await ownBroken(broken, scan, [], [{ compiler, prefix: "" }]);
    expect(ours.map(({ candidate }) => candidate)).toEqual(["user-valid:p-4"]);
  });
});
