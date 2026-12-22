import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBuilt } from "../../src/check/dist.js";

/**
 * `check --dist` reads the CSS a build wrote, because a class compiling in `check`'s own
 * model proves only that the build would have styled it. The default Rsbuild template
 * compiled Tailwind before "tailess/postcss" ran: the model passed, and the page had no
 * variant rule at all. These are the ways a build's CSS can be laid out on disk.
 */

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-dist-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function put(path: string, text: string): Promise<string> {
  const file = join(dir, path);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, text);
  return file;
}

describe("reading what a build wrote", () => {
  it("reads every stylesheet under a folder, all the way down", async () => {
    const a = await put("dist/assets/index-1a2b.css", ".md\\:p-4{padding:1rem}");
    const b = await put("dist/static/css/deep/chunk.css", ".lg\\:p-6{padding:1.5rem}");
    await put("dist/index.js", 'document.body.className = "xl:p-8"');
    const built = await readBuilt(join(dir, "dist"));
    expect(built?.files).toEqual([a, b].sort());
    expect(built?.has("md:p-4")).toBe(true);
    expect(built?.has("lg:p-6")).toBe(true);
    // A class named in a script is not a rule.
    expect(built?.has("xl:p-8")).toBe(false);
  });

  it("reads the <style> blocks of a page, which Astro inlines", async () => {
    const page = await put(
      "dist/index.html",
      '<html><head><style data-astro>.md\\:p-4{padding:1rem}</style></head><body class="lg:p-6"></body></html>',
    );
    await put("dist/about/index.html", "<html><body>no styles here</body></html>");
    const built = await readBuilt(join(dir, "dist"));
    expect(built?.files).toEqual([page]);
    expect(built?.has("md:p-4")).toBe(true);
    // The page's markup is not CSS: a class on an element has no rule for being there.
    expect(built?.has("lg:p-6")).toBe(false);
  });

  it("leaves installed packages and version control out", async () => {
    await put("out/node_modules/some-ui/styles.css", ".md\\:p-4{padding:1rem}");
    await put("out/.git/stale.css", ".md\\:p-4{padding:1rem}");
    const built = await readBuilt(join(dir, "out"));
    expect(built?.files).toEqual([]);
    expect(built?.has("md:p-4")).toBe(false);
  });

  it("leaves out what next dev wrote inside the build's folder", async () => {
    // Next 16 gives the dev server `.next/dev`, and `next build` leaves it there.
    const page = await put(".next/static/chunks/1m75.css", ".flex{display:flex}");
    await put(".next/build-manifest.json", "{}");
    await put(".next/dev/build-manifest.json", "{}");
    await put(".next/dev/static/chunks/app_globals.css", ".md\\:p-4{padding:1rem}");
    const built = await readBuilt(join(dir, ".next"));
    expect(built?.files).toEqual([page]);
    expect(built?.has("md:p-4")).toBe(false);
  });

  it("finds nothing built where only next dev has run", async () => {
    await put("out/dev/build-manifest.json", "{}");
    await put("out/dev/static/css/app/layout.css", ".md\\:p-4{padding:1rem}");
    expect((await readBuilt(join(dir, "out")))?.files).toEqual([]);
  });

  it("reads a site's own /dev page", async () => {
    const page = await put("out/dev/index.html", "<style>.md\\:p-4{padding:1rem}</style>");
    const built = await readBuilt(join(dir, "out"));
    expect(built?.files).toEqual([page]);
    expect(built?.has("md:p-4")).toBe(true);
  });

  it("reads one stylesheet given as the path", async () => {
    const file = await put("build/app.css", ".md\\:p-4{padding:1rem}");
    await put("build/other.css", ".lg\\:p-6{padding:1.5rem}");
    const built = await readBuilt(file);
    expect(built?.files).toEqual([file]);
    expect(built?.has("md:p-4")).toBe(true);
    expect(built?.has("lg:p-6")).toBe(false);
  });

  it("tells a path with nothing at it from a folder with no CSS in it", async () => {
    expect(await readBuilt(join(dir, "dist"))).toBeUndefined();
    await put("dist/index.js", "");
    await put("dist/empty.css", "  \n");
    expect((await readBuilt(join(dir, "dist")))?.files).toEqual([]);
  });

  it("finds a class a minifier spelled with a hex escape instead of Tailwind's", async () => {
    // `\3a ` is the colon `\:` is, to a browser. Missing it would fail a working build.
    await put("dist/a.css", ".md\\3a p-4{padding:1rem}.\\32 xl\\3a flex{display:flex}");
    const built = await readBuilt(join(dir, "dist"));
    expect(built?.has("md:p-4")).toBe(true);
    expect(built?.has("2xl:flex")).toBe(true);
    // And a longer name is still not the shorter one.
    expect(built?.has("md:p")).toBe(false);
  });
});
