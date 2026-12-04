import { sql } from "../config/neon.js";
import { getActiveSloConfig } from "./sloService.js";

function sanitizeSlug(str) {
  return String(str || "service")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-|-$/g, "");
}

function formatPrometheusRulesYaml({ serviceName, config, latencyObjectiveMs, minTrafficRequests }) {
  const objective = Number(config.objective);
  const allowedErrorRate = Number((1 - objective / 100).toFixed(6));
  const slug = sanitizeSlug(serviceName);
  const ladder = [...(config.ladder || [])].sort((a, b) => Number(a.tier) - Number(b.tier));

  const rulesLines = [];
  for (const tier of ladder) {
    const sev = Number(tier.tier) <= 2 ? "critical" : "warning";
    const burnThreshold = Number((Number(tier.factor) * allowedErrorRate).toFixed(6));
    rulesLines.push(
      `      - alert: ${slug}-slo-burn-tier-${tier.tier}`,
      `        expr: |`,
      `          (sum(rate(http_server_errors_total{service_name="${serviceName}"}[${tier.long}])) / clamp_min(sum(rate(http_server_requests_total{service_name="${serviceName}"}[${tier.long}])), ${minTrafficRequests}) > ${burnThreshold})`,
      `          and`,
      `          (sum(rate(http_server_errors_total{service_name="${serviceName}"}[${tier.short}])) / clamp_min(sum(rate(http_server_requests_total{service_name="${serviceName}"}[${tier.short}])), 1) > ${burnThreshold})`,
      `        for: 1m`,
      `        labels:`,
      `          severity: "${sev}"`,
      `          service: "${serviceName}"`,
      `          slo_tier: "tier-${tier.tier}"`,
      `          slo_objective: "${objective}"`,
      `          burn_factor: "${tier.factor}"`,
      `        annotations:`,
      `          summary: "SLO Tier ${tier.tier} burn-rate alert firing on ${serviceName}"`,
      `          description: "Both ${tier.long} and ${tier.short} burn rates exceeded ${tier.factor}x threshold for ${objective}% SLO."`
    );
  }

  rulesLines.push(
    `      - alert: ${slug}-latency-slo-breach`,
    `        expr: histogram_quantile(0.95, sum(rate(http_server_duration_ms_bucket{service_name="${serviceName}"}[5m])) by (le)) > ${latencyObjectiveMs}`,
    `        for: 2m`,
    `        labels:`,
    `          severity: "warning"`,
    `          service: "${serviceName}"`,
    `          slo_type: "latency"`,
    `          latency_objective_ms: "${latencyObjectiveMs}"`,
    `        annotations:`,
    `          summary: "Latency p95 SLO breached on ${serviceName}"`,
    `          description: "95th percentile latency exceeded ${latencyObjectiveMs}ms objective."`,
    `      - alert: ${slug}-telemetry-scrape-gap-no-data`,
    `        expr: absent_over_time(http_server_requests_total{service_name="${serviceName}"}[2m]) == 1`,
    `        for: 2m`,
    `        labels:`,
    `          severity: "critical"`,
    `          service: "${serviceName}"`,
    `          alert_state: "NO_DATA"`,
    `        annotations:`,
    `          summary: "No one-minute telemetry received for ${serviceName}"`,
    `          description: "Scrape gap exceeded 2m; service health cannot be assumed healthy."`
  );

  return [
    `groups:`,
    `  - name: "${slug}-slo-rules"`,
    `    interval: 1m`,
    `    rules:`,
    ...rulesLines,
  ].join("\n");
}

function formatOpenSloYaml({ serviceName, config, latencyObjectiveMs, minTrafficRequests }) {
  const objective = Number(config.objective);
  const windowDays = Number(config.window_days);
  const slug = sanitizeSlug(serviceName);
  const ladder = [...(config.ladder || [])].sort((a, b) => Number(a.tier) - Number(b.tier));

  const tiersYaml = ladder.flatMap((t) => [
    `        - tier: ${t.tier}`,
    `          longWindow: "${t.long}"`,
    `          shortWindow: "${t.short}"`,
    `          burnRateThreshold: ${t.factor}`,
  ]);

  return [
    `apiVersion: openslo/v1`,
    `kind: SLO`,
    `metadata:`,
    `  name: "${slug}-availability-and-latency"`,
    `  displayName: "${serviceName} R8 Multi-Dimensional SLO"`,
    `  labels:`,
    `    service: "${serviceName}"`,
    `    lowTrafficMinRequests: "${minTrafficRequests}"`,
    `spec:`,
    `  service: "${serviceName}"`,
    `  description: "Active SLO exported from CHA-BAGAN OPS AI"`,
    `  budgetingMethod: Occurrences`,
    `  timeWindow:`,
    `    - duration: "${windowDays}d"`,
    `      isRolling: true`,
    `  objectives:`,
    `    - displayName: "Availability SLI"`,
    `      target: ${(objective / 100).toFixed(4)}`,
    `      value: ${objective}`,
    `    - displayName: "Latency p95 SLI"`,
    `      target: 0.95`,
    `      op: lte`,
    `      value: ${latencyObjectiveMs}`,
    `      unit: "ms"`,
    `  alerting:`,
    `    burnRateTiers:`,
    ...tiersYaml,
  ].join("\n");
}

export async function exportSloRulesYaml({
  serviceId,
  format = "prometheus",
  latencyObjectiveMs = 250,
  minTrafficRequests = 100,
}) {
  const svcRows = await sql.query(`SELECT id, service_name FROM services WHERE id = $1 LIMIT 1`, [serviceId]);
  if (svcRows.length === 0) return null;

  const service = svcRows[0];
  const config = await getActiveSloConfig(serviceId);
  if (!config) {
    return { error: "Active SLO config not found for service", code: "SLO_CONFIG_NOT_FOUND", status: 404 };
  }

  const normalizedFormat = String(format || "prometheus").toLowerCase() === "openslo" ? "openslo" : "prometheus";
  const yaml =
    normalizedFormat === "openslo"
      ? formatOpenSloYaml({ serviceName: service.service_name, config, latencyObjectiveMs, minTrafficRequests })
      : formatPrometheusRulesYaml({ serviceName: service.service_name, config, latencyObjectiveMs, minTrafficRequests });

  const slug = sanitizeSlug(service.service_name);
  return {
    format: normalizedFormat,
    filename: `${slug}-${normalizedFormat === "openslo" ? "openslo" : "prometheus-rules"}.yaml`,
    service_id: service.id,
    service_name: service.service_name,
    objective: Number(config.objective),
    window_days: Number(config.window_days),
    latency_objective_ms: Number(latencyObjectiveMs),
    min_traffic_requests: Number(minTrafficRequests),
    tiers_count: config.ladder?.length || 0,
    yaml,
  };
}
