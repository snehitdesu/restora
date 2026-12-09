// Refuse to release from a branch that does not contain the commit that is live.
//
//   node scripts/ops/check-lineage.mjs <live-commit>      # e.g. 7bd3063
//   npm run release:lineage -- <live-commit>
//
// A release built from a branch that forked before the live commit would silently drop or re-apply changes that are
// already in production. This check runs `git merge-base --is-ancestor <live-commit> HEAD` and says what to do.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function isAncestor(commit, head = "HEAD", cwd = process.cwd()) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", commit, head], { cwd, stdio: "ignore" });
    return true;
  } catch (e) {
    if (e && e.status === 1) return false; // git ran and said "not an ancestor"
    throw new Error(`Cannot check ${commit}: it is not a commit in this repository (git said: ${e && e.message ? String(e.message).split("\n")[0] : "error"}).`);
  }
}

export function main(argv = process.argv.slice(2), cwd = process.cwd()) {
  const live = argv[0];
  if (!live || !/^[0-9a-f]{7,40}$/i.test(live)) {
    console.error("Usage: node scripts/ops/check-lineage.mjs <live-commit-sha>  (7 to 40 hex characters)");
    return 2;
  }
  let ok;
  try { ok = isAncestor(live, "HEAD", cwd); } catch (e) { console.error(e.message); return 2; }
  if (ok) {
    console.log(`OK: HEAD contains the live commit ${live}.`);
    return 0;
  }
  console.error(`STOP: HEAD does not contain the live commit ${live}. This branch forked from older code.\nBuild the release from the live release line (or cherry-pick the finished work onto it), then run this check again.`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main());
