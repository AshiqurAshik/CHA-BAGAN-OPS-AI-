import React, { Suspense, lazy } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import MainLayout from "../components/layout/MainLayout";
import Card from "../components/common/Card";
import Loader from "../components/common/Loader";

const ObservabilityIntelligence = lazy(() => import("../pages/ObservabilityIntelligence"));
const IncidentIntelligence = lazy(() => import("../pages/IncidentIntelligence"));
const RecoveryCenter = lazy(() => import("../pages/RecoveryCenter"));
const VerificationLearning = lazy(() => import("../pages/VerificationLearning"));
const AutonomousOptimization = lazy(() => import("../pages/AutonomousOptimization"));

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
          <Route path="/" element={<Navigate to="/observability" replace />} />
          <Route path="/observability" element={<ObservabilityIntelligence />} />
          <Route path="/incidents-intelligence" element={<IncidentIntelligence />} />
          <Route path="/recovery-center" element={<RecoveryCenter />} />
          <Route path="/verification-learning" element={<VerificationLearning />} />
          <Route path="/optimization" element={<AutonomousOptimization />} />
          <Route path="*" element={<Navigate to="/observability" replace />} />
        </Routes>
      </Suspense>
    </MainLayout>
  );
}
