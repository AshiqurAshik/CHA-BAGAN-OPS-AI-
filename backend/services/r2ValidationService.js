/**
 * Deterministic backend validation of Gemini's proposed attribution.
 * Never trusts Gemini's confidence score; verifies evidence IDs, config fields, and mechanism support.
 */
export function validateAttribution(aiResult, evidence, mechanismResult, candidates) {
  const failures = [];

  if (!aiResult || typeof aiResult !== "object") {
    return { status: "NEEDS_REVIEW", valid: false, reasons: ["Missing or invalid AI response"] };
  }

  const validDecisions = new Set(["ATTRIBUTED", "NEEDS_REVIEW"]);
  if (!validDecisions.has(aiResult.decision)) {
    failures.push(`Invalid decision value: ${aiResult.decision}`);
  }

  // Build set of all real evidence IDs from the retrieved package
  const validIds = new Set([
    ...(evidence.metrics || []).map((m) => m.id),
    ...(evidence.logs || []).map((l) => l.id),
    ...(evidence.traces || []).map((t) => t.id),
    ...(evidence.config_revisions || []).map((c) => c.id),
  ]);

  const supportingIds = Array.isArray(aiResult.supporting_evidence_ids)
    ? aiResult.supporting_evidence_ids
    : [];

  if (supportingIds.length === 0) {
    failures.push("No supporting_evidence_ids provided");
  } else {
    const unknownIds = supportingIds.filter((id) => !validIds.has(id));
    if (unknownIds.length > 0) {
      failures.push(`Invalid/invented evidence IDs: ${unknownIds.join(", ")}`);
    }
  }

  if (evidence.missing_evidence && evidence.missing_evidence.length > 0) {
    failures.push(`Missing telemetry: ${evidence.missing_evidence.join(", ")}`);
  }

  // Verify failure mechanism is supported by deterministic classifier
  if (!aiResult.failure_mechanism || aiResult.failure_mechanism !== mechanismResult.mechanism) {
    failures.push(
      `Failure mechanism '${aiResult.failure_mechanism}' is not deterministically supported (detected: '${mechanismResult.mechanism || "none"}')`
    );
  }

  // Verify candidate_change matches an actual stored config_revision if provided
  const cc = aiResult.candidate_change;
  if (cc && cc.object_name) {
    const match = (evidence.config_revisions || []).find(
      (rev) =>
        rev.object_kind === cc.object_kind &&
        rev.object_name === cc.object_name &&
        rev.field === cc.field &&
        String(rev.previous_value) === String(cc.previous_value) &&
        String(rev.current_value) === String(cc.current_value) &&
        (!cc.commit_sha || rev.commit_sha === cc.commit_sha)
    );
    if (!match) {
      failures.push("Proposed candidate_change does not match any stored config_revision record");
    } else {
      const candidateMeta = candidates.find((c) => c.id === match.id);
      if (candidateMeta && !candidateMeta.temporal_valid) {
        failures.push("Proposed candidate_change was committed after incident detection");
      }
    }
  }

  const valid = failures.length === 0 && aiResult.decision === "ATTRIBUTED";
  return {
    status: valid ? "ATTRIBUTED" : "NEEDS_REVIEW",
    valid,
    reasons: failures,
  };
}
