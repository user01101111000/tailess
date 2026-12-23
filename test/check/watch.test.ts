import {
  type FSWatcher,
  mkdirSync,
  type PathLike,
  renameSync,
  rmSync,
  type Stats,
  watch,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../src/check/run.js";
import { type SourceWatch, watchSources } from "../../src/check/watch.js";
import { normalizeExtensions, skippedEverywhere } from "../../src/extract/collect.js";

/**
 * What `tailess emit --watch` listens to. `run.test.ts` covers the file it keeps; these cover
 * the noise it must not turn into rescans, the directories it must not watch at all, the
 * folders that take the place of one it watched — and, on a clock the test moves, how a burst
 * of events becomes one rescan.
 */

// Pass-throughs to the real `watch` and `stat`. The tests that stand in for them hand both
// back.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, watch: vi.fn(actual.watch) };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, stat: vi.fn(actual.stat) };
});

let dir = "";
let watching: SourceWatch | undefined;
let calls = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tailess-watch-sources-"));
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
 * Wait for the count to stop moving for 300 ms, and return it. A loaded CI runner delivers
 * the last events of one change after the rescan they started, which is a second rescan and
 * no fault; a count that never settles is one.
 */
async function settled(quiet = 300): Promise<number> {
  let seen = -1;
  while (seen !== calls) {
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
async function hears(folder: string): Promise<boolean> {
  const before = await settled(process.platform === "darwin" ? 1500 : 300);
  for (let i = 0; i < 50 && calls === before; i += 1) {
    await writeFile(join(folder, "later.tsx"), `// ${i}`);
    await pause(100);
  }
  return calls > before;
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
    const before = await start();

    await writeFile(join(dir, "node_modules", "pkg", "index.tsx"), `ss({ md: "p-4" })`);
    await pause(300);
    expect(calls).toBe(before);

    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-4" })`);
    await until(() => calls > before);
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
    const before = await start();

    await writeFile(join(dir, "src", "app.css"), "@import 'tailwindcss';");
    await writeFile(join(dir, "src", ".tailess.1.1.tmp"), "");
    await pause(300);
    expect(calls).toBe(before);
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
    const after = await settled();
    await pause(700);
    expect(calls).toBe(after);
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

  beforeEach(async () => {
    src = join(dir, "src");
    out = join(src, "out");
    await mkdir(out, { recursive: true });
  });

  /**
   * Watch `out` the way the command does, with the second look macOS gets. Its watch starts
   * late there, and what a test does to the folder until then is for that look to find.
   */
  async function watchOut(): Promise<void> {
    watching = await watchSources([out], skippedEverywhere(), normalizeExtensions(), count);
  }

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
    // Nothing watches the folder above a root, so only its own watch can tell.
    await watchOut();
    rmSync(out, { recursive: true });
    mkdirSync(out);
    expect(await hears(out)).toBe(true);
  });

  it("is heard when the root went with the folder above it, and came back later", async () => {
    // With both gone nothing was watched at all, and `emit --watch` ended by itself.
    await watchOut();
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

  it("is heard when the root came back just before the folder above it was watched", async () => {
    // Too late for the walk and too early for that watch: nothing says it is there.
    const { watch: real } = await vi.importActual<typeof import("node:fs")>("node:fs");
    rmSync(out, { recursive: true });
    vi.mocked(watch).mockImplementationOnce((path, listener) => {
      mkdirSync(out);
      return real(path, listener);
    });
    await watchOut();
    expect(await hears(out)).toBe(true);
  });

  it("is heard when the root went just as its watch was opening", async () => {
    vi.mocked(watch).mockImplementationOnce(() => {
      rmSync(out, { recursive: true });
      throw refusal("ENOENT", out);
    });
    await watchOut();
    mkdirSync(out);
    expect(await hears(out)).toBe(true);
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
      `[tailess] could not watch any folder: EMFILE: no luck, watch '${join(dir, "src")}'. ` +
        "Raise the limit on open files, or on Linux fs.inotify.max_user_instances.",
    ]);
    expect(printed).not.toContain("watching for changes");
  });
});

describe("how the source watch settles a burst", () => {
  // The test hands each event over and moves the clock itself, and the stat each rescan
  // starts with answers at once: a rescan that read the disk would end when the disk did,
  // and the count would be the runner's again. Here it is the settling rule's alone.
  let hear: (name: string, event?: "change" | "rename") => void = () => {};
  /** Report an error on the watch, as some platforms do for a folder that is gone. */
  let fail: (error: Error) => void = () => {};
  /** The folder's number on the disk, and when it was made. */
  let number = 1n;
  let made = 1n;
  /** How many watches are open. */
  let open = 0;

  beforeEach(() => {
    vi.mocked(watch).mockClear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    number = 1n;
    made = 1n;
    open = 0;
    // The root is a file, so its folder is watched as it is: no walk, no read of the disk.
    vi.mocked(stat).mockImplementation((async (path: PathLike) => ({
      dev: 1n,
      ino: number,
      birthtimeNs: made,
      isDirectory: () => !String(path).endsWith(".tsx"),
    })) as unknown as typeof stat);
    vi.mocked(watch).mockImplementation((_dir, listener) => {
      open += 1;
      hear = (name, event = "change") => listener?.(event, name);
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
    vi.mocked(stat).mockReset();
    vi.mocked(watch).mockReset();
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
