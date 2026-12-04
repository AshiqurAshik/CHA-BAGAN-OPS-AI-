import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  ClipboardList,
  Gauge,
  GitBranch,
  LayoutDashboard,
  LineChart,
  Network,
  Search,
  Wrench,
} from "lucide-react";

export const NAVIGATION_SECTIONS = [
  {
    id: "overview",
    title: "OVERVIEW",
    items: [
      {
        id: "command-center",
        label: "Command Center",
        path: "/",
        icon: LayoutDashboard,
        description: "Executive reliability overview, live service topology & AI intelligence",
      },
    ],
  },
  {
    id: "incident-operations",
    title: "INCIDENT OPERATIONS",
    items: [
      {
        id: "incidents",
        label: "Incidents",
        path: "/incidents",
        icon: AlertOctagon,
        description: "Live service-mesh incident queue & triage",
      },
      {
        id: "investigation",
        label: "Root Cause Investigation (R2)",
        path: "/investigation",
        icon: Search,
        description: "Evidence correlation, mechanism attribution & human review",
      },
      {
        id: "blast-radius",
        label: "Blast Radius (R3)",
        path: "/blast-radius",
        icon: Network,
        description: "Impact topology, user vs internal error rates & severity",
      },
    ],
  },
  {
    id: "recovery-operations",
    title: "RECOVERY OPERATIONS",
    items: [
      {
        id: "recovery-planning",
        label: "Recovery Planning (R4)",
        path: "/recovery-planning",
        icon: ClipboardList,
        description: "7-level recovery ladder, safety gates & human approval",
      },
      {
        id: "remediation-execution",
        label: "Remediation Execution (R5)",
        path: "/remediation-execution",
        icon: Wrench,
        description: "Guarded remediation execution & simulated cluster mutations",
      },
      {
        id: "recovery-verification",
        label: "Recovery Verification (R6)",
        path: "/recovery-verification",
        icon: CheckCircle2,
        description: "Post-action SLO hold verification & incident closure",
      },
    ],
  },
  {
    id: "observability",
    title: "OBSERVABILITY",
    items: [
      {
        id: "telemetry",
        label: "Telemetry Explorer (R7)",
        path: "/telemetry",
        icon: Activity,
        description: "OpenTelemetry pipeline, metrics, logs, traces & TC01–TC15 suite",
      },
      {
        id: "evidence-correlation",
        label: "Evidence Intelligence (R9)",
        path: "/evidence-correlation",
        icon: GitBranch,
        description: "Cross-signal evidence correlation graph, timeline & unified context",
      },
      {
        id: "advanced-slo",
        label: "Advanced SLO (R8)",
        path: "/advanced-slo",
        icon: LineChart,
        description: "Multi-window reliability analytics, burn-rates & completeness",
      },
    ],
  },
  {
    id: "reliability",
    title: "RELIABILITY",
    items: [
      {
        id: "slo",
        label: "SLO & Error Budget (R1)",
        path: "/slo",
        icon: Gauge,
        description: "SLI calculation, rolling error budget & burn-rate tiers",
      },
    ],
  },
];

export const NAVIGATION_ITEMS = NAVIGATION_SECTIONS.flatMap((section) => section.items);
