import {
  buildCritiqueMessages,
  buildDraftMessages,
  buildLineAlternativesMessages,
  buildReviseMessages,
  buildRewriteMessages,
  buildUnderstandMessages,
  type PromptMessages,
  type PromptSource,
} from "./prompts";
import {
  parseAlternatives,
  parseCritique,
  parseDrafts,
  parseRevise,
  parseRewrite,
  parseUnderstand,
  SchemaError,
  type AllowedIds,
} from "./schemas";
import { scoreDrafts, selectBest, type ScoringPolicy } from "./scoring";
import type {
  Brief,
  CostSummary,
  LineAlternativesRequest,
  LineAlternativesResult,
  PipelineEventHandler,
  PipelineMode,
  PipelineOutcome,
  ReviseRequest,
  ReviseResult,
  StepLog,
  StepName,
  WriteRequest,
} from "./types";

export interface CallStepResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface PipelineDeps {
  source: PromptSource;
  allowed: AllowedIds;
  policyFor(brief: Brief): ScoringPolicy | Promise<ScoringPolicy>;
  callStep(
    step: StepName,
    messages: PromptMessages,
    attempt: number,
    signal?: AbortSignal,
  ): Promise<CallStepResult>;
  estimatedCost?: boolean;
}

export interface RunOptions {
  mode?: PipelineMode;
  maxAttempts?: number;
  onEvent?: PipelineEventHandler;
  /** ملخص ذوق المستخدم (م11)، بيتحقن في خطوات الكتابة والتقييم. */
  tasteSummary?: string | null;
  /** قطع العميل (م13): بيوقف قبل الخطوة/المحاولة الجاية وبيوصل للمزوّد. */
  signal?: AbortSignal;
}

/** خطأ قطع العميل: مش قابل للإعادة، وبيتسجل error في الاستخدام. */
export class PipelineAbortError extends Error {
  readonly code = "client_closed";
  readonly userMessage = "الاتصال اتقطع.";
  readonly retryable = false;
  constructor() {
    super("الطلب اتقطع من العميل");
    this.name = "PipelineAbortError";
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PipelineAbortError();
}

function isAbortLike(error: unknown): boolean {
  return (
    error instanceof PipelineAbortError ||
    (typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "aborted")
  );
}

function costOf(steps: StepLog[], estimated: boolean): CostSummary {
  return {
    costUsd: steps.reduce((n, s) => n + s.costUsd, 0),
    inputTokens: steps.reduce((n, s) => n + s.inputTokens, 0),
    outputTokens: steps.reduce((n, s) => n + s.outputTokens, 0),
    estimated,
  };
}

function retryable(error: unknown): boolean {
  return (
    error instanceof SchemaError ||
    (typeof error === "object" &&
      error !== null &&
      "retryable" in error &&
      (error as { retryable?: unknown }).retryable === true)
  );
}

async function callParsed<T>(
  deps: PipelineDeps,
  opts: Required<Pick<RunOptions, "maxAttempts">> & RunOptions,
  steps: StepLog[],
  step: StepName,
  index: number,
  total: number,
  messages: PromptMessages,
  parse: (text: string) => T,
): Promise<T> {
  opts.onEvent?.({ type: "step_start", step, index, total });
  const started = Date.now();
  let lastError: unknown;
  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    try {
      throwIfAborted(opts.signal);
      const result = await deps.callStep(step, messages, attempt, opts.signal);
      throwIfAborted(opts.signal);
      const parsed = parse(result.text);
      const log: StepLog = {
        step,
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        costUsd: result.costUsd,
        durationMs: Date.now() - started,
        attempts: attempt,
      };
      steps.push(log);
      opts.onEvent?.({ type: "step_done", step, log });
      return parsed;
    } catch (error) {
      lastError = isAbortLike(error) ? new PipelineAbortError() : error;
      if (
        isAbortLike(error) ||
        opts.signal?.aborted ||
        attempt >= opts.maxAttempts ||
        !retryable(error)
      ) {
        break;
      }
    }
  }
  const message =
    lastError instanceof Error ? lastError.message : "حصل خطأ غير متوقع";
  opts.onEvent?.({ type: "error", message, step });
  throw lastError;
}

