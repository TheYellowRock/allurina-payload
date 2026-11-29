/**
 * Message drafting. V1 = operator-editable Darija templates stored in
 * retention_settings (settings.templates), picked deterministically per
 * customer so the same person always sees the same variant but neighbours
 * don't. The draft always lands in an editable textarea — nothing is ever sent
 * automatically.
 *
 * The MessageGenerator interface is the seam for a future LLM implementation:
 * drop in an LlmMessageGenerator with the same signature and the same
 * operator-approval step, change nothing else (see stub at the bottom).
 */
import type { Offer, RetentionSettings, TemplateSituation } from "./config"

export type MessageContext = {
  situation: TemplateSituation
  firstName: string | null
  lastProduct: string | null
  offer: Offer | null
  /** Abandoned basket total in DH. */
  basketValue: number | null
  /** Offer expiry / follow-up date shown in {date}. */
  date: Date | null
}

export interface MessageGenerator {
  generate(ctx: MessageContext): Promise<{ text: string }>
}

/** Which template bucket a daily entry uses. */
export function situationFor(input: {
  type: "abandoned" | "vip_reactivation" | "second_purchase"
  attempt: number
  status?: string
  overdueRatio?: number | null
  ltv?: number
  highValueLtv: number
}): TemplateSituation {
  if (input.status === "interested") return "interested"
  if (input.attempt >= 3) return "follow_up_2"
  if (input.attempt === 2) return "follow_up_1"
  if (input.type === "abandoned") return "abandoned"
  if (input.type === "second_purchase") return "second_purchase"
  const ratio = input.overdueRatio ?? 0
  if (ratio >= 1.5 && (input.ltv ?? 0) >= input.highValueLtv) return "valuable_overdue"
  if (ratio >= 1.2) return "slightly_overdue"
  return "reorder"
}

/** Small stable hash so the variant choice is deterministic per phone. */
function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function formatDate(d: Date): string {
  return d.toLocaleDateString("fr-MA", { day: "numeric", month: "long" })
}

export function fillTemplate(template: string, ctx: MessageContext): string {
  const offerText = ctx.offer && ctx.offer.kind !== "none" ? ctx.offer.label : ""
  return template
    .replaceAll("{first_name}", ctx.firstName?.trim().split(/\s+/)[0] ?? "")
    .replaceAll("{last_product}", ctx.lastProduct ?? "votre châle")
    .replaceAll("{offer}", offerText)
    .replaceAll("{basket}", ctx.basketValue != null ? String(Math.round(ctx.basketValue)) : "")
    .replaceAll("{date}", ctx.date ? formatDate(ctx.date) : "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ ([,.!?])/g, "$1")
    .trim()
}

export class TemplateMessageGenerator implements MessageGenerator {
  constructor(
    private readonly templates: RetentionSettings["templates"],
    /** Seed key (the phone) making the variant pick deterministic per customer. */
    private readonly seedKey: string,
  ) {}

  generate(ctx: MessageContext): Promise<{ text: string }> {
    const variants = this.templates[ctx.situation] ?? []
    if (variants.length === 0) return Promise.resolve({ text: "" })
    const pick = variants[hashString(`${this.seedKey}:${ctx.situation}`) % variants.length]!
    return Promise.resolve({ text: fillTemplate(pick, ctx) })
  }
}

// ---------------------------------------------------------------------------
// FUTURE: LLM generator. Implement MessageGenerator with a provider call that
// takes the same MessageContext (plus whatever customer history it needs),
// returns a draft, and keeps the exact same operator-approval step. Wire it in
// run.ts behind a settings flag — nothing else in the system changes.
//
// export class LlmMessageGenerator implements MessageGenerator { ... }
// ---------------------------------------------------------------------------

/** wa.me deep link with the edited text, normalised digits only (no "+"). */
export function waMeLink(phoneE164: string, text: string): string {
  const digits = phoneE164.replace(/\D/g, "")
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
}
