import {
  ClipboardList,
  LayoutDashboard,
  Search,
  Network,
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
];
