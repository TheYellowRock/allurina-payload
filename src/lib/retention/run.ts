/**
 * The daily retention run — idempotent, so the Vercel cron and the Studio
 * "Régénérer" button can both call it any number of times per day:
 *
 *   1. Detect conversions (orders placed after first contact) → mark won,
 *      free slots, write retention_conversions.
 *   2. Rebuild retention_customers from public.orders.
 *   3. Build today's list if it doesn't exist yet (unique (list_date, phone)
 *      makes double-builds collapse into no-ops).
 *
 * The list date is the MOROCCO calendar day (Africa/Casablanca), so the 06:00
 * UTC cron builds the right day's list year-round.
 */
import type { Payload } from "payload"

import type { RetentionSettings } from "./config"
import { detectConversions } from "./conversions"
import * as db from "./db"
import { TemplateMessageGenerator, situationFor } from "./messages"
import type { DailyEntry, SelectionInput } from "./selection"
import { buildDailyList, pickNextCandidate } from "./selection"

const MS_PER_DAY = 86_400_000

export function moroccoDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca" }).format(now)
}

export type RunSummary = {
  listDate: string
  conversionsDetected: number
  customersRebuilt: number
  listBuilt: boolean
  listSize: number
  holdouts: number
}

async function applyConversions(
  payload: Payload,
  settings: RetentionSettings,
  now: Date,
): Promise<number> {
  const [openOpps, ordersByPhone] = await Promise.all([
    db.loadOpenOpportunities(payload),
    db.loadRealOrdersByPhone(payload),
  ])
  const detected = detectConversions(openOpps, ordersByPhone, settings, now)
  let applied = 0
  for (const c of detected) {
    const isNew = await db.insertConversion(payload, c)
    if (!isNew) continue
    applied++
    if (c.attribution === "holdout_organic") {
      await db.updateOpportunity(payload, c.opportunityId, {
        status: "closed",
        closedReason: "converted_elsewhere",
        closedAt: now,
        nextActionAt: null,
      })
    } else {
      await db.updateOpportunity(payload, c.opportunityId, {
        status: "won",
        closedAt: now,
        nextActionAt: null,
      })
    }
    await db.insertEvents(payload, c.opportunityId, [
      {
        action: "conversion_detected",
        payload: { orderId: c.orderId, orderTotal: c.orderTotal, attribution: c.attribution },
        actor: "system",
      },
    ])
  }
  return applied
}

export async function loadSelectionInput(
  payload: Payload,
  settings: RetentionSettings,
  now: Date,
): Promise<SelectionInput> {
  const [customers, openLeads, openOpportunities, cooldowns, suppressions, lastContactAt, observedRates] =
    await Promise.all([
      db.loadCustomers(payload),
      db.loadOpenLeadCandidates(payload, settings.abandonedWindow.maxHours),
      db.loadOpenOpportunities(payload),
      db.loadCooldowns(payload, now),
      db.loadSuppressions(payload),
      db.loadLastContactAt(payload),
      db.loadObservedRates(payload),
    ])
  return { customers, openLeads, openOpportunities, cooldowns, suppressions, lastContactAt, observedRates }
}

export async function draftMessageFor(
  entry: DailyEntry,
  input: Pick<SelectionInput, "customers">,
  settings: RetentionSettings,
  now: Date,
): Promise<string> {
  const customer = input.customers.get(entry.phoneE164)
  const generator = new TemplateMessageGenerator(settings.templates, entry.phoneE164)
  const situation = situationFor({
    type: entry.type,
    attempt: entry.attempt,
    overdueRatio: customer?.overdueRatio,
    ltv: customer?.ltv,
    highValueLtv: settings.incentives.highValueLtv,
  })
  const { text } = await generator.generate({
    situation,
    firstName: customer?.customerName ?? null,
    lastProduct: customer?.lastOrderItems[0]?.title ?? null,
    offer: entry.recommendedOffer,
    basketValue: entry.basketValue ?? null,
    date: new Date(now.getTime() + 3 * MS_PER_DAY),
  })
  return text
}

async function persistEntry(
  payload: Payload,
  listDate: string,
  rank: number,
  entry: DailyEntry,
  input: SelectionInput,
  settings: RetentionSettings,
  now: Date,
): Promise<number | null> {
  const opportunityId =
    entry.opportunityId ?? (await db.createOpportunity(payload, entry, settings))
  if (!opportunityId) return null
  if (entry.holdout) return null // opportunity exists (control group) but is never listed
  const draft = await draftMessageFor(entry, input, settings, now)
  return db.insertDailyRow(payload, listDate, rank, opportunityId, entry, draft)
}

export async function runDaily(payload: Payload, now = new Date()): Promise<RunSummary> {
  const settings = await db.loadSettings(payload)
  const listDate = moroccoDate(now)

  const conversionsDetected = await applyConversions(payload, settings, now)
  const customersRebuilt = await db.rebuildCustomers(payload, settings, now)

  const existing = await db.getDailyList(payload, listDate)
  if (existing.length > 0) {
    return {
      listDate,
      conversionsDetected,
      customersRebuilt,
      listBuilt: false,
      listSize: existing.filter((r) => r.replacedBy === null).length,
      holdouts: 0,
    }
  }

  const input = await loadSelectionInput(payload, settings, now)
  const { entries, holdouts } = buildDailyList(input, settings, now)

  let rank = 1
  for (const entry of entries) {
    await persistEntry(payload, listDate, rank, entry, input, settings, now)
    rank++
  }
  for (const entry of holdouts) {
    await persistEntry(payload, listDate, rank, entry, input, settings, now)
  }

  return {
    listDate,
    conversionsDetected,
    customersRebuilt,
    listBuilt: true,
    listSize: entries.length,
    holdouts: holdouts.length,
  }
}

/**
 * Skip/Replace: retire a daily-list row, push its opportunity a few days out,
 * and pull the next eligible candidate into the freed slot. Returns the new
 * row id (null when nobody else qualifies).
 */
export async function replaceListRow(
  payload: Payload,
  rowId: number,
  actor: string,
  now = new Date(),
): Promise<{ replacementRowId: number | null }> {
  const settings = await db.loadSettings(payload)
  const listDate = moroccoDate(now)
  const list = await db.getDailyList(payload, listDate)
  const row = list.find((r) => r.id === rowId)
  if (!row) return { replacementRowId: null }

  // The skipped customer is not penalised: just a short resurface delay.
  await db.updateOpportunity(payload, row.opportunityId, {
    nextActionAt: new Date(now.getTime() + settings.cooldowns.skipResurfaceDays * MS_PER_DAY),
  })
  await db.insertEvents(payload, row.opportunityId, [{ action: "skipped", actor }])

  const input = await loadSelectionInput(payload, settings, now)
  const exclude = new Set(list.map((r) => r.phoneE164))
  const next = pickNextCandidate(input, settings, now, exclude)
  if (!next) {
    await db.markReplaced(payload, rowId, rowId) // retired without replacement
    return { replacementRowId: null }
  }

  const maxRank = Math.max(...list.map((r) => r.rank), 0)
  const newRowId = await persistEntry(payload, listDate, maxRank + 1, next, input, settings, now)
  if (newRowId) await db.markReplaced(payload, rowId, newRowId)
  return { replacementRowId: newRowId }
}
