import assert from "node:assert/strict";
import test from "node:test";
import {
  CART_PRICING_TIERS,
  formatCompactMoney,
  getNextPricingTier,
  getNextOrderCutoff,
  getOrderCapacityWindowKey,
  getNextFridayCutoffAfter,
  getDeliveryDayForCutoff,
  getCartPricingTier,
  getProduct,
  ORDERS_OPEN,
  priceRangeFor,
  quoteOrder,
} from "../app/order-config.ts";

function quote(...items) {
  return quoteOrder(items.map(([productId, quantity]) => ({ productId, quantity })));
}

test("blocks one and two boxes, and allows a mixed three-box order", () => {
  assert.equal(ORDERS_OPEN, false);
  assert.equal(quote(["big-chicken", 1]).isValid, false);
  assert.match(quote(["big-chicken", 2]).errors[0], /Add 1 more box/);
  const mixed = quote(["big-chicken", 1], ["little-chicken", 1], ["big-beef", 1]);
  assert.equal(mixed.isValid, true);
  assert.equal(mixed.subtotalCents, 2900);
});

test("applies the cart-wide pricing tier at every boundary", () => {
  assert.equal(quote(["big-chicken", 4]).subtotalCents, 4000);
  assert.equal(quote(["big-chicken", 5]).subtotalCents, 4500);
  assert.equal(quote(["big-chicken", 9]).subtotalCents, 8100);
  assert.equal(quote(["big-chicken", 10]).subtotalCents, 8500);
  assert.equal(quote(["big-chicken", 19]).subtotalCents, 16150);
  assert.equal(quote(["big-chicken", 20]).subtotalCents, 17000);
  assert.equal(quote(["big-chicken", 21]).subtotalCents, 17850);
  assert.equal(quote(["little-chicken", 5]).subtotalCents, 3500);
  assert.equal(quote(["little-chicken", 10]).subtotalCents, 7000);
  assert.equal(quote(["little-chicken", 20]).subtotalCents, 14000);
  assert.equal(quote(["big-beef", 5]).subtotalCents, 5000);
  assert.equal(quote(["big-beef", 10]).subtotalCents, 9500);
  assert.equal(quote(["big-beef", 20]).subtotalCents, 19000);
  assert.equal(quote(["little-beef", 3]).subtotalCents, 2700);
  assert.equal(quote(["little-beef", 5]).subtotalCents, 4000);
  assert.equal(quote(["little-beef", 10]).subtotalCents, 8000);
  assert.equal(quote(["little-beef", 20]).subtotalCents, 16000);
  assert.equal(getCartPricingTier(2), undefined);
  assert.equal(getCartPricingTier(3), "3-4");
  assert.equal(getCartPricingTier(4), "3-4");
  assert.equal(getCartPricingTier(5), "5-9");
  assert.equal(getCartPricingTier(9), "5-9");
  assert.equal(getCartPricingTier(10), "10+");
  assert.equal(getCartPricingTier(19), "10+");
  assert.equal(getCartPricingTier(20), "10+");
  assert.equal(getCartPricingTier(21), "10+");
});

test("applies one tier to mixed-product carts", () => {
  const mixed = quote(["big-chicken", 3], ["big-beef", 2]);
  assert.equal(mixed.pricingTier, "5-9");
  assert.deepEqual(mixed.lines.map(({ productId, unitAmountCents, amountCents }) => ({ productId, unitAmountCents, amountCents })), [
    { productId: "big-chicken", unitAmountCents: 900, amountCents: 2700 },
    { productId: "big-beef", unitAmountCents: 1000, amountCents: 2000 },
  ]);
  assert.equal(mixed.subtotalCents, 4700);
});

test("cup products count as meals and use their own tier prices", () => {
  assert.equal(getProduct("chicken-cup")?.servingSize, "8 oz");
  assert.equal(getProduct("beef-cup")?.servingSize, "6.5 oz");
  assert.equal(quote(["chicken-cup", 3]).isValid, true);
  assert.equal(quote(["chicken-cup", 3]).subtotalCents, 2100);
  assert.equal(quote(["beef-cup", 3]).subtotalCents, 2400);
  assert.equal(quote(["chicken-cup", 5]).subtotalCents, 3000);
  assert.equal(quote(["beef-cup", 5]).subtotalCents, 3500);
  assert.equal(quote(["chicken-cup", 10]).subtotalCents, 5500);
  assert.equal(quote(["beef-cup", 10]).subtotalCents, 6500);
  assert.equal(quote(["big-chicken", 2], ["chicken-cup", 1]).isValid, true);
  const mixed = quote(["big-chicken", 2], ["beef-cup", 3]);
  assert.equal(mixed.pricingTier, "5-9");
  assert.equal(mixed.subtotalCents, 1800 + 2100);
  const saucedCup = quoteOrder([{ productId: "chicken-cup", quantity: 3, sauceId: "bbq" }]);
  assert.equal(saucedCup.isValid, true);
  assert.equal(saucedCup.subtotalCents, 2400);
});

