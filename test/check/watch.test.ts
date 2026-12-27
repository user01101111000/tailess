import {
  type FSWatcher,
  mkdirSync,
  type PathLike,
  renameSync,
  rmSync,
  type Stats,
  symlinkSync,
  type WatchListener,
  watch,
  writeFileSync,
} from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, type TestContext, vi } from "vitest";
import { run } from "../../src/check/run.js";
import { type SourceWatch, watchSources } from "../../src/check/watch.js";
import { normalizeExtensions, skippedEverywhere } from "../../src/extract/collect.js";

/**
 * What `tailess emit --watch` listens to. `run.test.ts` covers the file it keeps; these cover
 * the noise it must not turn into rescans, the directories it must not watch at all, the
 * folders that take the place of one it watched, what a link leads to — and, on a clock the
 * test moves, how a burst of events becomes one rescan.
 */

// Pass-throughs to the real ones. The tests that stand in for them hand them back.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, watch: vi.fn(actual.watch) };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    readlink: vi.fn(actual.readlink),
    realpath: vi.fn(actual.realpath),
    stat: vi.fn(actual.stat),
  };
});

let dir = "";
let watching: SourceWatch | undefined;
let calls = 0;

beforeEach(async () => {
  // By its real path, as the watch names what it opens. The one `tmpdir` gives leads through
  // a link on macOS, and has a short name in it on CI's Windows.
  dir = await realpath(await mkdtemp(join(tmpdir(), "tailess-watch-sources-")));
  calls = 0;
});

afterEach(async () => {
  await watching?.close();
  watching = undefined;
  await rm(dir, { recursive: true, force: true });
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const count = async (): Promise<void> => {
  calls += 1;
};

/**
 * Watch `root`, and return as soon as `watchSources` does, which has called `changed` once.
 *
 * Without the second look macOS gets, unless a test asks for it: that is one more call, a
 * second later, in tests that count them.
 */
async function watchRoot(root: string, changed = count, lookAgain = 0): Promise<void> {
  const skipped = skippedEverywhere();
  watching = await watchSources([root], skipped, normalizeExtensions(), changed, lookAgain);
}

/**
 * Watch `root` the way the command does, with the second look macOS gets. Its watch starts
 * late there, and what a test does to the folder until then is for that look to find.
 */
async function watchAsEmit(root: string): Promise<void> {
  watching = await watchSources([root], skippedEverywhere(), normalizeExtensions(), count);
}

/**
 * Watch `dir` on disk. Return the count once the watch has heard something and the count has
 * settled.
 *
 * On macOS, `watchSources` returning does not mean the watch runs. libuv hands the folders to
 * an FSEvents stream on a thread of its own, a moment later, and starts that stream again
 * whenever a folder is added. The stream reports nothing from before it started
 * (`kFSEventStreamEventIdSinceNow`, in libuv's src/unix/fsevents.c). So a change made right
 * after the start can go unreported for good: in CI, a folder removed there was not heard in
 * the four seconds the test waited. Once anything is heard, the stream runs. The settling
 * lets what happened before the start, which macOS can still report, stop arriving.
 */
async function start(changed = count): Promise<number> {
  await watchRoot(dir, changed);
  const before = calls;
  for (let i = 0; i < 50 && calls === before; i += 1) {
    await writeFile(join(dir, "ready.tsx"), `// ${i}`);
    await pause(100);
  }
  expect(calls, "nothing was heard: the watch never started").toBeGreaterThan(before);
  return settled();
}

async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ready(); i += 1) await pause(20);
  expect(ready()).toBe(true);
}

/**
 * Wait for the count to stop moving for `quiet` ms, and return it. A loaded CI runner delivers
 * the last events of one change after the rescan they started, which is a second rescan and
 * no fault; a count that never settles is one.
 *
 * It can still move once after that. A rescan is counted when it ends, and on a slow machine
 * one can be under way for longer than this waits.
 */
async function settled(quiet = 300): Promise<number> {
  const deadline = Date.now() + 20_000;
  let seen = -1;
  while (seen !== calls) {
    if (Date.now() > deadline) throw new Error("the rescans never stopped");
    seen = calls;
    await pause(quiet);
  }
  return seen;
}

/**
 * Whether a save in `folder` is heard, once whatever was done to it has settled: on macOS,
 * with the second look a second later behind it, which would count as hearing the save. Saved
 * again every 100 ms for five seconds, since a watch starts late there: see {@link start}. A
 * folder nothing watches hears none of them.
 */
