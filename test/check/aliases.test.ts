import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aliasesIn, lostNotes } from "../../src/check/aliases.js";

/**
 * What an alias in a stylesheet means, told by the project's files alone. The shapes are those of
 * public projects. The silent half matters more here: a wrong answer has `check` compile some
 * other theme, and pass or fail a build it knows nothing of.
 */

const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return { ...os, homedir: () => home.dir || os.homedir() };
});

let dir = "";

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "tailess-aliases-")));
});

afterEach(async () => {
  home.dir = "";
  await rm(dir, { recursive: true, force: true });
});

/** Writes empty files, or `{}` for JSON, in a repository with a `package.json` at the top. */
async function project(...files: string[]): Promise<void> {
  await mkdir(join(dir, ".git"));
  for (const file of ["package.json", ...files]) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), file.endsWith(".json") ? "{}" : "");
  }
}

const shown = (path: string): string => relative(dir, path).split(sep).join("/");

interface Asked {
  importer?: string;
  entry?: string;
  cwd?: string;
  kind?: "from" | "moduleFrom";
}

/** The file that `specifier` in `importer` is taken for, or the files it may mean. */
async function meant(
  specifier: string,
  { importer = "src/app.css", entry, cwd = "", kind = "from" }: Asked = {},
): Promise<string | string[] | undefined> {
  const aliases = aliasesIn(join(dir, cwd));
  const resolve = aliases[kind](join(dir, entry ?? importer));
  const file = await resolve(specifier, join(dir, importer));
  const [lost] = aliases.lost;
  if (file === undefined) return lost?.fits.map(shown).sort();
  expect(lost).toBeUndefined();
  return shown(file);
}

describe("an alias is taken for the file its path names", () => {
  it("in the folder of the package, or in one right in it", async () => {
    await project(
      "src/theme.css",
      "src/styles/theme.css",
      "src/lib/theme.css",
      "app/assets/css/main.css",
      "tokens.css",
    );
    for (const [specifier, file] of [
      ["@/theme.css", "src/theme.css"],
      ["~/theme", "src/theme.css"],
      ["/src/theme.css", "src/theme.css"],
      ["@/styles/theme.css", "src/styles/theme.css"],
      ["@styles/theme.css", "src/styles/theme.css"],
      ["#styles/theme", "src/styles/theme.css"],
      ["$lib/theme.css", "src/lib/theme.css"],
      ["~~/app/assets/css/main.css", "app/assets/css/main.css"],
      ["~/assets/css/main.css", "app/assets/css/main.css"],
      ["@theme", "src/theme.css"],
      ["@/../tokens.css", "tokens.css"],
    ] as const) {
      expect(await meant(specifier), specifier).toBe(file);
    }
  });

  it("further down, by a path of two names at least", async () => {
    await project("packages/web/client/styles/theme.css", "packages/web/client/theme.css");
    const importer = "packages/web/client/app.css";
    expect(await meant("@/styles/theme.css", { importer })).toBe(
      "packages/web/client/styles/theme.css",
    );
    // Any folder can have a file called so.
    expect(await meant("@/theme.css", { importer })).toEqual([]);
  });

  it("in another package of the monorepo", async () => {
    await project(
      "apps/web/package.json",
      "apps/web/styles/globals.css",
      "packages/ui/package.json",
      "packages/ui/src/styles/globals.css",
      "packages/ui/src/theme.css",
      "packages/ui/src/shared/tokens.css",
      "packages/design/css/brand.css",
    );
    const importer = "apps/web/styles/app.css";
    for (const [specifier, file] of [
      ["@/shared/tokens.css", "packages/ui/src/shared/tokens.css"],
      // In a folder called as the alias is, though the app has its own under the same path.
      ["@ui/styles/globals.css", "packages/ui/src/styles/globals.css"],
      ["@ui/theme.css", "packages/ui/src/theme.css"],
      // Nothing is called `acme`.
      ["@acme/css/brand.css", "packages/design/css/brand.css"],
    ] as const) {
      expect(await meant(specifier, { importer }), specifier).toBe(file);
    }
  });

  it("in the folder its whole path names, before any other called as the alias is", async () => {
    await project(
      "web/package.json",
      "libs/ui/styles/globals.css",
      "packages/ui/src/styles/globals.css",
    );
    const importer = "web/src/app.css";
    expect(await meant("@ui/styles/globals.css", { importer })).toBe("libs/ui/styles/globals.css");
  });

  it("in the package the stylesheet is of before that of the app", async () => {
    await project(
      "apps/web/package.json",
      "apps/web/src/theme.css",
      "apps/web/src/fonts.css",
      "packages/ui/package.json",
      "packages/ui/src/theme.css",
    );
    const from = { importer: "packages/ui/src/index.css", entry: "apps/web/src/app.css" };
    expect(await meant("@/theme.css", from)).toBe("packages/ui/src/theme.css");
    expect(await meant("@/fonts.css", from)).toBe("apps/web/src/fonts.css");
  });

  it("and the module of a @plugin or a @config the same way", async () => {
    await project(
      "tailwind.config.js",
      "src/lib/hero.ts",
      "src/lib/hero.css",
      "node_modules/daisyui/package.json",
    );
    const from = { kind: "moduleFrom" as const };
    expect(await meant("@/lib/hero.ts", from)).toBe("src/lib/hero.ts");
    expect(await meant("@/lib/hero", from)).toBe("src/lib/hero.ts");
    expect(await meant("@/../tailwind.config.js", from)).toBe("tailwind.config.js");
    expect(await meant("daisyui/theme", from)).toBeUndefined();
    expect(await meant("node:path", from)).toBeUndefined();
    expect(await meant("@tailwindcss/typography", from)).toEqual([]);
  });

  it("and what Nuxt writes for the app from there", async () => {
    // Nuxt UI's own stylesheet starts with `@import "#build/ui.css"`.
    const ui = "web/node_modules/@nuxt/ui";
    await project("web/package.json", "web/.nuxt/ui.css", `${ui}/package.json`, "ui.css");
    const from = { importer: `${ui}/dist/index.css`, entry: "web/app/main.css" };
    expect(await meant("#build/ui.css", from)).toBe("web/.nuxt/ui.css");
    // Its latest versions have a copy for whoever has no Nuxt. The app's own is what it builds with.
    await writeFile(join(dir, ui, "package.json"), '{ "imports": { "#build/*": "./*" } }');
    await writeFile(join(dir, ui, "ui.css"), "");
    expect(await meant("#build/ui.css", from)).toBe("web/.nuxt/ui.css");
    await rm(join(dir, "web", ".nuxt"), { recursive: true });
    expect(await meant("#build/ui.css", from)).toBeUndefined();
  });
});

