/**
 * DEF-01 (RC.6): the portable exe must extract every launch into its own folder.
 *
 * electron-builder's portable launcher (app-builder-lib templates/nsis/portable.nsi) extracts into $INSTDIR, runs
 * `RMDir /r $INSTDIR` before extracting and again after the app exits. $INSTDIR is $TEMP\<UNPACK_DIR_NAME> when that
 * define exists, otherwise $PLUGINSDIR\app ($PLUGINSDIR is NSIS's per-process temporary folder). NsisTarget defines
 * UNPACK_DIR_NAME for a string or a falsy unpackDirName (falsy: the build's fixed id), so only the boolean `true`
 * gives each launch its own folder. A shared folder let a second launch (which exits at once on the single-instance
 * lock) delete the running copy's files.
 *
 * This checks our config AND the installed electron-builder's behaviour, so an upgrade that changes either fails here
 * (release CI runs this before packaging; C-8).
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = process.cwd();
const yaml = fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8").replace(/\r\n/g, "\n");
const require = createRequire(path.join(root, "package.json"));
const libDir = path.dirname(require.resolve("app-builder-lib/package.json"));

/** The `portable:` block of electron-builder.yml (top-level key to the next top-level key). */
function portableBlock(): string {
  const m = /^portable:\n((?:[ \t]+.*\n|[ \t]*#.*\n|\n)*)/m.exec(yaml);
  if (!m) throw new Error("electron-builder.yml has no portable: section");
  return m[1];
}

describe("DEF-01: portable extraction folder is unique per launch", () => {
  it("electron-builder.yml sets portable.unpackDirName to the boolean true (not a string, not false)", () => {
    const values = portableBlock()
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .map((l) => /^\s+unpackDirName:\s*(.*?)\s*$/.exec(l)?.[1])
      .filter((v): v is string => v !== undefined);
    expect(values).toEqual(["true"]);
  });

  it("no other configuration file or package.json build key overrides it", () => {
    for (const f of ["electron-builder.json", "electron-builder.json5", "electron-builder.toml", "electron-builder.config.js", "electron-builder.config.cjs"]) {
      expect(fs.existsSync(path.join(root, f)), f).toBe(false);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    expect(pkg.build).toBeUndefined();
  });

  it("the installed app-builder-lib defines UNPACK_DIR_NAME only for a string or a falsy value", () => {
    const src = fs.readFileSync(path.join(libDir, "out", "targets", "nsis", "NsisTarget.js"), "utf8");
    expect(src).toMatch(/if \(typeof unpackDirName === "string" \|\| !unpackDirName\) \{\s*defines\.UNPACK_DIR_NAME = unpackDirName \|\| \(0, builder_util_1\.generateKsuid\)\(\);\s*\}/);
  });

  it("the installed portable launcher falls back to $PLUGINSDIR\\app and removes only its own $INSTDIR", () => {
    const nsi = fs.readFileSync(path.join(libDir, "templates", "nsis", "portable.nsi"), "utf8").replace(/\r\n/g, "\n");
    expect(nsi).toMatch(/StrCpy \$INSTDIR "\$PLUGINSDIR\\app"\n\s*!ifdef UNPACK_DIR_NAME\n\s*StrCpy \$INSTDIR "\$TEMP\\\$\{UNPACK_DIR_NAME\}"\n\s*!endif/);
    const removals = nsi.match(/RMDir \/r .*/g) ?? [];
    expect(removals).toEqual(["RMDir /r $INSTDIR", "RMDir /r $INSTDIR"]);
  });

  it("pins the electron-builder version this was verified against (re-verify DEF-01 on upgrade)", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    expect(pkg.devDependencies["electron-builder"]).toBe("26.15.3");
  });
});
