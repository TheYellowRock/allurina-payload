import assert from "node:assert/strict"

const { test } = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule("node:test") as typeof import("node:test")

import { DEFAULT_SETTINGS, type RetentionSettings } from "../config"
import { recommendOffer } from "../incentives"
import { scoreCandidate } from "../scoring"
import {
  buildDailyList,
  pickNextCandidate,
  type CustomerRecord,
  type LeadCandidate,
  type OpportunitySnapshot,
  type SelectionInput,
} from "../selection"

const NOW = new Date("2026-11-29T08:00:00Z")
const DAY = 86_400_000

function customer(phone: string, over: Partial<CustomerRecord> = {}): CustomerRecord {
  return {
    phoneE164: phone,
    customerName: "Test",
    ordersCount: 3,
    ltv: 500,
    aov: 167,
    lastOrderAt: new Date(NOW.getTime() - 50 * DAY),
    lastOrderItems: [{ title: "Châle Noir", quantity: 1 }],
    medianIntervalDays: 30,
    intervalCv: 0.4,
    daysOverdue: 20,
    overdueRatio: 1.7,
    trendRatio: null,
    segment: "loyal",
    marketingEligible: true,
    hasPendingOrder: false,
    ...over,
  }
}

function lead(phone: string, ageHours: number, cartTotal = 180): LeadCandidate {
  return {
    leadKey: "00000000-0000-0000-0000-000000000001",
    phoneE164: phone,
    customerName: "Lead",
    cartTotal,
    items: [{ title: "Châle Rose", quantity: 2 }],
    createdAt: new Date(NOW.getTime() - ageHours * 3_600_000),
  }
}

function input(over: Partial<SelectionInput> = {}): SelectionInput {
  return {
    customers: new Map(),
    openLeads: [],
    openOpportunities: [],
    cooldowns: new Map(),
    suppressions: new Set(),
    lastContactAt: new Map(),
    ...over,
  }
}

const S: RetentionSettings = DEFAULT_SETTINGS

test("empty input → empty list, never padded", () => {
  const { entries, holdouts } = buildDailyList(input(), S, NOW)
  assert.equal(entries.length, 0)
  assert.equal(holdouts.length, 0)
})

test("abandoned lead in window is selected; fresh lead (<24h) is not", () => {
  const inWindow = lead("+212600000001", 30)
  const tooFresh = lead("+212600000002", 10)
  const { entries } = buildDailyList(input({ openLeads: [inWindow, tooFresh] }), S, NOW)
  assert.deepEqual(entries.map((e) => e.phoneE164), ["+212600000001"])
  assert.equal(entries[0]!.type, "abandoned")
})

test("gates: DNC, cooldown, recent purchase, recent contact, pending order all exclude", () => {
  const phones = ["+212600000010", "+212600000011", "+212600000012", "+212600000013", "+212600000014"]
  const customers = new Map(phones.map((p) => [p, customer(p)]))
  customers.set("+212600000012", customer("+212600000012", { lastOrderAt: new Date(NOW.getTime() - 3 * DAY), overdueRatio: 1.5 }))
  customers.set("+212600000014", customer("+212600000014", { hasPendingOrder: true }))
  const { entries } = buildDailyList(
    input({
      customers,
      suppressions: new Set(["+212600000010"]),
      cooldowns: new Map([["+212600000011", new Date(NOW.getTime() + 10 * DAY)]]),
      lastContactAt: new Map([["+212600000013", new Date(NOW.getTime() - 2 * DAY)]]),
    }),
    S,
    NOW,
  )
  // Only ...012 would remain, but its last order is 3 days ago (recent purchase) → excluded too.
  assert.equal(entries.length, 0)
})

