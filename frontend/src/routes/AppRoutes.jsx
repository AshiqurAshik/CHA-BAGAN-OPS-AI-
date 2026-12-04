import React from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import MainLayout from "../components/layout/MainLayout";
import Dashboard from "../pages/Dashboard";
import Incidents from "../pages/Incidents";
import Investigation from "../pages/Investigation";
import AIAnalysis from "../pages/AIAnalysis";
import BlastRadius from "../pages/BlastRadius";
import RecoveryPlans from "../pages/RecoveryPlans";
import Remediation from "../pages/Remediation";
import RecoveryVerification from "../pages/RecoveryVerification";
import Telemetry from "../pages/Telemetry";
import AgentControl from "../pages/AgentControl";
import History from "../pages/History";
import Settings from "../pages/Settings";

export default function AppRoutes() {
  return (
    <MainLayout>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/incidents" element={<Incidents />} />
        <Route path="/investigation" element={<Investigation />} />
        <Route path="/ai-analysis" element={<AIAnalysis />} />
        <Route path="/blast-radius" element={<BlastRadius />} />
        <Route path="/recovery-plans" element={<RecoveryPlans />} />
        <Route path="/recovery-planning" element={<RecoveryPlans />} />
        <Route path="/remediation-execution" element={<Remediation />} />
        <Route path="/recovery-verification" element={<RecoveryVerification />} />
        <Route path="/telemetry" element={<Telemetry />} />
        <Route path="/remediation" element={<Remediation />} />
        <Route path="/verification" element={<Navigate to="/recovery-verification" replace />} />
        <Route path="/agent-control" element={<AgentControl />} />
        <Route path="/history" element={<History />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </MainLayout>
  );
}
