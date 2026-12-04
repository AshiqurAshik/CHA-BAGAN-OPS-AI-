import React from "react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";

export default function Remediation() {
  return (
    <div className="space-y-6">
      <Card
        title="Remediation Runbooks"
        subtitle="Traffic shifting, pod restarts, and policy rollbacks"
        action={<Badge tone="neutral">Manual Only</Badge>}
      >
        <p className="text-sm text-slate-400">
          Step-by-step remediation execution logs and approval gates will appear here.
        </p>
      </Card>
    </div>
  );
}
