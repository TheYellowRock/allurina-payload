import assert from "node:assert/strict"

const { test } = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule("node:test") as typeof import("node:test")

import { DEFAULT_SETTINGS } from "../config"
import { detectConversions, type RealOrder } from "../conversions"
import { applyAction } from "../lifecycle"
import { fillTemplate, situationFor, waMeLink, TemplateMessageGenerator } from "../messages"
import type { OpportunitySnapshot } from "../selection"

const NOW = new Date("2026-11-29T10:00:00Z")
const DAY = 86_400_000
const S = DEFAULT_SETTINGS

function opp(over: Partial<OpportunitySnapshot> = {}): OpportunitySnapshot {
  return {
    id: 1,
    phoneE164: "+212600000001",
    type: "vip_reactivation",
    status: "open",
    attempts: 0,
    maxAttempts: 2,
    holdout: false,
    firstContactAt: null,
    nextActionAt: null,
    cooldownUntil: null,
    createdAt: new Date(NOW.getTime() - 1 * DAY),
    offer: null,
    ...over,
  }
}

test("message_sent: open → contacted, attempt counted, follow-up scheduled", () => {
  const r = applyAction({ action: "message_sent", opportunity: opp(), now: NOW, settings: S, actor: "amine" })
  assert.ok(r.ok)
  if (!r.ok) return
  assert.equal(r.patch.status, "contacted")
  assert.equal(r.patch.attempts, 1)
  assert.deepEqual(r.patch.firstContactAt, NOW)
  assert.equal(r.patch.nextActionAt?.getTime(), NOW.getTime() + S.followUp.vipDays * DAY)
})

test("message_sent beyond maxAttempts is rejected", () => {
  const r = applyAction({
    action: "message_sent",
    opportunity: opp({ status: "contacted", attempts: 2 }),
    now: NOW,
    settings: S,
    actor: "amine",
  })
  assert.equal(r.ok, false)
})

test("no_response with attempts left reschedules; at max closes with cooldown", () => {
  const more = applyAction({
    action: "no_response",
    opportunity: opp({ status: "contacted", attempts: 1, firstContactAt: NOW }),
    now: NOW,
    settings: S,
    actor: "amine",
  })
  assert.ok(more.ok)
  if (more.ok) {
    assert.equal(more.patch.status, undefined) // stays contacted
    assert.ok(more.patch.nextActionAt)
  }
  const done = applyAction({
    action: "no_response",
    opportunity: opp({ status: "contacted", attempts: 2, firstContactAt: NOW }),
    now: NOW,
    settings: S,
    actor: "amine",
  })
  assert.ok(done.ok)
  if (done.ok) {
    assert.equal(done.patch.status, "closed")
    assert.equal(done.patch.closedReason, "no_response")
    assert.equal(done.patch.cooldownUntil?.getTime(), NOW.getTime() + S.cooldowns.noResponseDays * DAY)
  }
})

test("no_response on a never-contacted card is illegal — silence never auto-closes", () => {
  const r = applyAction({ action: "no_response", opportunity: opp(), now: NOW, settings: S, actor: "amine" })
  assert.equal(r.ok, false)
})

test("interested uses the operator date and does not consume an attempt", () => {
  const date = new Date(NOW.getTime() + 5 * DAY)
  const r = applyAction({
    action: "interested",
    opportunity: opp({ status: "contacted", attempts: 1 }),
    now: NOW,
    settings: S,
    actor: "amine",
    date,
  })
  assert.ok(r.ok)
  if (r.ok) {
    assert.equal(r.patch.status, "interested")
    assert.equal(r.patch.attempts, undefined)
    assert.deepEqual(r.patch.nextActionAt, date)
  }
})

test("snooze requires a date", () => {
  const r = applyAction({ action: "snooze", opportunity: opp({ status: "contacted" }), now: NOW, settings: S, actor: "amine" })
  assert.equal(r.ok, false)
})

test("not_interested closes with the configured cooldown; dnc flags suppression", () => {
  const ni = applyAction({ action: "not_interested", opportunity: opp({ status: "contacted" }), now: NOW, settings: S, actor: "amine" })
  assert.ok(ni.ok)
  if (ni.ok) assert.equal(ni.patch.cooldownUntil?.getTime(), NOW.getTime() + S.cooldowns.notInterestedDays * DAY)
  const dnc = applyAction({ action: "dnc", opportunity: opp({ status: "contacted" }), now: NOW, settings: S, actor: "amine" })
  assert.ok(dnc.ok)
  if (dnc.ok) {
    assert.equal(dnc.suppress, true)
    assert.equal(dnc.patch.closedReason, "dnc")
  }
})

test("actions on terminal opportunities are rejected", () => {
  const r = applyAction({ action: "message_sent", opportunity: opp({ status: "won" }), now: NOW, settings: S, actor: "amine" })
  assert.equal(r.ok, false)
})

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------

