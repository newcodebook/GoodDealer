/** Single source of truth for commercial terms, prices, refund window, and device limits. */
export const COMMERCIAL = Object.freeze({
  currency: "USD",
  maxBoundDevices: 2,
  refundWindowDays: 14,
  refundWindowHours: 336,
  activeLeaseHours: 24,
  takeoverClaimHours: 24,
  reauthWindowMinutes: 5,
  plans: {
    monthly: {
      key: "monthly" as const,
      amount: 9.8,
      display: "$9.80",
      monthlyEquivalent: "$9.80",
      isoDuration: "P1M",
      recurring: true,
    },
    annual: {
      key: "annual" as const,
      amount: 98,
      display: "$98",
      monthlyEquivalent: "$8.17",
      isoDuration: "P1Y",
      recurring: true,
    },
    "ten-year": {
      key: "ten-year" as const,
      amount: 498,
      display: "$498",
      monthlyEquivalent: "$4.15",
      isoDuration: "P10Y",
      recurring: false,
    },
  },
  extraSeatPrice: "$0",
  derivedUnitCosts: Object.freeze(["$0.16", "$0.03", "$0.01"]),
});

export const ALLOWED_PRICE_STRINGS = new Set([
  COMMERCIAL.plans.monthly.display,
  COMMERCIAL.plans.annual.display,
  COMMERCIAL.plans["ten-year"].display,
  COMMERCIAL.plans.annual.monthlyEquivalent,
  COMMERCIAL.plans["ten-year"].monthlyEquivalent,
  COMMERCIAL.extraSeatPrice,
]);

export const PRICING_ALLOWED_PRICE_STRINGS = new Set([
  ...ALLOWED_PRICE_STRINGS,
  ...COMMERCIAL.derivedUnitCosts,
]);