test("no duplicate phone: an open opportunity blocks a new candidate for the same phone", () => {
  const phone = "+212600000020"
  const opp: OpportunitySnapshot = {
    id: 1,
    phoneE164: phone,
    type: "vip_reactivation",
    status: "contacted",
    attempts: 1,
    maxAttempts: 2,
    holdout: false,
    firstContactAt: new Date(NOW.getTime() - 5 * DAY),
    nextActionAt: new Date(NOW.getTime() - 1 * DAY),
    cooldownUntil: null,
    createdAt: new Date(NOW.getTime() - 5 * DAY),
    offer: null,
  }
  const { entries } = buildDailyList(
    input({ customers: new Map([[phone, customer(phone, { lastOrderAt: new Date(NOW.getTime() - 60 * DAY) })]]), openOpportunities: [opp] }),
    S,
    NOW,
  )
  // Appears once, as the due follow-up, not as a new candidate.
  assert.equal(entries.filter((e) => e.phoneE164 === phone).length, 1)
  assert.equal(entries[0]!.kind, "followup")
  assert.equal(entries[0]!.attempt, 2)
})

test("not overdue enough or lapsed (>= lostRatio) are excluded from VIP pool", () => {
  const notOverdue = customer("+212600000030", { overdueRatio: 1.0, lastOrderAt: new Date(NOW.getTime() - 30 * DAY) })
  const lapsed = customer("+212600000031", { overdueRatio: 5, lastOrderAt: new Date(NOW.getTime() - 150 * DAY) })
  const ok = customer("+212600000032", { overdueRatio: 1.6, lastOrderAt: new Date(NOW.getTime() - 48 * DAY) })
  const { entries } = buildDailyList(
    input({ customers: new Map([notOverdue, lapsed, ok].map((c) => [c.phoneE164, c])) }),
    S,
    NOW,
  )
  assert.deepEqual(entries.map((e) => e.phoneE164), ["+212600000032"])
})

test("abandoned and due follow-ups are slotted before VIP; dailyLimit respected", () => {
  const customers = new Map<string, CustomerRecord>()
  for (let i = 0; i < 12; i++) {
    const p = `+2126000001${String(i).padStart(2, "0")}`
    customers.set(p, customer(p, { lastOrderAt: new Date(NOW.getTime() - 55 * DAY), overdueRatio: 1.5 + i / 10 }))
  }
  const theLead = lead("+212600000200", 36)
  const { entries } = buildDailyList(input({ customers, openLeads: [theLead] }), S, NOW)
  assert.equal(entries.length, S.dailyLimit)
  assert.equal(entries[0]!.type, "abandoned") // time-sensitive first
  assert.ok(entries.slice(1).every((e) => e.type === "vip_reactivation"))
})

test("holdout: VIP draw honours holdoutPct and never touches abandoned", () => {
  const customers = new Map<string, CustomerRecord>()
  for (let i = 0; i < 10; i++) {
    const p = `+2126000003${String(i).padStart(2, "0")}`
    customers.set(p, customer(p, { lastOrderAt: new Date(NOW.getTime() - 55 * DAY) }))
  }
  const theLead = lead("+212600000400", 36)
  const settings = { ...S, holdoutPct: 100, dailyLimit: 20 }
  const { entries, holdouts } = buildDailyList(input({ customers, openLeads: [theLead] }), settings, NOW, () => 0)
  assert.equal(holdouts.length, 10) // every VIP held out
  assert.ok(holdouts.every((h) => h.holdout && h.type === "vip_reactivation"))
  assert.deepEqual(entries.map((e) => e.type), ["abandoned"]) // abandoned never held out
})

test("per-type caps limit NEW entries of that type", () => {
  const customers = new Map<string, CustomerRecord>()
  for (let i = 0; i < 6; i++) {
    const p = `+2126000005${String(i).padStart(2, "0")}`
    customers.set(p, customer(p, { lastOrderAt: new Date(NOW.getTime() - 55 * DAY) }))
  }
  const settings = { ...S, perTypeCaps: { ...S.perTypeCaps, vip_reactivation: 2 } }
  const { entries } = buildDailyList(input({ customers }), settings, NOW)
  assert.equal(entries.length, 2)
})

test("pickNextCandidate skips phones already listed", () => {
  const a = customer("+212600000600", { lastOrderAt: new Date(NOW.getTime() - 55 * DAY) })
  const b = customer("+212600000601", { lastOrderAt: new Date(NOW.getTime() - 55 * DAY), ltv: 100, aov: 50 })
  const inp = input({ customers: new Map([a, b].map((c) => [c.phoneE164, c])) })
  const next = pickNextCandidate(inp, S, NOW, new Set(["+212600000600"]))
  assert.equal(next?.phoneE164, "+212600000601")
  assert.equal(pickNextCandidate(inp, S, NOW, new Set([a.phoneE164, b.phoneE164])), null)
})

