/**
 * Daily list assembly — pure. Takes snapshots of customers, open leads and
 * opportunities, applies the eligibility gates, scores, ranks and returns up to
 * dailyLimit entries plus the holdout set.
 *
 * Ordering rule (spec §3): time-sensitive first — due follow-ups and abandoned
 * checkouts (by score within the group) — then VIP reactivation, then
 * second-purchase fill. Fewer than the limit is correct, never padded.
 *
 * Gate nuance: `marketing_eligible` gates VIP-reactivation and second-purchase
 * (unsolicited marketing). Abandoned-checkout contact is follow-up on a cart
 * the customer initiated 24-72h ago, so it is NOT gated on marketing
 * eligibility (with minOrdersForAbandoned = 0 the pool is mostly first-timers
 * — see docs/retention-feasibility.md §4); suppressions and contact-frequency
 * gates still apply.
 */
import type { Offer, PoolType, RetentionSettings, Segment } from "./config"
import { recommendOffer } from "./incentives"
import type { ObservedRates } from "./scoring"
import { scoreCandidate } from "./scoring"

const MS_PER_DAY = 86_400_000
const MS_PER_HOUR = 3_600_000

/** Snapshot of a retention_customers row (plus display fields). */
export type CustomerRecord = {
  phoneE164: string
  customerName: string | null
  ordersCount: number
  ltv: number
  aov: number
  lastOrderAt: Date | null
  lastOrderItems: { title: string; quantity: number }[]
  medianIntervalDays: number | null
  intervalCv: number | null
  daysOverdue: number | null
  overdueRatio: number | null
  trendRatio: number | null
  segment: Segment
  marketingEligible: boolean
  hasPendingOrder: boolean
}

export type LeadCandidate = {
  leadKey: string
  phoneE164: string
  customerName: string
  cartTotal: number
  items: { title: string; quantity: number }[]
  createdAt: Date
}

export type OpportunitySnapshot = {
  id: number
  phoneE164: string
  type: PoolType | "followup"
  status: "open" | "contacted" | "interested" | "snoozed" | "pending_verification" | "won" | "closed"
  attempts: number
  maxAttempts: number
  holdout: boolean
  firstContactAt: Date | null
  nextActionAt: Date | null
  cooldownUntil: Date | null
  createdAt: Date
  offer: Offer | null
}

export type SelectionInput = {
  customers: Map<string, CustomerRecord>
  openLeads: LeadCandidate[]
  /** Every non-terminal opportunity (open/contacted/interested/snoozed/pending_verification). */
  openOpportunities: OpportunitySnapshot[]
  /** Terminal opportunities still in cooldown: phone -> cooldown end. */
  cooldowns: Map<string, Date>
  suppressions: Set<string>
  /** phone -> last time any message was sent to them. */
  lastContactAt: Map<string, Date>
  observedRates?: ObservedRates
}

export type DailyEntry = {
  phoneE164: string
  type: PoolType
  /** new = fresh opportunity to create · followup = existing opportunity due · carryover = listed before but never actioned. */
  kind: "new" | "followup" | "carryover"
  opportunityId: number | null
  attempt: number
  score: number
  reasoning: { sentence: string; bits: Record<string, unknown> }
  recommendedOffer: Offer
  /** Abandoned only. */
  leadKey?: string
  basketValue?: number
  holdout: boolean
}

const OPEN_STATUSES = new Set(["open", "contacted", "interested", "snoozed", "pending_verification"])

function daysBetween(a: Date, b: Date): number {
  return (b.getTime() - a.getTime()) / MS_PER_DAY
}

type GateContext = {
  input: SelectionInput
  settings: RetentionSettings
  now: Date
}

