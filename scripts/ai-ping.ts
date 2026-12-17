// سكريبت تجربة سريع لطبقة الـAI من التيرمنال.
//
// أمثلة:
//   npm run ai:ping
//   npm run ai:ping -- "اكتب سطر عن المطر"
//   npm run ai:ping -- --step=critique --json
//   npm run ai:ping -- "[[mock-fail:timeout]]"        (خطأ تجريبي مقصود)
//
// لو المزوّد حقيقي (مش mock) السكريبت مبيبعتش غير مع --yes، عشان مفيش طلب مدفوع يتبعت بالغلط.

import { existsSync } from "node:fs";
import { calculateCost, formatUsd } from "../src/server/ai/cost";
import { isAiError, type ChatMessage } from "../src/server/ai/provider";
import { buildRequest, getStep } from "../src/server/ai/registry";

// tsx مبيحمّلش .env لوحده. الـregistry بيقرأ process.env وقت الاستدعاء، فالتحميل هنا كفاية.
if (existsSync(".env")) process.loadEnvFile(".env");

const DEFAULT_PROMPT = "اكتب سطر واحد عن أول مطرة في الخريف.";
const MAX_OUTPUT_TOKENS = 200;

interface Options {
  stepName: string;
  json: boolean;
  confirmed: boolean;
  prompt: string;
}

function parseArgs(argv: string[]): Options {
  let stepName = "draft";
  let json = false;
  let confirmed = false;
  const words: string[] = [];
  for (const arg of argv) {
    if (arg === "--yes") confirmed = true;
    else if (arg === "--json") json = true;
    else if (arg.startsWith("--step=")) stepName = arg.slice("--step=".length);
    else words.push(arg);
  }
  return { stepName, json, confirmed, prompt: words.join(" ").trim() || DEFAULT_PROMPT };
}

function costNote(cost: ReturnType<typeof calculateCost>): string {
  const notes: string[] = [];
  if (!cost.pricesVerified) notes.push("تقديري: الأسعار لسه متراجعتش");
  if (cost.usedFallbackPrice) notes.push("سعر احتياطي: الموديل مش في pricing.json");
  return notes.length ? ` (${notes.join("، ")})` : "";
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const step = getStep(options.stepName);

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: options.json
        ? "رد بكائن JSON فيه مفتاح واحد اسمه text."
        : "رد بجملة قصيرة بالعربي.",
    },
    { role: "user", content: options.prompt },
  ];
  const request = {
    ...buildRequest(step, messages),
    expectJson: options.json,
    maxOutputTokens: Math.min(step.maxOutputTokens, MAX_OUTPUT_TOKENS),
  };

  if (!step.provider.isMock && !options.confirmed) {
    const inputChars = messages.reduce((n, m) => n + m.content.length, 0);
    const estimate = calculateCost(step.pricingKey, {
      inputTokens: Math.ceil(inputChars / 4),
      outputTokens: MAX_OUTPUT_TOKENS,
    });
    console.error("المزوّد ده حقيقي، والطلب ممكن يتحاسب عليك.");
    console.error(`  المزوّد : ${step.providerName}`);
    console.error(`  الموديل : ${step.modelId}`);
    console.error(`  أقصى تكلفة تقديرية: ${formatUsd(estimate.usd)}${costNote(estimate)}`);
    console.error("لو موافق، شغّل نفس الأمر وضيف --yes");
    process.exitCode = 1;
    return;
  }

  const started = Date.now();
  const result = await step.provider.complete(request);
  const elapsedMs = Date.now() - started;
  const cost = calculateCost(step.pricingKey, result.usage);

  console.log(`المزوّد  : ${result.provider}${result.isMock ? "  [وضع تجريبي]" : ""}`);
  console.log(`الخطوة   : ${step.stepName}`);
  console.log(`الموديل  : ${result.model}`);
  console.log(`التوكنز  : دخل ${result.usage.inputTokens} / خرج ${result.usage.outputTokens}`);
  console.log(`التكلفة  : ${formatUsd(cost.usd)}${costNote(cost)}`);
  console.log(`الزمن    : ${elapsedMs}ms`);
  console.log("--- الرد ---");
  console.log(result.text);
}

main().catch((error: unknown) => {
  if (isAiError(error)) {
    console.error(`فشل [${error.code}]: ${error.userMessage}`);
    console.error(`  قابل للإعادة: ${error.retryable ? "أيوه" : "لأ"}`);
    console.error(`  تفصيل تقني: ${error.message}`);
  } else {
    console.error("خطأ غير متوقع:", error);
  }
  process.exitCode = 1;
});
