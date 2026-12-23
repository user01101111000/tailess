/// <reference types="node" />
import { type Dirent, type FSWatcher, watch } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isScannable } from "../extract/collect.js";

/**
 * What `tailess emit --watch` keeps an eye on: every directory under the roots that the
 * scan could read a file in.
 *
 * One non-recursive watch per directory, not one recursive watch per root. Node's recursive
 * watch on Linux walks and watches everything below it — `node_modules` included, which the
 * scan never reads — and on a big project that is slow to start and can run out of inotify
 * watches. So the directories the scan skips are skipped here too, and the set is walked
 * again after every change, which is how a folder made after the start is picked up, and one
 * put in the place of another.
 */
export interface SourceWatch {
  /** Stop watching, once whatever `changed` call is under way has finished. */
  close(): Promise<void>;
}

/** A watch, and the folder it was opened on: see {@link folderAt}. */
interface Held {
  watcher: FSWatcher;
  folder: string;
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

/** What `fs.watch` says of a folder that is no longer there. */
const gone = new Set(["ENOENT", "ENOTDIR"]);

/** What leaves no save unheard: that, or a folder this user may not read, nor so the scan. */
const harmless = new Set([...gone, "EACCES", "EPERM"]);

/** What to raise when the system has no watch left to give, since its error does not say. */
const remedies: Record<string, string> = {
  ENOSPC: "Raise fs.inotify.max_user_watches.",
  EMFILE: "Raise the limit on open files, or on Linux fs.inotify.max_user_instances.",
};

/**
 * Watch `roots`, calling `changed` once every folder is watched and again after each change.
 *
 * The first call is for what was saved before that. A watch reports nothing from before it
 * opened, so a save made after the caller's own scan and before the watch was in neither, and
 * its classes had no rule until the next save.
 *
 * Returns nothing when the system would not watch a single folder, and has said why.
 */
export async function watchSources(
  roots: readonly string[],
  skipped: ReadonlySet<string>,
  extensions: Set<string>,
  changed: () => Promise<void>,
  lookAgain: number = lateStart,
): Promise<SourceWatch | undefined> {
  const watchers = new Map<string, Held>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since: number | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  /** Whether a watch opened or closed since the last rescan: see {@link lateStart}. */
  let restarted = false;
  /** Why the system would not watch a folder, and whether that has been said. */
  let refused: NodeJS.ErrnoException | undefined;
  let told = false;
  let queue: Promise<void> = Promise.resolve();
  let closed = false;

  const rescan = (): void => {
    timer = undefined;
    since = undefined;
    queue = queue
      .then(async () => {
        if (closed) return;
        await sync();
        if (!closed) tell();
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

  /**
   * Watch `folder`, which was at `dir` a moment ago, unless it is the one already watched
   * there. Returns false when nothing is there any more.
   */
  const listen = (dir: string, folder: string): boolean => {
    // Closed with a rescan under way: nothing would close a watch opened now, and one left
    // open keeps the process from ending.
    if (closed || watchers.get(dir)?.folder === folder) return true;
    drop(dir);
    try {
      const watcher = watch(dir, (event, name) => heard(dir, event, name));
      // A folder removed while watched errors on some platforms rather than going quiet.
      watcher.on("error", (error) => {
        drop(dir);
        refuse(error);
        schedule();
      });
      watchers.set(dir, { watcher, folder });
      restarted = true;
      return true;
    } catch (error) {
      refuse(error as NodeJS.ErrnoException);
      return !gone.has((error as NodeJS.ErrnoException).code ?? "");
    }
  };

  /** Close the watch on `dir`, if there is one: the folder it was opened on has left. */
  const drop = (dir: string): void => {
    const held = watchers.get(dir);
    if (held === undefined) return;
    held.watcher.close();
    watchers.delete(dir);
    restarted = true;
  };

  /** Keep the first error that leaves a folder unwatched which the scan does read. */
  const refuse = (error: NodeJS.ErrnoException): void => {
    if (!harmless.has(error.code ?? "")) refused ??= error;
  };

  /**
   * Say, once, that a folder is not watched. Linux gives a user only so many watches, and a
   * save in a folder that got none is heard by nothing: its classes have no rule, and nothing
   * else would say why.
   */
  const tell = (): void => {
    if (told || refused === undefined) return;
    told = true;
    const none = watchers.size === 0;
    const said = [
      `[tailess] could not watch ${none ? "any folder" : "some folders"}: ${refused.message}.`,
      none ? "" : "A class saved in one of them has no rule until a save elsewhere.",
      remedies[refused.code ?? ""] ?? "",
    ];
    console.error(said.filter(Boolean).join(" "));
  };

  // A file the scan reads, or a folder made, removed or put in the place of another. Not the
  // stylesheet Tailwind just wrote, nor the temporary file a rename-over write leaves for an
  // instant, nor a `change` to a folder, which Windows tells the parent about every time a
  // file inside it is written. Each of those would be a rescan that finds nothing new.
  const heard = (dir: string, event: string, name: string | Buffer | null): void => {
    const entry = name === null ? null : String(name);
    // The watched folder itself was removed or moved, and its watch went with it. Windows
    // gives its full path. Linux gives its name, and does so for a new mode or date as well,
    // where a watch opened again is all it costs.
    if (entry !== null && (isAbsolute(entry) || (event === "rename" && entry === basename(dir)))) {
      drop(dir);
      schedule();
      return;
    }
    if (entry === null || isScannable(entry, extensions)) {
      schedule();
      return;
    }
    if (event !== "rename") return;
    const path = join(dir, entry);
    // Whether the folder there is still the one watched is for the rescan to say. Said here,
    // it could be about a watch that a rescan under way is about to close.
    if (watchers.has(path)) schedule();
    else {
      void folderAt(path).then((folder) => {
        if (folder !== undefined) schedule();
      });
    }
  };

  /** Watch every folder the scan could read, and none that is gone or has been replaced. */
  async function sync(): Promise<void> {
    const wanted = new Set<string>();
    const visit = (dir: string, folder: string): boolean => {
      wanted.add(dir);
      return listen(dir, folder);
    };
    for (const root of roots) {
      let path = resolve(root);
      if (await walk(path, skipped, visit, new Set())) continue;
      // A file, which the folder it is in reports. Or a folder that is gone: the nearest one
      // above it that is not will report it made again, a level at a time.
      let below: string;
      let folder: string | undefined;
      do {
        below = path;
        path = dirname(path);
        folder = await folderAt(path);
      } while (path !== below && (folder === undefined || !visit(path, folder)));
      // Made again before the one above was watched, and so reported by nothing.
      if ((await folderAt(below)) !== undefined) schedule();
    }
    for (const dir of watchers.keys()) if (!wanted.has(dir)) drop(dir);
  }

  const close = async (): Promise<void> => {
    closed = true;
    clearTimeout(timer);
    clearTimeout(again);
    for (const { watcher } of watchers.values()) watcher.close();
    watchers.clear();
    await queue;
  };

  rescan();
  await queue;
  if (watchers.size > 0 || refused === undefined) return { close };
  await close();
  return undefined;
}

/**
 * Which folder is at `path`, or nothing when none is.
 *
 * On Linux and Windows a watch is on a folder, not on a path. When that folder is moved away
 * or removed, or a link is pointed elsewhere, the watch says nothing about the one that takes
 * its place, and no save there is heard. The two have the same path, so this is what tells
 * them apart: the number the disk gave the folder, and when it was made, since the number of a
 * removed folder can go to the next one made. Asked for as a `bigint`: Windows' numbers are
 * too long for a `number`, and two could read the same.
 */
async function folderAt(path: string): Promise<string | undefined> {
  try {
    const found = await stat(path, { bigint: true });
    return found.isDirectory() ? `${found.dev}:${found.ino}:${found.birthtimeNs}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Visit every directory under `dir` the scan could read, following a linked folder once.
 * Returns whether `dir` is a folder at all, and still was when it was visited.
 *
 * Each is visited before it is read, since the visit opens its watch. The other way round, a
 * folder made between the two was in neither the listing nor an event, and no save in it was
 * heard. Which folder it is gets asked before the visit, for the same reason: one that takes
 * its place between the two is watched under the old number, and the next pass puts it right.
 */
async function walk(
  dir: string,
  skipped: ReadonlySet<string>,
  visit: (dir: string, folder: string) => boolean,
  seen: Set<string>,
): Promise<boolean> {
  const folder = await folderAt(dir);
  if (folder === undefined) return false;
  const real = await realpath(dir).catch(() => dir);
  if (seen.has(real)) return true;
  seen.add(real);
  if (!visit(dir, folder)) return false;
  const entries = await readdir(dir, { withFileTypes: true }).catch((): Dirent[] => []);
  await Promise.all(
    entries.map(async (entry) => {
      if (skipped.has(entry.name)) return;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) return;
      await walk(join(dir, entry.name), skipped, visit, seen);
    }),
  );
  return true;
}
