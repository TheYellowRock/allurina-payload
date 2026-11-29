"use client"

import { useEffect, useState } from "react"

type Stats = {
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
  observed: Partial<Record<string, { rate: number; outcomes: number }>>
}

const TYPE_LABEL: Record<string, string> = {
  abandoned: "Paniers abandonnés",
  vip_reactivation: "Réactivation",
  second_purchase: "2e achat",
  followup: "Relances",
}

function pct(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : `${Math.round(n * 100)}%`
}

export function PerformanceTab() {
  const [data, setData] = useState<{ stats: Stats; priors: Record<string, number>; minOutcomes: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/studio/retention/stats", { credentials: "include" })
        const json = (await res.json()) as { stats?: Stats; priors?: Record<string, number>; minOutcomes?: number; error?: string }
        if (!res.ok || !json.stats) throw new Error(json.error ?? "Erreur")
        setData({ stats: json.stats, priors: json.priors ?? {}, minOutcomes: json.minOutcomes ?? 30 })
      } catch (e) {
        setError(e instanceof Error ? e.message : "Chargement impossible.")
      }
    })()
  }, [])

  if (error) return <p className="border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
  if (!data) return <p className="text-sm text-stone-500">Chargement…</p>
  const { stats, priors, minOutcomes } = data

  const totalRevenue = stats.byType.reduce((s, t) => s + t.revenue, 0)
  const totalCost = stats.byType.reduce((s, t) => s + t.incentiveCost, 0)
  const holdoutRate = stats.holdout.heldOut > 0 ? stats.holdout.organicOrders / stats.holdout.heldOut : null
  const contactedRate =
    stats.holdout.contactedVip > 0 ? stats.holdout.contactedVipWins / stats.holdout.contactedVip : null

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["CA après contact", `${Math.round(totalRevenue)} DH`],
          ["Coût des offres", `${Math.round(totalCost)} DH`],
          ["Gagnées (1er msg)", String(stats.firstVsFollowUp.firstMessageWins)],
          ["Gagnées (relance)", String(stats.firstVsFollowUp.followUpWins)],
        ].map(([label, value]) => (
          <div key={label} className="border border-stone-200 bg-white p-4">
            <p className="text-[10px] font-semibold tracking-wide text-stone-500 uppercase">{label}</p>
            <p className="mt-1 text-xl font-semibold text-stone-900 tabular-nums">{value}</p>
          </div>
        ))}
      </div>

      <div>
        <h3 className="text-[11px] font-semibold tracking-[0.18em] text-stone-500 uppercase">Par type</h3>
        <div className="mt-2 overflow-x-auto border border-stone-200 bg-white">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-stone-200 bg-stone-50 text-[11px] font-semibold text-stone-600 uppercase">
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2 text-right">Contactées</th>
                <th className="px-3 py-2 text-right">Gagnées</th>
                <th className="px-3 py-2 text-right">Sans rép.</th>
                <th className="px-3 py-2 text-right">Pas intér.</th>
                <th className="px-3 py-2 text-right">Taux</th>
                <th className="px-3 py-2 text-right">CA</th>
                <th className="px-3 py-2 text-right">Coût offres</th>
              </tr>
            </thead>
            <tbody>
              {stats.byType.map((t) => (
                <tr key={t.type} className="border-b border-stone-100">
                  <td className="px-3 py-2 font-medium">{TYPE_LABEL[t.type] ?? t.type}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{t.contacted}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{t.won}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{t.noResponse}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{t.notInterested}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{pct(t.conversionRate)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{Math.round(t.revenue)} DH</td>
                  <td className="px-3 py-2 text-right tabular-nums">{Math.round(t.incentiveCost)} DH</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 className="text-[11px] font-semibold tracking-[0.18em] text-stone-500 uppercase">
          Taux appris vs a priori (bascule à {minOutcomes} issues)
        </h3>
        <ul className="mt-2 space-y-1 text-sm text-stone-700">
          {Object.entries(priors).map(([type, prior]) => {
            const obs = stats.observed[type]
            return (
              <li key={type}>
                <span className="font-medium">{TYPE_LABEL[type] ?? type}</span> : a priori {pct(prior)}
                {obs
                  ? ` · observé ${pct(obs.rate)} sur ${obs.outcomes} issue(s)${obs.outcomes >= minOutcomes ? " — utilisé par le score" : " — pas encore utilisé"}`
                  : " · aucune issue observée"}
              </li>
            )
          })}
        </ul>
      </div>

      <div>
        <h3 className="text-[11px] font-semibold tracking-[0.18em] text-stone-500 uppercase">Lift (groupe témoin)</h3>
        {stats.holdout.heldOut === 0 ? (
          <p className="mt-1 text-sm text-stone-600">
            Holdout désactivé (0%) — avec ~12 candidates réactivation, un groupe témoin coûterait plus
            qu&apos;il n&apos;apprend (voir docs/retention-feasibility.md).
          </p>
        ) : (
          <p className="mt-1 text-sm text-stone-700">
            Contactées : {pct(contactedRate)} de commandes ({stats.holdout.contactedVipWins}/{stats.holdout.contactedVip}) ·
            Témoin : {pct(holdoutRate)} ({stats.holdout.organicOrders}/{stats.holdout.heldOut}) — l&apos;écart est
            l&apos;effet réel de l&apos;outreach.
          </p>
        )}
      </div>

      <div>
        <h3 className="text-[11px] font-semibold tracking-[0.18em] text-stone-500 uppercase">Par segment</h3>
        <ul className="mt-2 space-y-1 text-sm text-stone-700">
          {stats.bySegment.map((s) => (
            <li key={s.segment}>
              <span className="font-medium capitalize">{s.segment}</span> : {s.won} gagnée(s) / {s.contacted} contactée(s)
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
