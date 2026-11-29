/**
 * Opportunity scoring — pure. score = p(conversion) × value at stake.
 *
 * p = rate(type) × f(overdue_ratio) × f(consistency) × attempt factor
 * value = abandoned basket for abandoned, else the customer's AOV.
 *
 * rate(type) uses the observed conversion rate from retention_conversions once
 * a type has >= minOutcomesForObservedRate outcomes; before that, the
 * configured prior (spec §7's learning loop, auditable: both numbers surface in
 * the Performance tab).
 */
import type { PoolType, RetentionSettings } from "./config"
import { stepFactor } from "./config"
import type { CustomerMetrics } from "./metrics"

export type ObservedRates = Partial<Record<PoolType, { rate: number; outcomes: number }>>

export type ScoreInput = {
  type: PoolType
  metrics: Pick<CustomerMetrics, "overdueRatio" | "intervalCv" | "aov">
  /** Attempt number this contact would be (1 = first message). */
  attempt: number
  /** Abandoned basket total; used as value-at-stake for abandoned. */
  basketValue?: number | null
  /** Abandoned lead age in hours (fresher converts better). */
  leadAgeHours?: number | null
}

export type ScoreResult = {
  score: number
  p: number
  rate: number
  rateSource: "observed" | "prior"
  valueAtStake: number
}

export function effectiveRate(
  type: PoolType,
  settings: RetentionSettings,
  observed: ObservedRates | undefined,
): { rate: number; source: "observed" | "prior" } {
  const o = observed?.[type]
  if (o && o.outcomes >= settings.minOutcomesForObservedRate) {
    return { rate: o.rate, source: "observed" }
  }
  return { rate: settings.baseRates[type], source: "prior" }
}

export function scoreCandidate(
  input: ScoreInput,
  settings: RetentionSettings,
  observed?: ObservedRates,
): ScoreResult {
  const { rate, source } = effectiveRate(input.type, settings, observed)

  let p = rate
  if (input.type === "abandoned") {
    const age = input.leadAgeHours ?? 0
    p *= stepFactor(settings.scoring.abandonedAgeFactors, age)
  } else {
    const ratio = input.metrics.overdueRatio
    if (ratio !== null) p *= stepFactor(settings.scoring.overdueFactors, ratio)
    const cv = input.metrics.intervalCv
    if (cv !== null) p *= stepFactor(settings.scoring.consistencyFactors, cv)
  }
  if (input.attempt >= 2) p *= settings.scoring.followUpAttemptFactor

  const valueAtStake =
    input.type === "abandoned" && input.basketValue != null && input.basketValue > 0
      ? input.basketValue
      : input.metrics.aov

  const score = Math.round(p * valueAtStake * 10000) / 10000
  return { score, p: Math.round(p * 10000) / 10000, rate, rateSource: source, valueAtStake }
}
