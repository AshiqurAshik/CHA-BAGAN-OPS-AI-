import crypto from "node:crypto";
import { sql } from "../config/neon.js";
import { ensureOptimizationSchema, queryRows } from "./optimizationSchema.js";
import { collectOptimizationTelemetry, analyzePerformanceAndTrends } from "./optimizationAnalysisService.js";
import { scoreOptimizationCandidates } from "./optimizationDecisionService.js";
import { emitOptimizationEvent, enqueueOptimizationJob, getQueueStatus } from "./optimizationQueueService.js";

const ALLOWED_HANDLERS = {
  SCALE_REPLICAS: async (serviceName, params) => {
    const target = Math.max(1, Math.min(12, Number(params.to_replicas)));
    await sql.query(
      `UPDATE optimization_runtime_state SET replicas = $1, updated_at = NOW() WHERE service_name = $2`,
      [target, serviceName]
    );
    return { applied: "replicas", value: target };
  },
  ADJUST_WORKER_CONCURRENCY: async (serviceName, params) => {
    const target = Math.max(1, Math.min(32, Number(params.to_concurrency)));
    await sql.query(
      `UPDATE optimization_runtime_state SET worker_concurrency = $1, updated_at = NOW() WHERE service_name = $2`,
      [target, serviceName]
    );
    return { applied: "worker_concurrency", value: target };
  },
  ADJUST_CONTAINER_LIMITS: async (serviceName, params) => {
    if (params.to_cpu_millicores != null) {
      const cpu = Math.max(250, Math.min(8000, Number(params.to_cpu_millicores)));
      await sql.query(
        `UPDATE optimization_runtime_state SET cpu_limit_millicores = $1, updated_at = NOW() WHERE service_name = $2`,
        [cpu, serviceName]
      );
      return { applied: "cpu_limit_millicores", value: cpu };
    }
    const mem = Math.max(256, Math.min(8192, Number(params.to_memory_mb)));
    await sql.query(
      `UPDATE optimization_runtime_state SET memory_limit_mb = $1, updated_at = NOW() WHERE service_name = $2`,
      [mem, serviceName]
    );
    return { applied: "memory_limit_mb", value: mem };
  },
  ENABLE_CACHING: async (serviceName, params) => {
    const enabled = params.to_cache_enabled !== false;
    await sql.query(
      `UPDATE optimization_runtime_state SET cache_enabled = $1, updated_at = NOW() WHERE service_name = $2`,
      [enabled, serviceName]
    );
    return { applied: "cache_enabled", value: enabled };
  },
  OPTIMIZE_DB_POOL: async (serviceName, params) => {
    const pool = Math.max(4, Math.min(50, Number(params.to_db_pool_size)));
    await sql.query(
      `UPDATE optimization_runtime_state SET db_pool_size = $1, updated_at = NOW() WHERE service_name = $2`,
      [pool, serviceName]
    );
    return { applied: "db_pool_size", value: pool };
  },
  REDUCE_OVERALLOCATION: async (serviceName, params) => {
    const target = Math.max(1, Math.min(12, Number(params.to_replicas)));
    await sql.query(
      `UPDATE optimization_runtime_state SET replicas = $1, updated_at = NOW() WHERE service_name = $2`,
      [target, serviceName]
    );
    return { applied: "replicas", value: target };
  },
};

export async function getOptimizationPolicy() {
  await ensureOptimizationSchema();
  const rows = await queryRows(`SELECT * FROM optimization_policies WHERE id = 'default' LIMIT 1`);
  return rows[0];
}