test("prices sauce choices independently for each meal unit", () => {
  const mixedSauces = quoteOrder([
    { productId: "big-chicken", quantity: 1, sauceId: "no-sauce" },
    { productId: "big-chicken", quantity: 1, sauceId: "franks-redhot" },
    { productId: "big-chicken", quantity: 1, sauceId: "bbq" },
  ]);

  assert.equal(mixedSauces.isValid, true);
  assert.equal(mixedSauces.totalBoxes, 3);
  assert.equal(mixedSauces.subtotalCents, 3200);
  assert.deepEqual(mixedSauces.lines.map(({ productId, sauceId, quantity, unitAmountCents, amountCents }) => ({
    productId,
    sauceId,
    quantity,
    unitAmountCents,
    amountCents,
  })), [
    { productId: "big-chicken", sauceId: "no-sauce", quantity: 1, unitAmountCents: 1000, amountCents: 1000 },
    { productId: "big-chicken", sauceId: "franks-redhot", quantity: 1, unitAmountCents: 1100, amountCents: 1100 },
    { productId: "big-chicken", sauceId: "bbq", quantity: 1, unitAmountCents: 1100, amountCents: 1100 },
  ]);
});

test("rejects unknown sauce identifiers and ignores client price fields", () => {
  assert.equal(quoteOrder([{ productId: "big-chicken", quantity: 3, sauceId: "secret-sauce" }]).isValid, false);
  const manipulated = quoteOrder([{ productId: "big-chicken", quantity: 3, sauceId: "bbq", unitAmountCents: 1 }]);
  assert.equal(manipulated.subtotalCents, 3300);
});

test("keeps the canonical matrix and all four purchasable product details", () => {
  assert.deepEqual(CART_PRICING_TIERS["3-4"].prices, {
    "big-chicken": 1000,
    "little-chicken": 800,
    "big-beef": 1100,
    "little-beef": 900,
    "chicken-cup": 700,
    "beef-cup": 800,
  });
  assert.deepEqual(CART_PRICING_TIERS["5-9"].prices, {
    "big-chicken": 900,
    "little-chicken": 700,
    "big-beef": 1000,
    "little-beef": 800,
    "chicken-cup": 600,
    "beef-cup": 700,
  });
  assert.deepEqual(CART_PRICING_TIERS["10+"].prices, {
    "big-chicken": 850,
    "little-chicken": 700,
    "big-beef": 950,
    "little-beef": 800,
    "chicken-cup": 550,
    "beef-cup": 650,
  });

  const littleBeef = getProduct("little-beef");
  assert.equal(littleBeef?.purchasable, true);
  assert.deepEqual({
    calories: littleBeef?.calories,
    proteinGrams: littleBeef?.proteinGrams,
    carbs: littleBeef?.carbs,
    fat: littleBeef?.fat,
  }, { calories: "785", proteinGrams: "46g", carbs: "83g", fat: "41g" });
  assert.deepEqual({
    calories: getProduct("big-beef")?.calories,
    proteinGrams: getProduct("big-beef")?.proteinGrams,
    carbs: getProduct("big-beef")?.carbs,
    fat: getProduct("big-beef")?.fat,
  }, { calories: "1115", proteinGrams: "70g", carbs: "114g", fat: "41g" });
  assert.equal(quote(["little-beef", 3]).isValid, true);
  assert.equal(quote(["little-beef", 3]).subtotalCents, 2700);
  assert.deepEqual(priceRangeFor(getProduct("little-chicken")), { highestCents: 800, lowestCents: 700 });
  assert.deepEqual(priceRangeFor(littleBeef), { highestCents: 900, lowestCents: 800 });
  assert.equal(formatCompactMoney(900), "$9");
  assert.equal(formatCompactMoney(700), "$7");
});

test("derives next-tier messaging from the canonical tier definitions", () => {
  assert.deepEqual(getNextPricingTier(0), { tier: "3-4", mealsUntil: 3 });
  assert.deepEqual(getNextPricingTier(3), { tier: "5-9", mealsUntil: 2 });
  assert.deepEqual(getNextPricingTier(7), { tier: "10+", mealsUntil: 3 });
  assert.deepEqual(getNextPricingTier(9), { tier: "10+", mealsUntil: 1 });
  assert.equal(getNextPricingTier(10), undefined);
  assert.equal(getNextPricingTier(20), undefined);
});

