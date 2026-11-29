"use client"

import { useEffect, useState } from "react"

import { cn } from "@/lib/utils"

type FollowupRow = {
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

const STATUS_LABEL: Record<string, string> = {
  open: "Jamais contactée",
  contacted: "Message envoyé",
  interested: "Intéressée",
  snoozed: "Reportée",
  pending_verification: "Commande à vérifier",
}

function Section({ title, list }: { title: string; list: FollowupRow[] }) {
  if (list.length === 0) return null
  return (
    <div>
      <h3 className="text-[11px] font-semibold tracking-[0.18em] text-stone-500 uppercase">{title}</h3>
      <ul className="mt-2 divide-y divide-stone-100 border border-stone-200 bg-white">
        {list.map((r) => (
          <li key={r.opportunityId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-stone-900">
                {r.customerName ?? r.phoneE164}
                <span className="ml-2 font-normal text-stone-500">{r.phoneE164}</span>
              </p>
              <p className="text-xs text-stone-500">
                {STATUS_LABEL[r.status] ?? r.status} · tentative {r.attempts}/{r.maxAttempts}
              </p>
            </div>
            <span className={cn("text-xs tabular-nums", r.due ? "font-semibold text-red-700" : "text-stone-500")}>
              {r.nextActionAt
                ? new Date(r.nextActionAt).toLocaleDateString("fr-MA", { day: "numeric", month: "short" })
                : "—"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function FollowupsTab() {
  const [rows, setRows] = useState<FollowupRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/studio/retention/stats", { credentials: "include" })
        const data = (await res.json()) as { followups?: FollowupRow[]; error?: string }
        if (!res.ok || !data.followups) throw new Error(data.error ?? "Erreur")
        setRows(data.followups)
      } catch (e) {
        setError(e instanceof Error ? e.message : "Chargement impossible.")
      }
    })()
  }, [])

  if (error) return <p className="border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
  if (rows === null) return <p className="text-sm text-stone-500">Chargement…</p>
  if (rows.length === 0) return <p className="text-sm text-stone-600">Aucune relance en cours.</p>

  const due = rows.filter((r) => r.due)
  const upcoming = rows.filter((r) => !r.due)

  return (
    <div className="space-y-6">
      <p className="text-xs text-stone-500">
        Les relances dues apparaissent automatiquement dans « Aujourd&apos;hui » à la prochaine génération.
      </p>
      <Section title={`Dues (${due.length})`} list={due} />
      <Section title={`À venir (${upcoming.length})`} list={upcoming} />
    </div>
  )
}
