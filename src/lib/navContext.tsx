"use client";

import { createContext, useContext } from "react";
import type { NavItem } from "@/lib/nav";

/** The pages this user may open (server-filtered in the (app) layout), for the rail, the section tabs and the section pages. */
const NavCtx = createContext<NavItem[]>([]);

export function NavProvider({ items, children }: { items: NavItem[]; children: React.ReactNode }) {
  return <NavCtx.Provider value={items}>{children}</NavCtx.Provider>;
}

export const useNavItems = () => useContext(NavCtx);
