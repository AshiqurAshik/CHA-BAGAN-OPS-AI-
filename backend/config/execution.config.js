export const EXECUTION_CONFIG = {
  human_recency_minutes: 30,
  emergency_pattern: "^EMERGENCY-",
  max_attempts: 1,
  max_actions_per_incident: 5,
  max_executed_actions_per_hour: 20,
  self_heal_controllers: ["argocd", "flux", "istio-operator"],
  autonomy_level: "supervised",
  kill_switch: false,
};
