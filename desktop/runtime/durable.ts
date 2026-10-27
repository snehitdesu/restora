/**
 * Getting a file onto the disk before it counts.
 *
 * A file that was just written, verified and renamed can still be only in the operating system's cache: verification
 * reads it back from memory, and a power cut a moment later (routine at a restaurant) can leave an empty or torn file
 * under the final name. So a backup is flushed before it is renamed and reported, and a restored database before it
 * replaces the live one. Manifests are written to a temporary name, flushed and renamed, so a cut never leaves half a
 * manifest (which would hide its backup from the list). The temporary name ends in `.partial`, which
 * backup.removeStalePartials already reclaims.
 *
 * Directories are flushed too where the platform allows it (Linux, macOS), so the rename itself survives; Windows cannot
 * open a directory for flushing, and NTFS journals the rename.
 */
import fs from "node:fs";
import path from "node:path";

/** Flush a file's data to the disk (FlushFileBuffers on Windows, fsync elsewhere). */
export function flushFile(file: string): void {
  const fd = fs.openSync(file, "r+");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Flush a directory entry (a rename into it), where the platform supports it. Never throws. */
export function flushDir(dir: string): void {
  if (process.platform === "win32") return;
  let fd: number | undefined;
  try {
    fd = fs.openSync(dir, "r");
    fs.fsyncSync(fd);
  } catch {
    /* some file systems (network shares) refuse: the file itself is already flushed */
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Write `data` to `file` so that after a power cut the file is either the old one or the complete new one. */
export function writeFileDurably(file: string, data: string): void {
  const temp = `${file}.partial`;
  fs.writeFileSync(temp, data);
  try {
    flushFile(temp);
    fs.renameSync(temp, file);
  } catch (e) {
    fs.rmSync(temp, { force: true });
    throw e;
  }
  flushDir(path.dirname(file));
}

/** Flush `from`, then move it to `to` (replacing it) and flush the folder. */
export function renameDurably(from: string, to: string): void {
  flushFile(from);
  fs.renameSync(from, to);
  flushDir(path.dirname(to));
}
