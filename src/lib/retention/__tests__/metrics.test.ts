import assert from "node:assert/strict"

// node:test via getBuiltinModule: jiti's resolver doesn't know the "test"
// builtin, and this API (Node 22.3+) bypasses module resolution entirely.
const { test } = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule("node:test") as typeof import("node:test")

import { DEFAULT_SETTINGS } from "../config"
import { computeCustomerMetrics, type OrderLite } from "../metrics"

const NOW = new Date("2026-11-29T12:00:00Z")
const S = { ...DEFAULT_SETTINGS, globalMedianIntervalDays: 31 }

function order(daysAgo: number, total = 100, status = "delivered", id = daysAgo): OrderLite {
  return { id, total, status, orderedAt: new Date(NOW.getTime() - daysAgo * 86_400_000) }
}

test("0 orders: zeros and nulls, no NaN", () => {
  const m = computeCustomerMetrics([], S, NOW)
  assert.equal(m.ordersCount, 0)
  assert.equal(m.ltv, 0)
  assert.equal(m.aov, 0)
  assert.equal(m.medianIntervalDays, null)
  assert.equal(m.overdueRatio, null)
  assert.equal(m.segment, "one_time")
  assert.equal(m.marketingEligible, false)
})

test("1 order: metrics but no rhythm", () => {
  const m = computeCustomerMetrics([order(10, 250)], S, NOW)
  assert.equal(m.ordersCount, 1)
  assert.equal(m.ltv, 250)
  assert.equal(m.aov, 250)
  assert.equal(m.intervals.length, 0)
  assert.equal(m.medianIntervalDays, null)
  assert.equal(m.expectedNextAt, null)
  assert.equal(m.overdueRatio, null)
  assert.equal(m.segment, "one_time")
})

test("cancelled orders are excluded, pending flags hasPendingOrder", () => {
  const m = computeCustomerMetrics(
    [order(10, 100), order(5, 999, "cancelled"), order(1, 100, "pending")],
    S,
    NOW,
  )
  assert.equal(m.ordersCount, 1)
  assert.equal(m.ltv, 100)
  assert.equal(m.hasPendingOrder, true)
})

test("single interval shrinks toward the global median", () => {
  // One 11-day gap with global median 31 → (11+31)/2 = 21
  const m = computeCustomerMetrics([order(20), order(9)], S, NOW)
  assert.equal(m.medianIntervalDays, 21)
  assert.equal(m.intervalCv, 0)
  // 9 days since last / 21 median
  assert.ok(Math.abs((m.overdueRatio ?? 0) - 9 / 21) < 0.01)
})

test("spec example: 30-day rhythm, 45 days silent → ratio 1.5", () => {
  const m = computeCustomerMetrics([order(135), order(105), order(75), order(45)], S, NOW)
  assert.equal(m.medianIntervalDays, 30)
  assert.ok(Math.abs((m.overdueRatio ?? 0) - 1.5) < 0.01)
  assert.ok(Math.abs((m.daysOverdue ?? 0) - 15) < 0.01)
})

test("median is robust to one odd gap", () => {
  // Gaps: 30, 30, 200 → median 30 (mean would be 86)
  const m = computeCustomerMetrics([order(270), order(240), order(210), order(10)], S, NOW)
  assert.equal(m.medianIntervalDays, 30)
})

test("same-day pair: zero interval shrinks to half the global median, no NaN", () => {
  const m = computeCustomerMetrics([order(5, 100, "delivered", 1), order(5, 80, "delivered", 2)], S, NOW)
  assert.equal(m.ordersCount, 2)
  assert.equal(m.intervals[0], 0)
  assert.equal(m.medianIntervalDays, 15.5) // (0 + 31) / 2
  assert.ok(Math.abs((m.overdueRatio ?? 0) - 5 / 15.5) < 0.01)
})

test("all-same-day run of 3+: median 0 → no expected date, ratio null", () => {
  const m = computeCustomerMetrics(
    [order(5, 100, "delivered", 1), order(5, 80, "delivered", 2), order(5, 60, "delivered", 3)],
    S,
    NOW,
  )
  assert.equal(m.medianIntervalDays, 0)
  assert.equal(m.expectedNextAt, null)
  assert.equal(m.overdueRatio, null)
})

test("trend ratio detects slowdown with >= 3 intervals", () => {
  // Gaps: 20, 20, 40, 40 → recent mean 40, earlier mean 20 → 2.0
  const m = computeCustomerMetrics([order(130), order(110), order(90), order(50), order(10)], S, NOW)
  assert.equal(m.trendRatio, 2)
})

test("segments: repeat at 2, loyal at 3, vip at 4+ orders or high LTV", () => {
  assert.equal(computeCustomerMetrics([order(40), order(10)], S, NOW).segment, "repeat")
  assert.equal(computeCustomerMetrics([order(60), order(40), order(10)], S, NOW).segment, "loyal")
  assert.equal(
    computeCustomerMetrics([order(80), order(60), order(40), order(10)], S, NOW).segment,
    "vip",
  )
  assert.equal(computeCustomerMetrics([order(40, 500), order(10, 500)], S, NOW).segment, "vip") // ltv 1000 >= 800
})

test("marketing eligibility requires a delivered order when configured", () => {
  const confirmedOnly = [order(10, 100, "confirmed")]
  assert.equal(computeCustomerMetrics(confirmedOnly, S, NOW).marketingEligible, false)
  assert.equal(
    computeCustomerMetrics(confirmedOnly, { ...S, requireDeliveredForMarketing: false }, NOW)
      .marketingEligible,
    true,
  )
})

test("very long gap doesn't break anything", () => {
  const m = computeCustomerMetrics([order(1000), order(10)], S, NOW)
  assert.ok(Number.isFinite(m.medianIntervalDays ?? 0))
  assert.ok(Number.isFinite(m.overdueRatio ?? 0))
})
