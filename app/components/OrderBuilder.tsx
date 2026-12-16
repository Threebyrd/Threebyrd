"use client";

import OrderMinimum from "./OrderMinimum";
import Image from "next/image";
import { WEEKLY_SANDBOX_ENABLED, WEEKLY_PRODUCTION_ORIGIN } from "./WeeklyPlanMode";
import { splitWelcomeCart } from "../subscriptions/welcome-cart";
import { quoteWeeklyPlan } from "../subscriptions/quote";
import { useSearchParams } from "next/navigation";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Countdown from "./Countdown";
import DeliveryAddressForm, { type DeliveryCheckState } from "./DeliveryAddressForm";
import MacroSnapshot from "./MacroSnapshot";
import { requestDeliveryEligibility } from "../delivery-client";
import { EMPTY_DELIVERY_ADDRESS, type DeliveryAddressField, type DeliveryAddressFields } from "../delivery-address";
import { normalizeRecipientName } from "../recipient-name";
import { withBasePath } from "../site-paths";
import type { SmsReminderDecision } from "../reminder-consent";
import {
  CART_PRICING_TIER_ORDER,
  formatCompactMoney,
  formatMoney,
  formatPricingTier,
  MINIMUM_BOXES,
  WEEKLY_MINIMUM_PROMOTION,
  ORDERS_OPEN,
  priceRangeFor,
  products,
  quoteOrder,
  SAUCE_OPTIONS,
  unitAmountAtTier,
  type SauceId,
  type ProductId,
} from "../order-config";

type OrderBuilderProps = {
  initialCutoffIso: string;
  checkoutMessage?: string;
};

const checkoutApiOrigin = (process.env.NEXT_PUBLIC_CHECKOUT_API_ORIGIN ?? "").trim().replace(/\/$/, "");
const checkoutApiUrl = `${checkoutApiOrigin}/api/checkout`;
const deliveryEligibilityApiUrl = `${checkoutApiOrigin}/api/delivery-eligibility`;

type MealSelection = {
  id: string;
  productId: ProductId;
  sauceId: SauceId;
};

const CART_STORAGE_KEY = "threebyrd-cart-v1";

