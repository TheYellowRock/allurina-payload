/**
 * Retention I/O — every query against integrations.retention_* plus READ-ONLY
 * access to public.orders and integrations.checkout_leads. All business logic
 * lives in the pure modules; this file only moves rows.
 *
 * Same access pattern as src/lib/leads/checkout-leads.ts (drizzle sql tag via
 * payload.db.execute). Errors propagate — callers (run route, studio APIs)
 * translate them; "scripts/retention.sql has not been run" is the usual cause.
 */
import { sql } from "@payloadcms/db-postgres"
import type { Payload } from "payload"

import type { Offer, PoolType, RetentionSettings } from "./config"
import { mergeSettings } from "./config"
import type { DetectedConversion, RealOrder } from "./conversions"
import type { CustomerMetrics, OrderLite } from "./metrics"
import { REAL_ORDER_STATUSES, computeCustomerMetrics } from "./metrics"
import { toMoroccanE164 } from "./phone"
import type { EventDraft, OpportunityPatch } from "./lifecycle"
import type { ObservedRates } from "./scoring"
import type { CustomerRecord, DailyEntry, LeadCandidate, OpportunitySnapshot } from "./selection"

type Row = Record<string, unknown>

async function query(payload: Payload, statement: ReturnType<typeof sql>): Promise<Row[]> {
  const result = await payload.db.execute({ drizzle: payload.db.drizzle, sql: statement })
  return (result?.rows ?? []) as Row[]
}

function asDate(v: unknown): Date | null {
  if (!v) return null
  const d = new Date(String(v))
  return Number.isFinite(d.getTime()) ? d : null
}

