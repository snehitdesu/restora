"use client";

import { useEffect } from "react";

/**
 * One-click bill printing from the POS payment dialog (`/pos/bill/:id?print=1&back=pos`): the print dialog opens as
 * soon as the bill is on screen, and when it closes the cashier is back on the POS. Runs once per page load; a page
 * opened without `print=1` (view, reprint) never prints by itself.
 */
export function AutoPrint({ back }: { back?: string | null }) {
  useEffect(() => {
    let done = false;
    // Take `print=1` out of the address at once, so Refresh or a bookmark shows the bill without printing it again.
    try {
      const u = new URL(window.location.href);
      if (u.searchParams.has("print")) {
        u.searchParams.delete("print");
        window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
      }
    } catch {
      /* the address stays as it was */
    }
    const after = () => {
      if (done) return;
      done = true;
      if (back === "pos") window.location.assign("/pos");
    };
    window.addEventListener("afterprint", after);
    // Let fonts and layout settle so the first print has the final page.
    const t = window.setTimeout(() => {
      try {
        window.print();
      } catch {
        /* the page's Print button stays available */
      }
    }, 350);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("afterprint", after);
    };
  }, [back]);
  return null;
}
