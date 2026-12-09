/**
 * Account email through a Resend-compatible relay (Antideploy's built-in transactional email): the platform sets
 * RESEND_API_KEY (its own opaque token, not a re_ key), RESEND_BASE_URL and EMAIL_FROM. No network: fetch is a stub,
 * and every value below is a made-up placeholder.
 */
import { describe, expect, it } from "vitest";
import { emailFrom, postResendEmail, resendEmailsUrl, resendPasswordConfig, resendPasswordProblems, RESEND_EMAILS_URL } from "@/server/auth/passwordResetMail";
import { emailDeliveryStatus } from "@/server/auth/securityMail";
import { signupAvailability } from "@/server/auth/ownerSignup";
import { productionEnvWarnings } from "@/server/config/env";

const env = (over: Record<string, string | undefined>) => ({ NODE_ENV: "production", PUBLIC_BASE_URL: "https://restora.example.app", ...over }) as unknown as NodeJS.ProcessEnv;
const RELAY = { RESEND_API_KEY: "adp_relay_token_placeholder_0123456789", RESEND_BASE_URL: "https://relay.example.invalid/v1/resend", EMAIL_FROM: "RESTORA <restora@mail.example.invalid>" };

describe("Resend-compatible relay settings", () => {
  it("the platform's relay token, base URL and EMAIL_FROM make a usable configuration with no startup problem", () => {
    const e = env(RELAY);
    expect(resendPasswordProblems(e)).toEqual([]);
    expect(resendPasswordConfig(e)).toEqual({ apiKey: RELAY.RESEND_API_KEY, from: RELAY.EMAIL_FROM, baseUrl: "https://restora.example.app", emailsUrl: "https://relay.example.invalid/v1/resend/emails" });
    expect(emailDeliveryStatus(e)).toEqual({ configured: true, problems: [] });
    expect(signupAvailability(env({ ...RELAY, RESTORA_SIGNUP_ENABLED: "true" }))).toBe("open");
    expect(productionEnvWarnings(env({ ...RELAY, RESTORA_SIGNUP_ENABLED: "true", DATABASE_URL: "postgresql://x" })).join("\n")).not.toMatch(/signup reports itself temporarily unavailable/);
  });

  it("posts to <RESEND_BASE_URL>/emails with the relay token, exactly as to Resend", async () => {
    const cfg = resendPasswordConfig(env(RELAY))!;
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: "msg_1" }), { status: 200 });
    }) as unknown as typeof fetch;
    await postResendEmail(cfg, { to: "owner@example.com", subject: "S", text: "T", html: "<p>T</p>" }, fetchImpl);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://relay.example.invalid/v1/resend/emails");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${RELAY.RESEND_API_KEY}`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ from: RELAY.EMAIL_FROM, to: ["owner@example.com"], subject: "S", text: "T", html: "<p>T</p>" });
  });

  it("a relay refusal (e.g. its daily quota, 429) is a failed send, never a success", async () => {
    const cfg = resendPasswordConfig(env(RELAY))!;
    const fetchImpl = (async () => new Response(JSON.stringify({ name: "daily_quota_exceeded" }), { status: 429 })) as unknown as typeof fetch;
    await expect(postResendEmail(cfg, { to: "a@b.co", subject: "S", text: "T", html: "T" }, fetchImpl)).rejects.toMatchObject({ name: "PasswordEmailError" });
  });

  it("without RESEND_BASE_URL the endpoint is Resend's own and the key must be a Resend key", () => {
    expect(resendEmailsUrl(env({}))).toBe(RESEND_EMAILS_URL);
    expect(resendPasswordProblems(env({ RESEND_API_KEY: RELAY.RESEND_API_KEY, EMAIL_FROM: RELAY.EMAIL_FROM }))).toEqual([expect.stringMatching(/Resend API key \(re_/)]);
    const own = env({ RESEND_API_KEY: "re_placeholder0123456789abcd", RESEND_FROM: "RESTORA <no-reply@example.com>" });
    expect(resendPasswordConfig(own)).toMatchObject({ emailsUrl: RESEND_EMAILS_URL, from: "RESTORA <no-reply@example.com>" });
  });

  it("an unsafe RESEND_BASE_URL refuses to boot rather than send keys somewhere unexpected", () => {
    for (const bad of ["http://relay.example.invalid", "https://user:pw@relay.example.invalid", "https://relay.example.invalid/?x=1", "not a url"]) {
      const e = env({ ...RELAY, RESEND_BASE_URL: bad });
      expect(resendPasswordProblems(e)).toContainEqual(expect.stringMatching(/RESEND_BASE_URL must be an https URL/));
      expect(resendPasswordConfig(e)).toBeNull();
    }
  });

  it("RESEND_FROM wins over EMAIL_FROM; EMAIL_FROM alone (no key) does not switch email on", () => {
    expect(emailFrom(env({ RESEND_FROM: "A <a@example.com>", EMAIL_FROM: "B <b@example.com>" }))).toBe("A <a@example.com>");
    const fromOnly = env({ EMAIL_FROM: RELAY.EMAIL_FROM });
    expect(resendPasswordProblems(fromOnly)).toEqual([]);
    expect(resendPasswordConfig(fromOnly)).toBeNull();
    expect(emailDeliveryStatus(fromOnly).problems.join()).toMatch(/Not set: RESEND_API_KEY$/);
  });

  it("problems name settings, never values", () => {
    const e = env({ ...RELAY, RESEND_API_KEY: "short", RESEND_BASE_URL: "http://secret-host.invalid" });
    const text = resendPasswordProblems(e).join("\n");
    expect(text).not.toContain("short");
    expect(text).not.toContain("secret-host");
  });
});
