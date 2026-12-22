import { type FSWatcher, mkdirSync, type Stats, watch, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type SourceWatch, watchSources } from "../../src/check/watch.js";
import { normalizeExtensions, skippedEverywhere } from "../../src/extract/collect.js";

/**
 * What `tailess emit --watch` listens to. `run.test.ts` covers the file it keeps; these cover
 * the noise it must not turn into rescans, and the directories it must not watch at all — and,
 * on a clock the test moves, how a burst of events becomes one rescan.
 */

// Pass-throughs to the real `watch` and `stat`. Only the settling tests at the end stand in
// for them, and they hand both back.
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
async function settled(): Promise<number> {
  let seen = -1;
  while (seen !== calls) {
    seen = calls;
    await pause(300);
  }
  return seen;
}

// `start` can wait five seconds for the watch to hear something. With a test's own waits on
// top, that is past the five seconds a test gets by default.
describe("the source watch behind emit --watch", { timeout: 15_000 }, () => {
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
});

describe("how the source watch settles a burst", () => {
  // The test hands each event over and moves the clock itself, and the stat each rescan
  // starts with answers at once: a rescan that read the disk would end when the disk did,
  // and the count would be the runner's again. Here it is the settling rule's alone.
  let hear: (name: string) => void = () => {};
  /** Report an error on the watch, as some platforms do for a folder that is gone. */
  let fail: () => void = () => {};

  beforeEach(() => {
    vi.mocked(watch).mockClear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // The root is a file, so its folder is watched as it is: no walk, no read of the disk.
    vi.mocked(stat).mockResolvedValue({ isDirectory: () => false } as Stats);
    vi.mocked(watch).mockImplementation((_dir, listener) => {
      hear = (name) => listener?.("change", name);
      const on = (_event: string, handler: () => void) => {
        fail = handler;
      };
      return { on, close: () => {} } as unknown as FSWatcher;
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

    fail();
    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toBe(3);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(4);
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
