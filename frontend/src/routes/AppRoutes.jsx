import React, { Suspense, lazy } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import MainLayout from "../components/layout/MainLayout";
import Card from "../components/common/Card";
import Loader from "../components/common/Loader";

const Dashboard = lazy(() => import("../pages/Dashboard"));
const SloPage = lazy(() => import("../pages/SloPage"));
const AdvancedSlo = lazy(() => import("../pages/AdvancedSlo"));
const Incidents = lazy(() => import("../pages/Incidents"));
const Investigation = lazy(() => import("../pages/Investigation"));
const AIAnalysis = lazy(() => import("../pages/AIAnalysis"));
const BlastRadius = lazy(() => import("../pages/BlastRadius"));
const RecoveryPlans = lazy(() => import("../pages/RecoveryPlans"));
const Remediation = lazy(() => import("../pages/Remediation"));
const RecoveryVerification = lazy(() => import("../pages/RecoveryVerification"));
const Telemetry = lazy(() => import("../pages/Telemetry"));
const EvidenceCorrelation = lazy(() => import("../pages/EvidenceCorrelation"));
const AgentControl = lazy(() => import("../pages/AgentControl"));
const History = lazy(() => import("../pages/History"));
const Settings = lazy(() => import("../pages/Settings"));

function PageFallback() {
  return (
    <Card>
      <Loader variant="shimmer" label="Loading module..." />
    </Card>
  );
}

export default function AppRoutes() {
  return (
    <MainLayout>
      <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/slo" element={<SloPage />} />
          <Route path="/advanced-slo" element={<AdvancedSlo />} />
          <Route path="/incidents" element={<Incidents />} />
          <Route path="/investigation" element={<Investigation />} />
          <Route path="/ai-analysis" element={<AIAnalysis />} />
          <Route path="/blast-radius" element={<BlastRadius />} />
          <Route path="/recovery-plans" element={<RecoveryPlans />} />
          <Route path="/recovery-planning" element={<RecoveryPlans />} />
          <Route path="/remediation-execution" element={<Remediation />} />
          <Route path="/remediation" element={<Remediation />} />
          <Route path="/recovery-verification" element={<RecoveryVerification />} />
          <Route path="/verification" element={<Navigate to="/recovery-verification" replace />} />
          <Route path="/telemetry" element={<Telemetry />} />
          <Route path="/evidence-correlation" element={<EvidenceCorrelation />} />
          <Route path="/agent-control" element={<AgentControl />} />
          <Route path="/history" element={<History />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </MainLayout>
  );
}