test("scoring: abandoned with hot basket outranks a VIP on value at stake", () => {
  const vip = scoreCandidate({ type: "vip_reactivation", metrics: { overdueRatio: 1.5, intervalCv: 0.4, aov: 150 }, attempt: 1 }, S)
  const ab = scoreCandidate({ type: "abandoned", metrics: { overdueRatio: null, intervalCv: null, aov: 0 }, attempt: 1, basketValue: 180, leadAgeHours: 30 }, S)
  assert.ok(ab.score > vip.score)
  assert.equal(ab.valueAtStake, 180)
})

test("scoring: observed rate replaces prior only at >= minOutcomes", () => {
  const metrics = { overdueRatio: 1.5, intervalCv: 0.4, aov: 100 }
  const below = scoreCandidate({ type: "vip_reactivation", metrics, attempt: 1 }, S, { vip_reactivation: { rate: 0.5, outcomes: 10 } })
  assert.equal(below.rateSource, "prior")
  const above = scoreCandidate({ type: "vip_reactivation", metrics, attempt: 1 }, S, { vip_reactivation: { rate: 0.5, outcomes: 30 } })
  assert.equal(above.rateSource, "observed")
  assert.equal(above.rate, 0.5)
})

test("incentives: ladder picks smallest sufficient; caps protect outlet margin", () => {
  const base = { overdueRatio: 1.3, ltv: 500, aov: 150, segment: "loyal" as const }
  // 1.2-1.5 → free delivery
  assert.equal(recommendOffer({ type: "vip_reactivation", metrics: base, attempt: 1 }, S).kind, "free_delivery")
  // 1.5-2.5 + loyal → 15%
  const mid = recommendOffer({ type: "vip_reactivation", metrics: { ...base, overdueRatio: 1.8 }, attempt: 1 }, S)
  assert.equal(mid.kind, "percent")
  assert.equal(mid.percent, 15)
  // >= 2.5 + high LTV → 20%
  const high = recommendOffer({ type: "vip_reactivation", metrics: { ...base, overdueRatio: 3, ltv: 700 }, attempt: 1 }, S)
  assert.equal(high.percent, 20)
  // outlet class capped at 0 → degrades to free delivery, flagged
  const capped = recommendOffer(
    { type: "vip_reactivation", metrics: { ...base, overdueRatio: 1.8 }, attempt: 1, productClasses: ["outlet"] },
    S,
  )
  assert.equal(capped.kind, "free_delivery")
  assert.equal(capped.marginProtected, true)
  // below 1.2 → message only
  assert.equal(recommendOffer({ type: "vip_reactivation", metrics: { ...base, overdueRatio: 1.1 }, attempt: 1 }, S).kind, "none")
  // second follow-up on loyal → message only even when overdue
  assert.equal(recommendOffer({ type: "vip_reactivation", metrics: { ...base, overdueRatio: 1.8 }, attempt: 2 }, S).kind, "none")
})

test("incentives: abandoned basket under 250 gets free delivery, never stacked", () => {
  const metrics = { overdueRatio: null, ltv: 0, aov: 0, segment: "one_time" as const }
  const small = recommendOffer({ type: "abandoned", metrics, attempt: 1, basketValue: 180 }, S)
  assert.equal(small.kind, "free_delivery")
  assert.equal(small.costDh, 35)
  const big = recommendOffer({ type: "abandoned", metrics, attempt: 1, basketValue: 300 }, S)
  assert.equal(big.kind, "percent")
  assert.equal(big.percent, 10)
})

test("incentives: exceptional VIP gets the gift tier", () => {
  const offer = recommendOffer(
    { type: "vip_reactivation", metrics: { overdueRatio: 2, ltv: 1500, aov: 300, segment: "vip" }, attempt: 1 },
    S,
  )
  assert.equal(offer.kind, "gift")
})