export async function updateOptimizationPolicy(updates, actor = "sre-operator") {
  await ensureOptimizationSchema();
  const current = await getOptimizationPolicy();
  const next = {
    auto_optimization_enabled: updates.auto_optimization_enabled ?? current.auto_optimization_enabled,
    emergency_stop_active: updates.emergency_stop_active ?? current.emergency_stop_active,
    category_a_auto_approve: updates.category_a_auto_approve ?? current.category_a_auto_approve,
    category_b_require_approval: updates.category_b_require_approval ?? current.category_b_require_approval,
    category_c_block_auto: updates.category_c_block_auto ?? current.category_c_block_auto,
    maintenance_window_only: updates.maintenance_window_only ?? current.maintenance_window_only,
    max_concurrent_executions: Number(updates.max_concurrent_executions ?? current.max_concurrent_executions),
    min_decision_score: Number(updates.min_decision_score ?? current.min_decision_score),
    rollback_latency_regression_pct: Number(updates.rollback_latency_regression_pct ?? current.rollback_latency_regression_pct),
    rollback_error_regression_pct: Number(updates.rollback_error_regression_pct ?? current.rollback_error_regression_pct),
  };

  const rows = await queryRows(
    `UPDATE optimization_policies
     SET auto_optimization_enabled = $1,
         emergency_stop_active = $2,
         category_a_auto_approve = $3,
         category_b_require_approval = $4,
         category_c_block_auto = $5,
         maintenance_window_only = $6,
         max_concurrent_executions = $7,
         min_decision_score = $8,
         rollback_latency_regression_pct = $9,
         rollback_error_regression_pct = $10,
         updated_by = $11,
         updated_at = NOW()
     WHERE id = 'default'
     RETURNING *`,
    [
      next.auto_optimization_enabled,
      next.emergency_stop_active,
      next.category_a_auto_approve,
      next.category_b_require_approval,
      next.category_c_block_auto,
      next.maintenance_window_only,
      next.max_concurrent_executions,
      next.min_decision_score,
      next.rollback_latency_regression_pct,
      next.rollback_error_regression_pct,
      actor,
    ]
  );
  emitOptimizationEvent("optimization:policy", rows[0]);
  return rows[0];
}

export async function checkActiveRemediationConflicts(serviceName) {
  try {
    return await queryRows(
      `SELECT id, incident_key, service_name, status
       FROM incidents
       WHERE status IN ('EXECUTING', 'AWAITING_APPROVAL')
         AND ($1::text IS NULL OR service_name = $1 OR service_name IS NULL)
       LIMIT 5`,
      [serviceName || null]
    );
  } catch {
    return [];
  }
}

export async function runOptimizationAnalysisCycle({ serviceName = "cha-bagan-backend", overrides = null, actor = "autonomous-engine" } = {}) {
  await ensureOptimizationSchema();
  const policy = await getOptimizationPolicy();
  const telemetry = await collectOptimizationTelemetry({ serviceName, overrides });
  const analysis = analyzePerformanceAndTrends(telemetry);

  const createdRecommendations = [];
  for (const anomaly of analysis.anomalies) {
    const candidates = await scoreOptimizationCandidates({
      serviceName,
      anomaly,
      runtimeState: telemetry.runtime_state,
    });
    const best = candidates[0];
    if (!best) continue;

    let approvalStatus = "PENDING";
    let approvedBy = null;
    if (
      policy.auto_optimization_enabled &&
      !policy.emergency_stop_active &&
      best.risk_category === "A" &&
      policy.category_a_auto_approve &&
      best.decision_score >= Number(policy.min_decision_score)
    ) {
      approvalStatus = "AUTO_APPROVED";
      approvedBy = "autonomous-policy";
    }

    const idempotencyKey = crypto
      .createHash("sha256")
      .update(`${serviceName}:${anomaly.problem_type}:${best.action_type}:${Date.now()}:${Math.random()}`)
      .digest("hex")
      .slice(0, 24);

    const insRows = await queryRows(
      `INSERT INTO optimization_recommendations
       (service_name, problem_type, severity, detected_problem, root_cause_hypothesis,
        action_type, action_params, candidate_actions, risk_category, risk_level,
        decision_score, score_breakdown, expected_improvement, reversibility,
        blast_radius, slo_impact, approval_status, approved_by, baseline_metrics, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19::jsonb,$20)
       RETURNING *`,
      [
        serviceName,
        anomaly.problem_type,
        anomaly.severity,
        anomaly.detected_problem,
        anomaly.root_cause_hypothesis,
        best.action_type,
        JSON.stringify(best.action_params),
        JSON.stringify(candidates),
        best.risk_category,
        best.risk_level,
        best.decision_score,
        JSON.stringify(best.score_breakdown),
        best.expected_improvement,
        best.reversibility,
        best.blast_radius,
        best.slo_impact,
        approvalStatus,
        approvedBy,
        JSON.stringify(telemetry.metrics),
        idempotencyKey,
      ]
    );
    const rec = insRows[0];
    createdRecommendations.push(rec);
    emitOptimizationEvent("optimization:recommendation", rec);

    if (approvalStatus === "AUTO_APPROVED") {
      await enqueueOptimizationJob("execute-optimization", {
        recommendationId: rec.id,
        actor: "autonomous-policy",
      });
    }
  }

  return {
    service_name: serviceName,
    telemetry,
    analysis,
    recommendations_created: createdRecommendations,
    policy,
    analyzed_by: actor,
    analyzed_at: new Date().toISOString(),
  };
}