async function hears(folder: string, file = "later.tsx"): Promise<boolean> {
  const before = await settled(process.platform === "darwin" ? 1500 : 300);
  for (let i = 0; i < 50 && calls === before; i += 1) {
    await writeFile(join(folder, file), `// ${i}`);
    await pause(100);
  }
  return calls > before;
}

/**
 * Whether `noise` starts no rescan. It is made up to three times, each with a number for new
 * names, since a rescan from before can still end meanwhile: see {@link settled}. That spoils
 * one time. A rescan that the noise starts spoils all three.
 */
async function ignores(noise: (i: number) => void | Promise<void>): Promise<boolean> {
  for (let i = 0; i < 3; i += 1) {
    const before = await settled(process.platform === "darwin" ? 1500 : 300);
    await noise(i);
    await pause(300);
    if (calls === before) return true;
  }
  return false;
}

/** An error as `fs.watch` throws it. */
function refusal(code: string, path = dir): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: no luck, watch '${path}'`), { code });
}

describe("the source watch behind emit --watch", () => {
  it("does not watch what the scan skips", async () => {
    // node_modules above all: on Linux, watching it is thousands of inotify watches for
    // files the scan never reads.
    await mkdir(join(dir, "node_modules", "pkg"), { recursive: true });
    await mkdir(join(dir, "src"), { recursive: true });
    await start();
    const install = (i: number) => writeFile(join(dir, "node_modules", "pkg", `${i}.tsx`), "");
    expect(await ignores(install)).toBe(true);
    expect(await hears(join(dir, "src"))).toBe(true);
  });

  it("does not watch what Next.js builds into, whatever the project calls it", async () => {
    // `next dev` writes there on every compile, and the scan passes over it.
    await mkdir(join(dir, "www", "server", "app"), { recursive: true });
    await mkdir(join(dir, "www", "static"));
    await writeFile(join(dir, "www", "build-manifest.json"), "{}");
    await mkdir(join(dir, "src"));
    await start();
    const compile = (i: number) => writeFile(join(dir, "www", "server", "app", `${i}.js`), "");
    expect(await ignores(compile)).toBe(true);
    expect(await hears(join(dir, "src"))).toBe(true);
    // Unless it is what the project asked for.
    await watching?.close();
    await watchRoot(join(dir, "www"));
    expect(await hears(join(dir, "www", "server", "app"))).toBe(true);
  });

  it("watches a folder made after its parent was read, and before its parent was watched", async () => {
    // In neither the listing nor an event, it was not watched, and no save in it was heard.
    const { watch: real } = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(watch).mockImplementationOnce((path, listener) => {
      mkdirSync(join(dir, "late", "deeper"), { recursive: true });
      return real(path, listener);
    });
    await watchRoot(dir);
    const watched = vi.mocked(watch).mock.calls.map(([path]) => path);
    expect(watched).toContain(join(dir, "late", "deeper"));
  });

  it("does not rescan for a stylesheet, or the temporary file a write leaves", async () => {
    // Tailwind writing its output, or emit renaming over the file it keeps, would otherwise
    // be a rescan each that finds nothing new.
    await mkdir(join(dir, "src"), { recursive: true });
    await start();
    const build = async (i: number) => {
      await writeFile(join(dir, "src", `app${i}.css`), "@import 'tailwindcss';");
      await writeFile(join(dir, "src", `.tailess.1.${i}.tmp`), "");
    };
    expect(await ignores(build)).toBe(true);
  });

  it("rescans when a folder is removed, and stops watching it", async () => {
    // On Windows the removed folder's own watch reports it by its full path, over and over;
    // each report put the rescan off again, and it never ran.
    await mkdir(join(dir, "src", "gone"), { recursive: true });
    await writeFile(join(dir, "src", "gone", "a.tsx"), `ss({ md: "p-4" })`);
    const before = await start();
    await rm(join(dir, "src", "gone"), { recursive: true, force: true });
    await until(() => calls > before);
    // Quiet afterwards: no watch is left on it to keep reporting. With one left, the count
    // never settles — a rescan every half second, for as long as the watch runs.
    await settled(700);
  });

  it("follows a linked folder to where it points", async () => {
    // The scan reads through a link; a watch that did not would miss every save there.
    const elsewhere = await mkdtemp(join(tmpdir(), "tailess-watch-elsewhere-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await symlink(elsewhere, join(dir, "src", "linked"), "junction");
      const before = await start();
      await writeFile(join(elsewhere, "a.tsx"), `ss({ md: "p-4" })`);
      await until(() => calls > before);
    } finally {
      await watching?.close();
      watching = undefined;
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it("keeps watching after a refresh fails, and says so", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await mkdir(join(dir, "src"), { recursive: true });
    let fail = false;
    await start(async () => {
      calls += 1;
      if (!fail) return;
      fail = false;
      throw new Error("the file went away mid-read");
    });
    fail = true;
    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-4" })`);
    await until(() => said.mock.calls.length > 0);
    expect(String(said.mock.calls[0]?.[0])).toContain("could not refresh");

    const before = await settled();
    await writeFile(join(dir, "src", "b.tsx"), `ss({ md: "p-6" })`);
    await until(() => calls > before);
    said.mockRestore();
  });

  it("settles a burst of saves on disk, rather than rescanning for each", async () => {
    await mkdir(join(dir, "src"), { recursive: true });
    const before = await start();
    // Synchronous, so the five land together: written with awaits between them, a loaded
    // runner spaced them past the settling time, and each one was a burst of its own.
    for (let i = 0; i < 5; i += 1) {
      writeFileSync(join(dir, "src", "a.tsx"), `ss({ md: "p-${i}" })`);
    }
    await until(() => calls > before);
    // Not one: how many rescans a burst on disk becomes is the platform's to say. macOS hands
    // a burst over in two parts, the first event at once and the rest 50 ms later. That is
    // the settling time itself, so the second part can land after the rescan the first
    // started, and be one of its own. One rescan a burst is pinned below, on a clock the test
    // moves. What a real disk adds is that the saves arrive, and the count settles short of
    // a rescan a save.
    expect((await settled()) - before).toBeLessThan(5);
  });

  it("hears a save in a new folder with a dot in its name", async () => {
    // Taken for a file by its extension, `.slug]`, it was not watched.
    await mkdir(join(dir, "app"));
    await start();
    await mkdir(join(dir, "app", "[...slug]"));
    expect(await hears(join(dir, "app", "[...slug]"))).toBe(true);
  });
});

