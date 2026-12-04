import React from "react";
import { Activity, AlertTriangle, CheckCircle2, Server } from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import StatCard from "../components/dashboard/StatCard";
import ServiceCard from "../components/dashboard/ServiceCard";
import IncidentCard from "../components/dashboard/IncidentCard";

const PLACEHOLDER_STATS = [
  {
    label: "Active Incidents",
    value: "2",
    delta: "Static placeholder",
    icon: AlertTriangle,
    tone: "critical",
  },
  {
    label: "Mesh Services",
    value: "24",
    delta: "22 healthy • 2 degraded",
    icon: Server,
    tone: "info",
  },
  {
    label: "SLO Compliance",
    value: "99.94%",
    delta: "30-day target: 99.90%",
    icon: CheckCircle2,
    tone: "success",
  },
  {
    label: "Commander Mode",
    value: "Supervised",
    delta: "Human-in-the-loop",
    icon: Activity,
    tone: "warning",
  },
];

const PLACEHOLDER_SERVICES = [
  {
    name: "api-gateway",
    namespace: "edge-ingress",
    status: "healthy",
    latency: "14 ms",
    errorRate: "0.01%",
  },
  {
    name: "checkout-service",
    namespace: "core-commerce",
    status: "degraded",
    latency: "340 ms",
    errorRate: "2.40%",
  },
  {
    name: "payment-worker",
    namespace: "core-commerce",
    status: "critical",
    latency: "890 ms",
    errorRate: "6.12%",
  },
  {
    name: "auth-token-svc",
    namespace: "identity",
    status: "healthy",
    latency: "9 ms",
    errorRate: "0.00%",
  },
];

const PLACEHOLDER_INCIDENTS = [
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
];

export default function Dashboard() {
  return (
    <div className="space-y-6">
      {/* Top KPI row */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {PLACEHOLDER_STATS.map((stat) => (
          <StatCard key={stat.label} {...stat} />
        ))}
      </div>

      {/* Main grid */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card
            title="Active Incidents"
            subtitle="Static placeholder feed for layout demonstration"
            action={<Badge tone="info">Static UI</Badge>}
          >
            <div className="space-y-3">
              {PLACEHOLDER_INCIDENTS.map((incident) => (
                <IncidentCard key={incident.id} {...incident} />
              ))}
            </div>
          </Card>
        </div>

        <Card
          title="Commander Status"
          subtitle="Agentic workflow readiness"
          action={<Button size="sm" variant="primary">Configure</Button>}
        >
          <div className="space-y-3 text-xs text-slate-300">
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2.5">
              <span className="text-slate-400">Detection Engine</span>
              <Badge tone="neutral">Standby</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2.5">
              <span className="text-slate-400">AI Root Cause</span>
              <Badge tone="neutral">Standby</Badge>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2.5">
              <span className="text-slate-400">Auto-Remediation</span>
              <Badge tone="warning">Disabled</Badge>
            </div>
          </div>
        </Card>
      </div>

      {/* Service Mesh Snapshot */}
      <Card
        title="Service Mesh Snapshot"
        subtitle="Representative mesh workloads (static placeholder)"
      >
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {PLACEHOLDER_SERVICES.map((service) => (
            <ServiceCard key={service.name} {...service} />
          ))}
        </div>
      </Card>
    </div>
  );
}
