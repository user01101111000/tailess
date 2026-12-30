import { mkdir, mkdtemp, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  askedIn,
  clearCache,
  collect,
  defaultExtensions,
  isScannable,
  listFiles,
  namesIn,
  normalizeExtensions,
  scanReads,
  skippedEverywhere,
} from "../../src/extract/collect.js";

let dir = "";

beforeEach(async () => {
  clearCache();
  dir = await mkdtemp(join(tmpdir(), "tailess-collect-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("collect", () => {
  it("walks nested directories and merges classes across files", async () => {
    await mkdir(join(dir, "src", "ui"), { recursive: true });
    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "text-2xl" })`);
    await writeFile(join(dir, "src", "ui", "b.tsx"), `on("hover", "underline")`);

    const result = await collect({ roots: [dir] });
    expect(result.classes).toEqual(["hover:underline", "md:text-2xl"]);
    expect(result.files).toHaveLength(2);
    expect(result.roots).toEqual([dir]);
  });

  it("skips dependencies, build output and caches", async () => {
    // `.vinxi`: SolidStart 1 writes its minified server bundle there before the client
    // build runs, and scanning it reported that bundle on the very first build.
    for (const name of ["node_modules", ".next", ".turbo", "dist", "coverage", ".vinxi"]) {
      await mkdir(join(dir, name), { recursive: true });
      await writeFile(join(dir, name, "x.tsx"), `ss({ md: "from-${name}" })`);
    }
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "src", "x.tsx"), `ss({ md: "kept" })`);

    expect((await collect({ roots: [dir] })).classes).toEqual(["md:kept"]);
  });

  it("skips build output only where a build writes it, not a route that shares its name", async () => {
    // `app/build/page.tsx` is a Next.js route and `app/coverage` an insurance dashboard;
    // skipping every directory with an output's name dropped their classes while
    // Tailwind still styled the page's literals — half a page, and a green `check`.
    for (const name of ["build", "out", "coverage", "dist"]) {
      await mkdir(join(dir, "app", name), { recursive: true });
      await writeFile(join(dir, "app", name, "page.tsx"), `ss({ md: "route-${name}" })`);
    }
    // Next to a package manifest, it is a build's output again — a workspace's package.
    await mkdir(join(dir, "packages", "ui", "dist"), { recursive: true });
    await writeFile(join(dir, "packages", "ui", "package.json"), "{}");
    await writeFile(join(dir, "packages", "ui", "dist", "x.js"), `ss({ md: "from-ui-dist" })`);
    await mkdir(join(dir, "build"), { recursive: true });
    await writeFile(join(dir, "build", "x.js"), `ss({ md: "from-root-build" })`);

    expect((await collect({ roots: [dir] })).classes).toEqual([
      "md:route-build",
      "md:route-coverage",
      "md:route-dist",
      "md:route-out",
    ]);
    // Named by the project, a directory is skipped wherever it is.
    const named = await collect({ roots: [dir], ignore: ["coverage"] });
    expect(named.classes).not.toContain("md:route-coverage");
  });

  it("answers from a path alone what the walk reads, through scanReads", async () => {
    // A watcher asks this about a file that has just appeared, before a scan could list
    // it. A "no" the walk would not give leaves the file's classes waiting for another
    // save; a "yes" it would not give rebuilds the stylesheet for nothing.
    const files = [
      "src/a.tsx",
      "src/node_modules/b.tsx",
      "node_modules/pkg/c.tsx",
      ".nuxt/d.ts",
      ".storybook/preview.tsx",
      "dist/e.js",
      "app/build/page.tsx",
      "app/coverage/page.tsx",
      "packages/ui/dist/f.js",
      "packages/ui/src/g.ts",
      "fixtures/h.tsx",
      "notes.txt",
      // What Next.js builds into, by a name of the project's own.
      "www/server/page.js",
      "www/static/chunk.js",
      "packages/ui/www/server/page.js",
    ];
    for (const file of files) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), `ss({ md: "p-4" })`);
    }
    await writeFile(join(dir, "packages", "ui", "package.json"), "{}");
    await mkdir(join(dir, "packages", "ui", "www", "static"));
    for (const output of ["www", "packages/ui/www"]) {
      await writeFile(join(dir, output, "build-manifest.json"), "{}");
    }

    const extensions = normalizeExtensions();
    const setups: Array<[string[], string[]]> = [
      [[dir], []],
      // Named by the project, an output's name is skipped wherever it is.
      [[dir], ["fixtures", "coverage"]],
      // Straight under a root is where a build writes, so `app/build` is output here.
      [[join(dir, "app"), join(dir, "packages")], []],
      // Asked for by the project, what Next.js wrote is read like anything else.
      [[join(dir, "www"), join(dir, "packages")], []],
    ];
    for (const [roots, ignore] of setups) {
      clearCache();
      const read = new Set((await collect({ roots, ignore })).files);
      expect(read.size).toBeGreaterThan(0);
      for (const file of files) {
        const path = join(dir, file);
        const answer = scanReads(path, roots, extensions, skippedEverywhere(ignore));
        expect([file, answer]).toEqual([file, read.has(path)]);
      }
    }
  });

  it("reads nothing outside its roots, and a root that is a file", () => {
    const extensions = normalizeExtensions();
    const skipped = skippedEverywhere();
    expect(scanReads(join(dir, "..", "x.tsx"), [dir], extensions, skipped)).toBe(false);
    expect(scanReads(join(`${dir}-sibling`, "x.tsx"), [dir], extensions, skipped)).toBe(false);
    expect(scanReads(join(dir, "..x", "y.tsx"), [dir], extensions, skipped)).toBe(true);
    expect(scanReads(join(dir, "x.tsx"), [join(dir, "x.tsx")], extensions, skipped)).toBe(true);
  });

  it("still scans dot-directories that hold real source", async () => {
    // `.storybook/preview.tsx` is the canonical case: a blanket dot-directory rule
    // would drop its classes silently, which is the failure mode to avoid.
    await mkdir(join(dir, ".storybook"), { recursive: true });
    await writeFile(join(dir, ".storybook", "preview.tsx"), `ss({ md: "from-storybook" })`);

    expect((await collect({ roots: [dir] })).classes).toEqual(["md:from-storybook"]);
  });

  it("honours extra ignore entries", async () => {
    await mkdir(join(dir, "fixtures"), { recursive: true });
    await writeFile(join(dir, "fixtures", "x.tsx"), `ss({ md: "from-fixtures" })`);
    await writeFile(join(dir, "y.tsx"), `ss({ md: "kept" })`);

    expect((await collect({ roots: [dir], ignore: ["fixtures"] })).classes).toEqual(["md:kept"]);
  });

  it("only reads configured extensions", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "kept" })`);
    await writeFile(join(dir, "b.txt"), `ss({ md: "skipped" })`);

    expect((await collect({ roots: [dir] })).classes).toEqual(["md:kept"]);
    expect((await collect({ roots: [dir], extensions: ["txt"] })).classes).toEqual(["md:skipped"]);
  });

  it("takes any kind of list, and a string for a list of one", async () => {
    // Each of these passes the compiler. An iterator was read twice, so the scan got nothing
    // of it, and a string was read as its letters: no file is a `t`, and no class was found.
    await mkdir(join(dir, "vendor"));
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-1" })`);
    await writeFile(join(dir, "b.vue"), `<i :class="ss({ md: 'p-2' })" />`);
    await writeFile(join(dir, "vendor", "c.tsx"), `ss({ md: "p-3" })`);
    const classes = async (options: Omit<Parameters<typeof collect>[0], "roots">) =>
      (await collect({ roots: [dir], ...options })).classes;

    const tsx = ["md:p-1", "md:p-3"];
    for (const extensions of [["tsx"], new Set(["tsx"]), new Set(["tsx"]).values(), "tsx"]) {
      expect(await classes({ extensions }), String(extensions)).toEqual(tsx);
    }
    const kept = ["md:p-1", "md:p-2"];
    for (const ignore of [
      ["vendor"],
      new Set(["vendor"]),
      new Set(["vendor"]).values(),
      "vendor",
    ]) {
      expect(await classes({ ignore }), String(ignore)).toEqual(kept);
    }
    for (const roots of [[dir], new Set([dir]), new Set([dir]).values(), dir]) {
      expect((await collect({ roots })).classes, String(roots)).toHaveLength(3);
      expect(await listFiles({ roots: dir })).toHaveLength(3);
    }
  });

  it("accepts a single file as a root", async () => {
    const file = join(dir, "only.tsx");
    await writeFile(file, `ss({ lg: "grid" })`);
    expect((await collect({ roots: [file] })).classes).toEqual(["lg:grid"]);
  });

  it("de-duplicates roots", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "flex" })`);
    const result = await collect({ roots: [dir, dir] });
    expect(result.roots).toEqual([dir]);
    expect(result.files).toHaveLength(1);
  });

  it("picks up edits to a file it already cached", async () => {
    const file = join(dir, "a.tsx");
    await writeFile(file, `ss({ md: "text-sm" })`);
    expect((await collect({ roots: [dir] })).classes).toEqual(["md:text-sm"]);

    // Same path, new content and a different size — the cache must not win.
    await writeFile(file, `ss({ md: "text-sm text-lg" })`);
    expect((await collect({ roots: [dir] })).classes).toEqual(["md:text-lg", "md:text-sm"]);
  });

  it("shares one walk between concurrent scans with the same options", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "flex" })`);
    // A build with many stylesheets asks for the same scan at once; they must all
    // get the same result rather than each re-walking the project.
    const [first, second, third] = await Promise.all([
      collect({ roots: [dir] }),
      collect({ roots: [dir] }),
      collect({ roots: [dir] }),
    ]);
    expect(first).toBe(second);
    expect(second).toBe(third);
    expect(first.classes).toEqual(["md:flex"]);
  });

  it("does not share between scans with different options", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "flex" })`);
    const [wide, narrow] = await Promise.all([
      collect({ roots: [dir] }),
      collect({ roots: [dir], extensions: ["txt"] }),
    ]);
    expect(wide).not.toBe(narrow);
    expect(narrow.classes).toEqual([]);
  });

  it("does not answer one that asks where a class is built from one that did not", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "flex" })`);
    const [bare, placed] = await Promise.all([
      collect({ roots: [dir] }),
      collect({ roots: [dir], provenance: true }),
    ]);
    expect(bare.sources).toBeUndefined();
    expect(placed.sources).toEqual(new Map([["md:flex", [join(dir, "a.tsx")]]]));
  });

  it("scans again after an in-flight scan settles", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "flex" })`);
    await collect({ roots: [dir] });
    await writeFile(join(dir, "b.tsx"), `ss({ lg: "grid" })`);
    // A cached in-flight promise must not outlive its scan, or later edits vanish.
    expect((await collect({ roots: [dir] })).classes).toEqual(["lg:grid", "md:flex"]);
  });

  it("tolerates a missing root", async () => {
    const result = await collect({ roots: [join(dir, "nope")] });
    expect(result.classes).toEqual([]);
    expect(result.files).toEqual([]);
  });
});

describe("isScannable", () => {
  it("matches the default source extensions, case-insensitively", () => {
    expect(isScannable("a.tsx")).toBe(true);
    expect(isScannable("a.TSX")).toBe(true);
    expect(isScannable("a.svelte")).toBe(true);
    expect(isScannable("a.css")).toBe(false);
    expect(isScannable("a")).toBe(false);
  });

  it("respects a custom extension set", () => {
    expect(isScannable("a.tsx", new Set(["vue"]))).toBe(false);
    expect(isScannable("a.vue", new Set(["vue"]))).toBe(true);
  });

  it("covers the framework file types people actually use", () => {
    for (const ext of ["tsx", "ts", "jsx", "js", "vue", "svelte", "astro", "mdx", "html"]) {
      expect(defaultExtensions).toContain(ext);
    }
  });
});

describe("a root that is not a directory", () => {
  it("scans a single file passed directly", async () => {
    const file = join(dir, "one.tsx");
    await writeFile(file, `ss({ md: "text-2xl" })`);

    const result = await collect({ roots: [file] });
    expect(result.classes).toEqual(["md:text-2xl"]);
    expect(result.files).toEqual([file]);
  });

  it("does not count a glob as a file that was read", async () => {
    // `content` was glob-shaped in Tailwind v3, so a glob is the first thing a
    // reader reaches for. It has a scannable extension and no directory to walk, so
    // it used to be recorded as a scanned file — leaving `files` non-empty with no
    // classes in it, which is exactly the state the "matched no files" warning tests
    // for. The one guard against a mistyped `content` was defeated by the most
    // likely way of mistyping it.
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-9" })`);

    const result = await collect({ roots: [join(dir, "src", "**", "*.tsx")] });
    expect(result.classes).toEqual([]);
    expect(result.files).toEqual([]);
  });

  it("does not count a path that simply does not exist", async () => {
    const result = await collect({ roots: [join(dir, "nope", "missing.tsx")] });
    expect(result.files).toEqual([]);
  });
});