export default function OrderBuilder({ initialCutoffIso, checkoutMessage }: OrderBuilderProps) {
  const searchParams = useSearchParams();
  const [mealSelections, setMealSelections] = useState<MealSelection[]>([]);
  const [saucePickerMealId, setSaucePickerMealId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState(() => (
    checkoutMessage ?? (searchParams.get("checkout") === "canceled"
      ? "Checkout was canceled. Your order is still here whenever you are ready."
      : "")
  ));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [smsReminderDecision, setSmsReminderDecision] = useState<SmsReminderDecision>("no");
  const [smsMarketingDecision, setSmsMarketingDecision] = useState<SmsReminderDecision>("no");
  const [lastInteractedProductId, setLastInteractedProductId] = useState<ProductId | null>(null);
  const [recipientName, setRecipientName] = useState("");
  const [deliveryAddress, setDeliveryAddress] = useState<DeliveryAddressFields>(EMPTY_DELIVERY_ADDRESS);
  const [deliveryCheckState, setDeliveryCheckState] = useState<DeliveryCheckState>("idle");
  const [deliveryMessage, setDeliveryMessage] = useState("Check your address before checkout.");
  const [deliveryDriveMinutes, setDeliveryDriveMinutes] = useState<number | null>(null);
  const [checkedDeliveryAddressKey, setCheckedDeliveryAddressKey] = useState<string | null>(null);
  const deliveryCheckRequestRef = useRef(0);
  const mealSelectionIdRef = useRef(0);
  const orderSummaryRef = useRef<HTMLElement>(null);
  const productGridRef = useRef<HTMLDivElement>(null);
  const [welcomeEligible, setWelcomeEligible] = useState(true);
  const [weeklyMode, setWeeklyMode] = useState(false);
  const [weeklyCutoff, setWeeklyCutoff] = useState<string | null>(null);
  const [orderWindowOpen, setOrderWindowOpen] = useState(() => Date.now() < Date.parse(initialCutoffIso));
  const [cartHydrated, setCartHydrated] = useState(false);
  useEffect(() => {
    const update = () => setOrderWindowOpen(Date.now() < Date.parse(initialCutoffIso));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [initialCutoffIso]);
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(CART_STORAGE_KEY) ?? "null");
      if (!Array.isArray(saved)) return;
      const restored: MealSelection[] = [];
      for (const item of saved) {
        if (!item || !products.some((product) => product.id === item.productId && product.purchasable)) continue;
        if (!SAUCE_OPTIONS.some((sauce) => sauce.id === item.sauceId)) continue;
        const quantity = Number.isInteger(item.quantity) ? Math.min(Math.max(item.quantity, 0), 99) : 0;
        for (let n = 0; n < quantity; n++) restored.push({ id: `restored-cart-${restored.length}`, productId: item.productId, sauceId: item.sauceId });
      }
      setMealSelections(restored);
    } catch {
      window.localStorage.removeItem(CART_STORAGE_KEY);
    }
    setCartHydrated(true);
  }, []);
  useEffect(() => {
    if (!cartHydrated) return;
    const grouped = new Map<string, { productId: ProductId; sauceId: SauceId; quantity: number }>();
    for (const { productId, sauceId } of mealSelections) {
      const key = `${productId}:${sauceId}`;
      const current = grouped.get(key);
      grouped.set(key, { productId, sauceId, quantity: (current?.quantity ?? 0) + 1 });
    }
    try {
      if (grouped.size) window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify([...grouped.values()]));
      else window.localStorage.removeItem(CART_STORAGE_KEY);
    } catch { /* Storage may be unavailable; checkout still works. */ }
  }, [mealSelections, cartHydrated]);
  useEffect(() => {
    if (!WEEKLY_SANDBOX_ENABLED) return;
    const listener = (event: Event) => { const detail = (event as CustomEvent).detail; setWeeklyMode(detail.weekly === true); setWelcomeEligible(detail.welcomeEligible !== false); setWeeklyCutoff(typeof detail.cutoff === "string" ? detail.cutoff : null); };
    let restoreFrame = 0;
    if (new URLSearchParams(window.location.search).get("edit") === "1") {
      restoreFrame = requestAnimationFrame(() => {
      try {
        const draft = JSON.parse(localStorage.getItem("weeklyDraft") ?? "null");
        const cart = Array.isArray(draft?.cart) ? draft.cart : [];
        if (quoteOrder(cart).isValid) {
          const restored: MealSelection[] = [];
          for (const item of cart) for (let n = 0; n < item.quantity; n++) restored.push({ id: `restored-${restored.length}`, productId: item.productId, sauceId: item.sauceId ?? "no-sauce" });
          if (draft.welcome && products.some((product) => product.id === draft.welcome.productId && product.purchasable) && SAUCE_OPTIONS.some((sauce) => sauce.id === draft.welcome.sauceId)) restored.push({ id: "restored-gift", productId: draft.welcome.productId, sauceId: draft.welcome.sauceId });
          setMealSelections(restored);
        }
      } catch { /* An invalid local draft must not affect ordinary checkout. */ }
      });
    }
    window.addEventListener("threebyrd-order-mode", listener);
    return () => { cancelAnimationFrame(restoreFrame); window.removeEventListener("threebyrd-order-mode", listener); };
  }, []);
  const standardQuote = useMemo(
    () => quoteOrder(mealSelections.map(({ productId, sauceId }) => ({ productId, quantity: 1, sauceId }))),
    [mealSelections],
  );
  const welcomeCart = splitWelcomeCart(mealSelections, weeklyMode && welcomeEligible, "restored-gift");
  const weeklyPricing = quoteWeeklyPlan(welcomeCart.paid.map(({ productId, sauceId }) => ({ productId, sauceId, quantity: 1 })), welcomeCart.gift ? { productId: welcomeCart.gift.productId, sauceId: welcomeCart.gift.sauceId } : null);
  const quote = weeklyMode ? { ...standardQuote, lines: weeklyPricing.paidLines, subtotalCents: weeklyPricing.subtotalBeforeTaxCents, totalBoxes: weeklyPricing.paidMealCount, pricingTier: weeklyPricing.pricingTier, isValid: weeklyPricing.isValid, errors: weeklyPricing.errors } : standardQuote;
  const saucePickerMeal = saucePickerMealId
    ? mealSelections.find((selection) => selection.id === saucePickerMealId) ?? null
    : null;
  const deliveryAddressKey = JSON.stringify(deliveryAddress);
  const deliveryEligible = deliveryCheckState === "eligible" && deliveryAddressKey === checkedDeliveryAddressKey;
  const recipientNameIsValid = normalizeRecipientName(recipientName) !== null;
  const pricingMilestones = [
    { value: WEEKLY_MINIMUM_PROMOTION ? 1 : 3, displayValue: 3, label: "Standard pricing" },
    { value: 5, displayValue: 5, label: "Lower prices" },
    { value: 10, displayValue: 10, label: "Best prices" },
  ];
  const cupCount = quote.lines.reduce((total, line) => total + (products.find((product) => product.id === line.productId)?.size === "Cup" ? line.quantity : 0), 0);
  const boxCount = quote.totalBoxes - cupCount;
  const meetsMinimum = weeklyMode ? quote.totalBoxes >= MINIMUM_BOXES : WEEKLY_MINIMUM_PROMOTION ? boxCount >= 1 || cupCount >= 2 : quote.totalBoxes >= MINIMUM_BOXES;
  const mealsToMinimum = Math.max((WEEKLY_MINIMUM_PROMOTION && !weeklyMode ? 2 : MINIMUM_BOXES) - quote.totalBoxes, 0);
  const funnelCopy = {
    current: <OrderMinimum />,
    prompt: !meetsMinimum ? WEEKLY_MINIMUM_PROMOTION && !weeklyMode ? "Choose 1 box or 2 cups" : `${mealsToMinimum} to go` : "Minimum reached",
    target: "",
  };
  const mobileCartHint = !meetsMinimum
    ? WEEKLY_MINIMUM_PROMOTION && !weeklyMode ? "Choose 1 box or 2 cups" : `${mealsToMinimum} to go`
    : "Minimum reached";

  function scrollToSummary() {
    const summary = orderSummaryRef.current;
    if (!summary) return;
    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    summary.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
  }

  function scrollToProducts() {
    const grid = productGridRef.current;
    if (!grid) return;
    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    grid.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "center" });
  }

  function quantityForProduct(productId: ProductId): number {
    return mealSelections.filter((selection) => selection.productId === productId).length;
  }

  function addMeal(productId: ProductId) {
    if (quantityForProduct(productId) >= 99) return;
    const id = `meal-${++mealSelectionIdRef.current}`;
    setMealSelections((current) => [...current, { id, productId, sauceId: "no-sauce" }]);
    if (products.find((product) => product.id === productId)?.supportsSauce !== false) setSaucePickerMealId(id);
    setLastInteractedProductId(productId);
    setStatusMessage("");
  }

  function removeMeal(productId: ProductId) {
    const lastMatching = [...mealSelections].reverse().find((selection) => selection.productId === productId);
    if (!lastMatching) return;
    setMealSelections((current) => current.filter((selection) => selection.id !== lastMatching.id));
    if (saucePickerMealId === lastMatching.id) setSaucePickerMealId(null);
    setLastInteractedProductId(productId);
    setStatusMessage("");
  }

  function selectSauce(sauceId: SauceId) {
    if (!saucePickerMealId) return;
    setMealSelections((current) => current.map((selection) => (
      selection.id === saucePickerMealId ? { ...selection, sauceId } : selection
    )));
    setSaucePickerMealId(null);
  }

  function quoteLineForSelection(selection: MealSelection) {
    return quote.lines.find((line) => line.productId === selection.productId && line.sauceId === selection.sauceId);
  }

  function handleDeliveryAddressChange(field: DeliveryAddressField, value: string) {
    deliveryCheckRequestRef.current += 1;
    setDeliveryAddress((current) => ({ ...current, [field]: value }));
    setCheckedDeliveryAddressKey(null);
    setDeliveryCheckState("idle");
    setDeliveryDriveMinutes(null);
    setDeliveryMessage("Check your address before checkout.");
  }

  async function checkDeliveryAddress() {
    const requestId = ++deliveryCheckRequestRef.current;
    const requestAddress = { ...deliveryAddress };
    const requestAddressKey = JSON.stringify(requestAddress);
    setDeliveryCheckState("checking");
    setDeliveryMessage("");
    setDeliveryDriveMinutes(null);

    try {
      const { body, ok, status } = await requestDeliveryEligibility(deliveryEligibilityApiUrl, requestAddress);
      if (requestId !== deliveryCheckRequestRef.current) return;
      if (!ok || typeof body.normalizedAddress !== "string") {
        setDeliveryCheckState(status === 503 ? "unavailable" : "ineligible");
        setDeliveryMessage(typeof body.error === "string" ? body.error : "We could not verify that delivery address.");
        return;
      }

      setCheckedDeliveryAddressKey(requestAddressKey);
      setDeliveryDriveMinutes(typeof body.driveMinutes === "number" ? body.driveMinutes : null);
      setDeliveryCheckState("eligible");
      setDeliveryMessage("");
    } catch {
      if (requestId !== deliveryCheckRequestRef.current) return;
      setDeliveryCheckState("unavailable");
      setDeliveryMessage("We couldn’t connect to the delivery checker. Check your connection or try another network, then try again.");
    }
  }

  async function handleCheckout() {
    if (!ORDERS_OPEN || !orderWindowOpen) {
      setStatusMessage(!ORDERS_OPEN ? "Orders are currently paused. Please check back soon." : "This week's order window closed at 5:00 PM Eastern.");
      return;
    }

    if (!quote.isValid) {
      setStatusMessage(quote.errors[0] ?? "Add meals to continue.");
      return;
    }

    if (weeklyMode) {
      // Meal preferences only: no address or other personal data in local storage.
      const grouped = new Map<string, { productId: ProductId; sauceId: SauceId; quantity: number }>();
      for (const { productId, sauceId } of welcomeCart.paid) {
        const key = `${productId}:${sauceId}`;
        grouped.set(key, { productId, sauceId, quantity: (grouped.get(key)?.quantity ?? 0) + 1 });
      }
      localStorage.setItem("weeklyDraft", JSON.stringify({ cart: [...grouped.values()], ...(welcomeCart.gift ? { welcome: { productId: welcomeCart.gift.productId, sauceId: welcomeCart.gift.sauceId } } : {}) }));
      window.location.assign(WEEKLY_PRODUCTION_ORIGIN ? `${WEEKLY_PRODUCTION_ORIGIN}/weekly-signup#draft=${encodeURIComponent(localStorage.getItem("weeklyDraft") ?? "null")}` : "/weekly-signup");
      return;
    }

    const normalizedRecipientName = normalizeRecipientName(recipientName);
    if (!normalizedRecipientName) {
      setStatusMessage("Enter a name for delivery and receipt before checkout.");
      return;
    }

    if (!deliveryEligible) {
      setStatusMessage("Check your Ithaca delivery address before checkout.");
      return;
    }

    setIsSubmitting(true);
    setStatusMessage("");

    try {
      const response = await fetch(checkoutApiUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          items: mealSelections.map(({ productId, sauceId }) => ({ productId, quantity: 1, sauceId })),
          recipientName: normalizedRecipientName,
          deliveryAddress,
          smsReminderDecision,
          smsMarketingDecision,
        }),
      });
      const body = await response.json().catch(() => ({})) as { error?: unknown; url?: unknown };
      if (!response.ok) {
        throw new Error(typeof body.error === "string" ? body.error : "Checkout is temporarily unavailable.");
      }
      if (typeof body.url !== "string") {
        throw new Error("Checkout did not return a destination. Please try again.");
      }
      window.location.assign(body.url);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "Something went wrong. Please try again.");
      setIsSubmitting(false);
    }
  }

  return (
    <section id="order" className="orderSection" aria-labelledby="order-title">
      <div className="sectionShell">
        <div className="orderIntro">
          <div>
            <p className="sectionLabel">Build your order</p>
            <h2 className="majorHeading" id="order-title">Pick your<br /><em>meals.</em></h2>
          </div>
        </div>

        {!ORDERS_OPEN && (
          <div className="orderPauseNotice" role="status">
            <strong>Orders are currently paused.</strong>
            <span>You can still browse the menu. Check back soon for the next order window.</span>
          </div>
        )}

        <div className="orderFunnel" aria-label="Pricing milestones">
          <div className="orderFunnelHeader">
            <strong>{funnelCopy.current}</strong>
            {funnelCopy.prompt && <span>{funnelCopy.prompt} {funnelCopy.target}</span>}
          </div>
          <div className="orderFunnelMilestones">
            {pricingMilestones.map((milestone) => {
              const complete = milestone.value === 1 ? meetsMinimum : quote.totalBoxes >= milestone.value;
              const next = !complete && pricingMilestones.find((item) => quote.totalBoxes < item.value)?.value === milestone.value;
              return (
                <div className={`funnelMilestone${milestone.value === 5 ? " funnelMilestoneGold" : ""}${complete ? " isComplete" : ""}${next ? " isNext" : ""}`} key={milestone.value}>
                  <strong>{milestone.displayValue}</strong>
                  <span>{milestone.label}</span>
                </div>
              );
            })}
          </div>
        </div>

        {quote.totalBoxes > 0 && (
          <button
            className="mobileCartControl"
            type="button"
            onClick={scrollToSummary}
            aria-label={`Review your order: ${quote.totalBoxes} ${quote.totalBoxes === 1 ? "meal" : "meals"}, ${formatMoney(quote.subtotalCents)}`}
          >
            <span className="mobileCartIcon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M4 5h2l1.4 9.1a2 2 0 0 0 2 1.7h7.8a2 2 0 0 0 1.9-1.4L21 8H7" /><circle cx="10" cy="19" r="1" /><circle cx="18" cy="19" r="1" /></svg>
            </span>
            <span className="mobileCartDetails"><strong>{quote.totalBoxes} {quote.totalBoxes === 1 ? "meal" : "meals"} · {formatMoney(quote.subtotalCents)}</strong><small>{mobileCartHint}</small></span>
            <span className="mobileCartArrow" aria-hidden="true">↓</span>
          </button>
        )}

        <div className="orderLayout">
          <div className="productColumn">
              <div className="productGrid" aria-label="Available meals" ref={productGridRef}>
              {products.map((product) => {
                const quantity = quantityForProduct(product.id);
                const disabled = !product.purchasable;
                const priceRange = priceRangeFor(product);
                return (
                  <Fragment key={product.id}>
                    <article className={`productCard productCard${product.protein} productCard-${product.id}${disabled ? " isComingSoon" : ""}`}>
                      <div className="productPhoto">
                        <Image src={product.image} alt={product.alt} width={1800} height={1200} sizes="(max-width: 720px) 100vw, 25vw" />
                        {disabled && <span className="comingSoonBadge">Coming soon</span>}
                      </div>
                      <div className="productCardBody">
                        <div className="productHeading">
                          <div>
                            <h3>{product.name}</h3>
                            {product.servingLabel && <p className="productServingLabel">{product.servingLabel}</p>}
                          </div>
                          {priceRange ? (
                            <div className="productPriceRange" aria-label={`${product.name}: ${formatCompactMoney(priceRange.highestCents)} to ${formatCompactMoney(priceRange.lowestCents)} per meal based on total order size`}>
                              <strong>{formatCompactMoney(priceRange.highestCents)} → {formatCompactMoney(priceRange.lowestCents)}</strong>
                              <span>/ meal</span>
                              <small>based on total order size</small>
                            </div>
                          ) : <strong>—</strong>}
                        </div>
                        <MacroSnapshot product={product} />
                        {disabled ? (
                          <p className="productAvailability">Not available for purchase yet.</p>
                        ) : (
                          <div className="quantityControl" aria-label={`Quantity for ${product.name}`}>
                            <button type="button" aria-label={`Remove one ${product.name}`} onClick={() => removeMeal(product.id)} disabled={quantity === 0}>−</button>
                            <output aria-live="polite">{quantity}</output>
                            <button type="button" aria-label={`Add one ${product.name}`} onClick={() => addMeal(product.id)} disabled={quantity >= 99}>+</button>
                          </div>
                        )}
                      </div>
                    </article>
                    {lastInteractedProductId === product.id && quote.totalBoxes > 0 && (
                      <div className="mobileCartProgress" role="status" aria-live="polite">
                        <strong>{funnelCopy.current}</strong>
                        {funnelCopy.prompt && <span>{funnelCopy.prompt} {funnelCopy.target}</span>}
                        {meetsMinimum && ORDERS_OPEN && orderWindowOpen && (
                          <button type="button" onClick={scrollToSummary}>Review &amp; checkout <span aria-hidden="true">→</span></button>
                        )}
                        {meetsMinimum && (!ORDERS_OPEN || !orderWindowOpen) && <span>{!ORDERS_OPEN ? "Orders are currently paused. Check back soon." : "Orders closed at 5:00 PM Eastern."}</span>}
                        {quote.totalBoxes > 0 && !meetsMinimum && <button type="button" onClick={scrollToProducts}>Keep building <span aria-hidden="true">↓</span></button>}
                      </div>
                    )}
                  </Fragment>
                );
              })}
            </div>

            <section className="pricingExplainer" aria-labelledby="pricing-explainer-title">
              <p className="sectionLabel">Cart-wide pricing</p>
              <h3 id="pricing-explainer-title">More meals = lower prices.</h3>
              <p className="pricingIntro">One cart. One tier. Mix and match freely.</p>
              <ol className="pricingSteps" aria-label="Cart pricing milestones">
                <li><strong>3 meals</strong><span>start here</span></li>
                <li><strong>5 meals</strong><span>lower prices</span></li>
                <li><strong>10 meals</strong><span>best prices</span></li>
                <li><strong>20+</strong><span><a href="mailto:thor@threebyrd.com?subject=20%2B%20Meal%20Custom%20Pricing">group order?</a></span></li>
              </ol>
              <details className="pricingDisclosure">
                <summary>See exact prices</summary>
                <div className="pricingTableWrap">
                  <table className="pricingTable">
                    <caption className="srOnly">Exact per-meal pricing by total cart size</caption>
                    <thead>
                      <tr>
                        <th scope="col">Meal</th>
                        {CART_PRICING_TIER_ORDER.map((tier) => <th scope="col" key={tier}>{formatPricingTier(tier)}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {products.map((product) => (
                        <tr key={product.id}>
                          <th scope="row">{product.name}</th>
                          {CART_PRICING_TIER_ORDER.map((tier) => (
                            <td key={tier}>{formatCompactMoney(unitAmountAtTier(product, tier) ?? 0)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </section>
          </div>

          <aside ref={orderSummaryRef} id="order-summary" className="orderSummary" aria-labelledby="summary-title">
            <div className="summaryHeader">
              <div>
                <p className="sectionLabel">Your order</p>
                <h3 id="summary-title">Review + checkout</h3>
              </div>
              <span className="boxCount">{quote.totalBoxes} {weeklyMode ? "paid" : quote.totalBoxes === 1 ? "meal" : "meals"}{welcomeCart.gift ? " + 1 FREE" : ""}</span>
            </div>
            <Countdown key={weeklyMode ? `weekly-${weeklyCutoff}` : "one-time"} initialCutoffIso={weeklyMode && weeklyCutoff ? weeklyCutoff : initialCutoffIso} />
            {quote.lines.length > 0 ? (
              <div className="summaryLines">
                {mealSelections.map((selection, index) => {
                  const product = products.find((candidate) => candidate.id === selection.productId);
                  const sauce = SAUCE_OPTIONS.find((candidate) => candidate.id === selection.sauceId);
                  const line = quoteLineForSelection(selection);
                  if (product && sauce && weeklyMode && selection.id === welcomeCart.gift?.id) return <div className="summaryLine summaryGiftLine" key={selection.id}><div className="summaryLineInfo"><strong>{product.name} · FREE GIFT</strong><span>{sauce.name} · first paid weekly delivery only</span></div><div className="summaryLineActions"><button className="summarySauceButton" type="button" onClick={() => setSaucePickerMealId(selection.id)}>Change sauce</button><button className="summaryRemoveButton" type="button" aria-label="Remove free welcome meal" onClick={() => setMealSelections((current) => current.filter((item) => item.id !== selection.id))}>×</button><b>$0.00</b></div></div>;
                  if (!product || !sauce || !line) return null;
                  return (
                  <div className="summaryLine" key={selection.id}>
                    <div className="summaryLineInfo">
                      <strong>{product.name} <small>#{index + 1}</small></strong>
                      <span>{sauce.name} · {formatCompactMoney(line.unitAmountCents)}</span>
                    </div>
                    <div className="summaryLineActions">
                      <button className="summarySauceButton" type="button" onClick={() => setSaucePickerMealId(selection.id)}>Change sauce</button>
                      <button className="summaryRemoveButton" type="button" aria-label={`Remove ${product.name} meal ${index + 1}`} onClick={() => {
                        setMealSelections((current) => current.filter((candidate) => candidate.id !== selection.id));
                        if (saucePickerMealId === selection.id) setSaucePickerMealId(null);
                      }}>×</button>
                      <b>{formatMoney(line.unitAmountCents)}</b>
                    </div>
                  </div>
                  );
                })}
              </div>
            ) : (
              <p className="summaryEmpty">Your cart is empty.</p>
            )}
            <div className="cartUpsell" role="status" aria-live="polite">
              <strong>{funnelCopy.current}</strong>
              {funnelCopy.prompt && <p>{funnelCopy.prompt} {funnelCopy.target}</p>}
              {!meetsMinimum && <button type="button" className="cartBuildButton" onClick={scrollToProducts}>Choose meals <span aria-hidden="true">↓</span></button>}
            </div>
            <div className="summaryTotal">
              <div className="summaryTotalRow"><span>Meal subtotal</span><strong>{formatMoney(weeklyMode ? weeklyPricing.subtotalBeforeDiscountCents : quote.subtotalCents)}</strong></div>
              {weeklyMode && <><div className="summaryTotalRow"><span>Weekly savings · 5%</span><strong>−{formatMoney(weeklyPricing.discountCents)}</strong></div><div className="summaryTotalRow"><span>{welcomeEligible ? welcomeCart.gift ? "Welcome box*" : "Welcome box · choose at signup*" : "Welcome gift already redeemed"}</span><strong>{welcomeEligible ? "$0.00" : "—"}</strong></div></>}
              <div className="summaryTotalRow"><span>Delivery</span><strong>$0</strong></div>
              <div className="summaryTotalFinal"><span>{weeklyMode ? "Subtotal before tax" : "Total"}</span><strong>{formatMoney(quote.subtotalCents)}</strong></div>
            </div>
            {weeklyMode && <p className="weeklyCheckoutNote">Your meals repeat weekly with 5% off. Get one free box with your first delivery when you order at least 3 paid meals.* Pay for your first delivery at signup; future weeks are charged at cutoff. Pause, skip, or cancel before cutoff.<br /><small>*Free box once per eligible customer. Applicable taxes apply.</small></p>}
            {!weeklyMode && <>
            <DeliveryAddressForm
              recipientName={recipientName}
              address={deliveryAddress}
              state={deliveryCheckState}
              message={deliveryMessage}
              driveMinutes={deliveryDriveMinutes}
              onRecipientNameChange={(value) => {
                setRecipientName(value);
                setStatusMessage("");
              }}
              onAddressChange={handleDeliveryAddressChange}
              onCheck={() => void checkDeliveryAddress()}
            />
            <p className="deliveryNote"><span aria-hidden="true">✦</span> FREE DELIVERY IN ITHACA</p>
            <fieldset className="smsReminderDecision" aria-describedby="sms-reminder-help">
              <legend>Optional texts</legend>
              <p id="sms-reminder-help">Choose either, both, or neither. Not required to buy.</p>
              <label className="smsReminderOption" htmlFor="sms-reminder-yes" aria-label="Text me about my order">
                <input id="sms-reminder-yes" type="checkbox" name="smsReminderDecision" checked={smsReminderDecision === "yes"} onChange={(event) => setSmsReminderDecision(event.target.checked ? "yes" : "no")} />
                <span><strong>Order updates</strong><small>Automated order and delivery texts to the number provided at checkout.</small></span>
              </label>
              <label className="smsReminderOption" htmlFor="sms-marketing-yes" aria-label="Text me menus and special offers">
                <input id="sms-marketing-yes" type="checkbox" name="smsMarketingDecision" checked={smsMarketingDecision === "yes"} onChange={(event) => setSmsMarketingDecision(event.target.checked ? "yes" : "no")} />
                <span><strong>Menus and offers</strong><small>Recurring promotional texts to the number provided at checkout.</small></span>
              </label>
              <p className="smsReminderFinePrint">Msg &amp; data rates may apply. Reply STOP to unsubscribe or HELP for help.</p>
              <p className="smsPolicyLinks">Read our <a href={withBasePath("/privacy")}>Privacy Policy</a> and <a href={withBasePath("/terms")}>Terms &amp; Conditions</a>. Help: <a href="mailto:luc@threebyrd.com">luc@threebyrd.com</a>.</p>
            </fieldset>
            </>}
            <button className="checkoutButton" type="button" onClick={handleCheckout} disabled={!quote.isValid || (!weeklyMode && (!recipientNameIsValid || !deliveryEligible)) || !ORDERS_OPEN || !orderWindowOpen || isSubmitting}>
              {!ORDERS_OPEN ? "Orders currently paused" : weeklyMode ? "Continue with weekly plan" : isSubmitting ? "Opening secure checkout…" : !orderWindowOpen ? "Orders closed" : !deliveryEligible ? "Check delivery address" : "Continue to secure checkout"}
              <span aria-hidden="true">→</span>
            </button>
            {statusMessage && <p className="checkoutStatus hasMessage" role="alert" aria-live="polite">{statusMessage}</p>}
          </aside>
        </div>
      </div>
      {saucePickerMeal && products.find((product) => product.id === saucePickerMeal.productId)?.supportsSauce !== false && (
        <div className="sauceDialogBackdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setSaucePickerMealId(null);
        }}>
          <section className="sauceDialog" role="dialog" aria-modal="true" aria-labelledby="sauce-dialog-title">
            <div className="sauceDialogHeader">
              <div>
                <p className="sectionLabel">Meal {mealSelections.findIndex((selection) => selection.id === saucePickerMeal.id) + 1}</p>
                <h2 id="sauce-dialog-title">Choose a sauce</h2>
                <p>{products.find((product) => product.id === saucePickerMeal.productId)?.name}</p>
              </div>
              <button className="sauceDialogClose" type="button" aria-label="Close sauce selector" onClick={() => setSaucePickerMealId(null)}>×</button>
            </div>
            <div className="sauceOptions" role="radiogroup" aria-label="Sauce options">
              {SAUCE_OPTIONS.map((sauce) => (
                <button
                  className={`sauceOption${sauce.id === saucePickerMeal.sauceId ? " isSelected" : ""}`}
                  type="button"
                  role="radio"
                  aria-checked={sauce.id === saucePickerMeal.sauceId}
                  key={sauce.id}
                  onClick={() => selectSauce(sauce.id)}
                >
                  <span><strong>{sauce.name}</strong><small>{(weeklyMode && saucePickerMeal.id === welcomeCart.gift?.id) || sauce.surchargeCents === 0 ? "Included" : "+$1.00 per meal"}</small></span>
                  <span aria-hidden="true">{sauce.id === saucePickerMeal.sauceId ? "✓" : ""}</span>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
