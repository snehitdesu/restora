/**
 * Phase 2 WS-A1: both hosted images run as the unprivileged `node` user. This is a STATIC check of the Dockerfiles
 * only, a regression guard. It is not container evidence: building and running the image (id -u, migrate-on-start,
 * next start, an export) needs Docker and a disposable PostgreSQL, recorded separately as acceptance rows A1-1 / A1-2.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const finalStage = (file: string) => {
  const text = fs.readFileSync(path.join(process.cwd(), ...file.split("/")), "utf8");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const lastFrom = lines.map((l, i) => (/^FROM\s/i.test(l) ? i : -1)).filter((i) => i >= 0).at(-1)!;
  return lines.slice(lastFrom);
};

describe.each(["Dockerfile", "deploy/railway/Dockerfile"])("%s runs as a non-root user", (file) => {
  const stage = finalStage(file);
  const userIdx = stage.findIndex((l) => /^USER\s/i.test(l));
  const cmdIdx = stage.findIndex((l) => /^CMD\s/i.test(l));

  it("switches to the image's `node` user before installing, building and starting, and never back to root", () => {
    expect(userIdx).toBeGreaterThan(0);
    expect(stage[userIdx]).toBe("USER node");
    expect(cmdIdx).toBeGreaterThan(userIdx);
    expect(stage.filter((l) => /^USER\s/i.test(l))).toEqual(["USER node"]);
    const firstRunAfterUser = stage.findIndex((l, i) => i > userIdx && /^RUN\s+npm\s+ci/.test(l));
    expect(firstRunAfterUser, "npm ci runs as node").toBeGreaterThan(userIdx);
  });

  it("gives /app to that user before switching, and copies every file in owned by it", () => {
    expect(stage.slice(0, userIdx)).toContain("RUN chown node:node /app");
    const copies = stage.slice(userIdx).filter((l) => /^COPY\s/i.test(l));
    expect(copies.length).toBeGreaterThan(0);
    for (const c of copies) expect(c, c).toMatch(/--chown=node:node/);
  });

  it("system packages are still installed as root, before the switch", () => {
    const apt = stage.findIndex((l) => /apt-get install/.test(l));
    expect(apt).toBeGreaterThanOrEqual(0);
    expect(apt).toBeLessThan(userIdx);
  });
});