/** Shared gates. Returns null when eligible, else the (debuggable) reason. */
function gateReason(
  phone: string,
  pool: PoolType,
  ctx: GateContext,
): string | null {
  const { input, settings, now } = ctx
  if (input.suppressions.has(phone)) return "do_not_contact"

  const cooldown = input.cooldowns.get(phone)
  if (cooldown && cooldown.getTime() > now.getTime()) return "cooldown"

  const lastContact = input.lastContactAt.get(phone)
  if (lastContact && daysBetween(lastContact, now) < settings.minDaysBetweenContacts) {
    return "contacted_recently"
  }

  const customer = input.customers.get(phone)
  if (customer) {
    if (customer.hasPendingOrder) return "pending_order"
    if (
      customer.lastOrderAt &&
      daysBetween(customer.lastOrderAt, now) < settings.recentPurchaseDays
    ) {
      return "recent_purchase"
    }
    if (pool !== "abandoned" && !customer.marketingEligible) return "not_marketing_eligible"
  } else if (pool !== "abandoned") {
    return "unknown_customer"
  }
  return null
}

function emptyMetrics(): Pick<
  CustomerRecord,
  "overdueRatio" | "intervalCv" | "aov" | "ltv" | "segment"
> {
  return { overdueRatio: null, intervalCv: null, aov: 0, ltv: 0, segment: "one_time" }
}

function buildCandidates(ctx: GateContext): DailyEntry[] {
  const { input, settings, now } = ctx
  const out: DailyEntry[] = []
  const phonesWithOpenOpp = new Set(
    input.openOpportunities.filter((o) => OPEN_STATUSES.has(o.status)).map((o) => o.phoneE164),
  )

  // --- Pool 1: abandoned checkouts in the age window ---
  if (settings.pools.abandoned) {
    for (const lead of input.openLeads) {
      if (phonesWithOpenOpp.has(lead.phoneE164)) continue
      const ageHours = (now.getTime() - lead.createdAt.getTime()) / MS_PER_HOUR
      if (ageHours < settings.abandonedWindow.minHours || ageHours > settings.abandonedWindow.maxHours) continue
      const customer = input.customers.get(lead.phoneE164)
      if ((customer?.ordersCount ?? 0) < settings.minOrdersForAbandoned) continue
      if (gateReason(lead.phoneE164, "abandoned", ctx) !== null) continue

      const metrics = customer ?? { ...emptyMetrics() }
      const { score } = scoreCandidate(
        { type: "abandoned", metrics, attempt: 1, basketValue: lead.cartTotal, leadAgeHours: ageHours },
        settings,
        input.observedRates,
      )
      const offer = recommendOffer(
        { type: "abandoned", metrics: { ...emptyMetrics(), ...customer }, attempt: 1, basketValue: lead.cartTotal },
        settings,
      )
      out.push({
        phoneE164: lead.phoneE164,
        type: "abandoned",
        kind: "new",
        opportunityId: null,
        attempt: 1,
        score,
        reasoning: {
          sentence: `Panier de ${Math.round(lead.cartTotal)} DH abandonné il y a ${Math.round(ageHours)} h${customer?.ordersCount ? ` · ${customer.ordersCount} commande(s) passée(s)` : " · premier achat"}`,
          bits: { ageHours: Math.round(ageHours), cartTotal: lead.cartTotal, ordersCount: customer?.ordersCount ?? 0 },
        },
        recommendedOffer: offer,
        leadKey: lead.leadKey,
        basketValue: lead.cartTotal,
        holdout: false,
      })
    }
  }

  // --- Pool 2: VIP reactivation (overdue vs own rhythm) ---
  if (settings.pools.vipReactivation) {
    for (const c of input.customers.values()) {
      if (c.segment === "one_time") continue
      if (phonesWithOpenOpp.has(c.phoneE164)) continue
      if (c.overdueRatio === null) continue
      if (c.overdueRatio < settings.minOverdueRatio || c.overdueRatio >= settings.lostRatio) continue
      if (gateReason(c.phoneE164, "vip_reactivation", ctx) !== null) continue

      const { score } = scoreCandidate(
        { type: "vip_reactivation", metrics: c, attempt: 1 },
        settings,
        input.observedRates,
      )
      const daysSince = c.lastOrderAt ? Math.round(daysBetween(c.lastOrderAt, now)) : null
      out.push({
        phoneE164: c.phoneE164,
        type: "vip_reactivation",
        kind: "new",
        opportunityId: null,
        attempt: 1,
        score,
        reasoning: {
          sentence: `Commande d'habitude tous les ${Math.round(c.medianIntervalDays ?? 0)} j; ${daysSince} j depuis la dernière (${c.overdueRatio}×) · LTV ${Math.round(c.ltv)} DH`,
          bits: {
            medianIntervalDays: c.medianIntervalDays,
            daysSinceLast: daysSince,
            overdueRatio: c.overdueRatio,
            ltv: c.ltv,
            trendRatio: c.trendRatio,
          },
        },
        recommendedOffer: recommendOffer({ type: "vip_reactivation", metrics: c, attempt: 1 }, settings),
        holdout: false,
      })
    }
  }

  // --- Pool 3: second purchase (one-time buyers in the window) ---
  if (settings.pools.secondPurchase) {
    for (const c of input.customers.values()) {
      if (c.segment !== "one_time" || !c.lastOrderAt) continue
      if (phonesWithOpenOpp.has(c.phoneE164)) continue
      const days = daysBetween(c.lastOrderAt, now)
      if (days < settings.secondPurchaseWindow.minDays || days > settings.secondPurchaseWindow.maxDays) continue
      if (gateReason(c.phoneE164, "second_purchase", ctx) !== null) continue

      const { score } = scoreCandidate(
        { type: "second_purchase", metrics: c, attempt: 1 },
        settings,
        input.observedRates,
      )
      out.push({
        phoneE164: c.phoneE164,
        type: "second_purchase",
        kind: "new",
        opportunityId: null,
        attempt: 1,
        score,
        reasoning: {
          sentence: `1 commande il y a ${Math.round(days)} j (${Math.round(c.aov)} DH) — fenêtre 2e achat`,
          bits: { daysSinceLast: Math.round(days), aov: c.aov },
        },
        recommendedOffer: recommendOffer({ type: "second_purchase", metrics: c, attempt: 1 }, settings),
        holdout: false,
      })
    }
  }

  return out
}

