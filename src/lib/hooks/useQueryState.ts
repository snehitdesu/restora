"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * A screen choice (tab, filter) kept in the address bar as `?key=value` (UX fix list 2026-11-25): a link or a bookmark
 * opens the same view, and Refresh keeps it. The default value is left out of the address. Read after mount (the
 * server renders the default) and written with replaceState, so it adds no Back-button steps.
 */
export function useQueryState<T extends string>(key: string, fallback: T, allowed?: readonly T[]): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(fallback);
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get(key);
    if (v !== null && (!allowed || (allowed as readonly string[]).includes(v))) setValue(v as T);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read the address once, on mount
  }, [key]);
  const set = useCallback((v: T) => {
    setValue(v);
    const p = new URLSearchParams(window.location.search);
    if (v === fallback || v === "") p.delete(key);
    else p.set(key, v);
    const qs = p.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
  }, [key, fallback]);
  return [value, set];
}
