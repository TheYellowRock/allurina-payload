import { HeartHandshake } from "lucide-react"
import type { Metadata } from "next"

import { requireStaffUser } from "@/lib/studio/getStaffUser"
import { STUDIO_PATHS } from "@/lib/studio/paths"

import { StudioPage } from "../_components/studio-page"
import { RetentionTabs } from "./retention-tabs"

export const metadata: Metadata = { title: "Relances clients" }

export default async function Page() {
  await requireStaffUser(STUDIO_PATHS.retention)
  return (
    <StudioPage title="Relances clients" icon={HeartHandshake}>
      <RetentionTabs />
    </StudioPage>
  )
}
