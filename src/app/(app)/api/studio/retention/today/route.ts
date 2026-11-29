import { NextResponse } from "next/server"

import { loadTodayCards } from "@/lib/retention/db"
import { moroccoDate, runDaily } from "@/lib/retention/run"
import { getStaffUser } from "@/lib/studio/getStaffUser"

export const dynamic = "force-dynamic"
export const maxDuration = 300

/** Today's card list. POST = "Régénérer": runs the (idempotent) daily run first. */
export async function GET() {
  const { user, payload } = await getStaffUser()
  if (!user) return NextResponse.json({ error: "Non authentifié." }, { status: 401 })
  try {
    const listDate = moroccoDate(new Date())
    const cards = await loadTodayCards(payload, listDate)
    return NextResponse.json({ listDate, cards })
  } catch (err) {
    console.error("[retention today GET]", err)
    return NextResponse.json(
      { error: "Chargement impossible — scripts/retention.sql a-t-il été exécuté ?" },
      { status: 500 },
    )
  }
}

export async function POST() {
  const { user, payload } = await getStaffUser()
  if (!user) return NextResponse.json({ error: "Non authentifié." }, { status: 401 })
  try {
    const summary = await runDaily(payload)
    const cards = await loadTodayCards(payload, summary.listDate)
    return NextResponse.json({ listDate: summary.listDate, summary, cards })
  } catch (err) {
    console.error("[retention today POST]", err)
    return NextResponse.json(
      { error: "Génération impossible — scripts/retention.sql a-t-il été exécuté ?" },
      { status: 500 },
    )
  }
}
