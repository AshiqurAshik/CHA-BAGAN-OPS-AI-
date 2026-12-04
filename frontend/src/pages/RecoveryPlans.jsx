import React from "react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";

export default function RecoveryPlans() {
  return (
    <div className="space-y-6">
      <Card
        title="Generated Recovery Plans"
        subtitle="Candidate mitigation strategies & risk assessments"
        action={<Button size="sm" variant="secondary">Compare Plans</Button>}
      >
        <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/40 p-4">
          <div>
            <p className="text-sm font-medium text-slate-200">
              Plan A: Canary Traffic Shift &amp; Circuit Breaker Tightening
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Static placeholder — no execution or backend connected.
            </p>
          </div>
          <Badge tone="info">Draft</Badge>
        </div>
      </Card>
    </div>
  );
}
