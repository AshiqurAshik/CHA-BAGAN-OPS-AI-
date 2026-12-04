import { EXECUTION_CONFIG } from "../config/execution.config.js";

/**
 * Deterministic R5 safety guards: kill switch, human recency, emergency commit, GitOps controller, action limits.
 */
export function checkExecutionSafetyGuards({
  config = EXECUTION_CONFIG,
  recentRevision = null,
  controllerOwner = null,
  executedCountForIncident = 0,
  now = new Date(),
}) {
  if (config.kill_switch) {
    return {
      allowed: false,
      error: "KILL_SWITCH_ACTIVE",
      message: "Execution refused: global kill switch is active.",
    };
  }

  if (executedCountForIncident >= config.max_actions_per_incident) {
    return {
      allowed: false,
      error: "ACTION_LIMIT_EXCEEDED",
      message: `Execution refused: per-incident limit (${config.max_actions_per_incident}) reached.`,
    };
  }

  if (controllerOwner && config.self_heal_controllers.includes(controllerOwner)) {
    return {
      allowed: false,
      error: "CONTROLLER_OWNED",
      message: `Execution refused: target is owned by self-healing controller '${controllerOwner}'.`,
      detail: { controller: controllerOwner },
    };
  }

  if (recentRevision) {
    const emergencyRegex = new RegExp(config.emergency_pattern);
    if (emergencyRegex.test(String(recentRevision.message || ""))) {
      return {
        allowed: false,
        error: "EMERGENCY_COMMIT_PROTECTED",
        message: `Execution refused (EMERGENCY_COMMIT_PROTECTED): commit '${recentRevision.commit_sha || "unknown"}' on '${recentRevision.object_name || "target"}' matches emergency pattern (${config.emergency_pattern}); automatic rollback is prohibited.`,
        detail: { author: recentRevision.author, commit_sha: recentRevision.commit_sha, guard: "emergency_commit" },
      };
    }

    if (recentRevision.committed_at) {
      const ageMinutes = (now.getTime() - new Date(recentRevision.committed_at).getTime()) / 60000;
      if (ageMinutes >= 0 && ageMinutes <= config.human_recency_minutes) {
        const remainingMinutes = Math.max(0, Math.ceil(config.human_recency_minutes - ageMinutes));
        return {
          allowed: false,
          error: "RECENT_HUMAN_CHANGE",
          message: `Execution refused (RECENT_HUMAN_CHANGE): human author '${recentRevision.author || "unknown"}' modified '${recentRevision.object_name || "target"}' ${Math.round(ageMinutes)}m ago (${remainingMinutes}m remaining until the ${config.human_recency_minutes}m guard window expires).`,
          detail: {
            author: recentRevision.author,
            age_minutes: Math.round(ageMinutes),
            remaining_minutes: remainingMinutes,
            window_minutes: config.human_recency_minutes,
            guard: "human_recency",
          },
        };
      }
    }
  }

  return { allowed: true };
}