// A watch is on a folder, not on a path: on Linux and Windows it goes where that folder goes.
// Each of these puts another folder at a path that was watched. The path already had a watch,
// so the new folder got none, and no save in it was heard.
describe("a folder in the place of one the source watch was on", () => {
  let src = "";
  let out = "";
  /** What to do, once, just as the watch on a folder opens: before it hears anything. */
  const asItOpens = new Map<string, () => void>();

  beforeEach(async () => {
    src = join(dir, "src");
    out = join(src, "out");
    await mkdir(out, { recursive: true });
    asItOpens.clear();
    const { watch: real } = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(watch).mockImplementation((path, listener) => {
      const act = asItOpens.get(String(path));
      asItOpens.delete(String(path));
      act?.();
      return real(path, listener);
    });
  });

  afterEach(() => {
    vi.mocked(watch).mockReset();
  });

  it("is heard when the folder was deleted and made again at once", async () => {
    // What a code generator does with its output folder.
    await writeFile(join(out, "a.tsx"), `ss({ md: "p-4" })`);
    await start();
    rmSync(out, { recursive: true });
    mkdirSync(out);
    writeFileSync(join(out, "a.tsx"), `ss({ md: "p-6" })`);
    expect(await hears(out)).toBe(true);
  });

  it("is heard when nothing in the folder was a file the scan reads", async () => {
    // No file to report either way, so only the folders themselves say that anything happened.
    await mkdir(join(out, "deep"));
    await start();
    rmSync(out, { recursive: true });
    mkdirSync(out);
    mkdirSync(join(out, "deep"));
    expect(await hears(join(out, "deep"))).toBe(true);
  });

  it("is heard when the old one was moved aside", async () => {
    await start();
    renameSync(out, join(dir, "old"));
    mkdirSync(out);
    expect(await hears(out)).toBe(true);
  });

  // Windows will not move a folder that has a watch on one inside it.
  it.skipIf(process.platform === "win32")(
    "is heard in a folder inside it, when the old ones were moved aside together",
    async () => {
      // Nothing happened to the folder inside: it was moved with the one around it, and its
      // watch says nothing.
      await mkdir(join(out, "deep"));
      await start();
      renameSync(out, join(dir, "old"));
      mkdirSync(join(out, "deep"), { recursive: true });
      expect(await hears(join(out, "deep"))).toBe(true);
    },
  );

  it("is heard when it is the root", async () => {
    await watchAsEmit(out);
    rmSync(out, { recursive: true });
    mkdirSync(out);
    expect(await hears(out)).toBe(true);
  });

  it("is heard when it is the root, and the old one was moved aside", async () => {
    // On Windows its own watch goes along and says nothing. Only the folder above can tell.
    await watchAsEmit(out);
    renameSync(out, join(src, "old"));
    mkdirSync(out);
    expect(await hears(out)).toBe(true);
  });

  it("is heard when the root went with the folder above it, and came back later", async () => {
    // With both gone nothing was watched at all, and `emit --watch` ended by itself.
    await watchAsEmit(out);
    rmSync(src, { recursive: true });
    await until(() => calls > 1);
    await settled();
    mkdirSync(src);
    await pause(200);
    mkdirSync(out);
    expect(await hears(out)).toBe(true);
  });

  it("is heard when a link was pointed at it", async () => {
    const [one, two] = [join(dir, "node_modules", "one"), join(dir, "node_modules", "two")];
    const linked = join(src, "linked");
    await mkdir(one, { recursive: true });
    await mkdir(two);
    await symlink(one, linked, "junction");
    await start();
    rmSync(linked);
    await symlink(two, linked, "junction");
    expect(await hears(two)).toBe(true);
  });

  it("is heard when the folder above the root came back just before it was waited for", async () => {
    // Too late for one look and too early for the watch: nothing says it is there.
    rmSync(src, { recursive: true });
    asItOpens.set(dir, () => mkdirSync(src));
    await watchAsEmit(out);
    await settled();
    mkdirSync(out);
    expect(await hears(out)).toBe(true);
  });

  it.each(["the root", "the folder above it"])(
    "is heard when %s went just as its watch was opening",
    async (which) => {
      const lost = which === "the root" ? out : src;
      asItOpens.set(lost, () => {
        rmSync(lost, { recursive: true });
        throw refusal("ENOENT", lost);
      });
      await watchAsEmit(out);
      mkdirSync(out, { recursive: true });
      expect(await hears(out)).toBe(true);
    },
  );

  it("is heard when the folder above the root went just then, and came back as fast", async () => {
    asItOpens.set(dir, () => mkdirSync(src));
    asItOpens.set(src, () => {
      rmSync(src, { recursive: true });
      throw refusal("ENOENT", src);
    });
    await watchAsEmit(out);
    await settled();
    mkdirSync(out);
    expect(await hears(out)).toBe(true);
  });
});

