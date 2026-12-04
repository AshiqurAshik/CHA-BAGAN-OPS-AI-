import {
  Activity,
  CheckCircle2,
  ClipboardList,
  LayoutDashboard,
  Search,
  Network,
  Wrench,
} from "lucide-react";

export const NAVIGATION_ITEMS = [
  {
    id: "dashboard",
    label: "Dashboard",
    path: "/",
    icon: LayoutDashboard,
    description: "Service mesh overview & R1 SLO monitoring",
  },
  {
    id: "investigation",
    label: "Investigation",
    path: "/investigation",
    icon: Search,
    description: "R2 root cause attribution & evidence",
  },
  {
    id: "blast-radius",
    label: "Blast Radius",
    path: "/blast-radius",
    icon: Network,
    description: "R3 impact & severity assessment",
  },
  {
    id: "recovery-planning",
    label: "Recovery Planning",
    path: "/recovery-planning",
    icon: ClipboardList,
    description: "R4 recovery ladder & safety classification",
  },
  {
    id: "remediation-execution",
    label: "Remediation Execution",
    path: "/remediation-execution",
    icon: Wrench,
    description: "R5 approved remediation execution",
  },
  {
    id: "recovery-verification",
    label: "Recovery Verification",
    path: "/recovery-verification",
    icon: CheckCircle2,
    description: "R6 post-action verification & closure",
  },
  {
    id: "telemetry",
    label: "Telemetry Center",
    path: "/telemetry",
    icon: Activity,
    description: "R7 OpenTelemetry collection & explorer",
  },
];
