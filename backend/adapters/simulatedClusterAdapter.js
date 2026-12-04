/**
 * Simulated Cluster Adapter — never connects to real Kubernetes/service mesh.
 * Maintains inspectable object state with before/after tracking, service-to-target mapping,
 * reset helper for demos, and failure injection for tests.
 */
const DEFAULT_CLUSTER_STATE = {
  "payments-pool": { kind: "DestinationRule", field: "max_connections", value: 20, safe_default: 200 },
  "gateway-edge": { kind: "VirtualService", field: "timeout", value: "5s", safe_default: "10s" },
  "kyc-service": { kind: "Deployment", field: "replicas", value: 3, safe_default: 6 },
  "ledger-pool": { kind: "DestinationRule", field: "max_connections", value: 15, safe_default: 150 },
  "fx-rates-cache": { kind: "ConfigMap", field: "ttl_seconds", value: 5, safe_default: 60 },
  "notification-limiter": { kind: "EnvoyFilter", field: "rate_limit_rps", value: 10, safe_default: 100 },
  "settlement-worker": { kind: "Deployment", field: "replicas", value: 1, safe_default: 4 },
};

const SERVICE_TO_TARGET = new Map([
  ["payments-api", "payments-pool"],
  ["gateway-edge", "gateway-edge"],
  ["kyc-service", "kyc-service"],
  ["ledger-service", "ledger-pool"],
  ["fx-rates-service", "fx-rates-cache"],
  ["notification-service", "notification-limiter"],
  ["settlement-service", "settlement-worker"],
]);

const clusterState = new Map(
  Object.entries(DEFAULT_CLUSTER_STATE).map(([k, v]) => [k, { ...v }])
);

const failingTargets = new Set();

export function resetSimulatedCluster() {
  clusterState.clear();
  for (const [k, v] of Object.entries(DEFAULT_CLUSTER_STATE)) {
    clusterState.set(k, { ...v });
  }
  failingTargets.clear();
  return getSimulatedClusterState();
}

export function getSimulatedClusterState() {
  const result = {};
  for (const [k, v] of clusterState.entries()) {
    result[k] = { ...v };
  }
  return result;
}

export function setSimulatedTargetState(target, state) {
  clusterState.set(target, { ...state });
}

export function setSimulatedTargetFailure(target, shouldFail) {
  if (shouldFail) failingTargets.add(target);
  else failingTargets.delete(target);
}

export function applySimulatedChange(target, newValue) {
  if (failingTargets.has(target)) {
    throw new Error(`Simulated cluster failure applying change to ${target}`);
  }
  const current = clusterState.get(target);
  if (!current) {
    throw new Error(`Unknown simulated target: ${target}`);
  }
  const before = { ...current };
  const after = { ...current, value: newValue };
  clusterState.set(target, after);
  return { before, after };
}

export function resolveExactTarget(target) {
  if (!target || typeof target !== "string") return null;
  const entry = clusterState.get(target);
  return entry ? { target, ...entry } : null;
}

/**
 * Resolve simulated cluster resource for a monitored service name (or direct target name).
 * Returns null for unknown names (no fuzzy/similarity matching).
 */
export function resolveTargetForService(serviceName) {
  if (!serviceName || typeof serviceName !== "string") return null;
  const mapped = SERVICE_TO_TARGET.get(serviceName);
  if (mapped) {
    return resolveExactTarget(mapped);
  }
  return resolveExactTarget(serviceName);
}
