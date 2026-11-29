import { NextResponse } from "next/server"

import { replaceListRow } from "@/lib/retention/run"
import { getStaffUser } from "@/lib/studio/getStaffUser"

export const dynamic = "force-dynamic"

/** Skip/Replace a daily-list card. Body: {rowId}. */
export async function POST(req: Request) {
  const { user, payload } = await getStaffUser()
  if (!user) return NextResponse.json({ error: "Non authentifié." }, { status: 401 })

  const body = (await req.json().catch(() => null)) as { rowId?: number } | null
  const rowId = Number(body?.rowId)
  if (!Number.isInteger(rowId)) return NextResponse.json({ error: "Requête invalide." }, { status: 400 })

  try {
    const result = await replaceListRow(payload, rowId, String(user.email ?? user.id))
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    console.error("[retention skip]", err)
    return NextResponse.json({ error: "Remplacement impossible." }, { status: 500 })
  }
}