// Of what lies outside the folders the scan walks, only the folder a link led to was watched.
// With that one gone or replaced, or a file in its place, no save there was heard.
describe("what a link leads to", () => {
  let src = "";
  let build = "";
  let gen = "";

  beforeEach(async () => {
    // Far enough apart that nothing is heard by a watch that is there for something else.
    src = join(dir, "app", "src");
    build = join(dir, "lib", "build");
    gen = join(build, "gen");
    await mkdir(src, { recursive: true });
    await mkdir(gen, { recursive: true });
  });

  /** What a link at `path` says to lead to `to`, both from `dir`. */
  const text = (path: string, to: string): string =>
    relative(join(dir, path, ".."), join(dir, to)) || ".";

  /** Make a link at `path` that leads to `to`, both from `dir`. */
  function link(path: string, to: string): void {
    symlinkSync(text(path, to), join(dir, path), "junction");
  }

  /** The same to a file, which is made here. Skips the test where such a link is refused. */
  async function linkFile(context: TestContext, path: string, to: string): Promise<void> {
    writeFileSync(join(dir, to), "");
    try {
      await symlink(text(path, to), join(dir, path), "file");
    } catch {
      // A file symlink needs Developer Mode or admin on Windows; a junction does not.
      context.skip();
    }
  }

  /** The folders that are watched for `src`, from `dir`. */
  async function watched(): Promise<string[]> {
    vi.mocked(watch).mockClear();
    await watchRoot(src);
    return vi.mocked(watch).mock.calls.map(([path]) => relative(dir, String(path)));
  }

  it.each([
    ["a link in the root", "app/src", { "app/src/gen": "lib/build/gen" }],
    ["the root itself", "app/src/gen", { "app/src/gen": "lib/build/gen" }],
    [
      "a link in a linked folder",
      "app/src",
      { "app/src/more": "more", "more/gen": "lib/build/gen" },
    ],
    [
      "a link in a root that is one",
      "app/src/more",
      { "app/src/more": "more", "more/gen": "lib/build/gen" },
    ],
  ])("is heard when the folder came back later, by %s", async (_by, root, links) => {
    // The rescan in between found a link to nothing, and closed the only watch there was.
    await mkdir(join(dir, "more"));
    for (const [path, to] of Object.entries(links)) link(path, to);
    await watchAsEmit(join(dir, root));
    rmSync(gen, { recursive: true });
    await until(() => calls > 1);
    await settled();
    mkdirSync(gen);
    expect(await hears(gen)).toBe(true);
  });

  it("is heard when the folder above it went too, and they came back one by one", async () => {
    link("app/src/gen", "lib/build/gen");
    await watchAsEmit(src);
    rmSync(build, { recursive: true });
    await until(() => calls > 1);
    await settled();
    mkdirSync(build);
    await pause(200);
    mkdirSync(gen);
    expect(await hears(gen)).toBe(true);
  });

  it("is heard when the link was made first, and led to nothing", async () => {
    rmSync(gen, { recursive: true });
    await watchAsEmit(src);
    link("app/src/gen", "lib/build/gen");
    await until(() => calls > 1);
    await settled();
    mkdirSync(gen);
    expect(await hears(gen)).toBe(true);
  });

  it("is heard when the folder was moved aside, and another made", async () => {
    // On Windows its watch goes along and says nothing.
    link("app/src/gen", "lib/build/gen");
    await watchAsEmit(src);
    renameSync(gen, join(build, "old"));
    mkdirSync(gen);
    expect(await hears(gen)).toBe(true);
  });

  it("is heard when a second link on the way was pointed elsewhere", async () => {
    // Neither the folder the first link is in nor the one they led to says anything of it.
    for (const one of ["one", "two"]) await mkdir(join(build, one, "gen"), { recursive: true });
    await mkdir(join(dir, "releases"));
    link("releases/current", "lib/build/one");
    link("app/src/gen", "releases/current/gen");
    await watchAsEmit(src);
    rmSync(join(dir, "releases", "current"));
    link("releases/current", "lib/build/two");
    expect(await hears(join(build, "two", "gen"))).toBe(true);
  });

  it("is heard when it is a file, saved in place or by renaming over it", async (context) => {
    // The scan goes by the name of the link, so the file can have any.
    await linkFile(context, "app/src/card.tsx", "lib/build/card.txt");
    await watchAsEmit(src);
    expect(await hears(build, "card.txt")).toBe(true);
    const before = await settled();
    writeFileSync(join(build, "card.txt~"), "// again");
    renameSync(join(build, "card.txt~"), join(build, "card.txt"));
    await until(() => calls > before);
  });

  it("is not watched when it is a file the scan does not read", async (context) => {
    await linkFile(context, "app/src/notes.txt", "lib/build/notes.txt");
    expect((await watched()).sort()).toEqual(["app", join("app", "src")]);
  });

  it("is watched when Windows has a disk mounted there", async () => {
    // It lists that folder as a link, and will not say where the link leads.
    link("app/src/gen", "lib/build/gen");
    vi.mocked(readlink).mockRejectedValueOnce(refusal("EINVAL"));
    expect(await watched()).toContain(join("lib", "build", "gen"));
  });

  it("is not heard once the link is gone", async () => {
    link("app/src/gen", "lib/build/gen");
    await watchAsEmit(src);
    rmSync(join(src, "gen"));
    await until(() => calls > 1);
    expect(await ignores((i) => writeFileSync(join(gen, `${i}.tsx`), ""))).toBe(true);
  });

  it("does not rescan for what a bundler writes beside it", async () => {
    link("app/src/gen", "lib/build/gen");
    await watchAsEmit(src);
    const bundle = (i: number) => {
      mkdirSync(join(build, `assets${i}`));
      for (const file of [`${i}.js`, `${i}.css`, `${i}.html`, join(`assets${i}`, "a.js")]) {
        writeFileSync(join(build, file), "");
      }
    };
    expect(await ignores(bundle)).toBe(true);
  });

  it("takes one more watch and a look each, however many links lead into one folder", async () => {
    // On Windows a junction to a file cannot be opened, but it can be read for where it leads.
    for (let i = 0; i < 100; i += 1) {
      writeFileSync(join(build, `${i}.tsx`), "");
      link(`app/src/${i}.tsx`, `lib/build/${i}.tsx`);
    }
    for (const look of [lstat, stat]) vi.mocked(look).mockClear();
    expect((await watched()).sort()).toEqual(["app", join("app", "src"), join("lib", "build")]);
    // Every folder on the way was looked at again for each link, and a rescan of a project
    // with two thousand of them took a second.
    const looks = vi.mocked(lstat).mock.calls.length + vi.mocked(stat).mock.calls.length;
    expect(looks).toBeLessThan(150);
  });

  it("does not go round a loop of links, or back up the tree by one", async () => {
    await mkdir(join(dir, "app", "other"));
    link("app/src/one", "app/src/two");
    link("app/src/two", "app/src/one");
    link("app/src/self", "app/src/self");
    link("app/src/here", "app/src");
    link("app/src/up", "app");
    const names = (await watched()).map((path) => basename(path));
    expect(names).toContain("src");
    expect(names).not.toContain("other");
  });
});

