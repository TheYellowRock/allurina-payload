import { NextResponse } from "next/server"

import type { Offer } from "@/lib/retention/config"
import {
  addSuppression,
  closeOpenOpportunitiesForPhone,
  getOpportunity,
  insertEvents,
  loadSettings,
  updateOpportunity,
} from "@/lib/retention/db"
import { applyAction, type ButtonAction } from "@/lib/retention/lifecycle"
import { getStaffUser } from "@/lib/studio/getStaffUser"

export const dynamic = "force-dynamic"

const ACTIONS: ButtonAction[] = [
  "message_sent",
  "no_response",
  "interested",
  "not_interested",
  "snooze",
  "order_claimed",
  "dnc",
]

/** One status button press. Body: {opportunityId, action, date?, messageText?, offer?} */
export async function POST(req: Request) {
  const { user, payload } = await getStaffUser()
  if (!user) return NextResponse.json({ error: "Non authentifié." }, { status: 401 })

  const body = (await req.json().catch(() => null)) as {
    opportunityId?: number
    action?: string
    date?: string
    messageText?: string
    offer?: Offer | null
  } | null
  const opportunityId = Number(body?.opportunityId)
  const action = body?.action as ButtonAction | undefined
  if (!Number.isInteger(opportunityId) || !action || !ACTIONS.includes(action)) {
    return NextResponse.json({ error: "Requête invalide." }, { status: 400 })
  }
  const date = body?.date ? new Date(body.date) : undefined
  if (body?.date && (!date || Number.isNaN(date.getTime()))) {
    return NextResponse.json({ error: "Date invalide." }, { status: 400 })
  }

  try {
    const opportunity = await getOpportunity(payload, opportunityId)
    if (!opportunity) return NextResponse.json({ error: "Opportunité introuvable." }, { status: 404 })

    const settings = await loadSettings(payload)
    const now = new Date()
    const actor = String(user.email ?? user.id)
    const result = applyAction({
      action,
      opportunity,
      now,
      settings,
      date,
      messageText: body?.messageText,
      offer: body?.offer,
      actor,
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 409 })

    await updateOpportunity(payload, opportunityId, result.patch)
    await insertEvents(payload, opportunityId, result.events)
    if (result.suppress) {
      await addSuppression(payload, opportunity.phoneE164, "dnc")
      await closeOpenOpportunitiesForPhone(payload, opportunity.phoneE164, "dnc", now)
    }
    return NextResponse.json({ ok: true, status: result.patch.status ?? opportunity.status })
  } catch (err) {
    console.error("[retention action]", err)
    return NextResponse.json({ error: "Action impossible." }, { status: 500 })
  }
}
