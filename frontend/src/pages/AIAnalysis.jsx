import React from "react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";

export default function AIAnalysis() {
  return (
    <div className="space-y-6">
      <Card
        title="Root Cause Hypotheses"
        subtitle="AI-assisted diagnostic reasoning placeholder"
        action={<Badge tone="info">Model Standby</Badge>}
      >
        <p className="text-sm text-slate-400">
          Ranked root-cause hypotheses, supporting evidence citations, and confidence scores will appear here.
        </p>
      </Card>
    </div>
  );
}
