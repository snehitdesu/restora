/**
 * Compare what RESTORA recorded as paid online with what the gateway settled (backlog #48).
 * Pure: amounts are integer paise, so there is no rounding. Matching is by the gateway payment reference.
 */
export type RestaurantPayment = { ref: string; amountPaise: number; status: "PAID" | "REFUNDED" | "PENDING" };
export type GatewaySettlement = { ref: string; amountPaise: number };

export type ReconciliationResult = {
  matched: string[];
  /** Recorded as PAID in RESTORA but not in the gateway settlement. */
  missingFromGateway: string[];
  /** Settled by the gateway but no RESTORA payment with that reference. */
  unknownToRestaurant: string[];
  /** Both sides have the reference but the amounts differ. */
  amountMismatch: Array<{ ref: string; restaurantPaise: number; gatewayPaise: number }>;
  /** Totals of the matched and mismatched rows, for a one-line summary. */
  restaurantTotalPaise: number;
  gatewayTotalPaise: number;
};

export function reconcilePayments(payments: RestaurantPayment[], settlements: GatewaySettlement[]): ReconciliationResult {
  // PENDING and REFUNDED rows are not compared as income; a refund is matched by the gateway as a negative line, not here.
  const recorded = new Map(payments.filter((p) => p.status === "PAID").map((p) => [p.ref, p.amountPaise]));
  const settled = new Map<string, number>();
  for (const s of settlements) settled.set(s.ref, (settled.get(s.ref) ?? 0) + s.amountPaise);

  const result: ReconciliationResult = { matched: [], missingFromGateway: [], unknownToRestaurant: [], amountMismatch: [], restaurantTotalPaise: 0, gatewayTotalPaise: 0 };
  for (const [ref, amt] of recorded) {
    result.restaurantTotalPaise += amt;
    const g = settled.get(ref);
    if (g === undefined) result.missingFromGateway.push(ref);
    else if (g !== amt) result.amountMismatch.push({ ref, restaurantPaise: amt, gatewayPaise: g });
    else result.matched.push(ref);
  }
  for (const [ref, amt] of settled) {
    result.gatewayTotalPaise += amt;
    if (!recorded.has(ref)) result.unknownToRestaurant.push(ref);
  }
  return result;
}
