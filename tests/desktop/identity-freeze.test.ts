/**
 * What must never change for installed RESTORA Desktop copies to upgrade in place and keep their data
 * (desktop-first separation plan, docs/archived-features.md):
 *
 *  - installer identity: appId, executableName, the per-user NSIS install and deleteAppDataOnUninstall: false
 *    (a new appId installs a second app and orphans the data);
 *  - the <appData>/Aharos data folder and the server's desktop edition (AHAROS_DESKTOP=1), with an allow-listed
 *    environment so a user variable cannot switch deferred features back on;
 *  - migration history: the files that existed at 9f38b98 are byte-for-byte the same (the desktop migrator refuses
 *    a database whose applied migration changed) and none was removed; new migrations may only be appended;
 *  - the schema keeps every table (deferred features keep theirs).
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { childEnv } from "../../desktop/main/policy";
import { loadMigrations } from "../../desktop/runtime/migrator";

const root = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const lf = (s: string) => s.replace(/\r\n/g, "\n");
const yamlValue = (yaml: string, key: string) => new RegExp(`^\\s*${key}:\\s*(.+?)\\s*$`, "m").exec(yaml)?.[1];

/** name → sha256 of the LF-normalised migration.sql, as of 9f38b98 (the release the café PC upgrades from). */
const PINNED: Array<[string, string]> = [
["20260927162438_init", "636fb232469c3e6ac77d902a2f7c83b4ef198cb733a241234ed616706caa363a"],
  ["20260928120000_loyalty_order_idempotency", "4888ce8757cea2f7155039ec4d88c88be0fcb2e845e3fb28286fe3dff13d006c"],
  ["20260928130000_payment_idempotency_keys", "c71f3571ee29f2c422bff31d0b7c09052fc3fb4d24ba2a447f15cf90ad6e5c8e"],
  ["20260928140000_reconciliation_kind", "d2569a61dafe5af638df931eb1a79a2afa9081fc11b35db00af9ea7b743f9216"],
  ["20260928150000_export_job_details", "798ab4b12b250fa073e501436951234f0a33ad799c8ac4a2f662e26bddbaf389"],
  ["20260928160000_hardening", "b423487280949604ca7ccf9e40c16ea81f1e33c55e87af54f858f9271a62776f"],
  ["20260930100000_payment_idempotency", "b77b700e937d0b8783b7501c71752acc924602223ae9d54e0f1239ea7ddd0867"],
  ["20261001120000_password_tokens", "4c6d6cc813a985b5a4ef28836467d02307da6da2f5f9eda94a3095736b1c7587"],
  ["20261004090000_export_lifecycle", "5394ddb3a54cceb768f5fe3976a0deb815fe2acc8e005ef3b0fc757585fa5995"],
  ["20261004120000_session_security", "38a79a97b53d47ebe0eb87c5a35291aabe2a2fe674c73e4e7f6c34c0a4409169"],
  ["20261005100000_webhook_tenant_binding", "85611a8551975b01b7ac8a9d2526b88adfd971a51513ad3cb64cafd0fd22d84a"],
  ["20261006100000_inventory_procurement", "39d73c0cd6b2c784b82bf04601d2a691ca31abd1446f9d7d4e8dc1a9ae20e420"],
  ["20261007100000_finance", "30b9fdac429d2a374087e51be3020adbf1eb11233750cff0318f67dc0929f8ba"],
  ["20261008100000_staff_mobile", "68a53f05a0d47c9a7e566ba30cff45f68d3520d4817e1666b872efcc5b6ce60c"],
  ["20261009100000_integrations", "ad826f4a8ec78288c77b4c17acdd91e4c91c7babcab80a99105cd8b449674e11"],
  ["20261010100000_kot_number_sequence", "5dc11d4b525c36d60b2ec26397ea18ef663a8d2410daea9bd6f26739ad33323d"],
  ["20261011100000_fk_indexes", "03f2705f3682e0b4bb9286ec6456682c667498cf93b12954ad02fef1ea8be91c"],
  ["20261012100000_core_gaps", "05fd5d1ecb3917ad68081a87c59ea5d20c90c67a3ed28532c9f7433d0e4206f1"],
  ["20261013100000_reorder_engine", "e0b289a15c478e167cde140e9ff7ad1d3d5de5087b5a5914708b365252b7cf3a"],
  ["20261014100000_money_desk_production", "716dc41d5fefcccb63f3adb5f61e631c304f3330ca51f2b4f2766e450d61ef06"],
  ["20261015100000_costing_engineering", "d1c3b1551ee042303e9133e511d6d2db948e1f358030f319abbe6a8062bb7152"],
  ["20261016100000_integrations_control_room", "93d812f1c62d8df9fc4728f25f9853d91ad85d4b35a39112d526d0f6de2fbc7a"],
  ["20261017100000_growth_crm", "f8d16a3c3ff757c2e196f9d2db32ff0cf9b072f1c80ceb9dd89ed5474b8ff772"],
  ["20261018100000_floor_ops", "c4ac533d3f9c7e0ae0eaf95cb532c66e93376fc3fe304de591efb421509309ef"],
  ["20261019100000_purchasing_rules_expiry", "5fe71787b834f914de7370be698b183443f90a0dd1739dcea5885c8060850467"],
  ["20261020100000_staff_ops", "a6d8500771807da491a0c327025531f1b845dd8b7333a6b7f46a5fc7983eaf2e"],
  ["20261021100000_append_only_rate_limit", "ea1192df42f75ebed0032c36c0b34fe9b55164d07127387f6695ad52c57ddaab"],
  ["20261022100000_cloud_sync", "fb06408625f3386f98689d8efed8b3d9deabee7d8bdada3e7406497a95775443"],
  ["20261023100000_owner_recovery", "725116c10e85892d556a373c87bb496c1e614279708691b87934f35d47e66508"],
  ["20261024100000_upi_checkout", "5781aef39e2ecccbd278c06320c80323a0085ed44c58a115aa617a00e87e0442"],
  ["20261025100000_recipe_estimates", "b5384503d83ff65c0b017482a8bcffa332aee974e7f3c950a8a6b6c4fde09018"],
  ["20261026100000_outlet_common_qr", "41008861b4bcd1db7a0e53f8845a2a7dc9b146e1a9838b67890e85facbbd660f"],
];

