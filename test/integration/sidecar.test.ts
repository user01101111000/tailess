import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Reach } from "../../src/integration/reach.js";
import {
  carriesList,
  createSidecar,
  importSpecifier,
  type Scan,
  sidecarScope,
} from "../../src/integration/sidecar.js";

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-sidecar-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Class list of a given size, so each refresh writes visibly different content. */
const listOf = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `md:${tag}-${i}`);

describe("sidecar", () => {
  it("writes the candidate list and reports the change", async () => {
    const sidecar = createSidecar(dir);
    const first = await sidecar.refresh(["md:flex"]);

    expect(first.changed).toBe(true);
    const written = await readFile(sidecar.path, "utf8");
    expect(written).toBe(first.css);
    expect(written).toContain("@source inline(");
    expect(written).toMatch(/--tailess:\s*1/);
  });

  it("skips the write when the list has not changed", async () => {
    const sidecar = createSidecar(dir);
    await sidecar.refresh(["md:flex"]);
    expect((await sidecar.refresh(["md:flex"])).changed).toBe(false);
    expect((await sidecar.refresh(["md:flex", "lg:grid"])).changed).toBe(true);
  });

  it("marks an app that configures what renders, and rewrites when that changes", async () => {
    const sidecar = createSidecar(dir);
    await sidecar.refresh(["md:flex"]);
    expect((await sidecar.refresh(["md:flex"], { configures: true })).changed).toBe(true);
    expect(await readFile(sidecar.path, "utf8")).toContain("--tailess-configure:1");
    expect((await sidecar.refresh(["md:flex"], { configures: true })).changed).toBe(false);
  });

  it("rewrites when the file disappeared behind our back", async () => {
    // `vite --force` and clean scripts wipe the cache directory.
    const sidecar = createSidecar(dir);
    await sidecar.refresh(["md:flex"]);
    await rm(sidecar.path);
    expect((await sidecar.refresh(["md:flex"])).changed).toBe(true);
    expect(await readFile(sidecar.path, "utf8")).toContain("md:flex");
  });

  it("rewrites when another writer replaced the file", async () => {
    // Two instances pointed at one cache: the second's list stood, and the first's
    // rebuild trusted its own memory of having written, so its classes never came back.
    const first = createSidecar(dir);
    const second = createSidecar(dir);
    await first.refresh(["md:flex"]);
    await second.refresh(["lg:grid"]);
    expect((await first.refresh(["md:flex"])).changed).toBe(true);
    expect(await readFile(first.path, "utf8")).toContain("md:flex");
  });

  it("leaves a file that already holds the list alone, even from a new instance", async () => {
    // postcss-cli reloads the config for every rebuild, and postcss-loader re-evaluates it
    // per build, so each rebuild gets a fresh plugin — and a fresh sidecar. Rewriting
    // identical bytes bumped the mtime of a file Tailwind reported as a dependency, the
    // watcher saw a change, and the next rebuild did it again: forever, about 12 a second.
    const first = createSidecar(dir);
    await first.refresh(["md:flex"]);
    const before = (await stat(first.path)).mtimeMs;
    await new Promise((settle) => setTimeout(settle, 30));

    const second = createSidecar(dir);
    expect((await second.refresh(["md:flex"])).changed).toBe(false);
    expect((await stat(second.path)).mtimeMs).toBe(before);
    expect((await second.refresh(["md:flex", "lg:grid"])).changed).toBe(true);
  });

  it("puts a scoped sidecar in a directory of its own, under the same file name", () => {
    expect(createSidecar(dir, "abc").path).toBe(join(dir, "tailess", "abc", "tailess.css"));
    expect(createSidecar(dir).path).toBe(join(dir, "tailess", "tailess.css"));
  });

  it("knows its own file by the path it wrote and by the real one, and no other", async () => {
    // A resolver that follows links, as Tailwind's does, names the file by its real path.
    await mkdir(join(dir, "real"));
    await symlink(join(dir, "real"), join(dir, "link"), "junction");
    const sidecar = createSidecar(join(dir, "link"), "abc");
    const real = join(await realpath(dir), "real", "tailess", "abc", "tailess.css");
    expect(sidecar.isAt(sidecar.path)).toBe(true);
    await sidecar.refresh(["md:flex"]);
    expect(sidecar.isAt(sidecar.path)).toBe(true);
    expect(sidecar.isAt(real)).toBe(true);
    expect(sidecar.isAt(join(dir, "real", "tailess", "tailess.css"))).toBe(false);
    expect(sidecar.isAt(join(dir, "app.css"))).toBe(false);
    if (process.platform === "win32") expect(sidecar.isAt(real.toLowerCase())).toBe(true);
  });

  it("never leaves a half-written file when refreshes overlap", async () => {
    // A build transforms several stylesheets at once and a watcher tick can land
    // mid-transform, so refresh() gets called concurrently with different lists.
    // Unserialized, two writes to one path interleave into a file that is neither.
    const sidecar = createSidecar(dir);
    const lists = [
      listOf(400, "a"),
      listOf(20, "b"),
      listOf(900, "c"),
      listOf(5, "d"),
      listOf(1200, "e"),
    ];

    const results = await Promise.all(lists.map((list) => sidecar.refresh(list)));

    // Whatever landed last, the file must be exactly one of the preludes we asked
    // for — complete, not a blend of two.
    const onDisk = await readFile(sidecar.path, "utf8");
    expect(results.map((r) => r.css)).toContain(onDisk);

    // And the serialized order means the final write is the final request.
    expect(onDisk).toBe(results.at(-1)?.css);
  });

  it("leaves no temporary files behind", async () => {
    const sidecar = createSidecar(dir);
    await Promise.all([
      sidecar.refresh(listOf(50, "a")),
      sidecar.refresh(listOf(60, "b")),
      sidecar.refresh(listOf(70, "c")),
    ]);
    const entries = await readdir(join(dir, "tailess"));
    expect(entries).toEqual(["tailess.css"]);
  });

  it.runIf(process.platform === "win32")("waits for whoever has the file open", async () => {
    // Windows refuses to replace a file that Tailwind, an editor or a virus scanner reads.
    // Giving up inlined the list, and `@tailwindcss/vite` reads one there once.
    const sidecar = createSidecar(dir);
    await sidecar.refresh(["md:flex"]);
    const held = await open(sidecar.path);
    const letGo = new Promise((due) => setTimeout(due, 250)).then(() => held.close());
    await expect(sidecar.refresh(["lg:grid"])).resolves.toMatchObject({ changed: true });
    await letGo;
    expect(await readFile(sidecar.path, "utf8")).toContain("lg:grid");
  });

  it("gives up in the end, and leaves nothing of its own behind", async () => {
    // A folder in the file's place refuses it for good, on Windows as a file in use does.
    const sidecar = createSidecar(dir);
    await mkdir(sidecar.path, { recursive: true });
    await expect(sidecar.refresh(["md:flex"])).rejects.toThrow(/rename/);
    expect(await readdir(dirname(sidecar.path))).toEqual(["tailess.css"]);
  });

  it("keeps serving later refreshes after one fails", async () => {
    const sidecar = createSidecar(join(dir, "nested"));
    await sidecar.refresh(["md:flex"]);
    // Replace the directory with a file so the next write cannot succeed.
    await rm(join(dir, "nested"), { recursive: true });
    await writeFile(join(dir, "nested"), "x");

    await expect(sidecar.refresh(["lg:grid"])).rejects.toThrow();

    // The queue must not be left rejected — a later refresh still runs.
    await rm(join(dir, "nested"));
    await expect(sidecar.refresh(["xl:block"])).resolves.toMatchObject({ changed: true });
  });
});

