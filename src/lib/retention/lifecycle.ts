/**
 * Opportunity state machine — pure. One function per operator button, each
 * returning a patch for the opportunity row + the events to append, or an
 * error for an illegal transition. Persistence lives in db.ts; API routes are
 * thin wrappers.
 *
 * Core rule (spec §5): the system NEVER assumes a non-response. Only the
 * operator's button moves a card; a silent card stays visible as a carryover
 * (see selection.ts) and is never auto-closed.
 */
import type { Offer, RetentionSettings } from "./config"
import type { OpportunitySnapshot } from "./selection"

const MS_PER_DAY = 86_400_000
const MS_PER_HOUR = 3_600_000

export type ButtonAction =
  | "message_sent"
  | "no_response"
  | "interested"
  | "not_interested"
  | "snooze"
  | "order_claimed"
  | "dnc"

export type ActionInput = {
  action: ButtonAction
  opportunity: OpportunitySnapshot
  now: Date
  settings: RetentionSettings
  /** interested / snooze: the operator-chosen date (interested falls back to the default). */
  date?: Date
  /** message_sent: the text actually sent (logged for audit + template learning). */
  messageText?: string
  /** message_sent: the offer actually made (operator may have edited the suggestion). */
  offer?: Offer | null
  actor: string
}

export type OpportunityPatch = {
  status?: OpportunitySnapshot["status"]
  closedReason?: "no_response" | "not_interested" | "dnc" | "expired" | "converted_elsewhere"
  attempts?: number
  firstContactAt?: Date
  nextActionAt?: Date | null
  cooldownUntil?: Date
  offer?: Offer | null
  closedAt?: Date
}

export type EventDraft = {
  action: string
  messageText?: string
  offer?: Offer | null
  payload?: Record<string, unknown>
  actor: string
}

export type ActionResult =
  | { ok: true; patch: OpportunityPatch; events: EventDraft[]; suppress?: boolean }
  | { ok: false; error: string }

const OPEN = new Set(["open", "contacted", "interested", "snoozed", "pending_verification"])

function followUpDelayMs(opp: OpportunitySnapshot, settings: RetentionSettings): number {
  if (opp.type === "abandoned") return settings.followUp.abandonedHours * MS_PER_HOUR
  if (opp.type === "second_purchase") return settings.followUp.secondPurchaseDays * MS_PER_DAY
  return settings.followUp.vipDays * MS_PER_DAY
}

export function applyAction(input: ActionInput): ActionResult {
  const { action, opportunity: opp, now, settings, actor } = input

  if (!OPEN.has(opp.status)) {
    return { ok: false, error: `Opportunité déjà ${opp.status === "won" ? "gagnée" : "fermée"}.` }
  }

  switch (action) {
    case "message_sent": {
      if (opp.status === "pending_verification") {
        return { ok: false, error: "En attente de vérification de commande — pas de nouveau message." }
      }
      const attempts = opp.attempts + 1
      if (attempts > opp.maxAttempts) {
        return { ok: false, error: `Maximum de ${opp.maxAttempts} tentatives atteint.` }
      }
      return {
        ok: true,
        patch: {
          status: "contacted",
          attempts,
          ...(opp.firstContactAt ? {} : { firstContactAt: now }),
          nextActionAt: new Date(now.getTime() + followUpDelayMs(opp, settings)),
          offer: input.offer !== undefined ? input.offer : opp.offer,
        },
        events: [
          {
            action: "message_sent",
            messageText: input.messageText,
            offer: input.offer ?? opp.offer,
            payload: { attempt: attempts },
            actor,
          },
        ],
      }
    }

    case "no_response": {
      if (opp.status !== "contacted") {
        return { ok: false, error: "« Pas de réponse » ne s'applique qu'après un message envoyé." }
      }
      if (opp.attempts < opp.maxAttempts) {
        // One more attempt available: stays contacted, resurfaces as a due follow-up.
        return {
          ok: true,
          patch: { nextActionAt: new Date(now.getTime() + followUpDelayMs(opp, settings)) },
          events: [{ action: "no_response", payload: { attempt: opp.attempts }, actor }],
        }
      }
      return {
        ok: true,
        patch: {
          status: "closed",
          closedReason: "no_response",
          closedAt: now,
          nextActionAt: null,
          cooldownUntil: new Date(now.getTime() + settings.cooldowns.noResponseDays * MS_PER_DAY),
        },
        events: [{ action: "closed_no_response", actor }],
      }
    }

    case "interested": {
      const date =
        input.date ?? new Date(now.getTime() + settings.followUp.interestedDefaultDays * MS_PER_DAY)
      // Does not count as an unsolicited attempt (spec §5).
      return {
        ok: true,
        patch: { status: "interested", nextActionAt: date },
        events: [{ action: "interested", payload: { followUpAt: date.toISOString() }, actor }],
      }
    }

    case "not_interested":
      return {
        ok: true,
        patch: {
          status: "closed",
          closedReason: "not_interested",
          closedAt: now,
          nextActionAt: null,
          cooldownUntil: new Date(now.getTime() + settings.cooldowns.notInterestedDays * MS_PER_DAY),
        },
        events: [{ action: "not_interested", actor }],
      }

    case "snooze": {
      if (!input.date) return { ok: false, error: "Choisissez une date de recontact." }
      // Doesn't consume an attempt.
      return {
        ok: true,
        patch: { status: "snoozed", nextActionAt: input.date },
        events: [{ action: "snoozed", payload: { until: input.date.toISOString() }, actor }],
      }
    }

    case "order_claimed":
      // Verified against real orders by the conversion check; until then the
      // card leaves the queue without being counted as won.
      return {
        ok: true,
        patch: { status: "pending_verification", nextActionAt: null },
        events: [{ action: "order_claimed", actor }],
      }

    case "dnc":
      return {
        ok: true,
        suppress: true,
        patch: { status: "closed", closedReason: "dnc", closedAt: now, nextActionAt: null },
        events: [{ action: "dnc", actor }],
      }
  }
}

/**
 * Skip/Replace is a daily-list action, not a state transition: the opportunity
 * stays open and resurfaces after a small delay; the customer is not penalised.
 */
export function skipResurfaceAt(now: Date, settings: RetentionSettings): Date {
  return new Date(now.getTime() + settings.cooldowns.skipResurfaceDays * MS_PER_DAY)
}