describe("normalizeExtensions", () => {
  it("accepts a leading dot and any case, matching what the scan does", () => {
    // The Vite plugin builds this same set to gate its watcher. When it built one by
    // hand instead, `extensions: [".tsx"]` scanned correctly and then matched nothing
    // in the watcher, so the first build was right and every class added afterwards
    // silently had no CSS until the server was restarted.
    expect([...normalizeExtensions([".tsx", "TS", ".Vue"])].sort()).toEqual(["ts", "tsx", "vue"]);
    expect(isScannable("a.tsx", normalizeExtensions([".tsx"]))).toBe(true);
    expect(isScannable("a.TSX", normalizeExtensions(["tsx"]))).toBe(true);
  });

  it("defaults to the extensions the scan defaults to", () => {
    expect([...normalizeExtensions()].sort()).toEqual([...defaultExtensions].sort());
  });

  it("agrees with collect() for a dotted extension list", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-9" })`);
    const result = await collect({ roots: [dir], extensions: [".tsx"] });
    expect(result.classes).toEqual(["md:p-9"]);
    expect(isScannable(join(dir, "a.tsx"), normalizeExtensions([".tsx"]))).toBe(true);
  });
});

describe("overlapping roots", () => {
  it("read each file once", async () => {
    // `src` and `src/ui` both reach src/ui/b.tsx; it counted twice and its diagnostics
    // were reported twice.
    await mkdir(join(dir, "src", "ui"), { recursive: true });
    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "text-2xl" })`);
    await writeFile(
      join(dir, "src", "ui", "b.tsx"),
      `import { between } from "tailess";\nbetween("lg", "sm", "block");`,
    );
    const result = await collect({ roots: [join(dir, "src"), join(dir, "src", "ui"), dir] });
    expect(result.files).toHaveLength(2);
    expect(result.diagnostics.filter((d) => d.kind === "empty-range")).toHaveLength(1);
  });
});

describe("linked folders and files", () => {
  /** Link `path` to the directory `target`: a junction on Windows, a symlink elsewhere. */
  const linkDir = (target: string, path: string) => symlink(target, path, "junction");

  it("walks a linked folder, as Tailwind's own scanner does", async () => {
    // A shared/ folder linked into an app: Tailwind styled its literals and every
    // tailess-built class in it was unstyled, with the check green.
    await mkdir(join(dir, "app", "src"), { recursive: true });
    await mkdir(join(dir, "shared"));
    await writeFile(join(dir, "app", "src", "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "shared", "Button.tsx"), `ss({ lg: "gap-8" })`);
    await linkDir(join(dir, "shared"), join(dir, "app", "src", "shared"));
    const result = await collect({ roots: [join(dir, "app")] });
    expect(result.classes).toEqual(["lg:gap-8", "md:p-4"]);
  });

  it("tells the files it found through one, along with where a class is built", async () => {
    await mkdir(join(dir, "src"));
    await mkdir(join(dir, "shared", "deep"), { recursive: true });
    await writeFile(join(dir, "src", "a.tsx"), "");
    await writeFile(join(dir, "shared", "deep", "b.tsx"), "");
    await linkDir(join(dir, "shared"), join(dir, "src", "shared"));
    const roots = [join(dir, "src")];
    expect((await collect({ roots, provenance: true })).linked).toEqual(
      new Set([join(dir, "src", "shared", "deep", "b.tsx")]),
    );
    expect((await collect({ roots })).linked).toBeUndefined();
  });

  it("ends on a link back up the tree, and walks a target reached twice once", async () => {
    await mkdir(join(dir, "src", "deep"), { recursive: true });
    await mkdir(join(dir, "shared"));
    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "shared", "b.tsx"), `ss({ lg: "p-8" })`);
    await linkDir(join(dir, "src"), join(dir, "src", "deep", "loop"));
    await linkDir(join(dir, "shared"), join(dir, "src", "one"));
    await linkDir(join(dir, "shared"), join(dir, "src", "two"));
    const result = await collect({ roots: [join(dir, "src")] });
    expect(result.classes).toEqual(["lg:p-8", "md:p-4"]);
    expect(result.files).toHaveLength(2);
  });

  it("honours the ignore list for a linked folder, by its name", async () => {
    await mkdir(join(dir, "src"));
    await mkdir(join(dir, "vendor"));
    await writeFile(join(dir, "vendor", "x.tsx"), `ss({ md: "p-4" })`);
    await linkDir(join(dir, "vendor"), join(dir, "src", "node_modules"));
    expect((await collect({ roots: [join(dir, "src")] })).classes).toEqual([]);
  });

  it("reads a linked file", async (context) => {
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "real.tsx"), `ss({ md: "p-4" })`);
    try {
      await symlink(join(dir, "real.tsx"), join(dir, "src", "link.tsx"), "file");
    } catch {
      // A file symlink needs Developer Mode or admin on Windows; a junction does not.
      context.skip();
    }
    expect((await collect({ roots: [join(dir, "src")] })).classes).toEqual(["md:p-4"]);
  });
});

describe("what Next.js builds into", () => {
  const put = async (path: string, text = ""): Promise<void> => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  };

  it("is passed over whatever `distDir` calls it, with the `dev` that Next.js 16 has there", async () => {
    // Its code was read as the project's own, so every compile was a change to the
    // stylesheet, and the change was a compile: the dev server never came to rest.
    for (const output of ["www", "apps/web/www/dev"]) {
      await put(`${output}/build-manifest.json`, "{}");
      await put(`${output}/static/chunks/main.js`, `ss({ md: "from-static" })`);
      await put(`${output}/server/app/page.js`, `ss({ md: "from-server" })`);
      await put(`${output}/postcss.js`, `ss({ md: "from-the-top" })`);
    }
    await put("app/page.tsx", `ss({ md: "p-4" })`);
    expect((await collect({ roots: [dir] })).classes).toEqual(["md:p-4"]);
  });

  it("is told by all three of the things in it, since each is an ordinary name", async () => {
    await put("api/server/a.ts", `ss({ md: "p-1" })`);
    await put("api/static/b.ts", `ss({ md: "p-2" })`);
    await put("web/build-manifest.json", "{}");
    await put("web/server/c.ts", `ss({ md: "p-3" })`);
    expect((await collect({ roots: [dir] })).classes).toEqual(["md:p-1", "md:p-2", "md:p-3"]);
  });
});

describe("the folders to watch for new files", () => {
  const put = async (...paths: string[]): Promise<void> => {
    for (const path of paths) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), "");
    }
  };
  /** By paths in the project, `.` for its own folder. */
  const folders = async (roots: string[] = ["."], ignore?: string[]): Promise<string[]> => {
    clearCache();
    const found = await collect({ roots: roots.map((root) => join(dir, root)), ignore });
    return found.folders.map((path) => relative(dir, path).split(sep).join("/") || ".");
  };

  it("are the project's, and not the one that node_modules is in", async () => {
    await put("package.json", "src/ui/a.tsx", "widgets/b.tsx", "public/logo.svg", "page.tsx");
    expect(await folders()).toEqual(["."]);
    for (const other of ["node_modules/x/i.js", ".next/a.js", "dist/a.js", ".cache/a.js"]) {
      await put(other);
      expect(await folders()).toEqual(["public", "src", "widgets"]);
      await rm(join(dir, other.split("/")[0] as string), { recursive: true });
    }
    await put("www/build-manifest.json", "www/server/a.js", "www/static/a.js");
    expect(await folders()).toEqual(["public", "src", "widgets"]);
  });

  it("go as far down as it takes to leave out what the scan passes over", async () => {
    await put("node_modules/x/i.js", "src/a.tsx", "src/gen/b.tsx", "src/ui/c.tsx");
    await put("packages/ui/package.json", "packages/ui/dist/d.js", "packages/ui/src/e.tsx");
    await put("packages/core/f.ts");
    expect(await folders()).toEqual(["packages/core", "packages/ui/src", "src"]);
    expect(await folders(["."], ["gen"])).toEqual(["packages/core", "packages/ui/src", "src/ui"]);
  });

  it("are the content roots, once each, and one that is still to be made", async () => {
    await put("node_modules/x/i.js", "src/ui/a.tsx", "widgets/b.tsx");
    expect(await folders(["src", "later"])).toEqual(["later", "src"]);
    expect(await folders(["src", "src/ui", "."])).toEqual(["src", "widgets"]);
  });

  it("are none for a root that is a file", async () => {
    await put("src/a.tsx");
    expect(await folders(["src/a.tsx"])).toEqual([]);
  });

  it("have the one that a link leads to by its own name, which a watcher may not go into", async () => {
    await put("node_modules/x/i.js", "app/src/a.tsx", "shared/ui/b.tsx", "pkg/lib/c.tsx");
    await put("pkg/node_modules/x/i.js");
    await symlink(join(dir, "shared"), join(dir, "app", "src", "shared"), "junction");
    await symlink(join(dir, "pkg"), join(dir, "app", "src", "pkg"), "junction");
    expect(await folders(["app"])).toEqual(["app", "app/src/pkg/lib", "app/src/shared"]);
  });
});

describe("askedIn", () => {
  it("tells which paths each file asks for, and of no file that asks for none", async () => {
    const asks = `import a from "react";\nimport b from "./b";\nimport c from "@/ui/c";`;
    await writeFile(join(dir, "a.tsx"), asks);
    await writeFile(join(dir, "b.tsx"), `import "react";`);
    const scan = await collect({ roots: [dir] });
    expect(askedIn(scan)).toEqual([[join(dir, "a.tsx"), ["./b", "@/ui/c"]]]);
  });
});

describe("listFiles", () => {
  it("lists what a scan reads, and nothing it would pass over", async () => {
    for (const path of ["src/a.tsx", "src/b.css", "src/old/c.tsx", "node_modules/x/d.tsx"]) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), "");
    }
    const options = { roots: [dir, join(dir, "src")], ignore: ["old"] };
    expect(await listFiles(options)).toEqual([join(dir, "src", "a.tsx")]);
    expect(await listFiles(options)).toEqual((await collect(options)).files);
    expect(await listFiles({ ...options, extensions: ["css"] })).toEqual([
      join(dir, "src", "b.css"),
    ]);
  });
});

describe("namesIn", () => {
  it("tells what the files of a scan name, and others", async () => {
    await writeFile(join(dir, "a.tsx"), `import "./b";`);
    await writeFile(join(dir, "index.html"), `<!doctype html><script src="./a.tsx"></script>`);
    const [a, page] = [join(dir, "a.tsx"), join(dir, "index.html")];
    const names = async () => {
      const scan = await collect({ roots: [dir], extensions: ["tsx"] });
      return [...(await namesIn(scan, [page]))].map(([file, { modules }]) => [file, modules]);
    };
    expect(await names()).toEqual([
      [a, ["./b"]],
      [page, ["./a.tsx"]],
    ]);
    // Read once for it, and again after a change.
    await writeFile(a, `import "./another";`);
    await writeFile(page, "<!doctype html>");
    expect(await names()).toEqual([
      [a, ["./another"]],
      [page, []],
    ]);
  });

  it("says nothing of a file that has gone since", async () => {
    await writeFile(join(dir, "a.tsx"), `import "./b";`);
    const scan = await collect({ roots: [dir] });
    await rm(join(dir, "a.tsx"));
    const gone = join(dir, "gone.html");
    const found = await namesIn(scan, [gone]);
    expect([...found.values()].map(({ modules }) => modules)).toEqual([[], []]);
  });
});

describe("dead-class under a merge the project configures", () => {
  const hero = `import { ss } from "tailess";\nexport const h = ss({ md: "text-hero text-white" });\n`;

  it("is reported with the default merge", async () => {
    await writeFile(join(dir, "Hero.tsx"), hero);
    const { diagnostics } = await collect({ roots: [dir] });
    expect(diagnostics.map((d) => d.kind)).toEqual(["dead-class"]);
  });

  it("is not reported when any file configures its own", async () => {
    // The README's own extendTailwindMerge recipe keeps both classes at runtime, and the
    // check — which can only run the default merge — called one dead and failed --strict.
    await writeFile(join(dir, "Hero.tsx"), hero);
    await writeFile(
      join(dir, "main.ts"),
      `import { configure } from "tailess";\nimport { extendTailwindMerge } from "tailwind-merge";\nconfigure({\n  merge: extendTailwindMerge({ extend: { classGroups: { "font-size": ["text-hero"] } } }),\n});\n`,
    );
    const { diagnostics } = await collect({ roots: [dir] });
    expect(diagnostics.filter((d) => d.kind === "dead-class")).toEqual([]);
  });

  it("still is when configure() sets something else", async () => {
    await writeFile(join(dir, "Hero.tsx"), hero);
    await writeFile(
      join(dir, "main.ts"),
      `import { configure } from "tailess";\nconfigure({ keys: ["hocus"] });\n// merge: someday\n`,
    );
    const { diagnostics } = await collect({ roots: [dir] });
    expect(diagnostics.map((d) => d.kind)).toEqual(["dead-class"]);
  });

  it("is not reported for a merge handed over shorthand, or as a method", async () => {
    // `configure({ merge })` is how a merge built a line earlier is usually handed over.
    // The check looked for `merge:` and read it as none, failing --strict on working code.
    for (const call of [
      "const merge = extendTailwindMerge({});\nconfigure({ merge });",
      "const merge = extendTailwindMerge({});\nconfigure({ onWarn: console.warn, merge, });",
      "configure({ merge(classes) { return classes; } });",
    ]) {
      clearCache();
      await writeFile(join(dir, "Hero.tsx"), hero);
      await writeFile(
        join(dir, "main.ts"),
        `import { configure } from "tailess";\nimport { extendTailwindMerge } from "tailwind-merge";\n${call}\n`,
      );
      const { diagnostics, ownMerge } = await collect({ roots: [dir] });
      expect([call, diagnostics.map((d) => d.kind), ownMerge]).toEqual([call, [], true]);
    }
  });

  it("is still reported when the merge nearby is some other object's", async () => {
    // A lodash `merge(a, b)` under a configure() that sets no merge is not one.
    await writeFile(join(dir, "Hero.tsx"), hero);
    await writeFile(
      join(dir, "main.ts"),
      `import { configure } from "tailess";\nimport merge from "lodash/merge";\nconfigure({ keys: ["hocus"] });\nexport const options = merge({}, { a: 1 });\nexport const pick = { merge, other: 1 };\n`,
    );
    const { diagnostics, ownMerge } = await collect({ roots: [dir] });
    expect(diagnostics.map((d) => d.kind)).toEqual(["dead-class"]);
    expect(ownMerge).toBe(false);
  });
});

