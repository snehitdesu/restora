/**
 * First-day setup checklist for a new outlet (backlog #1-area "first-day checklist"; stops ordering opening
 * before setup is done). Pure: the caller counts what exists; this says what is still missing and where to fix it.
 */
export type SetupFacts = {
  menuItemsActive: number;
  itemsWithoutTax: number;
  tablesOrQr: number;
  staffWithRole: number;
  printersConfigured: number;
  openingHoursSet: boolean;
  onlinePaymentConnected: boolean;
};

export type SetupStep = { id: keyof SetupFacts; label: string; done: boolean; required: boolean; where: string };

export function outletSetupSteps(f: SetupFacts): SetupStep[] {
  return [
    { id: "menuItemsActive", label: "At least one menu item is on the menu", done: f.menuItemsActive > 0, required: true, where: "Menu" },
    { id: "itemsWithoutTax", label: "Every menu item has a tax rate", done: f.itemsWithoutTax === 0, required: true, where: "Menu" },
    { id: "tablesOrQr", label: "Tables or the common QR are set up", done: f.tablesOrQr > 0, required: true, where: "Outlets" },
    { id: "staffWithRole", label: "At least one staff member has a role", done: f.staffWithRole > 0, required: true, where: "Staff" },
    { id: "printersConfigured", label: "A bill or kitchen printer is set up", done: f.printersConfigured > 0, required: false, where: "Printers" },
    { id: "openingHoursSet", label: "Opening hours are set", done: f.openingHoursSet, required: false, where: "Outlets" },
    { id: "onlinePaymentConnected", label: "Online payment is connected (optional)", done: f.onlinePaymentConnected, required: false, where: "Integrations" },
  ];
}

/** True when every required step is done: safe to open for guests. */
export function outletReadyToOpen(f: SetupFacts): boolean {
  return outletSetupSteps(f).every((s) => !s.required || s.done);
}
