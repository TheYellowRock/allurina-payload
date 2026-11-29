"use client"

import { useState } from "react"

import { cn } from "@/lib/utils"

import { FollowupsTab } from "./followups-tab"
import { PerformanceTab } from "./performance-tab"
import { SettingsTab } from "./settings-tab"
import { TodayTab } from "./today-tab"

const TABS = [
  { id: "today", label: "Aujourd'hui" },
  { id: "followups", label: "Relances" },
  { id: "performance", label: "Performance" },
  { id: "settings", label: "Réglages" },
] as const

type TabId = (typeof TABS)[number]["id"]

export function RetentionTabs() {
  const [tab, setTab] = useState<TabId>("today")
  return (
    <div>
      <div className="flex gap-1 overflow-x-auto border-b border-stone-200">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={cn(
              "min-h-11 whitespace-nowrap px-4 text-sm font-medium",
              tab === t.id
                ? "border-b-2 border-stone-900 text-stone-900"
                : "text-stone-500 hover:text-stone-800",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="mt-6">
        {tab === "today" ? <TodayTab /> : null}
        {tab === "followups" ? <FollowupsTab /> : null}
        {tab === "performance" ? <PerformanceTab /> : null}
        {tab === "settings" ? <SettingsTab /> : null}
      </div>
    </div>
  )
}
