/// <reference types="node" />
import { type Dirent, type FSWatcher, watch } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { isScannable } from "../extract/collect.js";

/**
 * What `tailess emit --watch` keeps an eye on: every directory under the roots that the
 * scan could read a file in.
 *
 * One non-recursive watch per directory, not one recursive watch per root. Node's recursive
 * watch on Linux walks and watches everything below it — `node_modules` included, which the
 * scan never reads — and on a big project that is slow to start and can run out of inotify
 * watches. So the directories the scan skips are skipped here too, and the set is walked
 * again after every change, which is how a folder made after the start is picked up.
 */
export interface SourceWatch {
  /** Stop watching, once whatever `changed` call is under way has finished. */
  close(): Promise<void>;
}

/** How long a burst of events has to go quiet first: an editor saves in several steps. */
const settle = 50;

/**
 * The longest a burst can put the rescan off. Windows reports a removed folder to its own
 * watch over and over, as fast as it can, and each report reset the wait: the rescan that
 * would have dropped that watch never ran.
 */
const longest = 500;

/**
 * How long after a watch opens or closes to look once more: a second on macOS, never elsewhere.
 *
 * On macOS `fs.watch` returns before anything listens. libuv hands the folders to an FSEvents
 * stream on a thread of its own, and starts that stream over whenever a watch opens or closes.
 * The stream reports nothing from before it started, so a save in that moment goes unheard. On
 * CI's Macs it listens within half a second. Linux and Windows listen from the call itself.
 */
const lateStart = process.platform === "darwin" ? 1000 : 0;

/**
 * Watch `roots`, calling `changed` once every folder is watched and again after each change.
 *
 * The first call is for what was saved before that. A watch reports nothing from before it
 * opened, so a save made after the caller's own scan and before the watch was in neither, and
 * its classes had no rule until the next save.
 */
export async function watchSources(
  roots: readonly string[],
  skipped: ReadonlySet<string>,
  extensions: Set<string>,
  changed: () => Promise<void>,
  lookAgain: number = lateStart,
): Promise<SourceWatch> {
  const watchers = new Map<string, FSWatcher>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since: number | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  /** Whether a watch opened or closed since the last rescan: see {@link lateStart}. */
  let restarted = false;
  let queue: Promise<void> = Promise.resolve();
  let closed = false;

  const rescan = (): void => {
    timer = undefined;
    since = undefined;
    queue = queue
      .then(async () => {
        if (closed) return;
        await sync();
        if (restarted && lookAgain > 0 && !closed) {
          clearTimeout(again);
          again = setTimeout(schedule, lookAgain);
        }
        restarted = false;
        await changed();
      })
      .catch((error: unknown) => {
        console.error("[tailess] could not refresh after a change:", error);
      });
  };

  const schedule = (): void => {
    if (closed) return;
    const now = Date.now();
    since ??= now;
    // Past the longest wait, a burst no longer puts the rescan off: the one pending runs.
    if (timer !== undefined && now - since >= longest) return;
    clearTimeout(timer);
    timer = setTimeout(rescan, settle);
  };

  /** Watch `dir`, unless it is watched already. */
  const listen = (dir: string): void => {
    // Closed with a rescan under way: nothing would close a watch opened now, and one left
    // open keeps the process from ending.
    if (closed || watchers.has(dir)) return;
    try {
      const watcher = watch(dir, (_event, name) => heard(dir, name));
      // A folder removed while watched errors on some platforms rather than going quiet.
      watcher.on("error", () => {
        drop(dir);
        schedule();
      });
      watchers.set(dir, watcher);
      restarted = true;
    } catch {
      // Gone since its parent was read; the next pass will not find it either.
    }
  };

  /** Close the watch on `dir`, which is gone. */
  const drop = (dir: string): void => {
    watchers.get(dir)?.close();
    watchers.delete(dir);
    restarted = true;
  };

  // A file the scan reads, a new folder or a gone one. Not the stylesheet Tailwind just
  // wrote, nor the temporary file a rename-over write leaves for an instant, nor a folder
  // already watched that is still there: Windows tells the parent about one every time a
  // file inside it is written. Each of those would be a rescan that finds nothing new.
  const heard = (dir: string, name: string | Buffer | null): void => {
    const entry = name === null ? null : String(name);
    // Windows names the watched folder itself, by its full path, once it has been removed.
    if (entry !== null && isAbsolute(entry)) {
      drop(dir);
      schedule();
      return;
    }
    if (entry === null || isScannable(entry, extensions)) {
      schedule();
      return;
    }
    if (extname(entry) !== "") return;
    const path = join(dir, entry);
    void kind(path).then(async (found) => {
      if (found === "other" || (found === "folder" && watchers.has(path))) return;
      // Nothing by that name: a folder removed — or the watched folder naming itself, which
      // is no change to anything inside it.
      if (found === "none" && entry === basename(dir) && (await kind(dir)) === "folder") return;
      schedule();
    });
  };

  /** Watch every folder the scan could read, and none that is gone. */
  async function sync(): Promise<void> {
    const wanted = new Set<string>();
    const visit = (dir: string): void => {
      wanted.add(dir);
      listen(dir);
    };
    for (const root of roots) {
      const path = resolve(root);
      if ((await kind(path)) === "folder") await walk(path, skipped, visit, new Set());
      else visit(dirname(path));
    }
    for (const dir of watchers.keys()) if (!wanted.has(dir)) drop(dir);
  }

  rescan();
  await queue;
  return {
    async close() {
      closed = true;
      clearTimeout(timer);
      clearTimeout(again);
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      await queue;
    },
  };
}

/** What is at `path`: a folder, something else, or nothing any more. */
async function kind(path: string): Promise<"folder" | "other" | "none"> {
  try {
    return (await stat(path)).isDirectory() ? "folder" : "other";
  } catch {
    return "none";
  }
}

/**
 * Visit every directory under `dir` the scan could read, following a linked folder once.
 *
 * Each is visited before it is read, since the visit opens its watch. The other way round, a
 * folder made between the two was in neither the listing nor an event, and no save in it was
 * heard.
 */
async function walk(
  dir: string,
  skipped: ReadonlySet<string>,
  visit: (dir: string) => void,
  seen: Set<string>,
): Promise<void> {
  // Gone since the parent was read, and there is nothing to resolve or to list; the next pass
  // will not find it either.
  const real = await realpath(dir).catch(() => dir);
  if (seen.has(real)) return;
  seen.add(real);
  visit(dir);
  const entries = await readdir(dir, { withFileTypes: true }).catch((): Dirent[] => []);
  await Promise.all(
    entries.map(async (entry) => {
      if (skipped.has(entry.name)) return;
      const path = join(dir, entry.name);
      const folder =
        entry.isDirectory() || (entry.isSymbolicLink() && (await kind(path)) === "folder");
      if (folder) await walk(path, skipped, visit, seen);
    }),
  );
}
