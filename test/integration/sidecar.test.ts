import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { carriesList, createSidecar, importSpecifier } from "../../src/integration/sidecar.js";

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
    // Both the "target is the containing directory itself" case and the one that
    // motivated the guard: two absolute paths on different Windows volumes, where
    // `relative` gives back an absolute path rather than a relative one.
    expect(importSpecifier(join(dir, "app.css"), dir)).toBeNull();
    expect(win32.relative(win32.dirname("C:\\a\\app.css"), "D:\\cache\\x.css")).toBe(
      "D:\\cache\\x.css",
    );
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