describe("a folder the system will not watch", () => {
  let said: string[] = [];

  beforeEach(async () => {
    said = [];
    vi.spyOn(console, "error").mockImplementation((...line) => {
      said.push(line.map(String).join(" "));
    });
    await mkdir(join(dir, "src", "deep"), { recursive: true });
  });

  afterEach(() => {
    vi.mocked(console.error).mockRestore();
    vi.mocked(watch).mockReset();
  });

  /** Have the system refuse, with `code`, a watch on each folder `which` picks. */
  async function refuse(code: string, which: (path: string) => boolean): Promise<void> {
    const { watch: real } = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(watch).mockImplementation((path, listener) => {
      if (which(String(path))) throw refusal(code, String(path));
      return real(path, listener);
    });
  }

  it("is said once, and the rest are watched", async () => {
    // Linux out of inotify watches. No save in that folder was heard, and nothing said so.
    await refuse("ENOSPC", (path) => path.endsWith("deep"));
    await start();
    expect(said).toEqual([
      `[tailess] could not watch some folders: ENOSPC: no luck, watch '${join(dir, "src", "deep")}'. ` +
        "A class saved in one of them has no rule until a save elsewhere. " +
        "Raise fs.inotify.max_user_watches.",
    ]);
    // Every rescan tries it again, and none says it again.
    expect(await hears(join(dir, "src"))).toBe(true);
    expect(said).toHaveLength(1);
  });

  it("is not said of one that is gone, or that the scan cannot read either", async () => {
    // A `postgres-data` of another user's, say: every rescan is refused a watch on it.
    for (const code of ["ENOENT", "ENOTDIR", "EACCES", "EPERM"]) {
      await refuse(code, (path) => path.endsWith("deep"));
      await watchRoot(dir);
      expect(watching, code).toBeDefined();
      await watching?.close();
    }
    expect(said).toEqual([]);
  });

  it("ends emit --watch with 2 when that is every folder", async () => {
    // With no watch to wait on the process ended by itself: exit 0, and the last thing it had
    // said was that it was watching.
    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-4" })`);
    await refuse("EMFILE", () => true);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await run({
      command: "emit",
      content: [join(dir, "src")],
      css: undefined,
      dist: undefined,
      cwd: dir,
      strict: false,
      extensions: [],
      ignore: [],
      json: false,
      max: 20,
      out: join(dir, "tailess.css"),
      watch: true,
      write: false,
    });
    const printed = log.mock.calls.join("\n");
    log.mockRestore();
    expect(code).toBe(2);
    expect(said).toEqual([
      `[tailess] could not watch any folder: EMFILE: no luck, watch '${dir}'. ` +
        "Raise the limit on open files, or on Linux fs.inotify.max_user_instances.",
    ]);
    expect(printed).not.toContain("watching for changes");
  });
});

