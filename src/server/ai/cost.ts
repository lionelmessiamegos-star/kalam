// بيحسب تكلفة الطلبات من عدد التوكنز وجدول الأسعار (pricing.json).
// الأسعار تقديرية (verified: false) لحد ما صاحب المشروع يراجعها.

import pricingJson from "../../../content/config/pricing.json";
import type { TokenUsage } from "./provider";

interface PriceEntry {
  input: number;
  output: number;
}

interface PricingConfig {
  currency: string;
  verified: boolean;
  models: Record<string, PriceEntry>;
  fallbackForUnknownModel: PriceEntry;
}

const pricing = pricingJson as unknown as PricingConfig;

export interface CostBreakdown {
  usd: number;
  currency: string;
  usedFallbackPrice: boolean;
  pricesVerified: boolean;
}

function priceFor(pricingKey: string): { price: PriceEntry; isFallback: boolean } {
  if (Object.hasOwn(pricing.models, pricingKey)) {
    return { price: pricing.models[pricingKey], isFallback: false };
  }
  return { price: pricing.fallbackForUnknownModel, isFallback: true };
}

export function calculateCost(pricingKey: string, usage: TokenUsage): CostBreakdown {
  const { price, isFallback } = priceFor(pricingKey);
  const usd =
    (usage.inputTokens * price.input + usage.outputTokens * price.output) /
    1_000_000;
  return {
    usd,
    currency: pricing.currency,
    usedFallbackPrice: isFallback,
    pricesVerified: pricing.verified,
  };
}

export function sumCosts(items: CostBreakdown[]): CostBreakdown {
  return {
    usd: items.reduce((total, item) => total + item.usd, 0),
    currency: pricing.currency,
    usedFallbackPrice: items.some((item) => item.usedFallbackPrice),
    pricesVerified: pricing.verified && items.every((item) => item.pricesVerified),
  };
}

export function formatUsd(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.0001) return "أقل من $0.0001";
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(3)}`;
}
