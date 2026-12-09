/**
 * V6 increment 16: Desktop Cloud Mode policy (desktop/main/cloudMode.ts), pure.
 * docs/v6/DESKTOP_CLOUD_ACCEPTANCE.md DC-01, DC-02, DC-07, DC-11 (the policy half; the window half is desktop E2E).
 */
import { describe, it, expect } from "vitest";
import { DATA_OWNERSHIP_TEXT, cloudStartUrl, needsModeChoice, reconnectDelayMs, resolveDesktopMode, validateCloudOrigin, validateModeChoice } from "../../desktop/main/cloudMode";
import { isAllowedRendererRequest, isAppUrl } from "../../desktop/main/policy";

describe("validateCloudOrigin", () => {
  it("accepts an https address and returns only its origin", () => {
    expect(validateCloudOrigin("https://restaurant.example.com")).toEqual({ ok: true, origin: "https://restaurant.example.com" });
    expect(validateCloudOrigin("  https://restaurant.example.com/  ")).toEqual({ ok: true, origin: "https://restaurant.example.com" });
    expect(validateCloudOrigin("https://pos.example.in:8443")).toEqual({ ok: true, origin: "https://pos.example.in:8443" });
  });

  it("refuses plain http, credentials, paths, queries, bare names and junk", () => {
    for (const bad of ["http://restaurant.example.com", "https://user:pw@restaurant.example.com", "https://restaurant.example.com/login", "https://restaurant.example.com/?x=1", "https://restaurant.example.com/#a", "https://intranet", "javascript:alert(1)", "file:///C:/x", "", "   ", 42, null, "https://exa mple.com", `https://${"a".repeat(300)}.com`]) {
      expect(validateCloudOrigin(bad).ok, String(bad).slice(0, 40)).toBe(false);
    }
  });

  it("allows plain http only for a loopback test server, and only when asked", () => {
    expect(validateCloudOrigin("http://localhost:3999").ok).toBe(false);
    expect(validateCloudOrigin("http://localhost:3999", { allowLoopbackHttp: true })).toEqual({ ok: true, origin: "http://localhost:3999" });
    expect(validateCloudOrigin("http://192.168.1.5:3000", { allowLoopbackHttp: true }).ok).toBe(false);
  });
});

describe("resolveDesktopMode", () => {
  it("an install without a mode is local (every install made before Cloud Mode keeps working unchanged)", () => {
    expect(resolveDesktopMode({})).toEqual({ mode: "local" });
    expect(resolveDesktopMode({ mode: "local", cloudOrigin: "https://ignored.example.com" })).toEqual({ mode: "local" });
  });

  it("cloud with a valid address; anything wrong is reported, never a silent fall-back to local data", () => {
    expect(resolveDesktopMode({ mode: "cloud", cloudOrigin: "https://r.example.com" })).toEqual({ mode: "cloud", origin: "https://r.example.com" });
    expect(resolveDesktopMode({ mode: "cloud", cloudOrigin: "http://r.example.com" }).mode).toBe("misconfigured");
    expect(resolveDesktopMode({ mode: "cloud" }).mode).toBe("misconfigured");
    expect(resolveDesktopMode({ mode: "both" }).mode).toBe("misconfigured");
  });
});

describe("first-run choice and the mode page's answer", () => {
  it("is asked whenever no mode is chosen and there is no restaurant database", () => {
    // A brand-new install, and a first run closed or killed on the mode page (its config.json exists, without a mode),
    // look the same here: both are asked, so the second is never silently local.
    expect(needsModeChoice({}, false)).toBe(true);
    expect(needsModeChoice({ mode: undefined }, false)).toBe(true);
  });

  it("never asks an install that already chose, or that has a restaurant database", () => {
    expect(needsModeChoice({}, true)).toBe(false); // an install from before Cloud Mode (no mode, database): stays local
    expect(needsModeChoice({ mode: "local" }, true)).toBe(false);
    expect(needsModeChoice({ mode: "local" }, false)).toBe(false); // chose local; the database is created next
    expect(needsModeChoice({ mode: "cloud" }, false)).toBe(false); // cloud never gets a database
    expect(needsModeChoice({ mode: "cloud" }, true)).toBe(false);
    expect(needsModeChoice({ mode: "bogus" }, false)).toBe(false); // handled by resolveDesktopMode as misconfigured
    expect(resolveDesktopMode({})).toEqual({ mode: "local" }); // a pre-Cloud-Mode config without a mode is local
  });

  it("accepts exactly { mode: 'local' } or { mode: 'cloud', cloudOrigin }", () => {
    expect(validateModeChoice({ mode: "local" })).toEqual({ ok: true, value: { mode: "local" } });
    expect(validateModeChoice({ mode: "cloud", cloudOrigin: "https://r.example.com/" })).toEqual({ ok: true, value: { mode: "cloud", origin: "https://r.example.com" } });
    expect(validateModeChoice({ mode: "cloud", cloudOrigin: "http://r.example.com" }).ok).toBe(false);
    expect(validateModeChoice({ mode: "local", cloudOrigin: "https://r.example.com" }).ok).toBe(false);
    expect(validateModeChoice({ mode: "cloud", cloudOrigin: "https://r.example.com", databaseUrl: "postgres://x" }).ok).toBe(false);
    expect(validateModeChoice("cloud").ok).toBe(false);
    expect(validateModeChoice([]).ok).toBe(false);
  });
});

describe("navigation in cloud mode uses the same origin policy as local mode", () => {
  const origin = "https://r.example.com";
  it("only the hosted origin is loadable; another site, a look-alike host and credentials are refused", () => {
    expect(isAppUrl(cloudStartUrl(origin), origin)).toBe(true);
    expect(isAppUrl("https://r.example.com/pos", origin)).toBe(true);
    expect(isAppUrl("https://r.example.com.evil.test/login", origin)).toBe(false);
    expect(isAppUrl("http://r.example.com/login", origin)).toBe(false);
    expect(isAppUrl("https://x@r.example.com/login", origin)).toBe(false);
    expect(isAllowedRendererRequest("https://cdn.evil.test/x.js", origin)).toBe(false);
    expect(isAllowedRendererRequest("http://localhost:37310/api/orders", origin)).toBe(false); // never the local server
  });
});

describe("reconnecting and the data-ownership text", () => {
  it("retries at 5, 10, 20, 40 then every 60 seconds", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(reconnectDelayMs)).toEqual([5000, 10000, 20000, 40000, 60000, 60000, 60000]);
  });
  it("says where the data lives and that switching moves nothing", () => {
    expect(DATA_OWNERSHIP_TEXT.local).toMatch(/stored on this computer/);
    expect(DATA_OWNERSHIP_TEXT.cloud).toMatch(/Nothing is stored here/);
    expect(DATA_OWNERSHIP_TEXT.switching).toMatch(/does not move or merge anything/);
  });
});