describe("importSpecifier", () => {
  it("always produces a relative specifier a CSS @import will resolve", () => {
    // A bare-looking path like `.cache/x.css` would be looked up in node_modules.
    expect(importSpecifier(join(dir, "app.css"), join(dir, ".cache", "x.css"))).toBe(
      "./.cache/x.css",
    );
    expect(importSpecifier(join(dir, "a", "app.css"), join(dir, "x.css"))).toBe("../x.css");
  });

  it("returns null when there is no path to express", () => {
    expect(importSpecifier(join(dir, "app.css"), dir)).toBeNull();
  });

  it.runIf(process.platform === "win32")("goes by the full path to another drive", () => {
    // No relative path leads there, and `relative` gives back an absolute one.
    expect(importSpecifier("C:\\app\\src\\app.css", "D:\\a cache\\tailess.css")).toBe(
      "D:/a cache/tailess.css",
    );
    // A network share would begin with `//`, which Tailwind does not resolve.
    expect(importSpecifier("C:\\app\\app.css", "\\\\host\\share\\tailess.css")).toBeNull();
    expect(importSpecifier("\\\\host\\share\\app\\app.css", "\\\\host\\share\\x.css")).toBe(
      "../x.css",
    );
  });
});

describe("sidecarScope", () => {
  // Two instances may share a file only when they scan the same thing: the list depends on
  // the roots, the extensions and the ignore list, and on the files that a stylesheet names.
  const app = (name: string) => join(dir, "apps", name);
  const scoped = /^[0-9a-f]{10}$/;

  it("keeps the plain path for a root in the cache it implies, scanned by default", () => {
    expect(sidecarScope(join(dir, "node_modules", ".vite"), ".vite", { roots: [dir] })).toBe(
      undefined,
    );
    expect(sidecarScope(join(dir, "node_modules", ".cache"), ".cache", { roots: [dir] })).toBe(
      undefined,
    );
    // The same directory, however it is spelled.
    expect(
      sidecarScope(`${dir}/node_modules/./.vite/`, ".vite", { roots: [`${dir}/`] }),
    ).toBeUndefined();
  });

  it.runIf(process.platform === "win32")("reads that cache without regard to case", () => {
    expect(
      sidecarScope(join(dir, "NODE_MODULES", ".VITE"), ".vite", { roots: [dir] }),
    ).toBeUndefined();
  });

  it("gives two roots that share a cache a file each", () => {
    // Vite gives every root under one package.json `<package>/node_modules/.vite`, and a
    // monorepo can point every app's PostCSS plugin at one `cacheDir`.
    for (const [cache, own] of [
      [join(dir, "node_modules", ".vite"), ".vite"],
      [join(dir, "shared"), ".cache"],
    ] as const) {
      const a = sidecarScope(cache, own, { roots: [app("a")] });
      const b = sidecarScope(cache, own, { roots: [app("b")] });
      expect(a).toMatch(scoped);
      expect(b).toMatch(scoped);
      expect(a).not.toBe(b);
      // Another instance scanning A's root shares A's file, which is right: same list.
      expect(sidecarScope(cache, own, { roots: [app("a")] })).toBe(a);
    }
  });

  it("gives a scan narrowed by extensions or ignore a file of its own, even in that cache", () => {
    const cache = join(dir, "node_modules", ".cache");
    const tsx = sidecarScope(cache, ".cache", { roots: [dir], extensions: ["tsx"] });
    const stories = sidecarScope(cache, ".cache", { roots: [dir], ignore: ["stories"] });
    expect(tsx).toMatch(scoped);
    expect(stories).toMatch(scoped);
    expect(tsx).not.toBe(stories);
    expect(sidecarScope(cache, ".cache", { roots: [dir, app("a")] })).toMatch(scoped);
  });

  it("does not take another integration's cache for the root's own", () => {
    // The Vite plugin pointed at `.cache`, or the PostCSS plugin at `.vite`, scopes.
    expect(sidecarScope(join(dir, "node_modules", ".cache"), ".vite", { roots: [dir] })).toMatch(
      scoped,
    );
  });

  it("reads extensions and ignore as the scan does, so the same scan shares a file", () => {
    const scope = (scan: Partial<Scan>) =>
      sidecarScope(join(dir, "cache"), ".cache", { roots: [dir], ...scan });
    expect(scope({ extensions: [".TSX", "ts"] })).toBe(scope({ extensions: ["ts", "tsx"] }));
    expect(scope({ ignore: ["b", "a"] })).toBe(scope({ ignore: ["a", "b"] }));
    expect(sidecarScope(join(dir, "cache"), ".cache", { roots: ["src"] })).toBe(
      sidecarScope(join(dir, "cache"), ".cache", { roots: [join(process.cwd(), "src")] }),
    );
  });
});

