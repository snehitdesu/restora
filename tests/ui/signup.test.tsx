// @vitest-environment jsdom
/** /signup and /signup/complete: the owner's browser flow (states, field errors, focus, closed registration). */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SignupForm } from "@/app/signup/SignupForm";
import { SignupNotOpen } from "@/app/signup/SignupNotOpen";
import { SignupCompleteForm } from "@/app/signup/complete/SignupCompleteForm";
import { SIGNUP_CLOSED_MESSAGE, SIGNUP_CONTACT_EMAIL, SIGNUP_LINK_MESSAGES, SIGNUP_SENT_MESSAGE, SIGNUP_STARTER_FAILED_MESSAGE, SIGNUP_UNAVAILABLE_MESSAGE } from "@/constants/signup";
import { fail, installFetch, posts, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/signup" }));
beforeEach(installFetch);
afterEach(() => {
  teardown();
  window.location.hash = "";
});

const TOKEN = "T".repeat(43);

async function fill(values: Partial<Record<string, string>>) {
  const labels: Record<string, RegExp> = { organizationName: /^Restaurant or organization name/, outletName: /^First outlet name/, ownerName: /^Your name/, email: /^Your email/ };
  for (const [k, v] of Object.entries(values)) if (v) await userEvent.type(screen.getByLabelText(labels[k]), v);
}

describe("sign-up form", () => {
  it("labels every field, explains empty fields next to them and focuses the first", async () => {
    render(<SignupForm />);
    await userEvent.click(await screen.findByRole("button", { name: "Send confirmation link" }));
    expect(screen.getByLabelText(/^Restaurant or organization name/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/^Restaurant or organization name/)).toHaveFocus();
    expect(screen.getByText("Enter your email address")).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });

  it("sends the four fields only, then shows check-your-inbox with resend and change-email", async () => {
    state.routes = { "POST /api/auth/signup/request": () => ({ message: SIGNUP_SENT_MESSAGE, expiresInHours: 24 }) };
    render(<SignupForm />);
    await fill({ organizationName: "Spice Route", outletName: "Main branch", ownerName: "Asha Rao", email: "asha@example.com" });
    await userEvent.click(screen.getByRole("button", { name: "Send confirmation link" }));
    expect(await screen.findByText(SIGNUP_SENT_MESSAGE)).toBeInTheDocument();
    expect(posts()[0].body).toEqual({ organizationName: "Spice Route", outletName: "Main branch", ownerName: "Asha Rao", email: "asha@example.com" });
    expect(screen.getByText("asha@example.com")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Send the link again" }));
    expect(await screen.findByText(/Only the newest link works/)).toBeInTheDocument();
    expect(posts()).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "Use a different email address" }));
    expect(screen.getByLabelText(/^Your email/)).toBeInTheDocument();
  });

  it("server field errors appear next to their field; rate limit and unavailability are explained", async () => {
    state.routes = { "POST /api/auth/signup/request": () => fail(422, "ValidationError", "Validation failed", { fieldErrors: { email: ["Enter a valid email address"] } }) };
    render(<SignupForm />);
    await fill({ organizationName: "Spice Route", outletName: "Main", ownerName: "Asha", email: "asha@x" });
    await userEvent.click(screen.getByRole("button", { name: "Send confirmation link" }));
    expect(await screen.findByText("Enter a valid email address")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Your email/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/^Your email/)).toHaveFocus();

    state.routes = { "POST /api/auth/signup/request": () => fail(429, "RateLimitError", "Too many requests") };
    await userEvent.click(screen.getByRole("button", { name: "Send confirmation link" }));
    expect(await screen.findByText(/Too many attempts/)).toBeInTheDocument();

    state.routes = { "POST /api/auth/signup/request": () => fail(503, "SignupUnavailableError", SIGNUP_UNAVAILABLE_MESSAGE) };
    await userEvent.click(screen.getByRole("button", { name: "Send confirmation link" }));
    expect(await screen.findByText(SIGNUP_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
  });
});