export async function listRecommendations({ serviceName = null, status = null, limit = 50 } = {}) {
  await ensureOptimizationSchema();
  const clauses = [];
  const params = [];
  if (serviceName) {
    params.push(serviceName);
    clauses.push(`service_name = $${params.length}`);
  }
  if (status) {
    params.push(status);
    clauses.push(`(approval_status = $${params.length} OR execution_status = $${params.length})`);
  }
  params.push(Math.max(1, Math.min(100, Number(limit) || 50)));
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return queryRows(
    `SELECT * FROM optimization_recommendations ${where} ORDER BY created_at DESC LIMIT $${params.length}`,
    params
  );
}

export async function getRecommendationById(id) {
  await ensureOptimizationSchema();
  const rows = await queryRows(`SELECT * FROM optimization_recommendations WHERE id = $1 LIMIT 1`, [id]);
  return rows[0] || null;
}

export async function approveRecommendation(id, actor = "sre-operator") {
  await ensureOptimizationSchema();
  const rec = await getRecommendationById(id);
  if (!rec) throw new Error("Recommendation not found");
  if (rec.approval_status === "REJECTED") {
    throw new Error("Rejected recommendation cannot be approved");
  }
  const rows = await queryRows(
    `UPDATE optimization_recommendations
     SET approval_status = 'APPROVED', approved_by = $1, updated_at = NOW()
     WHERE id = $2
     RETURNING *`,
    [actor, id]
  );
  emitOptimizationEvent("optimization:recommendation", rows[0]);
  return rows[0];
}

export async function rejectRecommendation(id, actor = "sre-operator", reason = "Rejected by operator") {
  await ensureOptimizationSchema();
  const rec = await getRecommendationById(id);
  if (!rec) throw new Error("Recommendation not found");
  if (rec.execution_status === "EXECUTING" || rec.execution_status === "COMPLETED") {
    throw new Error("Cannot reject an already executed optimization");
  }
  const rows = await queryRows(
    `UPDATE optimization_recommendations
     SET approval_status = 'REJECTED', approved_by = $1, rollback_reason = $2, updated_at = NOW()
     WHERE id = $3
     RETURNING *`,
    [actor, reason, id]
  );
  await sql.query(
    `INSERT INTO optimization_history
     (recommendation_id, service_name, action_type, risk_level, decision_score, outcome, improvement_pct, actor, summary, metrics_before, metrics_after)
     VALUES ($1,$2,$3,$4,$5,'REJECTED',0,$6,$7,$8::jsonb,$9::jsonb)`,
    [
      rec.id,
      rec.service_name,
      rec.action_type,
      rec.risk_level,
      rec.decision_score,
      actor,
      reason,
      JSON.stringify(rec.baseline_metrics || {}),
      JSON.stringify({}),
    ]
  );
  emitOptimizationEvent("optimization:recommendation", rows[0]);
  return rows[0];
}

export async function executeRecommendation(id, { actor = "sre-operator" } = {}) {
  await ensureOptimizationSchema();
  const rec = await getRecommendationById(id);
  if (!rec) throw new Error("Recommendation not found");

  if (rec.execution_status === "COMPLETED") {
    return { already_executed: true, recommendation: rec };
  }

  const policy = await getOptimizationPolicy();
  if (policy.emergency_stop_active) {
    throw new Error("Emergency stop is active; optimization execution is halted");
  }

  if (!["APPROVED", "AUTO_APPROVED"].includes(rec.approval_status)) {
    throw new Error(`Approval required before execution (current status: ${rec.approval_status})`);
  }

  if (rec.risk_category === "C" && policy.category_c_block_auto && actor === "autonomous-policy") {
    throw new Error("Category C (High Risk) optimizations cannot run automatically");
  }

  const conflicts = await checkActiveRemediationConflicts(rec.service_name);
  if (conflicts.length > 0) {
    await sql.query(
      `UPDATE optimization_recommendations
       SET execution_status = 'BLOCKED',
           execution_result = $1::jsonb,
           updated_at = NOW()
       WHERE id = $2`,
      [JSON.stringify({ blocked_reason: "Active incident remediation in progress", conflicts }), id]
    );
    throw new Error(`Execution blocked due to active incident remediation (${conflicts[0].incident_key || conflicts[0].id})`);
  }

  const handler = ALLOWED_HANDLERS[rec.action_type];
  if (!handler) {
    throw new Error(`Unsupported optimization action type: ${rec.action_type}`);
  }

  const beforeStateRows = await queryRows(
    `SELECT * FROM optimization_runtime_state WHERE service_name = $1 LIMIT 1`,
    [rec.service_name]
  );
  const previousState = beforeStateRows[0] || null;

  await sql.query(
    `UPDATE optimization_recommendations
     SET execution_status = 'EXECUTING', executed_by = $1, updated_at = NOW()
     WHERE id = $2`,
    [actor, id]
  );
  emitOptimizationEvent("optimization:execution", { id, status: "EXECUTING", service_name: rec.service_name });

  const applied = await handler(rec.service_name, rec.action_params || {});
  const afterStateRows = await queryRows(
    `SELECT * FROM optimization_runtime_state WHERE service_name = $1 LIMIT 1`,
    [rec.service_name]
  );
  const currentState = afterStateRows[0] || null;

  const execResult = {
    handler: rec.action_type,
    applied,
    previous_state: previousState,
    current_state: currentState,
    executed_at: new Date().toISOString(),
  };

  const updRows = await queryRows(
    `UPDATE optimization_recommendations
     SET execution_status = 'COMPLETED',
         execution_result = $1::jsonb,
         updated_at = NOW()
     WHERE id = $2
     RETURNING *`,
    [JSON.stringify(execResult), id]
  );

  emitOptimizationEvent("optimization:execution", {
    id,
    status: "COMPLETED",
    service_name: rec.service_name,
    recommendation: updRows[0],
  });

  return { already_executed: false, recommendation: updRows[0], execution_result: execResult };
}