describe("keys the project declares", () => {
  it("gathers them from every file, sorted", async () => {
    await writeFile(
      join(dir, "tailess.d.ts"),
      [
        "export {};",
        `declare module "tailess" {`,
        `  interface CustomKeys { "sidebar-open": true }`,
        "}",
      ].join("\n"),
    );
    await writeFile(
      join(dir, "setup.ts"),
      [`import { configure } from "tailess";`, `configure({ keys: ["3xl"] });`].join("\n"),
    );
    expect((await collect({ roots: [dir] })).keys).toEqual(["3xl", "sidebar-open"]);
  });

  it("is empty for a project that declares none", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    expect((await collect({ roots: [dir] })).keys).toEqual([]);
  });
});

describe("whether the app configures what renders", () => {
  const call = (settings: string) =>
    [`import { configure } from "tailess";`, `configure(${settings});`].join("\n");

  it("is true when an app file sets keys or a merge", async () => {
    await writeFile(join(dir, "tailess.setup.ts"), call(`{ keys: ["3xl"] }`));
    expect((await collect({ roots: [dir] })).configures).toBe(true);
  });

  it("leaves out tests, stories and test setup, which never run in the app", async () => {
    // A test that configures a merge to assert on it says nothing about the app's pages.
    const merge = call("{ merge: (classes) => classes }");
    await mkdir(join(dir, "__tests__"), { recursive: true });
    await writeFile(join(dir, "Button.test.tsx"), merge);
    await writeFile(join(dir, "Button.stories.tsx"), merge);
    await writeFile(join(dir, "vitest.setup.ts"), merge);
    await writeFile(join(dir, "__tests__", "merge.ts"), merge);
    expect((await collect({ roots: [dir] })).configures).toBe(false);
  });

  it("is false for onWarn alone, which no render depends on", async () => {
    await writeFile(join(dir, "dev.ts"), call("{ onWarn: () => {} }"));
    expect((await collect({ roots: [dir] })).configures).toBe(false);
  });

  it("is true for a prefix", async () => {
    await writeFile(join(dir, "tailess.setup.ts"), call(`{ prefix: "tw" }`));
    expect((await collect({ roots: [dir] })).configures).toBe(true);
  });
});

