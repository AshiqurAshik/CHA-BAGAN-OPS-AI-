import React from "react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";

export default function AgentControl() {
  return (
    <div className="space-y-6">
      <Card
        title="Agentic Commander Guardrails"
        subtitle="Autonomy level, approval policies, and safety bounds"
        action={<Badge tone="warning">Supervised Mode</Badge>}
      >
        <p className="text-sm text-slate-400">
          Agent autonomy toggles, blast-radius thresholds, and human-in-the-loop approval rules will be configured here.
        </p>
      </Card>
    </div>
  );
}
