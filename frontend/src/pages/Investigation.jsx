import React from "react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";

export default function Investigation() {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card
        title="Trace & Span Correlation"
        subtitle="Distributed trace inspector placeholder"
        action={<Badge tone="neutral">Static View</Badge>}
      >
        <p className="text-sm text-slate-400">
          Trace waterfall, Envoy sidecar timings, and upstream span anomalies will be displayed here.
        </p>
      </Card>

      <Card
        title="Log & Metric Signals"
        subtitle="Correlated telemetry placeholder"
        action={<Badge tone="neutral">Static View</Badge>}
      >
        <p className="text-sm text-slate-400">
          Structured error logs, saturation metrics, and anomaly windows will be rendered here.
        </p>
      </Card>
    </div>
  );
}
