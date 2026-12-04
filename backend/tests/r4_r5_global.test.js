import test from "node:test";
import assert from "node:assert/strict";
import { resolveExactTarget } from "../adapters/simulatedClusterAdapter.js";
import { getMonitoredServices } from "../services/sloService.js";

test("Global R4/R5: Exact target resolution distinguishes service names from cluster resources", () => {
  assert.ok(resolveExactTarget("payments-pool") !== null);
  assert.ok(resolveExactTarget("gateway-edge") !== null);
  assert.ok(resolveExactTarget("kyc-service") !== null);
  assert.equal(resolveExactTarget("payments-api"), null);
  assert.equal(resolveExactTarget("fx-rates-service"), null);
  assert.equal(resolveExactTarget("fx-rates-cashe"), null);
});

test("Global R4/R5: Inventory check across all 7 monitored services", async () => {
  const services = await getMonitoredServices();
  assert.equal(services.length, 7);
  for (const svc of services) {
    const res = resolveExactTarget(svc.service_name);
    if (svc.service_name === "gateway-edge" || svc.service_name === "kyc-service") {
      assert.ok(res !== null, `${svc.service_name} should resolve to exact simulated resource`);
    } else {
      assert.equal(res, null, `${svc.service_name} has no direct simulated resource by service name`);
    }
  }
});
