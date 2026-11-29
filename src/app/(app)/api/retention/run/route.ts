import { NextResponse } from "next/server"
import { getPayload } from "payload"

import config from "@payload-config"
import { runDaily } from "@/lib/retention/run"

export const dynamic = "force-dynamic"
export const maxDuration = 300

/**
 * Daily retention run — called by the Vercel cron (see vercel.json) at 06:00
 * UTC ≈ 07:00 Morocco. Idempotent: re-running cannot duplicate the list.
 *
 * Guards:
 *  - RETENTION_ENABLED must be "true" (kill switch; unset = disabled, 200 noop
 *    so the cron never reports failures while the feature is off).
 *  - `Authorization: Bearer <CRON_SECRET>` must match. Vercel sends this
 *    automatically for cron invocations when the CRON_SECRET env var exists.
 *
 * Env vars (documented, not set here): RETENTION_ENABLED, CRON_SECRET.
 */
export async function GET(request: Request) {
  if (process.env.RETENTION_ENABLED !== "true") {
    return NextResponse.json({ ok: true, skipped: "RETENTION_ENABLED is not true" })
  }

  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  try {
    const payload = await getPayload({ config: await config })
    const summary = await runDaily(payload)
    return NextResponse.json({ ok: true, ...summary })
  } catch (err) {
    console.error("[retention/run]", err)
    return NextResponse.json(
      { error: "Run failed — has scripts/retention.sql been executed?" },
      { status: 500 },
    )
  }
}