function order(id: number, phone: string, daysAfter: number, anchor: Date, total = 200): RealOrder {
  return {
    id,
    orderReference: `AL-${id}`,
    total,
    orderedAt: new Date(anchor.getTime() + daysAfter * DAY),
    phoneE164: phone,
  }
}

test("conversion: order after first contact inside the window wins the opportunity", () => {
  const contact = new Date(NOW.getTime() - 5 * DAY)
  const o = opp({ status: "contacted", attempts: 1, firstContactAt: contact })
  const found = detectConversions(
    [o],
    new Map([[o.phoneE164, [order(10, o.phoneE164, 2, contact)]]]),
    S,
    NOW,
  )
  assert.equal(found.length, 1)
  assert.equal(found[0]!.attribution, "assisted")
})

test("conversion: order BEFORE contact or outside the window is ignored", () => {
  const contact = new Date(NOW.getTime() - 5 * DAY)
  const o = opp({ status: "contacted", attempts: 1, firstContactAt: contact })
  const before = detectConversions([o], new Map([[o.phoneE164, [order(11, o.phoneE164, -2, contact)]]]), S, NOW)
  assert.equal(before.length, 0)
  const tooLate = detectConversions(
    [o],
    new Map([[o.phoneE164, [order(12, o.phoneE164, S.attributionWindowDays + 5, contact)]]]),
    S,
    new Date(contact.getTime() + 30 * DAY),
  )
  assert.equal(tooLate.length, 0)
})

test("conversion: interested/pending_verification → confirmed; holdout → holdout_organic with zero cost", () => {
  const contact = new Date(NOW.getTime() - 3 * DAY)
  const interested = opp({ id: 2, status: "interested", firstContactAt: contact, offer: { kind: "percent", percent: 15, label: "-15%", costDh: 30 } })
  const holdout = opp({ id: 3, phoneE164: "+212600000002", holdout: true, createdAt: contact })
  const orders = new Map([
    [interested.phoneE164, [order(20, interested.phoneE164, 1, contact)]],
    [holdout.phoneE164, [order(21, holdout.phoneE164, 1, contact)]],
  ])
  const found = detectConversions([interested, holdout], orders, S, NOW)
  const byId = new Map(found.map((f) => [f.opportunityId, f]))
  assert.equal(byId.get(2)?.attribution, "confirmed")
  assert.equal(byId.get(2)?.incentiveCost, 30)
  assert.equal(byId.get(3)?.attribution, "holdout_organic")
  assert.equal(byId.get(3)?.incentiveCost, 0)
})

test("open-but-never-contacted non-holdout opportunities never convert (nothing to attribute)", () => {
  const o = opp()
  const found = detectConversions([o], new Map([[o.phoneE164, [order(30, o.phoneE164, 0, NOW)]]]), S, NOW)
  assert.equal(found.length, 0)
})

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

test("templates fill variables and strip empty-offer artifacts", () => {
  const text = fillTemplate("Salam {first_name}, {offer} — {basket} DH avant {date}", {
    situation: "abandoned",
    firstName: "Fatima Zahra",
    lastProduct: null,
    offer: { kind: "free_delivery", label: "Livraison offerte", costDh: 35 },
    basketValue: 180,
    date: new Date("2026-12-02T10:00:00Z"),
  })
  assert.ok(text.includes("Fatima,"))
  assert.ok(text.includes("Livraison offerte"))
  assert.ok(text.includes("180 DH"))
})

test("variant pick is deterministic per phone", async () => {
  const templates = { ...S.templates, reorder: ["A {first_name}", "B {first_name}", "C {first_name}"] }
  const g1 = new TemplateMessageGenerator(templates, "+212600000001")
  const ctx = { situation: "reorder" as const, firstName: "Sara", lastProduct: null, offer: null, basketValue: null, date: null }
  const a = await g1.generate(ctx)
  const b = await g1.generate(ctx)
  assert.equal(a.text, b.text)
})

test("situationFor maps attempts and ratios to the right template", () => {
  const base = { type: "vip_reactivation" as const, attempt: 1, highValueLtv: 600 }
  assert.equal(situationFor({ ...base, overdueRatio: 1.3, ltv: 100 }), "slightly_overdue")
  assert.equal(situationFor({ ...base, overdueRatio: 2, ltv: 700 }), "valuable_overdue")
  assert.equal(situationFor({ ...base, attempt: 2 }), "follow_up_1")
  assert.equal(situationFor({ type: "abandoned", attempt: 1, highValueLtv: 600 }), "abandoned")
  assert.equal(situationFor({ ...base, status: "interested" }), "interested")
})

test("wa.me link: digits only, text URL-encoded", () => {
  const link = waMeLink("+212612345678", "Salam! Ça va ?")
  assert.ok(link.startsWith("https://wa.me/212612345678?text="))
  assert.ok(link.includes(encodeURIComponent("Ça va ?")))
})
