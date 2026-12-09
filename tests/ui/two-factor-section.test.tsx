// @vitest-environment jsdom
/** Account security: turning two-step sign-in on (QR, first code, backup codes once) and off (a code). */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SecurityPanel } from "@/app/account/security/SecurityPanel";
import { fail, installFetch, posts, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/account/security" }));
beforeEach(installFetch);
afterEach(teardown);

const security = {
  email: "owner@cafe.in", emailVerifiedAt: "2026-11-01T00:00:00Z", emailDelivery: { configured: true, problems: [] },
  recovery: { eligible: true, remaining: 10, total: 10, generatedAt: "2026-11-02T00:00:00Z", activeOwners: 2 },
  pin: { set: false, updatedAt: null, locked: false, disabled: false }, authMethod: "PASSWORD",
};

describe("two-step sign-in on the account page", () => {
  it("off: turning it on shows the QR and key, needs a first code, then shows the backup codes once", async () => {
    let enabled = false;
    state.routes = {
      "GET /api/auth/security": () => security,
      "GET /api/auth/two-factor": () => (enabled ? { enabled: true, enabledAt: "2026-11-30T10:00:00Z", backupCodesLeft: 8 } : { enabled: false, enabledAt: null, backupCodesLeft: 0 }),
      "POST /api/auth/two-factor": (c) => {
        if (c.body.action === "begin") return { secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", uri: "otpauth://totp/RESTORA:owner%40cafe.in?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP" };
        if (c.body.code !== "123456") return fail(400, "ValidationError", "That code is not right.");
        enabled = true;
        return { backupCodes: ["AAAA-BBBB-CCCC-DDDD", "EEEE-FFFF-GGGG-HHHH"] };
      },
    };
    const user = userEvent.setup();
    render(<SecurityPanel />);
    await user.click(await screen.findByRole("button", { name: "Turn on two-step sign-in" }));
    expect(await screen.findByLabelText("QR code to add RESTORA to your authenticator app")).toBeInTheDocument();
    expect(screen.getByText("JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP")).toBeInTheDocument();
    const code = screen.getByLabelText(/Type the 6-digit code/);
    await user.type(code, "000000");
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByText("That code is not right.")).toBeInTheDocument();
    await user.clear(code);
    await user.type(code, "123456");
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByText(/shown only once/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Backup codes" })).toHaveTextContent("AAAA-BBBB-CCCC-DDDD");
    await user.click(screen.getByRole("button", { name: "I have saved them" }));
    expect(await screen.findByText(/8 backup codes left/)).toBeInTheDocument();
    expect(screen.queryByText("AAAA-BBBB-CCCC-DDDD")).not.toBeInTheDocument();
  });

  it("on: turning it off needs a code", async () => {
    state.routes = {
      "GET /api/auth/security": () => security,
      "GET /api/auth/two-factor": () => ({ enabled: true, enabledAt: "2026-11-30T10:00:00Z", backupCodesLeft: 2 }),
      "POST /api/auth/two-factor": () => ({ enabled: false }),
    };
    const user = userEvent.setup();
    render(<SecurityPanel />);
    expect(await screen.findByText(/running out of backup codes/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Turn off two-step sign-in" }));
    await user.type(screen.getByLabelText("A code from your app, or a backup code"), "654321");
    await user.click(screen.getByRole("button", { name: "Turn off" }));
    expect(await screen.findByText(/Two-step sign-in is off/)).toBeInTheDocument();
    expect(posts().at(-1)!.body).toEqual({ action: "disable", code: "654321" });
  });
});
