import React from "react";
import Badge from "../common/Badge";

const STATUS_TONE = {
  healthy: "success",
  degraded: "warning",
  critical: "critical",
};

export default function ServiceCard({
  name,
  namespace = "prod-mesh",
  status = "healthy",
  latency = "18 ms",
  errorRate = "0.02%",
}) {
  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0b1220] p-4 transition-colors hover:border-slate-700">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-mono text-sm font-semibold text-slate-100">
            {name}
          </p>
          <p className="text-xs text-slate-400">{namespace}</p>
        </div>
        <Badge tone={STATUS_TONE[status] || "neutral"} dot>
          {status}
        </Badge>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-800/80 pt-3 text-xs">
        <div>
          <span className="text-slate-400">P95 Latency</span>
          <p className="mt-0.5 font-mono font-medium text-slate-200">
            {latency}
          </p>
        </div>
        <div>
          <span className="text-slate-400">Error Rate</span>
          <p className="mt-0.5 font-mono font-medium text-slate-200">
            {errorRate}
          </p>
        </div>
      </div>
    </div>
  );
}