describe("installer identity", () => {
  const yml = read("electron-builder.yml");
  it.each([["appId", "com.aharos.desktop"], ["productName", "RESTORA"], ["executableName", "Aharos"], ["oneClick", "false"], ["perMachine", "false"], ["deleteAppDataOnUninstall", "false"]])("%s is %s", (key, value) => {
    expect(yamlValue(yml, key)).toBe(value);
  });
  it("packages the Electron that package.json installs (a stale pin shipped rc.9's first build with the old Electron)", () => {
    const pkg = JSON.parse(read("package.json")) as { devDependencies: Record<string, string> };
    expect(yamlValue(yml, "electronVersion")).toBe(pkg.devDependencies.electron);
  });
});

describe("data folder and edition", () => {
  const main = read("desktop/main/main.ts");
  it("keeps data in <appData>/Aharos", () => {
    expect(main).toContain('path.join(app.getPath("appData"), "Aharos")');
  });
  it("starts the server as the desktop edition", () => {
    expect(main).toMatch(/AHAROS_DESKTOP: "1"/);
  });
  it("a user's AHAROS_DESKTOP_FEATURES (or any AHAROS_*) never reaches the server", () => {
    const env = childEnv({ PATH: "x", AHAROS_DESKTOP_FEATURES: "cloudSync,guestQr", AHAROS_DESKTOP: "0" } as unknown as NodeJS.ProcessEnv, { AHAROS_DESKTOP: "1" });
    expect(env.AHAROS_DESKTOP_FEATURES).toBeUndefined();
    expect(env.AHAROS_DESKTOP).toBe("1");
    expect(main).not.toContain("AHAROS_DESKTOP_FEATURES");
  });
});

describe("migration history", () => {
  const current = loadMigrations(path.join(root, "prisma", "migrations"));
  const byName = new Map(current.map((m) => [m.name, m]));

  it("every migration of 9f38b98 is still there, unchanged", () => {
    for (const [name, sha] of PINNED) {
      const m = byName.get(name);
      expect(m, `${name} was removed`).toBeDefined();
      expect(createHash("sha256").update(lf(m!.sql), "utf8").digest("hex"), `${name} was edited`).toBe(sha);
    }
  });

  it("new migrations are only appended after them", () => {
    const names = current.map((m) => m.name);
    expect(names.slice(0, PINNED.length)).toEqual(PINNED.map(([n]) => n));
  });

  it("the desktop schema is still SQLite and keeps every table", () => {
    expect(read("prisma/migrations/migration_lock.toml")).toMatch(/provider = "sqlite"/);
    expect(read("prisma/schema.prisma").match(/^model \w+ \{/gm)?.length).toBeGreaterThanOrEqual(124);
  });
});
