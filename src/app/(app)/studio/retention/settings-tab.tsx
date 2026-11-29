"use client"

import { useEffect, useState } from "react"

/**
 * Settings editor: quick fields for the numbers touched most often, plus the
 * full merged config as an editable JSON override (every threshold, the
 * incentive ladder, caps, cooldowns and templates live there). What's saved is
 * the OVERRIDE — code defaults fill everything omitted — and each save is
 * versioned in retention_events.
 */
export function SettingsTab() {
  const [json, setJson] = useState<string>("")
  const [merged, setMerged] = useState<Record<string, unknown> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/studio/retention/settings", { credentials: "include" })
        const data = (await res.json()) as { merged?: Record<string, unknown>; stored?: unknown; error?: string }
        if (!res.ok || !data.merged) throw new Error(data.error ?? "Erreur")
        setMerged(data.merged)
        setJson(JSON.stringify(data.stored ?? {}, null, 2))
      } catch (e) {
        setError(e instanceof Error ? e.message : "Chargement impossible.")
      }
    })()
  }, [])

  const save = async () => {
    setError(null)
    setSaved(false)
    let parsed: unknown
    try {
      parsed = JSON.parse(json)
    } catch {
      setError("JSON invalide — corrigez avant d'enregistrer.")
      return
    }
    setSaving(true)
    try {
      const res = await fetch("/api/studio/retention/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(parsed),
      })
      const data = (await res.json()) as { merged?: Record<string, unknown>; error?: string }
      if (!res.ok || !data.merged) throw new Error(data.error ?? "Enregistrement impossible.")
      setMerged(data.merged)
      setSaved(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Enregistrement impossible.")
    } finally {
      setSaving(false)
    }
  }

  if (error && merged === null)
    return <p className="border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
  if (merged === null) return <p className="text-sm text-stone-500">Chargement…</p>

  const quick: Array<[string, unknown]> = [
    ["Cartes / jour", merged.dailyLimit],
    ["Ratio retard min", (merged as { minOverdueRatio?: unknown }).minOverdueRatio],
    ["Tentatives max", (merged as { maxAttempts?: unknown }).maxAttempts],
    ["Holdout %", (merged as { holdoutPct?: unknown }).holdoutPct],
  ]

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {quick.map(([label, value]) => (
          <div key={label} className="border border-stone-200 bg-white p-3">
            <p className="text-[10px] font-semibold tracking-wide text-stone-500 uppercase">{label}</p>
            <p className="mt-0.5 text-lg font-semibold text-stone-900 tabular-nums">{String(value)}</p>
          </div>
        ))}
      </div>

      <label className="block">
        <span className="text-[10px] font-semibold tracking-wide text-stone-500 uppercase">
          Surcharge JSON (fusionnée avec les valeurs par défaut du code)
        </span>
        <textarea
          className="mt-1 block min-h-80 w-full resize-y border border-stone-300 bg-white px-3 py-2 font-mono text-xs"
          value={json}
          onChange={(e) => {
            setJson(e.target.value)
            setSaved(false)
          }}
          spellCheck={false}
        />
      </label>

      <details className="border border-stone-200 bg-stone-50 p-3">
        <summary className="cursor-pointer text-xs font-medium text-stone-600">
          Voir la configuration effective (défauts + surcharge)
        </summary>
        <pre className="mt-2 max-h-96 overflow-auto text-[11px] leading-relaxed text-stone-700">
          {JSON.stringify(merged, null, 2)}
        </pre>
      </details>

      {error ? <p className="border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
      {saved ? <p className="text-sm font-medium text-green-700">Enregistré ✓</p> : null}

      <button
        type="button"
        onClick={() => void save()}
        disabled={saving}
        className="min-h-11 bg-stone-900 px-5 text-sm font-semibold text-white disabled:opacity-50"
      >
        {saving ? "Enregistrement…" : "Enregistrer les réglages"}
      </button>
    </div>
  )
}