function asNum(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function itemsOf(v: unknown): { title: string; quantity: number }[] {
  if (!Array.isArray(v)) return []
  return v
    .map((i) => {
      const o = i as Record<string, unknown>
      return { title: String(o.title ?? ""), quantity: asNum(o.quantity) || 1 }
    })
    .filter((i) => i.title)
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function loadSettings(payload: Payload): Promise<RetentionSettings> {
  const rows = await query(payload, sql`SELECT config FROM integrations.retention_settings WHERE id = 1`)
  return mergeSettings(rows[0]?.config)
}

export async function saveSettings(
  payload: Payload,
  config: unknown,
  actor: string,
): Promise<RetentionSettings> {
  const merged = mergeSettings(config)
  await query(
    payload,
    sql`UPDATE integrations.retention_settings
           SET config = ${JSON.stringify(config)}::jsonb, updated_at = now()
         WHERE id = 1`,
  )
  await query(
    payload,
    sql`INSERT INTO integrations.retention_events (action, payload, actor)
        VALUES ('settings_updated', ${JSON.stringify(config)}::jsonb, ${actor})`,
  )
  return merged
}

// ---------------------------------------------------------------------------
// Orders (read-only) + customer metric rebuild
// ---------------------------------------------------------------------------

type CustomerSource = {
  phoneE164: string
  customerName: string | null
  orders: OrderLite[]
  lastRealItems: { title: string; quantity: number }[]
}

export async function loadOrdersByPhone(payload: Payload): Promise<Map<string, CustomerSource>> {
  const rows = await query(
    payload,
    sql`SELECT id, phone, customer_name, grand_total, status, created_at, items
          FROM public.orders ORDER BY created_at`,
  )
  const byPhone = new Map<string, CustomerSource>()
  for (const r of rows) {
    const phoneE164 = toMoroccanE164(String(r.phone ?? ""))
    if (!phoneE164) continue
    let entry = byPhone.get(phoneE164)
    if (!entry) {
      entry = { phoneE164, customerName: null, orders: [], lastRealItems: [] }
      byPhone.set(phoneE164, entry)
    }
    const status = String(r.status ?? "")
    entry.orders.push({
      id: asNum(r.id),
      total: asNum(r.grand_total),
      orderedAt: String(r.created_at),
      status,
    })
    if (REAL_ORDER_STATUSES.has(status)) {
      // Rows arrive oldest-first, so the last write wins = most recent real order.
      entry.customerName = String(r.customer_name ?? "") || entry.customerName
      entry.lastRealItems = itemsOf(r.items)
    }
    entry.customerName ??= String(r.customer_name ?? "") || null
  }
  return byPhone
}

export async function loadRealOrdersByPhone(payload: Payload): Promise<Map<string, RealOrder[]>> {
  const rows = await query(
    payload,
    sql`SELECT id, order_reference, phone, grand_total, created_at
          FROM public.orders
         WHERE status IN ('confirmed','packing','shipped','delivered')
         ORDER BY created_at`,
  )
  const byPhone = new Map<string, RealOrder[]>()
  for (const r of rows) {
    const phoneE164 = toMoroccanE164(String(r.phone ?? ""))
    const orderedAt = asDate(r.created_at)
    if (!phoneE164 || !orderedAt) continue
    const list = byPhone.get(phoneE164) ?? []
    list.push({
      id: asNum(r.id),
      orderReference: r.order_reference ? String(r.order_reference) : null,
      total: asNum(r.grand_total),
      orderedAt,
      phoneE164,
    })
    byPhone.set(phoneE164, list)
  }
  return byPhone
}

export async function rebuildCustomers(
  payload: Payload,
  settings: RetentionSettings,
  now: Date,
): Promise<number> {
  const sources = await loadOrdersByPhone(payload)
  let count = 0
  for (const src of sources.values()) {
    const m: CustomerMetrics = computeCustomerMetrics(src.orders, settings, now)
    await query(
      payload,
      sql`INSERT INTO integrations.retention_customers
            (phone_e164, customer_name, orders_count, ltv, aov, first_order_at, last_order_at,
             last_order_items, median_interval_days, interval_cv, expected_next_at, days_overdue,
             overdue_ratio, trend_ratio, segment, marketing_eligible, has_pending_order, computed_at)
          VALUES
            (${src.phoneE164}, ${src.customerName}, ${m.ordersCount}, ${m.ltv}, ${m.aov},
             ${m.firstOrderAt?.toISOString() ?? null}, ${m.lastOrderAt?.toISOString() ?? null},
             ${JSON.stringify(src.lastRealItems)}::jsonb, ${m.medianIntervalDays}, ${m.intervalCv},
             ${m.expectedNextAt?.toISOString() ?? null}, ${m.daysOverdue}, ${m.overdueRatio},
             ${m.trendRatio}, ${m.segment}, ${m.marketingEligible}, ${m.hasPendingOrder}, now())
          ON CONFLICT (phone_e164) DO UPDATE SET
            customer_name = EXCLUDED.customer_name,
            orders_count = EXCLUDED.orders_count,
            ltv = EXCLUDED.ltv,
            aov = EXCLUDED.aov,
            first_order_at = EXCLUDED.first_order_at,
            last_order_at = EXCLUDED.last_order_at,
            last_order_items = EXCLUDED.last_order_items,
            median_interval_days = EXCLUDED.median_interval_days,
            interval_cv = EXCLUDED.interval_cv,
            expected_next_at = EXCLUDED.expected_next_at,
            days_overdue = EXCLUDED.days_overdue,
            overdue_ratio = EXCLUDED.overdue_ratio,
            trend_ratio = EXCLUDED.trend_ratio,
            segment = EXCLUDED.segment,
            marketing_eligible = EXCLUDED.marketing_eligible,
            has_pending_order = EXCLUDED.has_pending_order,
            computed_at = now()`,
    )
    count++
  }
  return count
}

function rowToCustomer(r: Row): CustomerRecord {
  return {
    phoneE164: String(r.phone_e164),
    customerName: r.customer_name ? String(r.customer_name) : null,
    ordersCount: asNum(r.orders_count),
    ltv: asNum(r.ltv),
    aov: asNum(r.aov),
    lastOrderAt: asDate(r.last_order_at),
    lastOrderItems: itemsOf(r.last_order_items),
    medianIntervalDays: r.median_interval_days === null ? null : asNum(r.median_interval_days),
    intervalCv: r.interval_cv === null ? null : asNum(r.interval_cv),
    daysOverdue: r.days_overdue === null ? null : asNum(r.days_overdue),
    overdueRatio: r.overdue_ratio === null ? null : asNum(r.overdue_ratio),
    trendRatio: r.trend_ratio === null ? null : asNum(r.trend_ratio),
    segment: String(r.segment) as CustomerRecord["segment"],
    marketingEligible: r.marketing_eligible === true,
    hasPendingOrder: r.has_pending_order === true,
  }
}

export async function loadCustomers(payload: Payload): Promise<Map<string, CustomerRecord>> {
  const rows = await query(payload, sql`SELECT * FROM integrations.retention_customers`)
  return new Map(rows.map((r) => [String(r.phone_e164), rowToCustomer(r)]))
}

// ---------------------------------------------------------------------------
// Suppressions / cooldowns / contact history
// ---------------------------------------------------------------------------

export async function loadSuppressions(payload: Payload): Promise<Set<string>> {
  const rows = await query(payload, sql`SELECT phone_e164 FROM integrations.retention_suppressions`)
  return new Set(rows.map((r) => String(r.phone_e164)))
}

export async function addSuppression(payload: Payload, phoneE164: string, reason: string): Promise<void> {
  await query(
    payload,
    sql`INSERT INTO integrations.retention_suppressions (phone_e164, reason)
        VALUES (${phoneE164}, ${reason}) ON CONFLICT (phone_e164) DO NOTHING`,
  )
}

export async function loadCooldowns(payload: Payload, now: Date): Promise<Map<string, Date>> {
  const rows = await query(
    payload,
    sql`SELECT phone_e164, max(cooldown_until) AS until
          FROM integrations.retention_opportunities
         WHERE cooldown_until > ${now.toISOString()}::timestamptz
         GROUP BY phone_e164`,
  )
  const map = new Map<string, Date>()
  for (const r of rows) {
    const d = asDate(r.until)
    if (d) map.set(String(r.phone_e164), d)
  }
  return map
}

export async function loadLastContactAt(payload: Payload): Promise<Map<string, Date>> {
  const rows = await query(
    payload,
    sql`SELECT o.phone_e164, max(e.at) AS last_at
          FROM integrations.retention_events e
          JOIN integrations.retention_opportunities o ON o.id = e.opportunity_id
         WHERE e.action = 'message_sent'
         GROUP BY o.phone_e164`,
  )
  const map = new Map<string, Date>()
  for (const r of rows) {
    const d = asDate(r.last_at)
    if (d) map.set(String(r.phone_e164), d)
  }
  return map
}

// ---------------------------------------------------------------------------
// Opportunities + events
// ---------------------------------------------------------------------------

function rowToOpportunity(r: Row): OpportunitySnapshot {
  return {
    id: asNum(r.id),
    phoneE164: String(r.phone_e164),
    type: String(r.type) as OpportunitySnapshot["type"],
    status: String(r.status) as OpportunitySnapshot["status"],
    attempts: asNum(r.attempts),
    maxAttempts: asNum(r.max_attempts),
    holdout: r.holdout === true,
    firstContactAt: asDate(r.first_contact_at),
    nextActionAt: asDate(r.next_action_at),
    cooldownUntil: asDate(r.cooldown_until),
    createdAt: asDate(r.created_at) ?? new Date(0),
    offer: (r.offer ?? null) as Offer | null,
  }
}

export async function loadOpenOpportunities(payload: Payload): Promise<OpportunitySnapshot[]> {
  const rows = await query(
    payload,
    sql`SELECT * FROM integrations.retention_opportunities
         WHERE status IN ('open','contacted','interested','snoozed','pending_verification')`,
  )
  return rows.map(rowToOpportunity)
}

export async function getOpportunity(payload: Payload, id: number): Promise<OpportunitySnapshot | null> {
  const rows = await query(
    payload,
    sql`SELECT * FROM integrations.retention_opportunities WHERE id = ${id}`,
  )
  return rows[0] ? rowToOpportunity(rows[0]) : null
}

export async function createOpportunity(
  payload: Payload,
  entry: DailyEntry,
  settings: RetentionSettings,
): Promise<number> {
  const rows = await query(
    payload,
    sql`INSERT INTO integrations.retention_opportunities
          (phone_e164, type, status, max_attempts, source_lead_key, offer, holdout)
        VALUES (${entry.phoneE164}, ${entry.type}, 'open', ${settings.maxAttempts},
                ${entry.leadKey ?? null}::uuid, ${JSON.stringify(entry.recommendedOffer)}::jsonb,
                ${entry.holdout})
        ON CONFLICT DO NOTHING
        RETURNING id`,
  )
  if (rows[0]?.id !== undefined) return asNum(rows[0].id)
  // Unique partial index hit: an open opportunity already exists for this phone.
  const existing = await query(
    payload,
    sql`SELECT id FROM integrations.retention_opportunities
         WHERE phone_e164 = ${entry.phoneE164}
           AND status IN ('open','contacted','interested','snoozed','pending_verification')
         LIMIT 1`,
  )
  return asNum(existing[0]?.id)
}

export async function updateOpportunity(
  payload: Payload,
  id: number,
  patch: OpportunityPatch,
): Promise<void> {
  // Fixed-shape UPDATE: COALESCE-style conditional sets keep this one statement.
  await query(
    payload,
    sql`UPDATE integrations.retention_opportunities SET
          status = COALESCE(${patch.status ?? null}, status),
          closed_reason = COALESCE(${patch.closedReason ?? null}, closed_reason),
          attempts = COALESCE(${patch.attempts ?? null}::int, attempts),
          first_contact_at = COALESCE(${patch.firstContactAt?.toISOString() ?? null}::timestamptz, first_contact_at),
          next_action_at = CASE WHEN ${patch.nextActionAt !== undefined}
                                THEN ${patch.nextActionAt?.toISOString() ?? null}::timestamptz
                                ELSE next_action_at END,
          cooldown_until = COALESCE(${patch.cooldownUntil?.toISOString() ?? null}::timestamptz, cooldown_until),
          offer = CASE WHEN ${patch.offer !== undefined}
                       THEN ${patch.offer ? JSON.stringify(patch.offer) : null}::jsonb
                       ELSE offer END,
          closed_at = COALESCE(${patch.closedAt?.toISOString() ?? null}::timestamptz, closed_at)
        WHERE id = ${id}`,
  )
}

export async function closeOpenOpportunitiesForPhone(
  payload: Payload,
  phoneE164: string,
  reason: "dnc" | "converted_elsewhere",
  now: Date,
): Promise<void> {
  await query(
    payload,
    sql`UPDATE integrations.retention_opportunities
           SET status = 'closed', closed_reason = ${reason}, closed_at = ${now.toISOString()}::timestamptz,
               next_action_at = NULL
         WHERE phone_e164 = ${phoneE164}
           AND status IN ('open','contacted','interested','snoozed','pending_verification')`,
  )
}

export async function insertEvents(
  payload: Payload,
  opportunityId: number | null,
  events: EventDraft[],
): Promise<void> {
  for (const e of events) {
    await query(
      payload,
      sql`INSERT INTO integrations.retention_events (opportunity_id, action, message_text, offer, payload, actor)
          VALUES (${opportunityId}, ${e.action}, ${e.messageText ?? null},
                  ${e.offer ? JSON.stringify(e.offer) : null}::jsonb,
                  ${e.payload ? JSON.stringify(e.payload) : null}::jsonb, ${e.actor})`,
    )
  }
}

// ---------------------------------------------------------------------------
// Daily list
// ---------------------------------------------------------------------------

export type DailyListRow = {
  id: number
  listDate: string
  rank: number
  opportunityId: number
  phoneE164: string
  score: number
  reasoning: { sentence: string; bits: Record<string, unknown> }
  recommendedOffer: Offer | null
  draftMessage: string | null
  replacedBy: number | null
}

function rowToDailyRow(r: Row): DailyListRow {
  return {
    id: asNum(r.id),
    listDate: String(r.list_date),
    rank: asNum(r.rank),
    opportunityId: asNum(r.opportunity_id),
    phoneE164: String(r.phone_e164),
    score: asNum(r.score),
    reasoning: (r.reasoning ?? { sentence: "", bits: {} }) as DailyListRow["reasoning"],
    recommendedOffer: (r.recommended_offer ?? null) as Offer | null,
    draftMessage: r.draft_message ? String(r.draft_message) : null,
    replacedBy: r.replaced_by === null ? null : asNum(r.replaced_by),
  }
}

export async function getDailyList(payload: Payload, listDate: string): Promise<DailyListRow[]> {
  const rows = await query(
    payload,
    sql`SELECT * FROM integrations.retention_daily_list
         WHERE list_date = ${listDate}::date ORDER BY rank`,
  )
  return rows.map(rowToDailyRow)
}

export async function insertDailyRow(
  payload: Payload,
  listDate: string,
  rank: number,
  opportunityId: number,
  entry: DailyEntry,
  draftMessage: string,
): Promise<number | null> {
  const rows = await query(
    payload,
    sql`INSERT INTO integrations.retention_daily_list
          (list_date, rank, opportunity_id, phone_e164, score, reasoning, recommended_offer, draft_message)
        VALUES (${listDate}::date, ${rank}, ${opportunityId}, ${entry.phoneE164}, ${entry.score},
                ${JSON.stringify(entry.reasoning)}::jsonb,
                ${JSON.stringify(entry.recommendedOffer)}::jsonb, ${draftMessage})
        ON CONFLICT (list_date, phone_e164) DO NOTHING
        RETURNING id`,
  )
  return rows[0]?.id !== undefined ? asNum(rows[0].id) : null
}

export async function markReplaced(payload: Payload, rowId: number, newRowId: number): Promise<void> {
  await query(
    payload,
    sql`UPDATE integrations.retention_daily_list SET replaced_by = ${newRowId} WHERE id = ${rowId}`,
  )
}

// ---------------------------------------------------------------------------
// Conversions + observed rates
// ---------------------------------------------------------------------------

export async function insertConversion(payload: Payload, c: DetectedConversion): Promise<boolean> {
  const rows = await query(
    payload,
    sql`INSERT INTO integrations.retention_conversions
          (opportunity_id, order_id, order_reference, order_total, ordered_at, attribution, incentive_cost)
        VALUES (${c.opportunityId}, ${c.orderId}, ${c.orderReference}, ${c.orderTotal},
                ${c.orderedAt.toISOString()}::timestamptz, ${c.attribution}, ${c.incentiveCost})
        ON CONFLICT (order_id) DO NOTHING
        RETURNING id`,
  )
  return rows[0]?.id !== undefined
}

/**
 * Observed conversion rate per pool type: won / (won + closed-without-response
 * + not-interested), holdout excluded. Feeds scoring once outcomes >= the
 * configured minimum (spec §7).
 */
export async function loadObservedRates(payload: Payload): Promise<ObservedRates> {
  const rows = await query(
    payload,
    sql`SELECT type,
               count(*) FILTER (WHERE status = 'won') AS won,
               count(*) FILTER (WHERE status = 'closed'
                                AND closed_reason IN ('no_response','not_interested')) AS lost
          FROM integrations.retention_opportunities
         WHERE holdout = false AND status IN ('won','closed')
         GROUP BY type`,
  )
  const out: ObservedRates = {}
  for (const r of rows) {
    const type = String(r.type) as PoolType
    const won = asNum(r.won)
    const outcomes = won + asNum(r.lost)
    if (outcomes > 0) out[type] = { rate: won / outcomes, outcomes }
  }
  return out
}

// ---------------------------------------------------------------------------
// Studio views
// ---------------------------------------------------------------------------

export type TodayCard = {
  rowId: number
  rank: number
  phoneE164: string
  score: number
  reasoning: { sentence: string; bits: Record<string, unknown> }
  offer: Offer | null
  draftMessage: string | null
  opportunity: {
    id: number
    type: string
    status: string
    attempts: number
    maxAttempts: number
    nextActionAt: string | null
  }
  customer: {
    name: string | null
    segment: string
    ordersCount: number
    ltv: number
    aov: number
    lastOrderAt: string | null
    medianIntervalDays: number | null
    daysOverdue: number | null
    overdueRatio: number | null
    trendRatio: number | null
    lastProduct: string | null
  } | null
}

export async function loadTodayCards(payload: Payload, listDate: string): Promise<TodayCard[]> {
  const rows = await query(
    payload,
    sql`SELECT l.id AS row_id, l.rank, l.phone_e164, l.score, l.reasoning,
               l.recommended_offer, l.draft_message,
               o.id AS opp_id, o.type, o.status, o.attempts, o.max_attempts, o.next_action_at,
               o.offer AS opp_offer,
               c.customer_name, c.segment, c.orders_count, c.ltv, c.aov, c.last_order_at,
               c.median_interval_days, c.days_overdue, c.overdue_ratio, c.trend_ratio,
               c.last_order_items
          FROM integrations.retention_daily_list l
          JOIN integrations.retention_opportunities o ON o.id = l.opportunity_id
          LEFT JOIN integrations.retention_customers c ON c.phone_e164 = l.phone_e164
         WHERE l.list_date = ${listDate}::date AND l.replaced_by IS NULL
         ORDER BY l.rank`,
  )
  return rows.map((r) => ({
    rowId: asNum(r.row_id),
    rank: asNum(r.rank),
    phoneE164: String(r.phone_e164),
    score: asNum(r.score),
    reasoning: (r.reasoning ?? { sentence: "", bits: {} }) as TodayCard["reasoning"],
    offer: ((r.opp_offer ?? r.recommended_offer) ?? null) as Offer | null,
    draftMessage: r.draft_message ? String(r.draft_message) : null,
    opportunity: {
      id: asNum(r.opp_id),
      type: String(r.type),
      status: String(r.status),
      attempts: asNum(r.attempts),
      maxAttempts: asNum(r.max_attempts),
      nextActionAt: r.next_action_at ? String(r.next_action_at) : null,
    },
    customer: r.segment
      ? {
          name: r.customer_name ? String(r.customer_name) : null,
          segment: String(r.segment),
          ordersCount: asNum(r.orders_count),
          ltv: asNum(r.ltv),
          aov: asNum(r.aov),
          lastOrderAt: r.last_order_at ? String(r.last_order_at) : null,
          medianIntervalDays: r.median_interval_days === null ? null : asNum(r.median_interval_days),
          daysOverdue: r.days_overdue === null ? null : asNum(r.days_overdue),
          overdueRatio: r.overdue_ratio === null ? null : asNum(r.overdue_ratio),
          trendRatio: r.trend_ratio === null ? null : asNum(r.trend_ratio),
          lastProduct: itemsOf(r.last_order_items)[0]?.title ?? null,
        }
      : null,
  }))
}

export type FollowupRow = {
  opportunityId: number
  phoneE164: string
  customerName: string | null
  type: string
  status: string
  attempts: number
  maxAttempts: number
  nextActionAt: string | null
  due: boolean
}

export async function loadFollowups(payload: Payload, now: Date): Promise<FollowupRow[]> {
  const rows = await query(
    payload,
    sql`SELECT o.id, o.phone_e164, o.type, o.status, o.attempts, o.max_attempts, o.next_action_at,
               c.customer_name
          FROM integrations.retention_opportunities o
          LEFT JOIN integrations.retention_customers c ON c.phone_e164 = o.phone_e164
         WHERE o.status IN ('open','contacted','interested','snoozed','pending_verification')
           AND o.holdout = false
         ORDER BY o.next_action_at NULLS FIRST`,
  )
  return rows.map((r) => ({
    opportunityId: asNum(r.id),
    phoneE164: String(r.phone_e164),
    customerName: r.customer_name ? String(r.customer_name) : null,
    type: String(r.type),
    status: String(r.status),
    attempts: asNum(r.attempts),
    maxAttempts: asNum(r.max_attempts),
    nextActionAt: r.next_action_at ? String(r.next_action_at) : null,
    due: r.next_action_at !== null && (asDate(r.next_action_at)?.getTime() ?? Infinity) <= now.getTime(),
  }))
}

export type PerformanceStats = {
  byType: Array<{
    type: string
    contacted: number
    won: number
    noResponse: number
    notInterested: number
    openNow: number
    conversionRate: number | null
    revenue: number
    incentiveCost: number
  }>
  bySegment: Array<{ segment: string; contacted: number; won: number }>
  firstVsFollowUp: { firstMessageWins: number; followUpWins: number }
  holdout: { heldOut: number; organicOrders: number; contactedVip: number; contactedVipWins: number }
  observed: ObservedRates
}

export async function loadPerformanceStats(payload: Payload): Promise<PerformanceStats> {
  const [byType, bySegment, attemptsSplit, holdout, observed] = await Promise.all([
    query(
      payload,
      sql`SELECT o.type,
                 count(*) FILTER (WHERE o.first_contact_at IS NOT NULL AND o.holdout = false) AS contacted,
                 count(*) FILTER (WHERE o.status = 'won') AS won,
                 count(*) FILTER (WHERE o.closed_reason = 'no_response') AS no_response,
                 count(*) FILTER (WHERE o.closed_reason = 'not_interested') AS not_interested,
                 count(*) FILTER (WHERE o.status IN ('open','contacted','interested','snoozed','pending_verification')
                                  AND o.holdout = false) AS open_now,
                 COALESCE(sum(cv.order_total) FILTER (WHERE cv.attribution <> 'holdout_organic'), 0) AS revenue,
                 COALESCE(sum(cv.incentive_cost), 0) AS incentive_cost
            FROM integrations.retention_opportunities o
            LEFT JOIN integrations.retention_conversions cv ON cv.opportunity_id = o.id
           GROUP BY o.type ORDER BY o.type`,
    ),
    query(
      payload,
      sql`SELECT COALESCE(c.segment, 'inconnu') AS segment,
                 count(*) FILTER (WHERE o.first_contact_at IS NOT NULL AND o.holdout = false) AS contacted,
                 count(*) FILTER (WHERE o.status = 'won') AS won
            FROM integrations.retention_opportunities o
            LEFT JOIN integrations.retention_customers c ON c.phone_e164 = o.phone_e164
           GROUP BY 1 ORDER BY 1`,
    ),
    query(
      payload,
      sql`SELECT count(*) FILTER (WHERE attempts <= 1) AS first_wins,
                 count(*) FILTER (WHERE attempts > 1) AS followup_wins
            FROM integrations.retention_opportunities WHERE status = 'won'`,
    ),
    query(
      payload,
      sql`SELECT count(*) FILTER (WHERE holdout) AS held_out,
                 count(*) FILTER (WHERE holdout AND closed_reason = 'converted_elsewhere') AS organic,
                 count(*) FILTER (WHERE NOT holdout AND type = 'vip_reactivation'
                                  AND first_contact_at IS NOT NULL) AS contacted_vip,
                 count(*) FILTER (WHERE NOT holdout AND type = 'vip_reactivation'
                                  AND status = 'won') AS contacted_vip_wins
            FROM integrations.retention_opportunities`,
    ),
    loadObservedRates(payload),
  ])

  return {
    byType: byType.map((r) => {
      const won = asNum(r.won)
      const outcomes = won + asNum(r.no_response) + asNum(r.not_interested)
      return {
        type: String(r.type),
        contacted: asNum(r.contacted),
        won,
        noResponse: asNum(r.no_response),
        notInterested: asNum(r.not_interested),
        openNow: asNum(r.open_now),
        conversionRate: outcomes > 0 ? Math.round((won / outcomes) * 1000) / 1000 : null,
        revenue: asNum(r.revenue),
        incentiveCost: asNum(r.incentive_cost),
      }
    }),
    bySegment: bySegment.map((r) => ({
      segment: String(r.segment),
      contacted: asNum(r.contacted),
      won: asNum(r.won),
    })),
    firstVsFollowUp: {
      firstMessageWins: asNum(attemptsSplit[0]?.first_wins),
      followUpWins: asNum(attemptsSplit[0]?.followup_wins),
    },
    holdout: {
      heldOut: asNum(holdout[0]?.held_out),
      organicOrders: asNum(holdout[0]?.organic),
      contactedVip: asNum(holdout[0]?.contacted_vip),
      contactedVipWins: asNum(holdout[0]?.contacted_vip_wins),
    },
    observed,
  }
}

// ---------------------------------------------------------------------------
// Abandoned leads (read-only)
// ---------------------------------------------------------------------------

export async function loadOpenLeadCandidates(payload: Payload, maxAgeHours: number): Promise<LeadCandidate[]> {
  const rows = await query(
    payload,
    sql`SELECT DISTINCT ON (phone_e164) lead_key, phone_e164, customer_name, cart_total, items, created_at
          FROM integrations.checkout_leads
         WHERE status = 'new'
           AND created_at > now() - make_interval(hours => ${maxAgeHours}::int)
         ORDER BY phone_e164, created_at DESC`,
  )
  return rows
    .map((r) => ({
      leadKey: String(r.lead_key),
      phoneE164: String(r.phone_e164),
      customerName: String(r.customer_name ?? ""),
      cartTotal: asNum(r.cart_total),
      items: itemsOf(r.items),
      createdAt: asDate(r.created_at) ?? new Date(0),
    }))
    .filter((l) => l.phoneE164.startsWith("+212"))
}
