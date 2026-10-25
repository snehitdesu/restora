"use client";

import { useState } from "react";
import { Screen } from "@/site/components/Screen";
import { TabList, useTabs } from "@/site/components/Tabs";
import type { ScreenName } from "@/site/screens";

const ROLES: { role: string; screen: ScreenName; title: string; body: string; points: string[] }[] = [
  {
    role: "Owner",
    screen: "dashboard",
    title: "The whole restaurant at a glance.",
    body: "Today's sales, open orders, kitchen load, reservations, free tables, low stock and anomalies on one dashboard, with every module one click away.",
    points: ["Every module", "Analytics, finance and reports", "Settings, printers and staff access"],
  },
  {
    role: "Manager",
    screen: "finance",
    title: "The day, closed properly.",
    body: "The money desk shows the day's sales and payments by method, the cash drawer against counted cash, expenses and what is owed to vendors, until the day is closed.",
    points: ["Sales and payments by method", "Cash drawer and daily close", "Approves refunds and voids"],
  },
  {
    role: "Cashier",
    screen: "pos",
    title: "Orders and payments, fast.",
    body: "The POS puts the menu, the table and the bill on one screen. Send rounds to the kitchen and take cash, card or UPI at the counter.",
    points: ["Dine-in, takeaway, delivery", "Split and partial payments", "Bills and receipts"],
  },
  {
    role: "Kitchen",
    screen: "kitchen",
    title: "Only what the station needs.",
    body: "The kitchen display shows each station its tickets as new, in progress and ready, with table, covers and how long each ticket has waited.",
    points: ["Tickets per station", "Accept, ready, served", "Elapsed time per ticket"],
  },
];

/** "One system. Every role." Tabs switch the real screen each role works in. */
export function RoleSwitcher() {
  const [active, setActive] = useState(0);
  const { tabProps, panelProps } = useTabs(ROLES.length, active, setActive);
  return (
    <div>
      <TabList label="Choose a role">
        {ROLES.map((r, i) => (
          <button key={r.role} {...tabProps(i)}>
            {r.role}
          </button>
        ))}
      </TabList>
      {ROLES.map((r, i) => {
        return (
          <div key={r.role} {...panelProps(i)} className="mt-10 outline-none">
            {active === i && (
              <div className="s-fade-swap grid items-center gap-10 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:gap-16">
                <div>
                  <h3 className="s-h3">{r.title}</h3>
                  <p className="s-body mt-4 text-[1.0625rem]">{r.body}</p>
                  <ul className="s-ticks mt-6">
                    {r.points.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <Screen name={r.screen} className="w-full" sizes="(min-width: 1280px) 800px, (min-width: 1024px) 64vw, 100vw" />
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
