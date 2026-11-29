/**
 * Conversion detection — pure matching, run as step 1 of every daily run (and
 * after "Order placed" clicks). For each non-terminal opportunity, looks for a
 * real order placed after the anchor:
 *   - contacted-style opportunities anchor on first_contact_at
 *   - holdout opportunities (never contacted) anchor on created_at — an order
 *     inside the window is `holdout_organic`, the control group for lift.
 *
 * Attribution: `confirmed` when the operator had signalled intent
 * (interested / order claimed), `assisted` otherwise. incentive_cost = the
 * final offer's costDh (holdout_organic always costs 0 — no offer was made).
 */
import type { RetentionSettings } from "./config"
import type { OpportunitySnapshot } from "./selection"

const MS_PER_DAY = 86_400_000

export type RealOrder = {
  id: number
  orderReference: string | null
  total: number
  orderedAt: Date
  phoneE164: string
}

export type DetectedConversion = {
  opportunityId: number
  phoneE164: string
  orderId: number
  orderReference: string | null
  orderTotal: number
  orderedAt: Date
  attribution: "assisted" | "confirmed" | "holdout_organic"
  incentiveCost: number
}

export function detectConversions(
  opportunities: OpportunitySnapshot[],
  ordersByPhone: Map<string, RealOrder[]>,
  settings: RetentionSettings,
  now: Date,
): DetectedConversion[] {
  const windowMs = settings.attributionWindowDays * MS_PER_DAY
  const out: DetectedConversion[] = []

  for (const opp of opportunities) {
    if (opp.status === "won" || opp.status === "closed") continue

    const anchor = opp.holdout ? opp.createdAt : opp.firstContactAt
    if (!anchor) continue // open, never contacted, not holdout: nothing to attribute yet

    const orders = ordersByPhone.get(opp.phoneE164)
    if (!orders?.length) continue

    const match = orders
      .filter(
        (o) =>
          o.orderedAt.getTime() > anchor.getTime() &&
          o.orderedAt.getTime() <= Math.min(anchor.getTime() + windowMs, now.getTime()),
      )
      .sort((a, b) => a.orderedAt.getTime() - b.orderedAt.getTime())[0]
    if (!match) continue

    const attribution = opp.holdout
      ? "holdout_organic"
      : opp.status === "interested" || opp.status === "pending_verification"
        ? "confirmed"
        : "assisted"

    out.push({
      opportunityId: opp.id,
      phoneE164: opp.phoneE164,
      orderId: match.id,
      orderReference: match.orderReference,
      orderTotal: match.total,
      orderedAt: match.orderedAt,
      attribution,
      incentiveCost: attribution === "holdout_organic" ? 0 : (opp.offer?.costDh ?? 0),
    })
  }

  return out
}
