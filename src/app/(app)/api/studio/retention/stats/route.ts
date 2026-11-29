import { NextResponse } from "next/server"

import { loadFollowups, loadPerformanceStats, loadSettings } from "@/lib/retention/db"
import { getStaffUser } from "@/lib/studio/getStaffUser"

export const dynamic = "force-dynamic"

/** Performance stats + follow-up queue (one endpoint, two tabs). */
export async function GET() {
  const { user, payload } = await getStaffUser()
  if (!user) return NextResponse.json({ error: "Non authentifié." }, { status: 401 })
  try {
    const [stats, followups, settings] = await Promise.all([
      loadPerformanceStats(payload),
      loadFollowups(payload, new Date()),
      loadSettings(payload),
    ])
    return NextResponse.json({
      stats,
      followups,
      priors: settings.baseRates,
      minOutcomes: settings.minOutcomesForObservedRate,
    })
  } catch (err) {
    console.error("[retention stats]", err)
    return NextResponse.json(
      { error: "Chargement impossible — scripts/retention.sql a-t-il été exécuté ?" },
      { status: 500 },
    )
  }
}