/** Open opportunities that must appear today: due follow-ups and never-actioned carryovers. */
function buildDueEntries(ctx: GateContext): DailyEntry[] {
  const { input, settings, now } = ctx
  const out: DailyEntry[] = []
  for (const opp of input.openOpportunities) {
    if (!OPEN_STATUSES.has(opp.status) || opp.holdout) continue
    if (input.suppressions.has(opp.phoneE164)) continue
    const customer = input.customers.get(opp.phoneE164)
    const metrics = customer ?? { ...emptyMetrics() }
    const type: PoolType = opp.type === "followup" ? "vip_reactivation" : opp.type

    if (opp.status === "open") {
      // Listed before but never actioned: stays visible ("needs status update"),
      // never auto-closed on silence.
      const { score } = scoreCandidate({ type, metrics, attempt: 1 }, settings, input.observedRates)
      out.push({
        phoneE164: opp.phoneE164,
        type,
        kind: "carryover",
        opportunityId: opp.id,
        attempt: Math.max(1, opp.attempts + 1),
        score,
        reasoning: { sentence: "Carte d'un jour précédent sans statut — à traiter", bits: { carryover: true } },
        recommendedOffer: opp.offer ?? recommendOffer({ type, metrics: { ...emptyMetrics(), ...customer }, attempt: 1 }, settings),
        holdout: false,
      })
      continue
    }

    // contacted / interested / snoozed / pending_verification with a due date
    if (!opp.nextActionAt || opp.nextActionAt.getTime() > now.getTime()) continue
    if (opp.status === "pending_verification") continue // waits for the conversion check
    if (opp.status === "contacted" && opp.attempts >= opp.maxAttempts) continue // lifecycle will close it

    const attempt = opp.status === "contacted" ? opp.attempts + 1 : opp.attempts
    const { score } = scoreCandidate(
      { type, metrics, attempt: Math.max(1, attempt) },
      settings,
      input.observedRates,
    )
    const label =
      opp.status === "interested"
        ? "Intéressée — relance convenue"
        : opp.status === "snoozed"
          ? "À recontacter (date choisie)"
          : `Relance ${opp.attempts + 1}/${opp.maxAttempts} — sans réponse`
    out.push({
      phoneE164: opp.phoneE164,
      type,
      kind: "followup",
      opportunityId: opp.id,
      attempt: Math.max(1, attempt),
      score,
      reasoning: { sentence: label, bits: { status: opp.status, attempts: opp.attempts } },
      recommendedOffer:
        opp.offer ?? recommendOffer({ type, metrics: { ...emptyMetrics(), ...customer }, attempt: Math.max(1, attempt) }, settings),
      holdout: false,
    })
  }
  return out
}