describe("sidecarScope, for a stylesheet", () => {
  const cache = () => join(dir, "node_modules", ".vite");
  const scope = (name: string, reach: Partial<Reach> | undefined) =>
    sidecarScope(
      cache(),
      ".vite",
      { roots: [dir] },
      {
        file: join(dir, name),
        reach: reach && { all: false, in: [], out: [], ...reach },
        imports: [],
      },
    );

  it("gives one that names its files a file of its own", () => {
    const site = scope("site.css", { in: [join(dir, "site")] });
    const admin = scope("admin.css", { in: [join(dir, "admin")] });
    expect(site).toMatch(/^[0-9a-f]{10}$/);
    expect(admin).toMatch(/^[0-9a-f]{10}$/);
    expect(site).not.toBe(admin);
    // Two that name the same don't need the same, being on pages of their own.
    expect(scope("other.css", { in: [join(dir, "site")] })).not.toBe(site);
    expect(scope("site.css", { in: [join(dir, "site")] })).toBe(site);
    expect(scope("site.css", { all: true, out: [join(dir, "admin")] })).toMatch(/^[0-9a-f]{10}$/);
    // A component can have a `<style>` block for each.
    expect(scope("App.vue", { in: [join(dir, "site")] })).not.toBe(
      scope("App.vue", { in: [join(dir, "admin")] }),
    );
  });

  it("keeps the plain path for one that needs every class", () => {
    expect(scope("app.css", { all: true })).toBeUndefined();
    expect(scope("app.css", undefined)).toBeUndefined();
  });
});