export async function verifyOptimizationExecution(id, { postMetricsOverride = null, actor = "autonomous-verifier" } = {}) {
  await ensureOptimizationSchema();
  const rec = await getRecommendationById(id);
  if (!rec) throw new Error("Recommendation not found");
  if (rec.execution_status !== "COMPLETED") {
    throw new Error("Optimization must be in COMPLETED state before verification");
  }

  const policy = await getOptimizationPolicy();
  const telemetry = await collectOptimizationTelemetry({
    serviceName: rec.service_name,
    overrides: postMetricsOverride,
  });
  const before = rec.baseline_metrics || {};
  const after = telemetry.metrics;

  const beforeLat = Number(before.p95_latency_ms || 0);
  const afterLat = Number(after.p95_latency_ms || 0);
  const latencyDeltaPct = beforeLat > 0 ? Number((((afterLat - beforeLat) / beforeLat) * 100).toFixed(2)) : 0;

  const beforeErr = Number(before.error_rate_pct || 0);
  const afterErr = Number(after.error_rate_pct || 0);
  const errorDeltaPct = beforeErr > 0 ? Number((((afterErr - beforeErr) / beforeErr) * 100).toFixed(2)) : (afterErr > 1 ? 100 : 0);

  const latencyThreshold = Number(policy.rollback_latency_regression_pct || 15);
  const errorThreshold = Number(policy.rollback_error_regression_pct || 25);

  const regressed = latencyDeltaPct > latencyThreshold || errorDeltaPct > errorThreshold;
  if (regressed) {
    const reason = `Auto-rollback triggered: latency delta ${latencyDeltaPct}% (limit ${latencyThreshold}%), error delta ${errorDeltaPct}% (limit ${errorThreshold}%)`;
    const rolledBack = await rollbackOptimizationExecution(id, { reason, actor, postMetrics: after });
    return {
      verified: false,
      rolled_back: true,
      reason,
      recommendation: rolledBack,
    };
  }

  const improved = afterLat <= beforeLat && afterErr <= beforeErr;
  const verificationStatus = improved ? "VERIFIED_IMPROVED" : "VERIFIED_NEUTRAL";
  const improvementPct = beforeLat > 0 ? Number((((beforeLat - afterLat) / beforeLat) * 100).toFixed(2)) : 0;

  const verificationResult = {
    status: verificationStatus,
    latency_delta_pct: latencyDeltaPct,
    error_delta_pct: errorDeltaPct,
    improvement_pct: improvementPct,
    verified_at: new Date().toISOString(),
  };

  const updRows = await queryRows(
    `UPDATE optimization_recommendations
     SET verification_status = $1,
         post_metrics = $2::jsonb,
         verification_result = $3::jsonb,
         updated_at = NOW()
     WHERE id = $4
     RETURNING *`,
    [verificationStatus, JSON.stringify(after), JSON.stringify(verificationResult), id]
  );

  await sql.query(
    `INSERT INTO optimization_history
     (recommendation_id, service_name, action_type, risk_level, decision_score, outcome, improvement_pct, actor, summary, metrics_before, metrics_after)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb)`,
    [
      rec.id,
      rec.service_name,
      rec.action_type,
      rec.risk_level,
      rec.decision_score,
      improved ? "SUCCESS" : "NEUTRAL",
      improvementPct,
      actor,
      `${rec.action_type} verified (${verificationStatus}, latency delta ${latencyDeltaPct}%)`,
      JSON.stringify(before),
      JSON.stringify(after),
    ]
  );

  emitOptimizationEvent("optimization:verification", {
    id,
    status: verificationStatus,
    recommendation: updRows[0],
  });

  return {
    verified: true,
    rolled_back: false,
    verification_result: verificationResult,
    recommendation: updRows[0],
  };
}

