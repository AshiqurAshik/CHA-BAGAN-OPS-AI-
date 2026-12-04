import React from "react";
import Badge from "../common/Badge";

const SEVERITY_TONE = {
  SEV1: "critical",
  SEV2: "warning",
  SEV3: "info",
};

export default function IncidentCard({
  id,
  title,
  service,
  severity = "SEV2",
  status = "Investigating",
  detectedAt = "Placeholder",
}) {
  return (
    <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#0b1220] p-4 sm:flex-row sm:items-center">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-cyan-400">{id}</span>
          <Badge tone={SEVERITY_TONE[severity] || "neutral"}>{severity}</Badge>
          <Badge tone="neutral">{status}</Badge>
        </div>
        <p className="text-sm font-medium text-slate-100">{title}</p>
        <p className="text-xs text-slate-400">
          Service: <span className="font-mono text-slate-300">{service}</span>
        </p>
      </div>

      <div className="text-xs text-slate-400 sm:text-right">
        <span>Detected</span>
        <p className="mt-0.5 font-mono text-slate-300">{detectedAt}</p>
      </div>
    </div>
  );
}
