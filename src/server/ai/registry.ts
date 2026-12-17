// بيربط .env بـ models.json: بيختار المزوّد، ويحدد الموديل والإعدادات لكل خطوة.

import modelsJson from "../../../content/config/models.json";
import {
  AiError,
  type AiProvider,
  type ChatMessage,
  type CompletionRequest,
} from "./provider";
import { MockProvider } from "./providers/mock";
import { OpenAiCompatibleProvider } from "./providers/openai-compatible";
import { GeminiProvider } from "./providers/gemini";

interface CatalogEntry {
  modelId: string;
  pricingKey: string;
}

interface StepConfig {
  model: Record<string, string>;
  temperature: number;
  maxOutputTokens: number;
  expectJson: boolean;
}

interface ModelsConfig {
  providers: Record<string, { catalog: Record<string, CatalogEntry> }>;
  steps: Record<string, StepConfig>;
  runtime: { requestTimeoutMs: number };
}

const config = modelsJson as unknown as ModelsConfig;

export interface ResolvedStep {
  stepName: string;
  provider: AiProvider;
  providerName: string;
  modelId: string;
  pricingKey: string;
  temperature: number;
  maxOutputTokens: number;
  expectJson: boolean;
  timeoutMs: number;
}

export function getProviderName(env: NodeJS.ProcessEnv = process.env): string {
  const name = (env.AI_PROVIDER ?? "").trim().toLowerCase();
  return name === "" ? "mock" : name;
}

export function createProvider(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): AiProvider {
  if (name === "mock") return new MockProvider();
  if (name === "gemini") {
    return new GeminiProvider({
      apiKey: env.AI_API_KEY ?? "",
      defaultTimeoutMs: config.runtime.requestTimeoutMs,
    });
  }
  if (name === "openai-compatible") {
    return new OpenAiCompatibleProvider({
      baseUrl: env.AI_BASE_URL ?? "",
      apiKey: env.AI_API_KEY ?? "",
      defaultTimeoutMs: config.runtime.requestTimeoutMs,
    });
  }
  throw new AiError("missing_config", `AI_PROVIDER قيمته مش معروفة: ${name}`);
}

export function getStep(
  stepName: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedStep {
  if (!Object.hasOwn(config.steps, stepName)) {
    throw new AiError("missing_config", `خطوة مش معروفة: ${stepName}`);
  }
  const step = config.steps[stepName];
  const providerName = getProviderName(env);
  const provider = createProvider(providerName, env);

  const catalogKey = step.model[providerName];
  const entry = config.providers[providerName]?.catalog[catalogKey];
  if (!entry) {
    throw new AiError(
      "missing_config",
      `مفيش موديل للخطوة ${stepName} مع المزوّد ${providerName} في models.json`,
    );
  }

  return {
    stepName,
    provider,
    providerName,
    modelId: entry.modelId,
    pricingKey: entry.pricingKey,
    temperature: step.temperature,
    maxOutputTokens: step.maxOutputTokens,
    expectJson: step.expectJson,
    timeoutMs: config.runtime.requestTimeoutMs,
  };
}

export function buildRequest(
  step: ResolvedStep,
  messages: ChatMessage[],
  options: { signal?: AbortSignal } = {},
): CompletionRequest {
  return {
    model: step.modelId,
    messages,
    temperature: step.temperature,
    maxOutputTokens: step.maxOutputTokens,
    expectJson: step.expectJson,
    timeoutMs: step.timeoutMs,
    signal: options.signal,
  };
}

/**
 * خطوة بمزوّد وموديل مفروضين من بره (BYOK: مفتاح المستخدم وموديله).
 * إعدادات الخطوة (حرارة/حد خرج/JSON) من models.json زي ما هي،
 * والموديل المختار بيشتغل في كل الخطوات.
 */
export function getStepWithOverride(
  stepName: string,
  override: { provider: AiProvider; providerName: string; modelId: string },
): ResolvedStep {
  if (!Object.hasOwn(config.steps, stepName)) {
    throw new AiError("missing_config", `خطوة مش معروفة: ${stepName}`);
  }
  const step = config.steps[stepName];
  return {
    stepName,
    provider: override.provider,
    providerName: override.providerName,
    modelId: override.modelId,
    pricingKey: override.modelId,
    temperature: step.temperature,
    maxOutputTokens: step.maxOutputTokens,
    expectJson: step.expectJson,
    timeoutMs: config.runtime.requestTimeoutMs,
  };
}
