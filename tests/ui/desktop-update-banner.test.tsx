// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DesktopUpdateBanner } from "@/components/layout/DesktopUpdateBanner";

type Handler = (u: { version: string }) => void;
function installBridge(available: string | null, install = vi.fn(async () => ({ started: true }))) {
  let push: Handler = () => undefined;
  (window as unknown as { aharosDesktop?: unknown }).aharosDesktop = {
    updateStatus: async () => ({ current: "1.0.0-rc.9", available: available ? { version: available, testBuild: false } : null }),
    installUpdate: install,
    onUpdateAvailable: (h: Handler) => {
      push = h;
      return () => undefined;
    },
  };
  return { install, push: (v: string) => push({ version: v }) };
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { aharosDesktop?: unknown }).aharosDesktop;
});

describe("desktop update banner", () => {
  it("shows the available version and installs on the Owner's click", async () => {
    const b = installBridge("1.0.0-rc.10");
    render(<DesktopUpdateBanner visible />);
    expect(await screen.findByText(/RESTORA 1\.0\.0-rc\.10 is available/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Install update" }));
    expect(b.install).toHaveBeenCalledTimes(1);
  });

  it("says why nothing happened (e.g. not the Owner), but stays quiet when the Owner chose Later", async () => {
    const install = vi.fn().mockResolvedValueOnce({ started: false, reason: "Owner sign-in required" }).mockResolvedValueOnce({ started: false, reason: "Cancelled" });
    installBridge("1.0.0-rc.10", install);
    render(<DesktopUpdateBanner visible />);
    await userEvent.click(await screen.findByRole("button", { name: "Install update" }));
    expect(await screen.findByText("Owner sign-in required")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Install update" }));
    expect(screen.queryByText("Cancelled")).toBeNull();
  });

  it("appears when the desktop finds an update later", async () => {
    const b = installBridge(null);
    render(<DesktopUpdateBanner visible />);
    await act(async () => undefined);
    expect(screen.queryByRole("button", { name: "Install update" })).toBeNull();
    act(() => b.push("1.0.0-rc.11"));
    expect(await screen.findByText(/RESTORA 1\.0\.0-rc\.11 is available/)).toBeTruthy();
  });

  it("shows nothing in a browser, in cloud mode (no bridge) or for staff who do not run the restaurant", async () => {
    render(<DesktopUpdateBanner visible />);
    await act(async () => undefined);
    expect(screen.queryByRole("status")).toBeNull();
    cleanup();
    installBridge("1.0.0-rc.10");
    render(<DesktopUpdateBanner visible={false} />);
    await act(async () => undefined);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
