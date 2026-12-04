import React, { useState } from "react";
import { Activity, Bell, Menu, RefreshCw, Server, User } from "lucide-react";
import Badge from "../common/Badge";
import { usePlatform } from "../../context/PlatformContext";

export default function Header({ title, subtitle, onMenuClick }) {
  const {
    environment,
    setEnvironment,
    backendStatus,
    collectorStatus,
    collectorEndpoint,
    recentActivity,
    refreshPlatformState,
  } = usePlatform();

  const [showNotifs, setShowNotifs] = useState(false);

  const backendTone =
    backendStatus === "CONNECTED" ? "success" : backendStatus === "CHECKING" ? "warning" : "critical";
  const collectorTone =
    collectorStatus === "CONNECTED" ? "success" : collectorStatus === "CHECKING" ? "warning" : "neutral";

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-slate-700/35 bg-[#080D16]/90 px-4 backdrop-blur-md sm:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onMenuClick}
          className="rounded-lg border border-slate-700/60 bg-[#111D2B] p-2 text-[#94A3B8] hover:border-[#36B8D8]/40 hover:text-[#F1F5F9] lg:hidden"
          aria-label="Open navigation"
        >
          <Menu className="h-4 w-4" />
        </button>

        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-sm font-semibold tracking-tight text-[#F1F5F9] sm:text-base">
              {title}
            </h1>
            <span className="hidden rounded border border-[#36B8D8]/30 bg-[#36B8D8]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#36B8D8] xl:inline-block">
              CHA-BAGAN OPS AI
            </span>
          </div>
          {subtitle && (
            <p className="hidden truncate text-xs text-[#94A3B8] sm:block">{subtitle}</p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-2.5">
        {/* Global DEMO / LIVE environment switcher */}
        <div
          className="inline-flex rounded-lg border border-slate-700/60 bg-[#111D2B] p-0.5 text-[11px] font-mono"
          role="group"
          aria-label="Environment mode"
        >
          {["LIVE", "DEMO"].map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setEnvironment(mode)}
              className={`rounded-md px-2 py-1 font-medium transition-colors ${
                environment === mode
                  ? mode === "LIVE"
                    ? "bg-[#56D6B0]/20 text-[#56D6B0]"
                    : "bg-[#F4B95F]/20 text-[#F4B95F]"
                  : "text-[#94A3B8] hover:text-[#F1F5F9]"
              }`}
            >
              {mode}
            </button>
          ))}
        </div>

        {/* Live Backend connectivity indicator */}
        <Badge tone={backendTone} dot className="hidden md:inline-flex">
          <Server className="h-3 w-3" />
          Backend: {backendStatus}
        </Badge>

        {/* Live Collector telemetry indicator */}
        <Badge
          tone={collectorTone}
          dot
          className="hidden xl:inline-flex"
        >
          <Activity className="h-3 w-3" />
          Collector: {collectorStatus}
          {collectorEndpoint ? "" : ""}
        </Badge>

        <button
          type="button"
          onClick={() => refreshPlatformState()}
          className="rounded-lg border border-slate-700/60 bg-[#111D2B] p-2 text-[#94A3B8] transition-colors hover:border-[#36B8D8]/40 hover:text-[#F1F5F9]"
          aria-label="Refresh platform connectivity"
          title="Refresh backend & telemetry status"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>

        {/* Notifications / recent platform activity */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setShowNotifs((v) => !v)}
            className="relative rounded-lg border border-slate-700/60 bg-[#111D2B] p-2 text-[#94A3B8] transition-colors hover:border-[#36B8D8]/40 hover:text-[#F1F5F9]"
            aria-label="Recent platform activity"
          >
            <Bell className="h-4 w-4" />
            {recentActivity.length > 0 && (
              <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[#36B8D8]" />
            )}
          </button>

          {showNotifs && (
            <div className="sre-card absolute right-0 mt-2 w-80 p-3 shadow-2xl z-50">
              <div className="flex items-center justify-between border-b border-slate-700/40 pb-2">
                <p className="text-xs font-semibold text-[#F1F5F9]">Recent Platform Events</p>
                <span className="font-mono text-[10px] text-[#94A3B8]">{recentActivity.length} latest</span>
              </div>
              <div className="mt-2 max-h-64 space-y-2 overflow-y-auto text-xs">
                {recentActivity.length === 0 ? (
                  <p className="text-[#94A3B8]">No recent activity recorded.</p>
                ) : (
                  recentActivity.map((ev) => (
                    <div key={ev.id} className="rounded-lg bg-[#172638]/70 p-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] text-[#36B8D8]">{ev.event_type}</span>
                        <span className="font-mono text-[10px] text-[#94A3B8]">
                          {new Date(ev.created_at).toLocaleTimeString()}
                        </span>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[11px] text-[#F1F5F9]">{ev.summary}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* Profile */}
        <div className="hidden items-center gap-2 rounded-lg border border-slate-700/60 bg-[#111D2B] px-2.5 py-1.5 sm:flex">
          <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[#8D83FF]/20 text-[#8D83FF]">
            <User className="h-3.5 w-3.5" />
          </div>
          <div className="text-left">
            <p className="text-xs font-medium leading-none text-[#F1F5F9]">SRE On-Call</p>
            <p className="mt-0.5 font-mono text-[10px] leading-none text-[#94A3B8]">Commander</p>
          </div>
        </div>
      </div>
    </header>
  );
}
