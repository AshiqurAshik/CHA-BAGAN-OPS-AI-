import React from "react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";

export default function Settings() {
  return (
    <div className="space-y-6">
      <Card
        title="Platform Settings"
        subtitle="Service mesh endpoints, notification channels, and preferences"
        action={<Badge tone="neutral">Static UI</Badge>}
      >
        <p className="text-sm text-slate-400">
          Cluster connection profiles, Slack/PagerDuty webhooks, and UI preferences will be managed here.
        </p>
      </Card>
    </div>
  );
}
