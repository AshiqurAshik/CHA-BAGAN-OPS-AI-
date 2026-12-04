import React from "react";

export default function StatCard({
  label,
  value,
  delta,
  icon: Icon,
  tone = "info",
}) {
  const iconTone =
    tone === "critical"
      ? "bg-rose-500/10 text-rose-400 border-rose-500/20"
      : tone === "warning"
      ? "bg-amber-500/10 text-amber-400 border-amber-500/20"
      : tone === "success"
      ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
      : "bg-cyan-500/10 text-cyan-400 border-cyan-500/20";

  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0b1220] p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-slate-400">{label}</p>
          <p className="mt-2 text-2xl font-semibold tracking-tight text-slate-100">
            {value}
          </p>
          {delta && <p className="mt-1 text-xs text-slate-400">{delta}</p>}
        </div>
        {Icon && (
          <div
            className={`flex h-9 w-9 items-center justify-center rounded-lg border ${iconTone}`}
          >
            <Icon className="h-4 w-4" />
          </div>
        )}
      </div>
    </div>
  );
}
