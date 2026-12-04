import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { getCurrentOrderWindowCutoff, isOrderWindowOpen } from "../app/order-config.ts";

test("the configured order window closes exactly at the cutoff", () => {
  const previous = process.env.THREEBYRD_CUTOFF_OVERRIDE;
  process.env.THREEBYRD_CUTOFF_OVERRIDE = "2026-10-17T15:00:00";
  try {
    const cutoff = new Date("2026-10-17T19:00:00.000Z");
    const moments = [
      new Date(cutoff.getTime() - 31 * 60_000),
      new Date(cutoff.getTime() - 29 * 60_000),
      new Date(cutoff.getTime() - 60_000),
      new Date(cutoff.getTime() - 1_000),
      cutoff,
      new Date(cutoff.getTime() + 1_000),
      new Date(cutoff.getTime() + 30 * 60_000),
    ];

    assert.deepEqual(
      moments.map((now) => ({ cutoff: getCurrentOrderWindowCutoff(now).toISOString(), open: isOrderWindowOpen(now, cutoff) })),
      moments.map((_, index) => ({ cutoff: cutoff.toISOString(), open: index < 4 })),
    );
  } finally {
    if (previous === undefined) delete process.env.THREEBYRD_CUTOFF_OVERRIDE;
    else process.env.THREEBYRD_CUTOFF_OVERRIDE = previous;
  }
});

test("checkout route enforces the exact wall-clock cutoff without closing early", async () => {
  const source = await readFile(new URL("../app/api/checkout/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /secondsUntilCutoff|30 \* 60|closing soon|Checkout must be started/);
  assert.match(source, /const cutoff = getCurrentOrderWindowCutoff\(new Date\(\)\);/);
  assert.match(source, /if \(!isOrderWindowOpen\(new Date\(\), cutoff\)\)/);
});

test("webhook route does not reject paid sessions because the wall clock passed cutoff", async () => {
  const source = await readFile(new URL("../app/api/webhooks/stripe/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /outside the order window|session\.created\s*>=|session\.expires_at\s*>/);
  assert.match(source, /missing a valid fulfillment window/);
});