test("rejects invalid and malformed cart items", () => {

  assert.equal(quote(["not-a-product", 3]).isValid, false);
  assert.equal(quote(["big-chicken", 0]).isValid, false);
  assert.equal(quote(["big-chicken", -1]).isValid, false);
  assert.equal(quote(["big-chicken", 1.5]).isValid, false);
  assert.equal(quoteOrder([{ productId: "big-chicken", quantity: 3, price: 1 }, { productId: "big-beef", quantity: "2" }]).isValid, false);
  const manipulated = quoteOrder([{ productId: "big-chicken", quantity: 5, unitAmountCents: 1, subtotalCents: 1 }]);
  assert.equal(manipulated.subtotalCents, 4500);
});

test("Fall break override holds every order until Sunday October 18", () => {
  const previous = process.env.THREEBYRD_CUTOFF_OVERRIDE;
  process.env.THREEBYRD_CUTOFF_OVERRIDE = "2026-10-17T15:00:00";
  try {
    for (const [now, expected, delivery] of [
      ["2026-10-05T12:00:00Z", "2026-10-17T19:00:00.000Z", "Sunday, October 18"],
      ["2026-10-09T18:59:59Z", "2026-10-17T19:00:00.000Z", "Sunday, October 18"],
      ["2026-10-10T12:00:00Z", "2026-10-17T19:00:00.000Z", "Sunday, October 18"],
      ["2026-10-16T12:00:00Z", "2026-10-17T19:00:00.000Z", "Sunday, October 18"],
      ["2026-10-17T18:59:59Z", "2026-10-17T19:00:00.000Z", "Sunday, October 18"],
      ["2026-10-17T19:00:00Z", "2026-10-23T19:00:00.000Z", "Saturday, October 24"],
      ["2026-10-17T19:00:01Z", "2026-10-23T19:00:00.000Z", "Saturday, October 24"],
      ["2026-10-23T18:59:59Z", "2026-10-23T19:00:00.000Z", "Saturday, October 24"],
      ["2026-10-23T19:00:00Z", "2026-10-30T19:00:00.000Z", "Saturday, October 31"],
    ]) {
      const cutoff = getNextOrderCutoff(new Date(now));
      assert.equal(cutoff.toISOString(), expected);
      assert.equal(getOrderCapacityWindowKey(cutoff), expected.slice(0, 10));
      assert.equal(getDeliveryDayForCutoff(cutoff), delivery);
    }
  } finally {
    if (previous === undefined) delete process.env.THREEBYRD_CUTOFF_OVERRIDE;
    else process.env.THREEBYRD_CUTOFF_OVERRIDE = previous;
  }
});

test("Friday wall time and next-day delivery survive both DST transitions and year rollover", () => {
  for (const [now, expected, delivery] of [
    ["2026-03-06T19:59:59Z", "2026-03-06T20:00:00.000Z", "Saturday, March 7"],
    ["2026-03-06T20:00:00Z", "2026-03-13T19:00:00.000Z", "Saturday, March 14"],
    ["2026-10-30T18:59:59Z", "2026-10-30T19:00:00.000Z", "Saturday, October 31"],
    ["2026-10-30T19:00:00Z", "2026-11-06T20:00:00.000Z", "Saturday, November 7"],
    ["2026-12-31T23:00:00Z", "2027-01-01T20:00:00.000Z", "Saturday, January 2"],
  ]) {
    const cutoff = getNextFridayCutoffAfter(new Date(now));
    assert.equal(cutoff.toISOString(), expected);
    assert.equal(getDeliveryDayForCutoff(cutoff), delivery);
  }
});

test("uses the one-time Saturday 3 PM cutoff and resumes Friday scheduling afterward", () => {
  const previous = process.env.THREEBYRD_CUTOFF_OVERRIDE;
  process.env.THREEBYRD_CUTOFF_OVERRIDE = "2026-10-17T15:00:00";
  try {
    assert.equal(getNextOrderCutoff(new Date("2026-10-17T18:59:59Z")).toISOString(), "2026-10-17T19:00:00.000Z");
    assert.equal(getNextOrderCutoff(new Date("2026-10-17T19:00:00Z")).toISOString(), "2026-10-23T19:00:00.000Z");
  } finally {
    if (previous === undefined) delete process.env.THREEBYRD_CUTOFF_OVERRIDE;
    else process.env.THREEBYRD_CUTOFF_OVERRIDE = previous;
  }
});