describe("an alias is left alone", () => {
  it("where a file or a package is called so", async () => {
    await project(
      "src/theme.css",
      "src/styles/theme.css",
      "src/ui/theme.css",
      "lib/styles/theme.css",
      "node_modules/@styles/theme.css/package.json",
      "node_modules/tw-animate-css/package.json",
    );
    await writeFile(join(dir, "package.json"), '{ "imports": { "#ui/*": "./src/ui/*" } }');
    for (const specifier of [
      "./theme.css",
      "../src/theme.css",
      "theme.css",
      "styles/theme",
      "#ui/theme.css",
      "@styles/theme.css",
      "tw-animate-css",
      "https://example.com/src/theme.css",
      "//example.com/src/theme.css",
    ]) {
      expect(await meant(specifier), specifier).toBeUndefined();
    }
  });

  it("where several files fit, and says which", async () => {
    await project("src/theme.css", "admin/theme.css", "src/a/x/y.css", "src/b/x/y.css");
    expect(await meant("@/theme.css")).toEqual(["admin/theme.css", "src/theme.css"]);
    expect(await meant("@/x/y.css")).toEqual(["src/a/x/y.css", "src/b/x/y.css"]);
  });

  it("where the stylesheet itself is all that fits", async () => {
    // The first line of an app's own `globals.css`, for a package that is not in here.
    await project("src/styles/globals.css", "src/index.css");
    for (const [importer, specifier] of [
      ["src/styles/globals.css", "@ui/styles/globals.css"],
      ["src/index.css", "@acme/index.css"],
      ["src/index.css", "@/index.css"],
    ] as const) {
      expect(await meant(specifier, { importer }), specifier).toEqual([]);
    }
  });

  it("where a file is only somewhere below the folder that the path names", async () => {
    await project("web/package.json", "lib/shared/css/tokens.css");
    const importer = "web/src/app.css";
    expect(await meant("@/shared/tokens.css", { importer })).toEqual([]);
    expect(await meant("@shared/tokens.css", { importer })).toBe("lib/shared/css/tokens.css");
  });

  it("where only the name of a file says what is meant, unless its folder is called so", async () => {
    await project("src/globals.css", "packages/ui/src/globals.css");
    expect(await meant("@ui/globals.css", { importer: "src/app.css" })).toBe(
      "packages/ui/src/globals.css",
    );
    expect(await meant("@acme/globals.css", { importer: "src/app.css" })).toEqual([]);
  });

  it("where the file is one that no scan reads", async () => {
    await project("dist/theme.css", "node_modules/x/theme.css", "legacy/theme.css");
    expect(await meant("@/theme.css")).toBe("legacy/theme.css");
    const aliases = aliasesIn(dir, ["legacy"]);
    expect(await aliases.from(join(dir, "a.css"))("@/theme.css", join(dir, "a.css"))).toBe(
      undefined,
    );
    expect(aliases.lost).toMatchObject([{ fits: [] }]);
  });

  it("where nothing says that the folders around the app are of one project", async () => {
    await project("server/styles/theme.css", "web/package.json");
    const importer = "web/src/app.css";
    expect(await meant("@/styles/theme.css", { importer })).toBe("server/styles/theme.css");
    await rm(join(dir, "package.json"));
    expect(await meant("@/styles/theme.css", { importer })).toEqual([]);
  });

  it("in the home folder, whatever it has", async () => {
    // A stray `package.json` there made the user's every file one of the project's.
    await mkdir(join(dir, "app", "src"), { recursive: true });
    for (const file of ["package.json", "notes/styles/theme.css", "app/src/app.css"]) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), "{}");
    }
    const from = { importer: "app/src/app.css", cwd: "app" };
    expect(await meant("@/styles/theme.css", from)).toBe("notes/styles/theme.css");
    home.dir = dir;
    expect(await meant("@/styles/theme.css", from)).toEqual([]);
  });
});

