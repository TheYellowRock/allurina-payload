/**
 * Incentive rule engine — pure, driven by settings.incentives. Evaluated
 * smallest-first: the cheapest incentive that fits the situation wins. Every
 * output is a SUGGESTION — the operator edits/approves on the card, and the
 * final offer stored on the opportunity is what gets costed at conversion.
 *
 * Profitability guard: each product class has a max discount % (outlet = 0 by
 * default — 65 DH is already the floor). A % suggestion above the cap is
 * reduced (possibly to free-delivery/none) and flagged `marginProtected`.
 */
import type { Offer, PoolType, RetentionSettings, Segment } from "./config"
import type { CustomerMetrics } from "./metrics"

export type IncentiveInput = {
  type: PoolType
  metrics: Pick<CustomerMetrics, "overdueRatio" | "ltv" | "aov" | "segment">
  attempt: number
  /** Abandoned basket total (DH). */
  basketValue?: number | null
  /** Product classes in the relevant basket/history, e.g. ["outlet"]. Unknown → ["default"]. */
  productClasses?: string[]
}

const SEGMENT_RANK: Record<Segment, number> = { one_time: 0, repeat: 1, loyal: 2, vip: 3 }

function maxDiscountPct(classes: string[] | undefined, settings: RetentionSettings): number {
  const table = settings.incentives.maxDiscountPctByClass
  const list = classes && classes.length ? classes : ["default"]
  return Math.min(...list.map((c) => table[c] ?? table.default ?? 0))
}

function none(label = "Message seul, sans remise"): Offer {
  return { kind: "none", label, costDh: 0 }
}

function freeDelivery(settings: RetentionSettings, basketValue?: number | null): Offer {
  // Free delivery costs nothing extra if the basket already clears the live
  // free-delivery threshold — it's then a plain reminder of the cart rule.
  const alreadyFree = basketValue != null && basketValue >= settings.incentives.freeDeliveryMinDh
  return {
    kind: "free_delivery",
    label: "Livraison offerte",
    costDh: alreadyFree ? 0 : settings.incentives.deliveryFeeDh,
  }
}

function percent(pct: number, value: number, capped: boolean): Offer {
  return {
    kind: "percent",
    percent: pct,
    label: `-${pct}%`,
    costDh: Math.round(((pct / 100) * value) * 100) / 100,
    ...(capped ? { marginProtected: true } : {}),
  }
}

/** Apply the per-class cap to a wanted %; may degrade to free delivery or none. */
function cappedPercent(
  wantedPct: number,
  value: number,
  input: IncentiveInput,
  settings: RetentionSettings,
): Offer {
  const cap = maxDiscountPct(input.productClasses, settings)
  if (cap <= 0) {
    const fallback = freeDelivery(settings, input.basketValue ?? value)
    return { ...fallback, marginProtected: true }
  }
  if (wantedPct > cap) return percent(cap, value, true)
  return percent(wantedPct, value, false)
}

export function recommendOffer(input: IncentiveInput, settings: RetentionSettings): Offer {
  const inc = settings.incentives
  const { metrics } = input
  const value = input.basketValue && input.basketValue > 0 ? input.basketValue : metrics.aov

  // Abandoned: free delivery under the threshold; a small % only on big baskets; never stack.
  if (input.type === "abandoned") {
    const basket = input.basketValue ?? 0
    if (basket < inc.freeDeliveryMinDh) return freeDelivery(settings, basket)
    if (basket >= inc.abandonedDiscountMinBasket) {
      return cappedPercent(inc.abandonedPercent, basket, input, settings)
    }
    return none()
  }

  // Exceptional VIP: gift / exclusive from the configured list (operator picks).
  if (metrics.segment === "vip" && metrics.ltv >= inc.exceptionalVipMinLtv) {
    return {
      kind: "gift",
      label: `Cadeau VIP — ${inc.giftOptions.join(" / ")}`,
      costDh: 0,
    }
  }

  const ratio = metrics.overdueRatio
  const segRank = SEGMENT_RANK[metrics.segment]

  // Second follow-up on a loyal+ customer: message only — don't train discounts.
  if (input.attempt >= 2 && segRank >= SEGMENT_RANK.loyal) return none()

  if (ratio === null || ratio < inc.freeDeliveryMinRatio) return none()
  if (ratio < inc.percentMidMinRatio) return freeDelivery(settings)
  if (ratio < inc.percentHighMinRatio) {
    if (segRank >= SEGMENT_RANK.loyal) return cappedPercent(inc.percentMid, value, input, settings)
    return freeDelivery(settings)
  }
  // ratio >= percentHighMinRatio
  if (metrics.ltv >= inc.highValueLtv) return cappedPercent(inc.percentHigh, value, input, settings)
  return cappedPercent(inc.percentMid, value, input, settings)
}
