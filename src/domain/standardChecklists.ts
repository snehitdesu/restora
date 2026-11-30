/**
 * Ready-made day-open and day-close duty lists (must-do: restaurant operations). A manager adds them with one tap on
 * the Checklists screen and can edit them afterwards like any list. Pure data.
 */
export type StandardChecklist = { name: string; kind: "OPENING" | "CLOSING"; items: Array<{ title: string; description?: string }> };

export const STANDARD_CHECKLISTS: StandardChecklist[] = [
  {
    name: "Day open",
    kind: "OPENING",
    items: [
      { title: "Count the cash float in the drawer", description: "Note the amount; it starts the day on the Money desk." },
      { title: "Print a test page on each printer", description: "Settings > Printers > Test print. Check paper and that both bills and kitchen tickets come out." },
      { title: "Kitchen screen on and showing today's tickets" },
      { title: "Check stock of the busiest dishes; mark anything unavailable as sold out", description: "Menu > Sold out, so guests and staff cannot order it." },
      { title: "Open the guest QR menu on a phone", description: "Check it loads and guest ordering is not paused by mistake." },
      { title: "Look at today's reservations and table requests" },
    ],
  },
  {
    name: "Day close",
    kind: "CLOSING",
    items: [
      { title: "Every order is paid or cancelled", description: "Open orders on the POS should be empty." },
      { title: "Count the cash and enter it on the Money desk", description: "Explain any difference from the expected cash." },
      { title: "Print the day summary" },
      { title: "Note dishes that ran out or are low for tomorrow" },
      { title: "Close the day", description: "Dashboard > Close the day." },
    ],
  },
];
