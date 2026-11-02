/**
 * Where the owner-onboarding redirect (lib/auth/setupCheck.ts) runs.
 *
 * It must be a PAGE-level redirect. Thrown from the shared (app) layout, a client navigation into the back
 * office (the sign-in page's router.replace("/dashboard")) followed the redirect to /setup but left the whole
 * shell empty until a reload: every new owner's first sign-in showed a blank screen. So the layout must not
 * call it, and every back-office page must reach it, either through gated() (lib/auth/gate.tsx) or directly.
 * The guard's rules themselves are covered by tests/integration/setup-complete-workflow.test.ts.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const APP = path.join(process.cwd(), "src", "app", "(app)");
const read = (p: string) => fs.readFileSync(p, "utf8");
function pages(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(path.join(dir, e.name)) : e.name === "page.tsx" ? [path.join(dir, e.name)] : []));
}

describe("owner onboarding redirect placement", () => {
  it("the shared (app) layout does not redirect to /setup", () => {
    expect(read(path.join(APP, "layout.tsx"))).not.toMatch(/checkSetupRequired|setupRedirectFor/);
  });

  it("gated() applies the onboarding redirect", () => {
    expect(read(path.join(process.cwd(), "src", "lib", "auth", "gate.tsx"))).toMatch(/await checkSetupRequired\(ctx,/);
  });

  it("every back-office page goes through gated() or applies the redirect itself", () => {
    const all = pages(APP);
    expect(all.length).toBeGreaterThan(80);
    const uncovered = all.filter((p) => !/\bgated\(/.test(read(p)) && !/await checkSetupRequired\(/.test(read(p)));
    expect(uncovered.map((p) => path.relative(APP, p))).toEqual([]);
  });
});
