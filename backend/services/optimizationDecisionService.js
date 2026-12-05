import { ensureOptimizationSchema, queryRows } from "./optimizationSchema.js";

const SEVERITY_WEIGHT = {
  HIGH: 34,
  MEDIUM: 26,
  LOW: 18,
};

const STRATEGY_CATALOG = {
  CPU_BOTTLENECK: [
    {
      action_type: "SCALE_REPLICAS",
      buildParams: (state) => ({ from_replicas: state.replicas, to_replicas: Math.min(8, state.replicas + 1) }),
      expected_improvement: "Distribute CPU load across +1 replica (-25% to -35% per-pod CPU)",
      risk_category: "B",
      risk_level: "MEDIUM",
      reversibility: "REVERSIBLE",
      blast_radius: "SINGLE_SERVICE",
      slo_impact: "Prevents CPU throttling and protects P95 latency SLO",
      base_benefit: 28,
      safety_bonus: 16,
    },
    {
      action_type: "ADJUST_CONTAINER_LIMITS",
      buildParams: (state) => ({
        from_cpu_millicores: state.cpu_limit_millicores,
        to_cpu_millicores: Math.min(4000, state.cpu_limit_millicores + 500),
      }),
      expected_improvement: "Increase CPU quota by +500m to eliminate CFS throttling",
      risk_category: "C",
      risk_level: "HIGH",
      reversibility: "REVERSIBLE_WITH_RESTART",
      blast_radius: "SINGLE_SERVICE",
      slo_impact: "High compute headroom gain; requires pod rollout",
      base_benefit: 24,
      safety_bonus: 10,
    },
  ],
  MEMORY_PRESSURE: [
    {
      action_type: "ADJUST_CONTAINER_LIMITS",
      buildParams: (state) => ({
        from_memory_mb: state.memory_limit_mb,
        to_memory_mb: Math.min(4096, state.memory_limit_mb + 256),
      }),
      expected_improvement: "Increase memory limit by +256MB to prevent OOMKills and GC thrashing",
      risk_category: "C",
      risk_level: "HIGH",
      reversibility: "REVERSIBLE_WITH_RESTART",
      blast_radius: "SINGLE_SERVICE",
      slo_impact: "Prevents availability drop from OOM restarts",
      base_benefit: 29,
      safety_bonus: 11,
    },
    {
      action_type: "SCALE_REPLICAS",
      buildParams: (state) => ({ from_replicas: state.replicas, to_replicas: Math.min(8, state.replicas + 1) }),
      expected_improvement: "Spread in-memory working set across +1 replica",
      risk_category: "B",
      risk_level: "MEDIUM",
      reversibility: "REVERSIBLE",
      blast_radius: "SINGLE_SERVICE",
      slo_impact: "Reduces per-instance heap pressure without restarting active pods",
      base_benefit: 23,
      safety_bonus: 17,
    },
  ],
  LATENCY_SPIKE: [
    {
      action_type: "ENABLE_CACHING",
      buildParams: (state) => ({ from_cache_enabled: state.cache_enabled, to_cache_enabled: true, ttl_seconds: 60 }),
      expected_improvement: "Enable read-through response caching (-30% to -45% P95 latency)",
      risk_category: "A",
      risk_level: "LOW",
      reversibility: "INSTANT_REVERSIBLE",
      blast_radius: "READ_PATH_ONLY",
      slo_impact: "Directly improves latency compliance SLO",
      base_benefit: 28,
      safety_bonus: 20,
    },
    {
      action_type: "ADJUST_WORKER_CONCURRENCY",
      buildParams: (state) => ({
        from_concurrency: state.worker_concurrency,
        to_concurrency: Math.min(24, state.worker_concurrency + 2),
      }),
      expected_improvement: "Increase worker concurrency by +2 to reduce request queueing",
      risk_category: "A",
      risk_level: "LOW",
      reversibility: "INSTANT_REVERSIBLE",
      blast_radius: "SINGLE_SERVICE",
      slo_impact: "Reduces tail latency under burst traffic",
      base_benefit: 24,
      safety_bonus: 19,
    },
  ],
  DB_SLOW_QUERY: [
    {
      action_type: "OPTIMIZE_DB_POOL",
      buildParams: (state) => ({
        from_db_pool_size: state.db_pool_size,
        to_db_pool_size: Math.min(40, state.db_pool_size + 5),
      }),
      expected_improvement: "Expand PostgreSQL connection pool by +5 to eliminate pool wait time",
      risk_category: "A",
      risk_level: "LOW",
      reversibility: "INSTANT_REVERSIBLE",
      blast_radius: "DB_CLIENT_POOL",
      slo_impact: "Lowers DB wait latency and prevents 504 timeouts",
      base_benefit: 27,
      safety_bonus: 18,
    },
    {
      action_type: "ENABLE_CACHING",
      buildParams: (state) => ({ from_cache_enabled: state.cache_enabled, to_cache_enabled: true, ttl_seconds: 45 }),
      expected_improvement: "Offload repeated read queries from PostgreSQL",
      risk_category: "A",
      risk_level: "LOW",
      reversibility: "INSTANT_REVERSIBLE",
      blast_radius: "READ_PATH_ONLY",
      slo_impact: "Protects database CPU and API latency",
      base_benefit: 25,
      safety_bonus: 19,
    },
  ],
  QUEUE_BUILDUP: [
    {
      action_type: "ADJUST_WORKER_CONCURRENCY",
      buildParams: (state) => ({
        from_concurrency: state.worker_concurrency,
        to_concurrency: Math.min(24, state.worker_concurrency + 4),
      }),
      expected_improvement: "Increase worker concurrency by +4 to drain backlog faster",
      risk_category: "A",
      risk_level: "LOW",
      reversibility: "INSTANT_REVERSIBLE",
      blast_radius: "WORKER_POOL",
      slo_impact: "Prevents queue timeout and request drops",
      base_benefit: 29,
      safety_bonus: 19,
    },
    {
      action_type: "SCALE_REPLICAS",
      buildParams: (state) => ({ from_replicas: state.replicas, to_replicas: Math.min(8, state.replicas + 1) }),
      expected_improvement: "Add +1 consumer replica for horizontal throughput",
      risk_category: "B",
      risk_level: "MEDIUM",
      reversibility: "REVERSIBLE",
      blast_radius: "SINGLE_SERVICE",
      slo_impact: "Sustained queue drain capacity increase",
      base_benefit: 26,
      safety_bonus: 16,
    },
  ],
  SLO_DEGRADATION: [
    {
      action_type: "SCALE_REPLICAS",
      buildParams: (state) => ({ from_replicas: state.replicas, to_replicas: Math.min(8, state.replicas + 1) }),
      expected_improvement: "Add +1 healthy replica to absorb load and reduce 5xx error rate",
      risk_category: "B",
      risk_level: "MEDIUM",
      reversibility: "REVERSIBLE",
      blast_radius: "SINGLE_SERVICE",
      slo_impact: "Halts error budget burn before incident escalation",
      base_benefit: 28,
      safety_bonus: 17,
    },
    {
      action_type: "ADJUST_WORKER_CONCURRENCY",
      buildParams: (state) => ({
        from_concurrency: state.worker_concurrency,
        to_concurrency: Math.min(24, state.worker_concurrency + 2),
      }),
      expected_improvement: "Tune worker concurrency to avoid request saturation",
      risk_category: "A",
      risk_level: "LOW",
      reversibility: "INSTANT_REVERSIBLE",
      blast_radius: "SINGLE_SERVICE",
      slo_impact: "Stabilizes request handling under load",
      base_benefit: 22,
      safety_bonus: 19,
    },
  ],
  RESOURCE_OVERALLOCATION: [
    {
      action_type: "REDUCE_OVERALLOCATION",
      buildParams: (state) => ({ from_replicas: state.replicas, to_replicas: Math.max(1, state.replicas - 1) }),
      expected_improvement: "Scale down by -1 idle replica to reclaim compute capacity (~25-33% cost savings)",
      risk_category: "B",
      risk_level: "MEDIUM",
      reversibility: "REVERSIBLE",
      blast_radius: "SINGLE_SERVICE",
      slo_impact: "Maintains SLO headroom while eliminating idle capacity waste",
      base_benefit: 24,
      safety_bonus: 17,
    },
  ],
};