function normalize(opts: RunOptions = {}) {
  return {
    ...opts,
    mode: opts.mode ?? "full",
    maxAttempts: Math.max(1, opts.maxAttempts ?? 2),
  };
}

export async function runPipeline(
  deps: PipelineDeps,
  request: WriteRequest,
  options: RunOptions = {},
): Promise<PipelineOutcome> {
  const opts = normalize(options);
  throwIfAborted(opts.signal);
  const steps: StepLog[] = [];
  opts.onEvent?.({ type: "started", mode: opts.mode });

  const understood = await callParsed(
    deps, opts, steps, "understand_brainstorm", 1, 4,
    buildUnderstandMessages(deps.source, request),
    (text) => parseUnderstand(text, deps.allowed),
  );

  if (understood.kind === "question") {
    const outcome: PipelineOutcome = {
      status: "question",
      question: understood.question,
      steps,
      cost: costOf(steps, deps.estimatedCost ?? true),
    };
    opts.onEvent?.({ type: "question", question: understood.question });
    opts.onEvent?.({ type: "done", outcome });
    return outcome;
  }

  const brief = understood.brief;
  opts.onEvent?.({ type: "brief", brief });

  const drafts = await callParsed(
    deps, opts, steps, "draft", 2, 4,
    buildDraftMessages(deps.source, request, brief, opts.tasteSummary),
    (text) => parseDrafts(text, brief),
  );

  const critiques = await callParsed(
    deps, opts, steps, "critique", 3, 4,
    buildCritiqueMessages(deps.source, request, brief, drafts, opts.tasteSummary),
    (text) => parseCritique(text, drafts),
  );

  const critique = scoreDrafts(critiques, await deps.policyFor(brief));
  const selectedDraftIds = selectBest(critique);
  opts.onEvent?.({ type: "scored", critique, selectedDraftIds });

  const versions = await callParsed(
    deps, opts, steps, "rewrite", 4, 4,
    buildRewriteMessages(
      deps.source, request, brief, drafts, critique, selectedDraftIds,
      opts.tasteSummary,
    ),
    (text) => parseRewrite(text, drafts, selectedDraftIds),
  );

  const outcome: PipelineOutcome = {
    status: "done",
    mode: opts.mode,
    brief,
    drafts,
    critique,
    selectedDraftIds,
    versions,
    steps,
    cost: costOf(steps, deps.estimatedCost ?? true),
  };
  opts.onEvent?.({ type: "done", outcome });
  return outcome;
}

export async function runLineAlternatives(
  deps: PipelineDeps,
  request: LineAlternativesRequest,
  options: RunOptions = {},
): Promise<LineAlternativesResult> {
  const opts = normalize(options);
  const steps: StepLog[] = [];
  const alternatives = await callParsed(
    deps, opts, steps, "line_alternatives", 1, 1,
    buildLineAlternativesMessages(deps.source, request, opts.tasteSummary),
    (text) => parseAlternatives(text, request.line),
  );
  return { alternatives, steps, cost: costOf(steps, deps.estimatedCost ?? true) };
}

export async function runRevise(
  deps: PipelineDeps,
  request: ReviseRequest,
  options: RunOptions = {},
): Promise<ReviseResult> {
  const opts = normalize(options);
  const steps: StepLog[] = [];
  const revised = await callParsed(
    deps, opts, steps, "revise", 1, 1,
    buildReviseMessages(deps.source, request, opts.tasteSummary),
    (text) =>
      parseRevise(text, { title: request.title ?? null, text: request.text }),
  );
  return { ...revised, steps, cost: costOf(steps, deps.estimatedCost ?? true) };
}
