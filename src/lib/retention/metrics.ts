/**
 * Per-customer purchasing metrics — pure math, no I/O. Fed by db.ts with a
 * customer's orders, returns everything retention_customers stores.
 *
 * "Real" purchase = confirmed | packing | shipped | delivered (see
 * docs/retention-feasibility.md §2). `pending` doesn't count toward LTV but
 * sets hasPendingOrder so the selection gates can avoid messaging someone whose
 * order is about to be confirmation-called anyway. `cancelled` is ignored.
 */
import type { RetentionSettings, Segment } from "./config"

export const REAL_ORDER_STATUSES = new Set(["confirmed", "packing", "shipped", "delivered"])

export type OrderLite = {
  id: number | string
  total: number
  orderedAt: string | Date
  status: string
}

export type CustomerMetrics = {
  ordersCount: number
  ltv: number
  aov: number
  firstOrderAt: Date | null
  lastOrderAt: Date | null
  /** Gaps in days between consecutive real orders, oldest first. */
  intervals: number[]
  /** Null with < 2 real orders. One interval is shrunk toward the global median. */
  medianIntervalDays: number | null
  /** stddev/mean of intervals; 0 with a single interval, null with none. */
  intervalCv: number | null
  expectedNextAt: Date | null
  daysOverdue: number | null
  /** daysSinceLast / medianInterval; null when median is < 1 day (same-day runs). */
  overdueRatio: number | null
  /** mean(last 2 intervals) / mean(earlier); needs >= 3 intervals, else null. */
  trendRatio: number | null
  segment: Segment
  marketingEligible: boolean
  hasPendingOrder: boolean
}

const MS_PER_DAY = 86_400_000

function toTime(d: string | Date): number {
  return d instanceof Date ? d.getTime() : new Date(d).getTime()
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function median(sortedAsc: number[]): number {
  const n = sortedAsc.length
  const mid = Math.floor(n / 2)
  return n % 2 === 1 ? sortedAsc[mid]! : (sortedAsc[mid - 1]! + sortedAsc[mid]!) / 2
}

export function computeCustomerMetrics(
  orders: OrderLite[],
  settings: Pick<
    RetentionSettings,
    "globalMedianIntervalDays" | "segments" | "requireDeliveredForMarketing"
  >,
  now: Date,
): CustomerMetrics {
  const real = orders
    .filter((o) => REAL_ORDER_STATUSES.has(o.status))
    .map((o) => ({ ...o, time: toTime(o.orderedAt) }))
    .filter((o) => Number.isFinite(o.time))
    .sort((a, b) => a.time - b.time)

  const hasPendingOrder = orders.some((o) => o.status === "pending")
  const ordersCount = real.length
  const ltv = round2(real.reduce((s, o) => s + (Number.isFinite(o.total) ? o.total : 0), 0))
  const aov = ordersCount > 0 ? round2(ltv / ordersCount) : 0
  const firstOrderAt = ordersCount > 0 ? new Date(real[0]!.time) : null
  const lastOrderAt = ordersCount > 0 ? new Date(real[ordersCount - 1]!.time) : null

  const intervals: number[] = []
  for (let i = 1; i < real.length; i++) {
    intervals.push(round2((real[i]!.time - real[i - 1]!.time) / MS_PER_DAY))
  }

  let medianIntervalDays: number | null = null
  let intervalCv: number | null = null
  if (intervals.length === 1) {
    // One gap says little — shrink halfway toward the global median so a single
    // odd gap (2 days, or 200) doesn't fully define the customer's rhythm.
    medianIntervalDays = round2((intervals[0]! + settings.globalMedianIntervalDays) / 2)
    intervalCv = 0
  } else if (intervals.length >= 2) {
    medianIntervalDays = round2(median([...intervals].sort((a, b) => a - b)))
    const mean = intervals.reduce((s, v) => s + v, 0) / intervals.length
    if (mean > 0) {
      const variance = intervals.reduce((s, v) => s + (v - mean) ** 2, 0) / intervals.length
      intervalCv = round2(Math.sqrt(variance) / mean * 100) / 100
    } else {
      intervalCv = 0 // all same-day orders — perfectly "regular", ratio stays null below
    }
  }

  let expectedNextAt: Date | null = null
  let daysOverdue: number | null = null
  let overdueRatio: number | null = null
  if (lastOrderAt && medianIntervalDays !== null && medianIntervalDays >= 1) {
    expectedNextAt = new Date(lastOrderAt.getTime() + medianIntervalDays * MS_PER_DAY)
    const sinceLast = (now.getTime() - lastOrderAt.getTime()) / MS_PER_DAY
    daysOverdue = round2(sinceLast - medianIntervalDays)
    overdueRatio = round2(sinceLast / medianIntervalDays)
  }

  let trendRatio: number | null = null
  if (intervals.length >= 3) {
    const recent = intervals.slice(-2)
    const earlier = intervals.slice(0, -2)
    const earlierMean = earlier.reduce((s, v) => s + v, 0) / earlier.length
    if (earlierMean > 0) {
      trendRatio = round2((recent[0]! + recent[1]!) / 2 / earlierMean)
    }
  }

  const { vipMinLtv, vipMinOrders, loyalMinOrders } = settings.segments
  let segment: Segment = "one_time"
  if (ordersCount >= vipMinOrders || (ordersCount >= 2 && ltv >= vipMinLtv)) segment = "vip"
  else if (ordersCount >= loyalMinOrders) segment = "loyal"
  else if (ordersCount >= 2) segment = "repeat"

  const marketingEligible = settings.requireDeliveredForMarketing
    ? orders.some((o) => o.status === "delivered")
    : ordersCount > 0

  return {
    ordersCount,
    ltv,
    aov,
    firstOrderAt,
    lastOrderAt,
    intervals,
    medianIntervalDays,
    intervalCv,
    expectedNextAt,
    daysOverdue,
    overdueRatio,
    trendRatio,
    segment,
    marketingEligible,
    hasPendingOrder,
  }
}
