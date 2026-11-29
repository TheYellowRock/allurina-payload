/**
 * Manual trigger of the retention daily run (same code path as the cron and
 * the Studio "Régénérer" button). Usage: npx jiti scripts/retention-run-once.ts
 */
import "dotenv/config"
import { getPayload } from "payload"

import config from "../src/payload.config"
import { runDaily } from "../src/lib/retention/run"

async function main() {
  const payload = await getPayload({ config: await config })
  const summary = await runDaily(payload)
  console.log(JSON.stringify(summary, null, 2))
  process.exit(0)
}

void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
