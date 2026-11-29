/**
 * Retention settings: full schema + code defaults. The DB row
 * (integrations.retention_settings.config) is a PARTIAL override merged over
 * these defaults (deep merge, one level per section), so adding a key here
 * never requires touching the database.
 *
 * Defaults come from docs/retention-feasibility.md (29 Nov 2026): daily list 8,
 * abandoned gate open to first-timers, holdout off (12 VIP candidates — a
 * holdout of ~1 teaches nothing), global median interval 31 days.
 */

export type OpportunityType = "abandoned" | "vip_reactivation" | "second_purchase" | "followup"
export type PoolType = Exclude<OpportunityType, "followup">
export type Segment = "one_time" | "repeat" | "loyal" | "vip"

export type OfferKind = "none" | "free_delivery" | "percent" | "gift"
export type Offer = {
  kind: OfferKind
  /** Only for kind "percent". */
  percent?: number
  /** Short operator-facing label, e.g. "Livraison offerte". */
  label: string
  /** Estimated cost in DH if the opportunity converts (0 for none/gift until priced). */
  costDh: number
  /** True when the ladder wanted a bigger discount but a product-class cap reduced it. */
  marginProtected?: boolean
}

export type TemplateSituation =
  | "reorder"
  | "slightly_overdue"
  | "valuable_overdue"
  | "abandoned"
  | "follow_up_1"
  | "follow_up_2"
  | "interested"
  | "second_purchase"

/** Piecewise factor table: first entry whose `max` is >= the value wins. */
export type FactorStep = { max: number; factor: number }

export type RetentionSettings = {
  dailyLimit: number
  pools: { abandoned: boolean; vipReactivation: boolean; secondPurchase: boolean }
  /** Per-type maximum cards per day; null = no cap. */
  perTypeCaps: Record<PoolType, number | null>
  /** No outreach within N days of a real or pending order. */
  recentPurchaseDays: number
  /** No outreach within N days of the last contact on any opportunity. */
  minDaysBetweenContacts: number
  maxAttempts: number
  /** Abandoned leads enter the pool between min and max hours after creation. */
  abandonedWindow: { minHours: number; maxHours: number }
  minOrdersForAbandoned: number
  minOverdueRatio: number
  /** Beyond this overdue ratio the customer is "lapsed" — out of scope for V1. */
  lostRatio: number
  secondPurchaseWindow: { minDays: number; maxDays: number }
  /** % of NEW vip_reactivation candidates silently held out (0 disables). */
  holdoutPct: number
  /** Shrinkage prior when a customer has a single interval. */
  globalMedianIntervalDays: number
  followUp: {
    abandonedHours: number
    vipDays: number
    secondPurchaseDays: number
    interestedDefaultDays: number
  }
  cooldowns: { notInterestedDays: number; noResponseDays: number; skipResurfaceDays: number }
  /** An order counts as a conversion within N days of first contact. */
  attributionWindowDays: number
  /** marketing_eligible requires a delivered order (not just confirmed). */
  requireDeliveredForMarketing: boolean
  segments: { vipMinLtv: number; vipMinOrders: number; loyalMinOrders: number }
  /** Hand-set priors; replaced by observed rates per type once outcomes >= minOutcomesForObservedRate. */
  baseRates: Record<PoolType, number>
  minOutcomesForObservedRate: number
  scoring: {
    /** f(overdue_ratio); values above the last step use the last factor. */
    overdueFactors: FactorStep[]
    /** f(interval_cv); lower cv = more regular = higher factor. */
    consistencyFactors: FactorStep[]
    /** Multiplier applied to follow-up attempts (attempt >= 2). */
    followUpAttemptFactor: number
    /** f(lead age in hours) for abandoned — fresher is better. */
    abandonedAgeFactors: FactorStep[]
  }
  incentives: {
    freeDeliveryMinRatio: number
    percentMidMinRatio: number
    percentHighMinRatio: number
    percentMid: number
    percentHigh: number
    highValueLtv: number
    exceptionalVipMinLtv: number
    giftOptions: string[]
    abandonedDiscountMinBasket: number
    abandonedPercent: number
    /** Max discount % per product class; "default" applies when the class is unknown. */
    maxDiscountPctByClass: Record<string, number>
    deliveryFeeDh: number
    freeDeliveryMinDh: number
  }
  /** Operator-editable message variants per situation (Darija). */
  templates: Record<TemplateSituation, string[]>
}