describe("an import that leads nowhere", () => {
  /** Asks for each of `imports`, and says what is kept: the import, who has it, and for whom. */
  async function kept(...imports: [string, string, string, ("from" | "moduleFrom")?][]) {
    const aliases = aliasesIn(dir);
    for (const [specifier, importer, entry, kind = "from"] of imports) {
      expect(await aliases[kind](join(dir, entry))(specifier, join(dir, importer))).toBe(undefined);
    }
    return aliases.lost.map((one) => [one.specifier, shown(one.importer), shown(one.entry)]);
  }

  it("is looked for once, however many ask for it", async () => {
    // Whether it is an entry, what its theme is and what it reads are all asked of a stylesheet.
    await project("src/theme.css", "src/app.css");
    const app = join(dir, "src", "app.css");
    const { from } = aliasesIn(dir);
    const ask = async (): Promise<string | undefined> => from(app)("@/theme.css", app);
    expect(await ask()).toBe(join(dir, "src", "theme.css"));
    await mkdir(join(dir, "src", "@"));
    await writeFile(join(dir, "src", "@", "theme.css"), "");
    expect(await ask()).toBe(join(dir, "src", "theme.css"));
    expect(await meant("@/theme.css")).toBeUndefined();
  });

  it("is kept once for each stylesheet that has it", async () => {
    await project("src/a.css", "src/b.css");
    const found = await kept(
      ["@/x.css", "src/a.css", "src/a.css"],
      ["@/x.css", "src/a.css", "src/a.css"],
      ["@/x.css", "src/b.css", "src/a.css"],
      ["@/x.css", "src/b.css", "src/b.css"],
      ["@/y.css", "src/b.css", "src/b.css"],
      // Tailwind asks by the folder alone.
      ["@/x.css", "src/_", "src/a.css"],
    );
    expect(found).toEqual([
      ["@/x.css", "src/a.css", "src/a.css"],
      ["@/x.css", "src/b.css", "src/a.css"],
      ["@/x.css", "src/b.css", "src/b.css"],
      ["@/y.css", "src/b.css", "src/b.css"],
    ]);
  });

  it("is kept with the stylesheet that has it, where Tailwind says only in which folder", async () => {
    await project("src/plain.css", "none/readme.md");
    for (const file of ["src/a.css", "src/app.css", "src/base.css", "none/readme.md"]) {
      await writeFile(join(dir, file), file === "src/app.css" ? "" : `@plugin "@/x.js";`);
    }
    const ask = async (importer: string, entry: string) =>
      (await kept(["@/x.js", importer, entry, "moduleFrom"]))[0]?.[1];
    // The one that is compiled, before any other.
    expect(await ask("src/_", "src/base.css")).toBe("src/base.css");
    expect(await ask("src/_", "src/app.css")).toBe("src/a.css");
    expect(await ask("src/_", "web/base.css")).toBe("src/a.css");
    expect(await ask("none/_", "src/base.css")).toBe("none");
  });

  it("goes by the paths the project has, where all of it is behind a link", async () => {
    // Tailwind has a file by its real path, which leads out of such a project.
    const ui = "packages/ui/src";
    await project(
      ...["apps/web/package.json", "apps/web/src/theme.css", "apps/web/src/app.css"].map(
        (file) => `real/${file}`,
      ),
      ...["packages/ui/package.json", `${ui}/theme.css`, `${ui}/index.css`].map(
        (file) => `real/${file}`,
      ),
    );
    await symlink(join(dir, "real"), join(dir, "link"), "junction");
    const entry = "link/apps/web/src/app.css";
    expect(await meant("@/theme.css", { importer: "real/apps/web/src/_", entry })).toBe(
      "link/apps/web/src/theme.css",
    );
    // The link is above the repository here, so what is beside the app is behind it as well.
    await mkdir(join(dir, "real", ".git"));
    expect(await meant("@/theme.css", { importer: `real/${ui}/_`, entry })).toBe(
      `link/${ui}/theme.css`,
    );
    expect(
      await kept(["@/x.css", `link/${ui}/index.css`, entry], ["@/x.css", `real/${ui}/_`, entry]),
    ).toEqual([["@/x.css", `link/${ui}/index.css`, entry]]);
  });

  it("looks for a package from the real path, as Tailwind does", async () => {
    // It is installed above the real folder, and nothing is above the link.
    await project(
      "real/node_modules/@acme/ui/package.json",
      "real/app/package.json",
      "real/app/src/ui/theme.css",
    );
    await symlink(join(dir, "real", "app"), join(dir, "link"), "junction");
    const from = { importer: "real/app/src/_", entry: "link/src/app.css" };
    expect(await meant("@acme/ui/theme.css", from)).toBeUndefined();
  });

  it("does not hang on which of two stylesheets in a folder is read first", async () => {
    // To `src/theme.css`, a file called so is another one.
    await project("theme.css", "src/theme.css", "src/app.css");
    const imports = ["src/theme.css", "src/app.css"].map((file) => join(dir, file));
    for (const order of [imports, [...imports].reverse()]) {
      const aliases = aliasesIn(dir);
      const found = new Map<string, string | undefined>();
      for (const file of order) found.set(file, await aliases.from(file)("@/theme.css", file));
      expect(imports.map((file) => found.get(file))).toEqual([join(dir, "theme.css"), undefined]);
    }
  });

  it("is named with the files it may mean, and with what to do", () => {
    const say = (...lost: [string, ...string[]][]) =>
      lostNotes(
        lost.map(([specifier, ...fits]) => ({
          specifier,
          importer: "a.css",
          entry: "a.css",
          fits,
        })),
        (path) => `src/${path}`,
      );
    const start = "in src/a.css is neither a file nor an installed package";
    const alias = expect.stringMatching(
      /^Only your bundler knows .* write a relative path instead/,
    );
    expect(say(["@/x.css", "b.css", "a.css"], ["@/y.css"])).toEqual([
      `"@/x.css" ${start}, and 2 files here fit: src/a.css, src/b.css.`,
      `"@/y.css" ${start}, and no file here fits.`,
      alias,
    ]);
    // That is no alias of the app's own.
    const built = `"#build/ui.css" ${start}. Nuxt writes it to .nuxt: run \`nuxt prepare\` first.`;
    expect(say(["#build/ui.css"])).toEqual([built]);
    expect(say(["#build/ui.css"], ["@/y.css"])).toEqual([built, expect.anything(), alias]);
    expect(say()).toEqual([]);
  });
});
