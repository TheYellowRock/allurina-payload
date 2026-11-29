import { NextResponse } from "next/server"
import { sql } from "@payloadcms/db-postgres"

import { mergeSettings } from "@/lib/retention/config"
import { loadSettings, saveSettings } from "@/lib/retention/db"
import { getStaffUser } from "@/lib/studio/getStaffUser"

export const dynamic = "force-dynamic"

/** GET: merged settings + the raw stored override. PUT: replace the stored override. */
export async function GET() {
  const { user, payload } = await getStaffUser()
  if (!user) return NextResponse.json({ error: "Non authentifié." }, { status: 401 })
  try {
    const merged = await loadSettings(payload)
    const raw = await payload.db.execute({
      drizzle: payload.db.drizzle,
      sql: sql`SELECT config FROM integrations.retention_settings WHERE id = 1`,
    })
    return NextResponse.json({ merged, stored: raw?.rows?.[0]?.config ?? {} })
  } catch (err) {
    console.error("[retention settings GET]", err)
    return NextResponse.json(
      { error: "Chargement impossible — scripts/retention.sql a-t-il été exécuté ?" },
      { status: 500 },
    )
  }
}

export async function PUT(req: Request) {
  const { user, payload } = await getStaffUser()
  if (!user) return NextResponse.json({ error: "Non authentifié." }, { status: 401 })

  const body = await req.json().catch(() => null)
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Le réglage doit être un objet JSON." }, { status: 400 })
  }
  try {
    // mergeSettings validates shape implicitly (unknown keys are carried, wrong
    // types surface in the merged preview the UI shows before saving).
    mergeSettings(body)
    const merged = await saveSettings(payload, body, String(user.email ?? user.id))
    return NextResponse.json({ ok: true, merged })
  } catch (err) {
    console.error("[retention settings PUT]", err)
    return NextResponse.json({ error: "Enregistrement impossible." }, { status: 500 })
  }
}