export const DEFAULT_SETTINGS: RetentionSettings = {
  dailyLimit: 8,
  pools: { abandoned: true, vipReactivation: true, secondPurchase: false },
  perTypeCaps: { abandoned: null, vip_reactivation: null, second_purchase: 4 },
  recentPurchaseDays: 14,
  minDaysBetweenContacts: 7,
  maxAttempts: 2,
  abandonedWindow: { minHours: 24, maxHours: 72 },
  minOrdersForAbandoned: 0,
  minOverdueRatio: 1.2,
  lostRatio: 4,
  secondPurchaseWindow: { minDays: 30, maxDays: 90 },
  holdoutPct: 0,
  globalMedianIntervalDays: 31,
  followUp: { abandonedHours: 36, vipDays: 4, secondPurchaseDays: 4, interestedDefaultDays: 2 },
  cooldowns: { notInterestedDays: 60, noResponseDays: 45, skipResurfaceDays: 3 },
  attributionWindowDays: 14,
  requireDeliveredForMarketing: true,
  segments: { vipMinLtv: 800, vipMinOrders: 4, loyalMinOrders: 3 },
  baseRates: { abandoned: 0.25, vip_reactivation: 0.08, second_purchase: 0.05 },
  minOutcomesForObservedRate: 30,
  scoring: {
    overdueFactors: [
      { max: 1.2, factor: 0.5 },
      { max: 2.5, factor: 1 },
      { max: 4, factor: 0.7 },
    ],
    consistencyFactors: [
      { max: 0.5, factor: 1.1 },
      { max: 1, factor: 1 },
      { max: 99, factor: 0.85 },
    ],
    followUpAttemptFactor: 0.6,
    abandonedAgeFactors: [
      { max: 48, factor: 1 },
      { max: 96, factor: 0.8 },
      { max: 99999, factor: 0.6 },
    ],
  },
  incentives: {
    freeDeliveryMinRatio: 1.2,
    percentMidMinRatio: 1.5,
    percentHighMinRatio: 2.5,
    percentMid: 15,
    percentHigh: 20,
    highValueLtv: 600,
    exceptionalVipMinLtv: 1200,
    giftOptions: ["Pochette cadeau", "Châle outlet offert", "Accès avant-première Hiver"],
    abandonedDiscountMinBasket: 250,
    abandonedPercent: 10,
    maxDiscountPctByClass: { default: 20, outlet: 0 },
    deliveryFeeDh: 35,
    freeDeliveryMinDh: 250,
  },
  templates: {
    reorder: [
      "Salam {first_name} 🌸 ana mn Allurina. 3jbatk {last_product}? Jaw 3ndna des nouveautés zwinin, bghiti nssift lik les photos?",
    ],
    slightly_overdue: [
      "Salam {first_name}, ana mn Allurina 🌿 twa7achnak! Jaw modèles jdad had l'ousbou3. Bghiti nssift lik chi photos? {offer}",
    ],
    valuable_overdue: [
      "Salam {first_name}, nti mn a7san les clientes dyalna f Allurina 💛 3ndna offre khassa bik: {offer}. Bghiti tchoufi les nouveautés?",
    ],
    abandoned: [
      "Salam {first_name}, chftk bditi commande dyal {basket} DH w ma kmlatch. Wach n3awnk nkmlouha hna f WhatsApp? {offer}",
    ],
    follow_up_1: [
      "Salam {first_name}, ghir kanfakrk b l'offre dyalna: {offer}. Ila bghiti chi 7aja ana hna 🌿",
    ],
    follow_up_2: [
      "Salam {first_name}, akhir fursa: {offer} sari 7ta {date}. Mn ba3d kanrj3o l prix normal 🌸",
    ],
    interested: [
      "Salam {first_name}, kif ma tfahmna — ha l'offre dyalk: {offer}. Goli liya fuqash bghiti ncommandiw 🌿",
    ],
    second_purchase: [
      "Salam {first_name} 🌸 chokran 3la l'commande dyal {last_product}! Bghina nsm3o rayk, w ila 3jbk, jaw modèles jdad: {offer}",
    ],
  },
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/**
 * Deep-merge a stored partial config over the defaults. Arrays and scalars are
 * replaced wholesale (a stored factor table or template list fully overrides the
 * default one — merging those element-wise would be surprising).
 */
export function mergeSettings(stored: unknown): RetentionSettings {
  if (!isPlainObject(stored)) return DEFAULT_SETTINGS
  const merge = (base: unknown, over: unknown): unknown => {
    if (!isPlainObject(base) || !isPlainObject(over)) return over === undefined ? base : over
    const out: Record<string, unknown> = { ...base }
    for (const [k, v] of Object.entries(over)) {
      out[k] = isPlainObject(base[k]) && isPlainObject(v) ? merge(base[k], v) : v
    }
    return out
  }
  return merge(DEFAULT_SETTINGS, stored) as RetentionSettings
}

/** First factor step whose `max` covers the value; past the end, the last factor. */
export function stepFactor(steps: FactorStep[], value: number): number {
  for (const s of steps) if (value <= s.max) return s.factor
  return steps.length ? steps[steps.length - 1]!.factor : 1
}
