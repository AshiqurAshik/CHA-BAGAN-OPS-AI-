import React from "react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import IncidentCard from "../components/dashboard/IncidentCard";

const MOCK_INCIDENTS = [
  {
    id: "INC-2041",
    title: "Elevated 5xx error rate on payment-worker upstream",
    service: "payment-worker",
    severity: "SEV1",
    status: "Investigating",
    detectedAt: "12:04 UTC",
  },
  {
    id: "INC-2040",
    title: "P95 latency spike in checkout-service mesh sidecar",
    service: "checkout-service",
    severity: "SEV2",
    status: "Awaiting Plan",
    detectedAt: "11:48 UTC",
  },
  {
    id: "INC-2039",
    title: "mTLS certificate rotation warning on inventory-api",
    service: "inventory-api",
    severity: "SEV3",
    status: "Resolved",
    detectedAt: "09:15 UTC",
  },
];

export default function Incidents() {
  return (
    <div className="space-y-6">
      <Card
        title="Incident Queue"
        subtitle="Static placeholder list of service mesh incidents"
        action={<Badge tone="info">3 Total</Badge>}
      >
        <div className="space-y-3">
          {MOCK_INCIDENTS.map((item) => (
            <IncidentCard key={item.id} {...item} />
          ))}
        </div>
      </Card>
    </div>
  );
}