async function getHistoricalLearningAdjustments(serviceName) {
  await ensureOptimizationSchema();
  const rows = await queryRows(
    `SELECT action_type,
            COUNT(*) FILTER (WHERE outcome = 'SUCCESS') AS successes,
            COUNT(*) FILTER (WHERE outcome IN ('ROLLED_BACK', 'FAILED')) AS failures
     FROM optimization_history
     WHERE service_name = $1
     GROUP BY action_type`,
    [serviceName]
  );
  const map = {};
  for (const row of rows) {
    const successes = Number(row.successes || 0);
    const failures = Number(row.failures || 0);
    const delta = Math.max(-20, Math.min(15, successes * 3 - failures * 8));
    map[row.action_type] = { successes, failures, adjustment: delta };
  }
  return map;
}

export async function scoreOptimizationCandidates({ serviceName, anomaly, runtimeState }) {
  const catalog = STRATEGY_CATALOG[anomaly.problem_type] || STRATEGY_CATALOG.LATENCY_SPIKE;
  const learningMap = await getHistoricalLearningAdjustments(serviceName);
  const severityPts = SEVERITY_WEIGHT[anomaly.severity] ?? 24;

  const scored = catalog.map((item) => {
    const params = item.buildParams(runtimeState);
    const learning = learningMap[item.action_type] || { successes: 0, failures: 0, adjustment: 0 };
    const rawScore = severityPts + item.base_benefit + item.safety_bonus + learning.adjustment;
    const decision_score = Number(Math.max(0, Math.min(100, rawScore)).toFixed(2));

    return {
      action_type: item.action_type,
      action_params: params,
      risk_category: item.risk_category,
      risk_level: item.risk_level,
      reversibility: item.reversibility,
      blast_radius: item.blast_radius,
      slo_impact: item.slo_impact,
      expected_improvement: item.expected_improvement,
      decision_score,
      score_breakdown: {
        severity_weight: severityPts,
        expected_benefit_weight: item.base_benefit,
        safety_reversibility_bonus: item.safety_bonus,
        historical_learning_adjustment: learning.adjustment,
        historical_successes: learning.successes,
        historical_failures: learning.failures,
      },
    };
  });

  scored.sort((a, b) => b.decision_score - a.decision_score);
  return scored;
}