describe("a Tailwind prefix the project configures", () => {
  const call = (settings: string) =>
    [`import { configure } from "tailess";`, `configure(${settings});`].join("\n");

  it("goes first in every class, as the runtime puts it", async () => {
    await writeFile(join(dir, "setup.ts"), call(`{ prefix: "tw" }`));
    await writeFile(
      join(dir, "a.tsx"),
      `ss({ base: "tw:flex", md: "tw:p-4", lg: on("hover", "tw:underline") })`,
    );
    const result = await collect({ roots: [dir], provenance: true });
    expect(result.prefixes).toEqual(["tw"]);
    // The scanner over-approximates — `on`'s arguments read as classes too — so what is
    // pinned is what the runtime builds, and that no class keeps the prefix behind a variant.
    expect(result.classes).toEqual(expect.arrayContaining(["tw:lg:hover:underline", "tw:md:p-4"]));
    expect(result.classes.filter((cls) => cls.includes(":tw:"))).toEqual([]);
    // `check` names the file a broken class came from by the class as it is checked.
    expect(result.sources?.get("tw:md:p-4")).toEqual([join(dir, "a.tsx")]);
  });

  it("counts wherever it is called, Storybook's preview included", async () => {
    // A design system whose only page is Storybook configures it there, and the classes
    // its stories build are put together by that call.
    await mkdir(join(dir, ".storybook"), { recursive: true });
    await writeFile(join(dir, ".storybook", "preview.ts"), call(`{ prefix: "ui" }`));
    await writeFile(join(dir, "a.tsx"), `ss({ md: "ui:p-4" })`);
    const result = await collect({ roots: [dir] });
    expect(result.prefixes).toEqual(["ui"]);
    expect(result.classes).toEqual(["ui:md:p-4"]);
  });

  it("changes nothing for a project with none", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "tw:p-4" })`);
    const result = await collect({ roots: [dir] });
    expect(result.prefixes).toEqual([]);
    expect(result.classes).toEqual(["md:tw:p-4"]);
  });
});

describe("the per-file cache", () => {
  it("rereads a same-size edit that kept its mtime", async () => {
    // NTFS left most back-to-back rewrites with the same mtime, and FAT's is 2 s: a
    // same-length edit then kept the old classes until the dev server restarted.
    // Pinned to a whole second, so both writes carry exactly the same mtime.
    const tick = new Date(Math.floor(Date.now() / 1000) * 1000);
    const file = join(dir, "a.tsx");
    await writeFile(file, `ss({ md: "p-4" })`);
    await utimes(file, tick, tick);
    expect((await collect({ roots: [dir] })).classes).toEqual(["md:p-4"]);
    await writeFile(file, `ss({ lg: "p-4" })`);
    await utimes(file, tick, tick);
    expect((await stat(file)).mtimeMs).toBe(tick.getTime());
    expect((await collect({ roots: [dir] })).classes).toEqual(["lg:p-4"]);
  });

  it("still trusts a file that has not changed for a while", async () => {
    const file = join(dir, "a.tsx");
    await writeFile(file, `ss({ md: "p-4" })`);
    const old = new Date(Date.now() - 60_000);
    await utimes(file, old, old);
    expect((await collect({ roots: [dir] })).classes).toEqual(["md:p-4"]);
    // What matters is that it is not read again: an unchanged file costs one `stat`. So
    // change the bytes behind the cache's back — same size, same old mtime — and the
    // trusted entry must still answer. Compared by value, as this test used to, a cache
    // that never hit passed while every rescan re-read every file.
    await writeFile(file, `ss({ lg: "p-4" })`);
    await utimes(file, old, old);
    expect((await collect({ roots: [dir] })).classes).toEqual(["md:p-4"]);
  });
});
