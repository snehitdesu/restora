/**
 * The desktop app serves the same build as the hosted server and opens "/". On the hosted server "/" is the public
 * website; in the desktop build it must go to the operator app (sign-in when there is no session). The website
 * pages themselves are shared with the website project and must not carry this rule, so it lives in next.config.
 *
 * Regression: the website import of 2026-11-11 (dd65819) dropped the redirect from the home page, and the
 * packaged desktop opened on the marketing site instead of sign-in.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config.mjs";

afterEach(() => vi.unstubAllEnvs());

describe("home page of the desktop build", () => {
  it("the desktop (standalone) build sends / to the operator app", async () => {
    vi.stubEnv("AHAROS_STANDALONE", "1");
    expect(await nextConfig.redirects!()).toEqual([{ source: "/", destination: "/dashboard", permanent: false }]);
  });

  it("the hosted build keeps the website at /", async () => {
    vi.stubEnv("AHAROS_STANDALONE", "");
    expect(await nextConfig.redirects!()).toEqual([]);
  });

  it("the destination is a page the middleware protects, so a signed-out desktop lands on sign-in", async () => {
    const { PROTECTED_PAGES } = await import("@/middleware");
    expect(PROTECTED_PAGES).toContain("/dashboard");
  });
});