export async function rollbackOptimizationExecution(id, { reason = "Manual operator rollback", actor = "sre-operator", postMetrics = null } = {}) {
  await ensureOptimizationSchema();
  const rec = await getRecommendationById(id);
  if (!rec) throw new Error("Recommendation not found");

  const prev = rec.execution_result?.previous_state;
  if (prev) {
    await sql.query(
      `UPDATE optimization_runtime_state
       SET replicas = $1,
           worker_concurrency = $2,
           cpu_limit_millicores = $3,
           memory_limit_mb = $4,
           cache_enabled = $5,
           db_pool_size = $6,
           updated_at = NOW()
       WHERE service_name = $7`,
      [
        prev.replicas,
        prev.worker_concurrency,
        prev.cpu_limit_millicores,
        prev.memory_limit_mb,
        prev.cache_enabled,
        prev.db_pool_size,
        rec.service_name,
      ]
    );
  }

  const updRows = await queryRows(
    `UPDATE optimization_recommendations
     SET execution_status = 'ROLLED_BACK',
         verification_status = 'ROLLED_BACK',
         post_metrics = COALESCE($1::jsonb, post_metrics),
         rollback_reason = $2,
         updated_at = NOW()
     WHERE id = $3
     RETURNING *`,
    [postMetrics ? JSON.stringify(postMetrics) : null, reason, id]
  );

  await sql.query(
    `INSERT INTO optimization_history
     (recommendation_id, service_name, action_type, risk_level, decision_score, outcome, improvement_pct, actor, summary, metrics_before, metrics_after)
     VALUES ($1,$2,$3,$4,$5,'ROLLED_BACK',0,$6,$7,$8::jsonb,$9::jsonb)`,
    [
      rec.id,
      rec.service_name,
      rec.action_type,
      rec.risk_level,
      rec.decision_score,
      actor,
      reason,
      JSON.stringify(rec.baseline_metrics || {}),
      JSON.stringify(postMetrics || {}),
    ]
  );

  emitOptimizationEvent("optimization:rollback", {
    id,
    reason,
    recommendation: updRows[0],
  });

  return updRows[0];
}

export async function listOptimizationHistory({ serviceName = null, outcome = null, limit = 50 } = {}) {
  await ensureOptimizationSchema();
  const clauses = [];
  const params = [];
  if (serviceName) {
    params.push(serviceName);
    clauses.push(`service_name = $${params.length}`);
  }
  if (outcome) {
    params.push(outcome);
    clauses.push(`outcome = $${params.length}`);
  }
  params.push(Math.max(1, Math.min(200, Number(limit) || 50)));
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return queryRows(
    `SELECT * FROM optimization_history ${where} ORDER BY created_at DESC LIMIT $${params.length}`,
    params
  );
}

export async function getOptimizationOverview({ serviceName = "cha-bagan-backend" } = {}) {
  await ensureOptimizationSchema();
  const [policy, telemetry, recommendations, history, conflicts] = await Promise.all([
    getOptimizationPolicy(),
    collectOptimizationTelemetry({ serviceName }),
    listRecommendations({ limit: 30 }),
    listOptimizationHistory({ limit: 30 }),
    checkActiveRemediationConflicts(null),
  ]);

  const analysis = analyzePerformanceAndTrends(telemetry);
  const completedCount = history.filter((h) => h.outcome === "SUCCESS").length;
  const rolledBackCount = history.filter((h) => h.outcome === "ROLLED_BACK").length;
  const pendingCount = recommendations.filter((r) => r.approval_status === "PENDING").length;

  return {
    engine_status: policy.emergency_stop_active
      ? "EMERGENCY_STOPPED"
      : policy.auto_optimization_enabled
        ? "AUTONOMOUS_ACTIVE"
        : "SUPERVISED_MODE",
    queue: getQueueStatus(),
    policy,
    telemetry,
    analysis,
    counts: {
      total_recommendations: recommendations.length,
      pending_approvals: pendingCount,
      successful_optimizations: completedCount,
      rollbacks: rolledBackCount,
      active_incident_conflicts: conflicts.length,
    },
    active_conflicts: conflicts,
    recommendations,
    history,
  };
}
