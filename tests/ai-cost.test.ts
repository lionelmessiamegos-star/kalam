// اختبارات حساب التكلفة (cost.ts) بالأرقام اللي في pricing.json.

import { describe, expect, it } from "vitest";
import modelsJson from "../content/config/models.json";
import pricingJson from "../content/config/pricing.json";
import { calculateCost, formatUsd, sumCosts } from "../src/server/ai/cost";

const typical = { inputTokens: 18000, outputTokens: 5500 };

describe("calculateCost", () => {
  it("الـmock تكلفته صفر", () => {
    const cost = calculateCost("mock", typical);
    expect(cost.usd).toBe(0);
    expect(cost.usedFallbackPrice).toBe(false);
  });

  it("الطلب النموذجي على gpt-4o-mini = 0.006", () => {
    const cost = calculateCost("gpt-4o-mini", typical);
    expect(cost.usd).toBeCloseTo(0.006, 10);
    expect(cost.currency).toBe("USD");
    expect(cost.usedFallbackPrice).toBe(false);
  });

  it("الطلب النموذجي على gpt-4o = 0.1", () => {
    expect(calculateCost("gpt-4o", typical).usd).toBeCloseTo(0.1, 10);
  });

  it("موديل مش معروف بياخد السعر الاحتياطي", () => {
    const fallback = pricingJson.fallbackForUnknownModel;
    const cost = calculateCost("no-such-model", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    expect(cost.usd).toBeCloseTo(fallback.input + fallback.output, 10);
    expect(cost.usedFallbackPrice).toBe(true);
  });

  it("أسماء جاهزة في JavaScript مش بتتعامل كموديلات", () => {
    expect(calculateCost("constructor", typical).usedFallbackPrice).toBe(true);
    expect(calculateCost("toString", typical).usedFallbackPrice).toBe(true);
  });

  it("علامة التحقق من الأسعار بتتبع pricing.json", () => {
    const cost = calculateCost("gpt-4o", typical);
    expect(cost.pricesVerified).toBe(pricingJson.verified);
  });
});

describe("sumCosts", () => {
  it("بيجمع التكلفة مش التوكنز", () => {
    const total = sumCosts([
      calculateCost("gpt-4o-mini", typical),
      calculateCost("gpt-4o", typical),
    ]);
    expect(total.usd).toBeCloseTo(0.106, 10);
    expect(total.usedFallbackPrice).toBe(false);
  });

  it("علامة السعر الاحتياطي بتفضل ظاهرة بعد الجمع", () => {
    const total = sumCosts([
      calculateCost("gpt-4o-mini", typical),
      calculateCost("no-such-model", typical),
    ]);
    expect(total.usedFallbackPrice).toBe(true);
  });

  it("القايمة الفاضية تكلفتها صفر", () => {
    expect(sumCosts([]).usd).toBe(0);
  });
});

describe("formatUsd", () => {
  it("الصفر والأرقام العادية", () => {
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.006)).toBe("$0.0060");
    expect(formatUsd(0.01)).toBe("$0.010");
    expect(formatUsd(0.1)).toBe("$0.100");
  });

  it("الأرقام الصغيرة جدًا", () => {
    expect(formatUsd(0.00001)).toBe("أقل من $0.0001");
  });
});

describe("اتساق الإعدادات", () => {
  it("كل pricingKey في models.json له سعر في pricing.json", () => {
    const providers = modelsJson.providers as unknown as Record<
      string,
      { catalog: Record<string, { pricingKey: string }> }
    >;
    const known = Object.keys(pricingJson.models);
    for (const provider of Object.values(providers)) {
      for (const entry of Object.values(provider.catalog)) {
        expect(known).toContain(entry.pricingKey);
      }
    }
  });
});
