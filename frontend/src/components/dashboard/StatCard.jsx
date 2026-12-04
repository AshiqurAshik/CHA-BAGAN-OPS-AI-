import React from "react";

export default function StatCard({
  label,
  value,
  delta,
  icon: Icon,
  tone = "info",
  trend = null,
}) {
  const iconTone =
    tone === "critical"
      ? "bg-[#F16D78]/12 text-[#F16D78] border-[#F16D78]/25"
      : tone === "warning"
      ? "bg-[#F4B95F]/12 text-[#F4B95F] border-[#F4B95F]/25"
      : tone === "success"
      ? "bg-[#56D6B0]/12 text-[#56D6B0] border-[#56D6B0]/25"
      : tone === "ai"
      ? "bg-[#8D83FF]/12 text-[#8D83FF] border-[#8D83FF]/25"
      : "bg-[#36B8D8]/12 text-[#36B8D8] border-[#36B8D8]/25";

  const statusDot =
    tone === "critical"
      ? "bg-[#F16D78]"
      : tone === "warning"
      ? "bg-[#F4B95F]"
      : tone === "success"
      ? "bg-[#56D6B0]"
      : tone === "ai"
      ? "bg-[#8D83FF]"
      : "bg-[#36B8D8]";

  return (
    <div className="sre-card p-5 transition-all duration-200 hover:border-[#36B8D8]/30">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className={`h-1.5 w-1.5 rounded-full ${statusDot}`} aria-hidden="true" />
            <p className="truncate text-xs font-medium text-[#94A3B8]">{label}</p>
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold tracking-tight text-[#F1F5F9]">
            {value}
          </p>
          {delta && <p className="mt-1 truncate text-xs text-[#94A3B8]">{delta}</p>}
        </div>
        {Icon && (
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${iconTone}`}
          >
            <Icon className="h-4 w-4" />
          </div>
        )}
      </div>

      {Array.isArray(trend) && trend.length > 1 && (
        <div className="mt-3 flex h-5 items-end gap-0.5" aria-hidden="true">
          {trend.slice(-16).map((v, idx) => {
            const max = Math.max(...trend, 1);
            const min = Math.min(...trend, 0);
            const pct = max === min ? 50 : Math.max(15, Math.round(((v - min) / (max - min)) * 100));
            return (
              <span
                key={idx}
                style={{ height: `${pct}%` }}
                className={`flex-1 rounded-xs opacity-75 ${statusDot}`}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