export type SelectionResult = {
  entries: DailyEntry[]
  /** New VIP candidates silently held out (opportunities created, never shown). */
  holdouts: DailyEntry[]
}

/**
 * Build today's list. `random` is injected for deterministic tests (defaults to
 * Math.random) and only drives the holdout draw.
 */
export function buildDailyList(
  input: SelectionInput,
  settings: RetentionSettings,
  now: Date,
  random: () => number = Math.random,
): SelectionResult {
  const ctx: GateContext = { input, settings, now }

  const due = buildDueEntries(ctx).sort((a, b) => b.score - a.score)
  const fresh = buildCandidates(ctx)

  // Holdout draw: new VIP-reactivation candidates only (spec §3 — abandoned
  // checkouts are hot intent and never held out).
  const holdouts: DailyEntry[] = []
  const shown: DailyEntry[] = []
  for (const entry of fresh) {
    if (
      entry.type === "vip_reactivation" &&
      settings.holdoutPct > 0 &&
      random() * 100 < settings.holdoutPct
    ) {
      holdouts.push({ ...entry, holdout: true })
    } else {
      shown.push(entry)
    }
  }

  const abandoned = shown.filter((e) => e.type === "abandoned").sort((a, b) => b.score - a.score)
  const vip = shown.filter((e) => e.type === "vip_reactivation").sort((a, b) => b.score - a.score)
  const second = shown.filter((e) => e.type === "second_purchase").sort((a, b) => b.score - a.score)

  const caps: Record<PoolType, number | null> = settings.perTypeCaps
  const used: Record<PoolType, number> = { abandoned: 0, vip_reactivation: 0, second_purchase: 0 }
  const seen = new Set<string>()
  const entries: DailyEntry[] = []

  const take = (pool: DailyEntry[]) => {
    for (const e of pool) {
      if (entries.length >= settings.dailyLimit) return
      if (seen.has(e.phoneE164)) continue
      const cap = caps[e.type]
      if (e.kind === "new" && cap !== null && used[e.type] >= cap) continue
      seen.add(e.phoneE164)
      if (e.kind === "new") used[e.type]++
      entries.push(e)
    }
  }

  // Time-sensitive first, then reactivation, then fill.
  take(due)
  take(abandoned)
  take(vip)
  take(second)

  return { entries, holdouts }
}

/**
 * Next best candidate for Skip/Replace: same machinery, excluding the phones
 * already on today's list. Returns null when nobody else qualifies.
 */
export function pickNextCandidate(
  input: SelectionInput,
  settings: RetentionSettings,
  now: Date,
  excludePhones: Set<string>,
): DailyEntry | null {
  const ctx: GateContext = { input, settings, now }
  const all = [...buildDueEntries(ctx), ...buildCandidates(ctx)]
    .filter((e) => !excludePhones.has(e.phoneE164))
    .sort((a, b) => b.score - a.score)
  return all[0] ?? null
}