describe("closed registration", () => {
  it("shows a helpful page instead of a form", () => {
    render(<SignupNotOpen reason="closed" />);
    expect(screen.getByText(SIGNUP_CLOSED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("link", { name: "Go to sign in" })).toHaveAttribute("href", "/login");
    expect(screen.getByRole("link", { name: SIGNUP_CONTACT_EMAIL })).toHaveAttribute("href", `mailto:${SIGNUP_CONTACT_EMAIL}`);
  });
  it("and a temporarily-unavailable page when email cannot be sent", () => {
    render(<SignupNotOpen reason="unavailable" />);
    expect(screen.getByText(SIGNUP_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
  });
});

describe("the page the email link opens", () => {
  it("reads the token from the fragment, removes it from the address bar, and posts it only in the body", async () => {
    window.location.hash = `#token=${TOKEN}`;
    state.routes = {
      "POST /api/auth/signup/check": () => ({ state: "ready", email: "asha@example.com", organizationName: "Spice Route", outletName: "Main branch" }),
      "POST /api/auth/signup/complete": () => ({ user: { name: "Asha", email: "asha@example.com" }, next: "/dashboard" }),
    };
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, hash: `#token=${TOKEN}`, pathname: "/signup/complete", assign });
    render(<SignupCompleteForm />);
    expect(await screen.findByText(/Email confirmed: asha@example.com/)).toBeInTheDocument();
    expect(screen.getByText("Spice Route")).toBeInTheDocument();
    expect(posts()[0]).toMatchObject({ path: "/api/auth/signup/check", body: { token: TOKEN } });
    expect(posts()[0].url).not.toContain(TOKEN);

    await userEvent.type(screen.getByLabelText(/^Choose a password/), "Tandoor!Night77");
    await userEvent.type(screen.getByLabelText(/^Repeat the password/), "Tandoor!Night78");
    await userEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByText("The passwords do not match")).toBeInTheDocument();
    expect(posts()).toHaveLength(1);

    await userEvent.clear(screen.getByLabelText(/^Repeat the password/));
    await userEvent.type(screen.getByLabelText(/^Repeat the password/), "Tandoor!Night77");
    await userEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/dashboard"));
    expect(posts()[1]).toMatchObject({ path: "/api/auth/signup/complete", body: { token: TOKEN, password: "Tandoor!Night77" } });
    vi.unstubAllGlobals();
  });

  it.each([
    ["expired", "Start again"],
    ["used", "Go to sign in"],
    ["closed", "Go to sign in"],
  ] as const)("a %s link shows its message and the right next step", async (linkState, action) => {
    vi.stubGlobal("location", { ...window.location, hash: `#token=${TOKEN}`, pathname: "/signup/complete", assign: vi.fn() });
    state.routes = { "POST /api/auth/signup/check": () => ({ state: linkState, message: SIGNUP_LINK_MESSAGES[linkState] }) };
    render(<SignupCompleteForm />);
    expect(await screen.findByText(SIGNUP_LINK_MESSAGES[linkState])).toBeInTheDocument();
    expect(screen.getByRole("link", { name: action })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Choose a password/)).toBeNull();
    vi.unstubAllGlobals();
  });

  it("no token at all: invalid link, nothing is posted", async () => {
    render(<SignupCompleteForm />);
    expect(await screen.findByText(SIGNUP_LINK_MESSAGES.invalid)).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });

  it("a password the server refuses is explained and the form stays", async () => {
    vi.stubGlobal("location", { ...window.location, hash: `#token=${TOKEN}`, pathname: "/signup/complete", assign: vi.fn() });
    state.routes = {
      "POST /api/auth/signup/check": () => ({ state: "ready", email: "a@b.co", organizationName: "R", outletName: "O" }),
      "POST /api/auth/signup/complete": () => fail(422, "ValidationError", "Use at least 10 characters", { fieldErrors: { password: ["Use at least 10 characters"] } }),
    };
    render(<SignupCompleteForm />);
    await userEvent.type(await screen.findByLabelText(/^Choose a password/), "short1");
    await userEvent.type(screen.getByLabelText(/^Repeat the password/), "short1");
    await userEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByText("Use at least 10 characters")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create workspace" })).toBeEnabled();
    vi.unstubAllGlobals();
  });
});

describe("the optional Coders' Cafe starter data", () => {
  const ready = (offered: boolean) => () => ({ state: "ready", email: "asha@example.com", organizationName: "Spice Route", outletName: "Main branch", starterDataOffered: offered });
  async function createWith(password = "Tandoor!Night77") {
    await userEvent.type(await screen.findByLabelText(/^Choose a password/), password);
    await userEvent.type(screen.getByLabelText(/^Repeat the password/), password);
    await userEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  }

  it("is not shown, and not sent, where the site does not offer it", async () => {
    vi.stubGlobal("location", { ...window.location, hash: `#token=${TOKEN}`, pathname: "/signup/complete", assign: vi.fn() });
    state.routes = { "POST /api/auth/signup/check": ready(false), "POST /api/auth/signup/complete": () => ({ next: "/dashboard", starter: null }) };
    render(<SignupCompleteForm />);
    await screen.findByText(/Email confirmed/);
    expect(screen.queryByRole("checkbox")).toBeNull();
    await createWith();
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].body).toEqual({ token: TOKEN, password: "Tandoor!Night77" });
    vi.unstubAllGlobals();
  });

  it("is offered unticked with its explanation; unticked sends false, ticked sends true", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, hash: `#token=${TOKEN}`, pathname: "/signup/complete", assign });
    state.routes = { "POST /api/auth/signup/check": ready(true), "POST /api/auth/signup/complete": () => ({ next: "/dashboard", starter: { menuItems: 149, tablesCreated: [] } }) };
    const { unmount } = render(<SignupCompleteForm />);
    const box = await screen.findByRole("checkbox", { name: /Start with the Coders' Cafe starter data/ });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(/not your restaurant's data/);
    expect(box).toHaveAccessibleDescription(/T01–T10/);
    await createWith();
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/dashboard"));
    expect(posts()[1].body).toEqual({ token: TOKEN, password: "Tandoor!Night77", starterData: false });
    unmount();

    render(<SignupCompleteForm />);
    await userEvent.click(await screen.findByRole("checkbox", { name: /Start with the Coders' Cafe starter data/ }));
    await createWith();
    await waitFor(() => expect(posts()).toHaveLength(4));
    expect(posts()[3].body).toEqual({ token: TOKEN, password: "Tandoor!Night77", starterData: true });
    vi.unstubAllGlobals();
  });

  it("a failed import is explained, nothing claims success, and the form stays for a retry", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, hash: `#token=${TOKEN}`, pathname: "/signup/complete", assign });
    state.routes = { "POST /api/auth/signup/check": ready(true), "POST /api/auth/signup/complete": () => fail(503, "SignupStarterDataError", SIGNUP_STARTER_FAILED_MESSAGE) };
    render(<SignupCompleteForm />);
    await userEvent.click(await screen.findByRole("checkbox", { name: /Start with the Coders' Cafe starter data/ }));
    await createWith();
    expect(await screen.findByText(SIGNUP_STARTER_FAILED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(/is ready/)).toBeNull();
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole("checkbox", { name: /Start with the Coders' Cafe starter data/ })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Create workspace" })).toBeEnabled();
    vi.unstubAllGlobals();
  });
});