describe("how the source watch settles a burst", () => {
  // The test hands each event over and moves the clock itself, and what each rescan asks the
  // disk answers at once: a rescan that read the disk would end when the disk did, and the
  // count would be the runner's again. Here it is the settling rule's alone.
  let listeners = new Map<string, WatchListener<string>>();
  const hear = (name: string, event: "change" | "rename" = "change", folder = dir): void =>
    listeners.get(folder)?.(event, name);
  /** Report an error on the watch, as some platforms do for a folder that is gone. */
  let fail: (error: Error) => void = () => {};
  /** The folder's number on the disk, and when it was made. */
  let number = 1n;
  let made = 1n;
  /** How many watches are open. */
  let open = 0;
  /** The links on this disk, and what each says. */
  let links: Record<string, string> = {};

  beforeEach(() => {
    vi.mocked(watch).mockClear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    number = 1n;
    made = 1n;
    open = 0;
    links = {};
    listeners = new Map();
    // The root is a file, so its folder is watched as it is: no walk. All but a `.tsx` and a
    // `.txt` is a folder, and there is nothing where the path says `gone`.
    const found = async (path: PathLike, link = false) => {
      if (String(path).includes("gone")) throw refusal("ENOENT", String(path));
      const file = /\.t(sx|xt)$/.test(String(path));
      return {
        dev: 1n,
        ino: number,
        birthtimeNs: made,
        isDirectory: () => !link && !file,
        isFile: () => !link && file,
        isSymbolicLink: () => link,
      };
    };
    vi.mocked(stat).mockImplementation(((path: PathLike) => found(path)) as unknown as typeof stat);
    vi.mocked(lstat).mockImplementation(((path: PathLike) =>
      found(path, String(path) in links)) as unknown as typeof lstat);
    vi.mocked(readlink).mockImplementation(
      (async (path: PathLike) => links[String(path)]) as unknown as typeof readlink,
    );
    vi.mocked(realpath).mockImplementation((async (path: PathLike) =>
      String(path)) as unknown as typeof realpath);
    vi.mocked(watch).mockImplementation((folder, listener) => {
      open += 1;
      listeners.set(String(folder), listener as WatchListener<string>);
      const on = (_event: string, handler: (error: Error) => void) => {
        fail = handler;
      };
      const close = () => {
        open -= 1;
      };
      return { on, close } as unknown as FSWatcher;
    });
  });

  afterEach(async () => {
    await watching?.close();
    watching = undefined;
    for (const one of [lstat, readlink, realpath, stat, watch]) vi.mocked(one).mockReset();
    vi.useRealTimers();
  });

  /** A save every 10 ms for `ms`, letting each rescan the clock starts run to its end. */
  async function saves(ms: number): Promise<void> {
    for (let t = 0; t < ms; t += 10) {
      hear("a.tsx");
      await vi.advanceTimersByTimeAsync(10);
    }
  }

  it("rescans once for five saves inside the settling time, 50 ms after the last", async () => {
    await watchRoot(join(dir, "a.tsx"));
    calls = 0;
    await saves(50);
    // The last save was at 40 ms.
    await vi.advanceTimersByTimeAsync(39);
    expect(calls).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(1);
  });

  it("still rescans while the saves keep coming, half a second in", async () => {
    // Windows reports a removed folder to its own watch as fast as it can. Each report put
    // the rescan off again, so the rescan that would have dropped that watch never ran.
    await watchRoot(join(dir, "a.tsx"));
    calls = 0;
    await saves(500);
    expect(calls).toBe(0);
    // Half a second in, a save no longer puts it off: the rescan pending runs, saves or not.
    await saves(50);
    expect(calls).toBe(1);
  });

  it("rescans once it is watching, for what was saved before it was", async () => {
    let watched = 0;
    await watchRoot(join(dir, "a.tsx"), async () => {
      calls += 1;
      watched = vi.mocked(watch).mock.calls.length;
    });
    // The other way round, a save between the two would still be in neither.
    expect({ calls, watched }).toEqual({ calls: 1, watched: 1 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(1);
  });

  it("looks once more a second after a watch opens or closes, where one starts late", async () => {
    // macOS: a save made while its stream was starting is reported by nothing.
    await watchRoot(join(dir, "a.tsx"), count, 1000);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1000 + 49);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    // Once: nothing opened or closed on that look, so there is nothing to look for again.
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(2);

    fail(refusal("EPERM"));
    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toBe(3);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(4);
  });

  it("opens a new watch when the old one says its folder was removed, as on Linux", async () => {
    // inotify's rules, on every platform. Made again within the 50 ms, the folder is there for
    // the rescan, and it can have the old one's number. On a disk that does not keep when a
    // folder was made, what the old watch says last is all there is to go by: a `rename` of
    // the folder's own name.
    await watchRoot(join(dir, "a.tsx"));
    hear(basename(dir), "rename");
    await vi.advanceTimersByTimeAsync(50);
    expect({ calls, open, opened: vi.mocked(watch).mock.calls.length }).toEqual({
      calls: 2,
      open: 1,
      opened: 2,
    });
  });

  it("opens a new watch when another folder is there, and leaves the same one alone", async () => {
    // Moved aside on Windows, a folder's watch goes along and says nothing about it. Nor does
    // one on Linux whose folder has a second path, by a link: libuv gives both the same watch,
    // and what that says last can come under the other name. The number can be the old one's.
    await watchRoot(join(dir, "a.tsx"));
    for (const [ino, born, opened] of [
      [1n, 1n, 1],
      [2n, 1n, 2],
      [2n, 1n, 2],
      [2n, 2n, 3],
    ] as const) {
      number = ino;
      made = born;
      hear("a.tsx");
      await vi.advanceTimersByTimeAsync(50);
      expect({ open, opened: vi.mocked(watch).mock.calls.length }).toEqual({ open: 1, opened });
    }
  });

  it("does not rescan for a write inside a folder, which Windows tells its parent about", async () => {
    await watchRoot(join(dir, "a.tsx"));
    calls = 0;
    for (const name of ["src", "node_modules", basename(dir)]) hear(name, "change");
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(0);
  });

  it("rescans for what a link leads through and to, and for nothing beside it", async () => {
    links = { [join(dir, "a.tsx")]: join("build", "gen", "card.txt") };
    await watchRoot(join(dir, "a.tsx"));
    const gen = join(dir, "build", "gen");
    for (const [folder, name, event, rescans] of [
      // The file, saved in place, and saved by renaming over it.
      [gen, "card.txt", "change", 1],
      [gen, "card.txt", "rename", 1],
      // The same name, on Windows and macOS.
      [gen, "Card.TXT", "rename", 1],
      // The link pointed elsewhere, and a folder on the way moved aside.
      [dir, "a.tsx", "rename", 1],
      [dir, "build", "rename", 1],
      // Written in: Windows tells the folder above.
      [dir, "build", "change", 0],
      // What a bundler writes there.
      [gen, "main.js", "rename", 0],
      [gen, "main.js", "change", 0],
      [gen, "assets", "rename", 0],
      [dir, "main.js", "rename", 0],
    ] as const) {
      calls = 0;
      hear(name, event, folder);
      await vi.advanceTimersByTimeAsync(1000);
      expect({ folder, name, event, calls }).toEqual({ folder, name, event, calls: rescans });
    }
    expect([...listeners.keys()].sort()).toEqual([dir, gen]);
  });

  it("lets go of what a link no longer leads to", async () => {
    const link = join(dir, "a.tsx");
    links = { [link]: join("build", "card.txt") };
    await watchRoot(link);
    const point = async (to: string): Promise<void> => {
      links = { [link]: to };
      hear("a.tsx", "rename");
      await vi.advanceTimersByTimeAsync(1000);
    };
    await point(join("build", "other.txt"));
    calls = 0;
    hear("card.txt", "change", join(dir, "build"));
    await vi.advanceTimersByTimeAsync(1000);
    expect({ calls, open }).toEqual({ calls: 0, open: 2 });
    // The folder of the link and the new one: no watch is left on the old one.
    await point(join("lib", "card.txt"));
    expect([...listeners.keys()].at(-1)).toBe(join(dir, "lib"));
    expect(open).toBe(2);
  });

  it("does not look again and again for what a broken link leads to", async () => {
    links = { [join(dir, "a.tsx")]: join("gone", "a.tsx") };
    await watchRoot(join(dir, "a.tsx"), count, 1000);
    await vi.advanceTimersByTimeAsync(60_000);
    // One look more than the first, for the watch that opened.
    expect({ calls, open }).toEqual({ calls: 2, open: 1 });
  });

  it.skipIf(process.platform === "win32")("does not watch `/` on macOS", async () => {
    // It would hear the whole disk. Both a link there and a path that nothing is at lead to it:
    // `/var`, where temporary folders are, and one from a container, such as `/gone/app`.
    const system = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    links = { "/var": "private/var", "/private/var/app/b.tsx": "/gone/app/b.tsx" };
    for (const root of ["/var/app/a.tsx", "/var/app/b.tsx"]) {
      await watchRoot(root);
      expect([...listeners.keys()]).toEqual(["/private/var/app"]);
    }
    system.mockRestore();
  });

  it("says why a watch it had stopped, unless its folder is gone", async () => {
    // macOS reports there that it can listen to no more folders.
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await watchRoot(join(dir, "a.tsx"));
    fail(refusal("EPERM"));
    await vi.advanceTimersByTimeAsync(50);
    expect(said).not.toHaveBeenCalled();
    fail(refusal("EMFILE"));
    await vi.advanceTimersByTimeAsync(50);
    expect(said).toHaveBeenCalledOnce();
    expect(String(said.mock.calls[0]?.[0])).toContain("could not watch some folders: EMFILE");
    said.mockRestore();
  });

  it("opens no watch once it is closed, with a rescan still under way", async () => {
    // Nothing would close that one, and `emit --watch` would not end after Ctrl+C.
    await watchRoot(join(dir, "a.tsx"));
    let answer: (info: Stats) => void = () => {};
    vi.mocked(stat).mockReturnValueOnce(
      new Promise<Stats>((resolve) => {
        answer = resolve;
      }),
    );
    hear("a.tsx");
    await vi.advanceTimersByTimeAsync(50);
    const closing = watching?.close();
    answer({ isDirectory: () => false } as Stats);
    await closing;
    expect(watch).toHaveBeenCalledTimes(1);
  });
});
