/**
 * Simulated Cluster Adapter — never connects to real Kubernetes/service mesh.
 * Maintains inspectable object state with before/after tracking and failure injection for tests.
 */
const clusterState = new Map([
  ["payments-pool", { kind: "DestinationRule", field: "max_connections", value: 20 }],
  ["gateway-edge", { kind: "VirtualService", field: "timeout", value: "5s" }],
  ["kyc-service", { kind: "Deployment", field: "replicas", value: 3 }],
]);

const failingTargets = new Set();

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
