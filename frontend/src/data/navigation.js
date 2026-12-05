import {
  Activity,
  AlertOctagon,
  Cpu,
  FileCheck,
  Wrench,
} from "lucide-react";

export const NAVIGATION_SECTIONS = [
  {
    id: "operations",
    title: "OPERATIONS PLATFORM",
    items: [
      {
        id: "observability-intelligence",
        label: "Observability Intelligence",
        path: "/observability",
        icon: Activity,
        description: "Infrastructure telemetry, SLI/SLO burn rate, logs, tracing & evidence correlation",
      },
      {
        id: "incident-intelligence",
        label: "Incident Intelligence",
        path: "/incidents-intelligence",
        icon: AlertOctagon,
        description: "Configuration change attribution, causal chains, blast radius & severity",
      },
      {
        id: "recovery-center",
        label: "Recovery Center",
        path: "/recovery-center",
        icon: Wrench,
        description: "Recovery ladder, human approvals, guarded execution & Git remediation saga",
      },
      {
        id: "verification-learning",
        label: "Verification & Learning",
        path: "/verification-learning",
        icon: FileCheck,
        description: "Cause removal & symptom verification, calibration, PIRs & learning history",
      },
    ],
  },
  {
    id: "automation",
    title: "AUTONOMOUS ENGINE",
    items: [
      {
        id: "autonomous-optimization",
        label: "Autonomous Optimization",
        path: "/optimization",
        icon: Cpu,
        description: "Proactive performance optimization, predictive warnings & closed-loop rollback",
      },
    ],
  },
];

export const NAVIGATION_ITEMS = NAVIGATION_SECTIONS.flatMap((section) => section.items);