describe("carriesList", () => {
  // How `tailess/postcss` knows `tailess/vite` got to a stylesheet first: Vite runs PostCSS
  // after every `pre` transform, so the Vite plugin's injection is in the text it hands over.
  const from = () => join(dir, "src", "app.css");
  const injected = (sidecar: { path: string }) =>
    `@import "tailwindcss";\n@import "${importSpecifier(from(), sidecar.path)}";\n.card{color:red}`;

  it("finds an @import of a sidecar this process writes", () => {
    const sidecar = createSidecar(join(dir, ".vite"));
    expect(carriesList(injected(sidecar), from())).toBe(true);
    const specifier = importSpecifier(from(), sidecar.path);
    expect(carriesList(`@import url('${specifier}');`, from())).toBe(true);
  });

  it.runIf(process.platform === "win32")("finds one on another drive", () => {
    const entry = "C:/site/src/app.css";
    const { path } = createSidecar("D:/a cache");
    expect(carriesList(`@import "${importSpecifier(entry, path)}";`, entry)).toBe(true);
    expect(carriesList('@import "D:/other/tailess/tailess.css";', entry)).toBe(false);
  });

  it("finds the list inlined where that import would be", () => {
    // The Vite plugin's fallback when the sidecar cannot be written or addressed.
    expect(
      carriesList(`@import "tailwindcss";\n:root{--tailess:1}\n@source inline("md:p-4");`, from()),
    ).toBe(true);
    expect(
      carriesList(`@import "tailwindcss";\n:root{--tailess:1;--tailess-configure:1}\n`, undefined),
    ).toBe(true);
  });

  it("does not take a file of the same name that no integration here writes", () => {
    // A `tailess.css` of the project's own, or one a `tailess emit` in another process
    // keeps: only a list a plugin in this process keeps fresh lets the other go quiet.
    expect(
      carriesList(`@import "./tailess/tailess.css";`, join(dir, "unregistered", "app.css")),
    ).toBe(false);
  });

  it("does not take a sidecar resolved from somewhere else, or with no file to resolve from", () => {
    const sidecar = createSidecar(join(dir, ".vite"));
    const specifier = importSpecifier(from(), sidecar.path) as string;
    expect(carriesList(`@import "${specifier}";`, join(dir, "other", "deeper", "app.css"))).toBe(
      false,
    );
    expect(carriesList(`@import "${specifier}";`, undefined)).toBe(false);
  });

  it("reads only the leading statements, where an injection goes", () => {
    // CSS ignores an @import after a rule, and a marker past the first rule is the
    // stylesheet's own business.
    const sidecar = createSidecar(join(dir, ".vite"));
    const specifier = importSpecifier(from(), sidecar.path) as string;
    expect(carriesList(`.card{color:red}\n@import "${specifier}";`, from())).toBe(false);
    expect(carriesList(`@import "tailwindcss";\n.a{}\n:root{--tailess:1}`, from())).toBe(false);
    expect(carriesList(`@import "tailwindcss";`, from())).toBe(false);
    expect(carriesList("", from())).toBe(false);
  });

  it("counts an import only among the stylesheet's own imports, where postcss-import keeps it", () => {
    // After `@custom-variant`, `@plugin` or `@source`, Vite's postcss-import deletes the
    // import, so no list arrives however the text reads.
    const sidecar = createSidecar(join(dir, ".vite"));
    const specifier = importSpecifier(from(), sidecar.path) as string;
    for (const statement of [
      "@custom-variant dark (&:is(.dark *));",
      '@plugin "@tailwindcss/typography";',
      '@source "../ui";',
    ]) {
      expect(
        carriesList(`@import "tailwindcss";\n${statement}\n@import "${specifier}";`, from()),
        statement,
      ).toBe(false);
      expect(
        carriesList(`@import "tailwindcss";\n@import "${specifier}";\n${statement}`, from()),
        statement,
      ).toBe(true);
    }
    expect(carriesList(`@charset "utf-8";\n@layer a, b;\n@import "${specifier}";`, from())).toBe(
      true,
    );
  });
});
