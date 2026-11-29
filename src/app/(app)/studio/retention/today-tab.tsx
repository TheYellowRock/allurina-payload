"use client"

import { ChevronDown, MessageCircle, RefreshCw } from "lucide-react"
import { useCallback, useEffect, useMemo, useState } from "react"

import type { Offer } from "@/lib/retention/config"
import { waMeLink } from "@/lib/retention/messages"
import { cn } from "@/lib/utils"

/** Mirrors TodayCard from lib/retention/db.ts (plain JSON over the API). */
type Card = {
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

const TYPE_BADGE: Record<string, { label: string; className: string }> = {
  abandoned: { label: "Panier abandonné", className: "bg-amber-100 text-amber-900" },
  vip_reactivation: { label: "Réactivation", className: "bg-violet-100 text-violet-900" },
  second_purchase: { label: "2e achat", className: "bg-sky-100 text-sky-900" },
  followup: { label: "Relance", className: "bg-stone-200 text-stone-800" },
}

const OFFER_CHOICES: Offer[] = [
  { kind: "none", label: "Message seul, sans remise", costDh: 0 },
  { kind: "free_delivery", label: "Livraison offerte", costDh: 35 },
  { kind: "percent", percent: 10, label: "-10%", costDh: 0 },
  { kind: "percent", percent: 15, label: "-15%", costDh: 0 },
  { kind: "percent", percent: 20, label: "-20%", costDh: 0 },
  { kind: "gift", label: "Cadeau VIP (à préciser)", costDh: 0 },
]

function offerKey(o: Offer | null): string {
  if (!o) return "none"
  return o.kind === "percent" ? `percent-${o.percent}` : o.kind
}

function fmtDh(n: number): string {
  return `${Math.round(n)} DH`
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—"
  return new Date(iso).toLocaleDateString("fr-MA", { day: "numeric", month: "short" })
}

/** Does this card still need an operator decision today? */
function needsAction(c: Card): boolean {
  const s = c.opportunity.status
  if (s === "open") return true
  if (s === "contacted" || s === "interested" || s === "snoozed") {
    const due = c.opportunity.nextActionAt ? new Date(c.opportunity.nextActionAt).getTime() <= Date.now() : false
    return due
  }
  return false
}

function CardView({
  card,
  onAction,
  onSkip,
  busy,
}: {
  card: Card
  onAction: (card: Card, action: string, extra?: { date?: string; messageText?: string; offer?: Offer | null }) => void
  onSkip: (card: Card) => void
  busy: boolean
}) {
  const [message, setMessage] = useState(card.draftMessage ?? "")
  const [offer, setOffer] = useState<Offer | null>(card.offer)
  const [collapsed, setCollapsed] = useState(!needsAction(card))
  const status = card.opportunity.status
  const badge = TYPE_BADGE[card.opportunity.type] ?? TYPE_BADGE.followup!

  const askDate = (label: string, defaultDays: number): string | null => {
    const def = new Date(Date.now() + defaultDays * 86_400_000).toISOString().slice(0, 10)
    const raw = window.prompt(`${label} (AAAA-MM-JJ)`, def)
    if (raw === null) return null
    const d = new Date(raw)
    if (Number.isNaN(d.getTime())) {
      window.alert("Date invalide.")
      return null
    }
    return d.toISOString()
  }

  const actionBtn =
    "min-h-10 border border-stone-300 bg-white px-3 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-40"

  if (collapsed) {
    return (
      <div className="flex items-center justify-between gap-2 border border-stone-200 bg-stone-50 px-4 py-3">
        <p className="min-w-0 truncate text-sm text-stone-600">
          <span className="font-medium text-stone-800">{card.customer?.name ?? card.phoneE164}</span>
          {" · "}
          {status === "won" ? "Gagnée ✓" : status === "closed" ? "Fermée" : status === "contacted" ? "Message envoyé" : status}
        </p>
        <button type="button" className="text-xs text-stone-500 underline" onClick={() => setCollapsed(false)}>
          Rouvrir
        </button>
      </div>
    )
  }

  return (
    <div className="border border-stone-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn("px-2 py-0.5 text-[10px] font-bold tracking-wide uppercase", badge.className)}>
              {badge.label}
            </span>
            {card.opportunity.attempts > 0 ? (
              <span className="text-[10px] font-semibold text-stone-500 uppercase">
                Tentative {Math.min(card.opportunity.attempts + 1, card.opportunity.maxAttempts)}/{card.opportunity.maxAttempts}
              </span>
            ) : null}
            <span className="text-[10px] text-stone-400 uppercase">Priorité {card.score.toFixed(1)}</span>
          </div>
          <h3 className="mt-1.5 text-base font-semibold text-stone-900">
            {card.customer?.name ?? "Cliente"} <span className="font-normal text-stone-500">{card.phoneE164}</span>
          </h3>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          className="text-stone-400 hover:text-stone-700"
          aria-label="Replier"
        >
          <ChevronDown className="size-4" />
        </button>
      </div>

      {card.customer ? (
        <dl className="mt-3 grid grid-cols-3 gap-2 text-center sm:grid-cols-6">
          {[
            ["LTV", fmtDh(card.customer.ltv)],
            ["Commandes", String(card.customer.ordersCount)],
            ["Panier moy.", fmtDh(card.customer.aov)],
            ["Dernière", fmtDate(card.customer.lastOrderAt)],
            ["Rythme", card.customer.medianIntervalDays ? `${Math.round(card.customer.medianIntervalDays)} j` : "—"],
            ["Retard", card.customer.overdueRatio ? `${card.customer.overdueRatio.toFixed(1)}×` : "—"],
          ].map(([label, value]) => (
            <div key={label} className="bg-stone-50 px-1 py-1.5">
              <dt className="text-[9px] font-semibold tracking-wide text-stone-400 uppercase">{label}</dt>
              <dd className="text-xs font-semibold text-stone-800 tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      <p className="mt-3 border-l-2 border-stone-900 bg-stone-50 px-3 py-2 text-sm text-stone-700">
        {card.reasoning.sentence}
      </p>

      <label className="mt-3 block">
        <span className="text-[10px] font-semibold tracking-wide text-stone-500 uppercase">Offre proposée</span>
        <select
          className="mt-1 block min-h-10 w-full border border-stone-300 bg-white px-2 text-sm"
          value={offerKey(offer)}
          onChange={(e) => setOffer(OFFER_CHOICES.find((o) => offerKey(o) === e.target.value) ?? null)}
        >
          {OFFER_CHOICES.map((o) => (
            <option key={offerKey(o)} value={offerKey(o)}>
              {o.label}
              {offerKey(o) === offerKey(card.offer) ? " (recommandée)" : ""}
            </option>
          ))}
        </select>
        {offer?.marginProtected ? (
          <span className="mt-1 block text-[11px] text-amber-700">Marge protégée : remise plafonnée.</span>
        ) : null}
      </label>

      <label className="mt-3 block">
        <span className="text-[10px] font-semibold tracking-wide text-stone-500 uppercase">Message</span>
        <textarea
          className="mt-1 block min-h-24 w-full resize-y border border-stone-300 bg-white px-3 py-2 text-sm"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>

      <div className="mt-3 flex flex-wrap gap-2">
        <a
          href={waMeLink(card.phoneE164, message)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-2 bg-[#25D366] px-4 text-sm font-semibold text-white"
        >
          <MessageCircle className="size-4" /> Ouvrir WhatsApp
        </a>
        {status === "open" || status === "contacted" ? (
          <button
            type="button"
            disabled={busy}
            className="min-h-11 bg-stone-900 px-4 text-sm font-semibold text-white disabled:opacity-40"
            onClick={() => onAction(card, "message_sent", { messageText: message, offer })}
          >
            Message envoyé ✓
          </button>
        ) : null}
      </div>

      <div className="mt-3 flex flex-wrap gap-2 border-t border-stone-100 pt-3">
        {status === "contacted" ? (
          <>
            <button type="button" disabled={busy} className={actionBtn} onClick={() => onAction(card, "no_response")}>
              Pas de réponse
            </button>
            <button
              type="button"
              disabled={busy}
              className={actionBtn}
              onClick={() => {
                const date = askDate("Relancer le", 2)
                if (date) onAction(card, "interested", { date })
              }}
            >
              Intéressée
            </button>
            <button type="button" disabled={busy} className={actionBtn} onClick={() => onAction(card, "not_interested")}>
              Pas intéressée
            </button>
            <button type="button" disabled={busy} className={actionBtn} onClick={() => onAction(card, "order_claimed")}>
              Commande passée
            </button>
          </>
        ) : null}
        {status !== "closed" && status !== "won" ? (
          <>
            <button
              type="button"
              disabled={busy}
              className={actionBtn}
              onClick={() => {
                const date = askDate("Recontacter le", 7)
                if (date) onAction(card, "snooze", { date })
              }}
            >
              Plus tard
            </button>
            <button type="button" disabled={busy} className={actionBtn} onClick={() => onSkip(card)}>
              Passer / Remplacer
            </button>
            <button
              type="button"
              disabled={busy}
              className={cn(actionBtn, "border-red-200 text-red-700 hover:bg-red-50")}
              onClick={() => {
                if (window.confirm("Ne plus jamais contacter cette cliente ?")) onAction(card, "dnc")
              }}
            >
              Ne plus contacter
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}

export function TodayTab() {
  const [cards, setCards] = useState<Card[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [regenerating, setRegenerating] = useState(false)

  const load = useCallback(async (regenerate = false) => {
    // No synchronous setState before the first await: this also runs from a mount effect.
    try {
      const res = await fetch("/api/studio/retention/today", {
        method: regenerate ? "POST" : "GET",
        credentials: "include",
      })
      const data = (await res.json()) as { cards?: Card[]; error?: string }
      if (!res.ok || !data.cards) throw new Error(data.error ?? "Erreur")
      setCards(data.cards)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Chargement impossible.")
    } finally {
      setRegenerating(false)
    }
  }, [])

  useEffect(() => {
    // Deferred so the initial fetch's setState never runs inside the effect body.
    const id = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(id)
  }, [load])

  const onAction = useCallback(
    async (card: Card, action: string, extra?: { date?: string; messageText?: string; offer?: Offer | null }) => {
      setBusyId(card.rowId)
      setError(null)
      const previous = cards
      // Optimistic: reflect the obvious status change immediately.
      const optimistic: Record<string, string> = {
        message_sent: "contacted",
        interested: "interested",
        not_interested: "closed",
        snooze: "snoozed",
        order_claimed: "pending_verification",
        dnc: "closed",
      }
      if (optimistic[action]) {
        setCards((cs) =>
          cs?.map((c) =>
            c.rowId === card.rowId
              ? { ...c, opportunity: { ...c.opportunity, status: optimistic[action]! } }
              : c,
          ) ?? null,
        )
      }
      try {
        const res = await fetch("/api/studio/retention/action", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ opportunityId: card.opportunity.id, action, ...extra }),
        })
        const data = (await res.json()) as { error?: string }
        if (!res.ok) throw new Error(data.error ?? "Action impossible.")
        void load() // re-sync (attempts, next action date…)
      } catch (e) {
        setCards(previous) // rollback
        setError(e instanceof Error ? e.message : "Action impossible.")
      } finally {
        setBusyId(null)
      }
    },
    [cards, load],
  )

  const onSkip = useCallback(
    async (card: Card) => {
      setBusyId(card.rowId)
      setError(null)
      try {
        const res = await fetch("/api/studio/retention/skip", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ rowId: card.rowId }),
        })
        const data = (await res.json()) as { error?: string }
        if (!res.ok) throw new Error(data.error ?? "Remplacement impossible.")
        await load()
      } catch (e) {
        setError(e instanceof Error ? e.message : "Remplacement impossible.")
      } finally {
        setBusyId(null)
      }
    },
    [load],
  )

  const handled = useMemo(() => (cards ?? []).filter((c) => !needsAction(c)).length, [cards])
  const total = cards?.length ?? 0

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-stone-800">
            {total === 0 ? "Aucune carte aujourd'hui" : `${handled} / ${total} traitées`}
          </p>
          {total > 0 ? (
            <div className="mt-1 h-1.5 w-48 bg-stone-200">
              <div
                className="h-full bg-stone-900 transition-all"
                style={{ width: `${total ? (handled / total) * 100 : 0}%` }}
              />
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => {
            setRegenerating(true)
            setError(null)
            void load(true)
          }}
          disabled={regenerating}
          className="inline-flex min-h-10 items-center gap-2 border border-stone-300 bg-white px-3 text-sm font-medium text-stone-800 disabled:opacity-50"
        >
          <RefreshCw className={cn("size-4", regenerating && "animate-spin")} />
          {regenerating ? "Génération…" : "Régénérer"}
        </button>
      </div>

      {error ? (
        <p className="border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
          {error}
        </p>
      ) : null}

      {cards === null && !error ? <p className="text-sm text-stone-500">Chargement…</p> : null}

      {cards !== null && cards.length === 0 && !error ? (
        <p className="text-sm leading-relaxed text-stone-600">
          Rien à traiter : pas de panier abandonné dans la fenêtre, pas de relance due, personne en
          retard sur son rythme d&apos;achat. La liste se remplit automatiquement chaque matin
          (07h00) — ou via « Régénérer ».
        </p>
      ) : null}

      <div className="space-y-3">
        {(cards ?? []).map((card) => (
          <CardView
            key={card.rowId}
            card={card}
            onAction={(c, a, extra) => void onAction(c, a, extra)}
            onSkip={(c) => void onSkip(c)}
            busy={busyId === card.rowId}
          />
        ))}
      </div>
    </div>
  )
}
