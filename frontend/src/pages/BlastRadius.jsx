import React from "react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";

export default function BlastRadius() {
  return (
    <div className="space-y-6">
      <Card
        title="Service Mesh Dependency Graph"
        subtitle="Downstream impact & blast radius visualization placeholder"
        action={<Badge tone="warning">Topology Static</Badge>}
      >
        <div className="flex h-64 items-center justify-center rounded-lg border border-dashed border-slate-800 bg-slate-900/30 text-sm text-slate-400">
          Interactive service mesh topology &amp; blast radius map placeholder
        </div>
      </Card>
    </div>
  );
}
