import React from "react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";

export default function History() {
  return (
    <div className="space-y-6">
      <Card
        title="Incident History &amp; Audit Log"
        subtitle="Immutable timeline of detections, analyses, and actions"
        action={<Badge tone="neutral">Static Archive</Badge>}
      >
        <p className="text-sm text-slate-400">
          Historical incident records, post-mortems, and operator audit trails will be listed here.
        </p>
      </Card>
    </div>
  );
}
