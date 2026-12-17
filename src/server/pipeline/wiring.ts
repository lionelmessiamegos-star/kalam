/**
 * توصيل خط الكتابة بالمحتوى الحقيقي وبطبقة الـAI (المرحلة 3).
 *
 * اللودر async وPromptSource متزامن، فبنحمّل المحتوى كله مرة واحدة هنا:
 * الخيارات، المبادئ، برومبتات الخطوات، وكل الأنواع واللهجات المعرّفة في
 * options.json. بعدها run.ts بيشتغل من الذاكرة من غير قراءة ملفات.
 *
 * كل نداء موديل بيمر عبر getStep + buildRequest، والتكلفة من calculateCost.
 * describe/preview معمولين عشان الـCLI يعرض المزوّد والموديلات وتقدير
 * التكلفة قبل أي نداء حقيقي مدفوع؛ الملف نفسه ما بيبعتش حاجة في preview.
 */

import { calculateCost } from "../ai/cost";
import {
  buildRequest,
  getProviderName,
  getStep,
  getStepWithOverride,
  type ResolvedStep,
} from "../ai/registry";
import type { AiProvider } from "../ai/provider";
import {
  createContentLoader,
  DIALECT_SECTIONS,
  FORMAT_SECTIONS,
  getContentLoader,
  REVIEW_SECTION,
  type AppOptions,
  type ContentLoader,
  type DialectMeta,
  type FormatMeta,
  type LoadedDocument,
  type OptionItem,
  type Section,
} from "../content/loader";
import {
  buildUnderstandMessages,
  PROMPT_FOR_STEP,
  PromptError,
  type OptionLists,
  type PromptMessages,
  type PromptName,
  type PromptSource,
  type PromptStep,
} from "./prompts";
import type { CallStepResult, PipelineDeps } from "./run";
import type { AllowedIds } from "./schemas";
import { buildPolicy, parseCriteriaWeights, type ScoringPolicy } from "./scoring";
import type { Brief, StepName, WriteRequest } from "./types";

export interface WiringOptions {
  /** لودر جاهز (للاختبارات أو مجلد محتوى مختلف). */
  loader?: ContentLoader;
  /** مجلد content لو مفيش loader جاهز. */
  contentRoot?: string;
  /** بيئة اختيار المزوّد. الافتراضي process.env، والفاضي فيها يعني mock. */
  env?: Record<string, string | undefined>;
  /** يجبر الوضع التجريبي مهما كانت البيئة. */
  forceMock?: boolean;
  /** مزوّد وموديل مفروضين (BYOK بمفتاح المستخدم). */
  aiOverride?: { provider: AiProvider; providerName: string; modelId: string };
}

export interface StepDescription {
  step: PromptStep;
  providerName: string;
  isMock: boolean;
  modelId: string;
  pricingKey: string;
  temperature: number;
  maxOutputTokens: number;
  expectJson: boolean;
  timeoutMs: number;
}

export interface WiringDescription {
  providerName: string;
  isMock: boolean;
  /** true طول ما أسعار pricing.json مش متراجعة أو في سعر احتياطي. */
  estimatedCost: boolean;
  formats: readonly string[];
  dialects: readonly string[];
  steps: readonly StepDescription[];
}

export interface StepPreview {
  step: PromptStep;
  providerName: string;
  isMock: boolean;
  modelId: string;
  pricingKey: string;
  messages: PromptMessages;
  estimatedInputTokens: number;
  maxOutputTokens: number;
  /** أقصى تكلفة تقديرية للنداء ده لو الخرج وصل للحد الأقصى. */
  estimatedMaxCostUsd: number;
  estimated: boolean;
  usedFallbackPrice: boolean;
  pricesVerified: boolean;
}

export interface PipelinePreview {
  description: WiringDescription;
  /** معاينة أول نداء بس؛ باقي الخطوات بتتبني على نتائج اللي قبلها. */
  firstStep: StepPreview;
}

export interface WiredPipeline extends PipelineDeps {
  policyFor(brief: Brief): ScoringPolicy;
  readonly options: AppOptions;
  readonly providerName: string;
  readonly isMock: boolean;
  describe(): WiringDescription;
  preview(request: WriteRequest): PipelinePreview;
  previewStep(step: StepName, messages: PromptMessages): StepPreview;
}

const PIPELINE_STEPS = Object.keys(PROMPT_FOR_STEP) as PromptStep[];
const FORMAT_SECTION_TITLES = Object.values(FORMAT_SECTIONS).filter(
  (title) => title !== REVIEW_SECTION,
);
const DIALECT_SECTION_TITLES = Object.values(DIALECT_SECTIONS).filter(
  (title) => title !== REVIEW_SECTION,
);

function named(items: readonly OptionItem[]) {
  return items.map((item) => ({ id: item.id, name: item.nameAr }));
}

function ids(items: readonly OptionItem[]): string[] {
  return items.map((item) => item.id);
}

function renderSections(
  doc: LoadedDocument<FormatMeta> | LoadedDocument<DialectMeta>,
  sections: readonly string[],
  what: string,
): string {
  const byTitle = new Map(doc.sections.map((section) => [section.title, section.body]));
  return sections
    .map((title) => {
      const body = byTitle.get(title);
      if (body === undefined || body.trim() === "") {
        throw new PromptError(`${what} «${doc.id}»: القسم «${title}» مش محمّل أو فاضي`);
      }
      return `## ${title}\n\n${body}`;
    })
    .join("\n\n");
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}


function normalizeArabic(text: string): string {
  return text.toLowerCase().replace(/[\u064b-\u0652\u0640]/g, "").replace(/[إأآ]/g,"ا").replace(/ة/g,"ه").replace(/ى/g,"ي");
}
function tokens(text: string): Set<string> {
  return new Set(normalizeArabic(text).split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>2));
}
/** يختار صفوف معجم مناسبة للسياق بدل إرسال المعجم كله في كل خطوة. */
export function selectLexiconRows(sections: readonly Section[] | null, wanted: readonly string[], context = "", limit = 40): string {
  if (!sections) return "";
  const ctx = tokens(context);
  const rows: {title:string;line:string;score:number;index:number}[] = [];
  let index=0;
  for (const section of sections) {
    if (!wanted.includes(section.title)) continue;
    for (const line of section.body.split("\n")) {
      if (!line.startsWith("|") || line.includes("---")) continue;
      const cells=line.split("|").map(c=>c.trim()).filter(Boolean);
      if (!cells.length || ["الكلمة","التعبير","الفئة العمرية"].includes(cells[0]!)) continue;
      const rowTokens=tokens(line);
      let score=0; for (const w of rowTokens) if(ctx.has(w)) score++;
      if (ctx.has(normalizeArabic(cells[0]!).split(/\s+/)[0]!)) score+=5;
      rows.push({title:section.title,line,score,index:index++});
    }
  }
  let picked=rows.filter(r=>r.score>0).sort((a,b)=>b.score-a.score||a.index-b.index).slice(0,limit);
  if (picked.length<12) {
    const step=Math.max(1,Math.floor(rows.length/30));
    for(let i=0;i<rows.length&&picked.length<30;i+=step) if(!picked.includes(rows[i]!)) picked.push(rows[i]!);
  }
  picked=picked.sort((a,b)=>a.index-b.index);
  const byTitle=new Map<string,string[]>();
  for(const r of picked){const a=byTitle.get(r.title)??[];a.push(r.line);byTitle.set(r.title,a);}
  return [...byTitle].map(([title,lines])=>`### معجم موسع مختار — ${title}\n\n${lines.join("\n")}`).join("\n\n");
}

/**
 * بيحمّل المحتوى ويبني PipelineDeps جاهزة لـrunPipeline/runLineAlternatives/runRevise.
 * أي محتوى ناقص أو خيار من غير ملف مقابل بيرمي خطأ وقت التوصيل، مش في نص الطلب.
 */
export async function createPipelineWiring(
  wiringOptions: WiringOptions = {},
): Promise<WiredPipeline> {
  const loader =
    wiringOptions.loader ??
    (wiringOptions.contentRoot
      ? createContentLoader({ root: wiringOptions.contentRoot })
      : getContentLoader());
  const env = (wiringOptions.forceMock
    ? { ...(wiringOptions.env ?? process.env), AI_PROVIDER: "mock" }
    : (wiringOptions.env ?? process.env)) as NodeJS.ProcessEnv;

  const options = await loader.loadOptions();
  const promptNames = [...new Set(Object.values(PROMPT_FOR_STEP))] as PromptName[];

  const [principles, promptTexts, formatDocs, dialectDocs, lexicons] = await Promise.all([
    loader.loadPrompt("00-principles"),
    Promise.all(promptNames.map(async (name) => [name, await loader.loadPrompt(name)] as const)),
    Promise.all(
      options.formats.map((item) =>
        loader.loadFormat(item.id, { sections: FORMAT_SECTION_TITLES }),
      ),
    ),
    Promise.all(
      options.dialects.map((item) =>
        loader.loadDialect(item.id, { sections: DIALECT_SECTION_TITLES }),
      ),
    ),
    Promise.all(options.dialects.map(async (item) => [item.id, await loader.loadLexicon(item.id)] as const)),
  ]);

  const prompts = new Map<PromptName, string>(promptTexts);
  const formats = new Map(formatDocs.map((doc) => [doc.id, doc]));
  const dialects = new Map(dialectDocs.map((doc) => [doc.id, doc]));
  const lexiconByDialect = new Map(lexicons);

  // أسماء options.json لازم تطابق frontmatter الملفات، وإلا الواجهة هتعرض
  // اسم والموديل هيشوف اسم تاني.
  for (const item of options.formats) {
    const doc = formats.get(item.id);
    if (!doc || doc.meta.nameAr !== item.nameAr) {
      throw new PromptError(`النوع «${item.id}»: الاسم العربي مش مطابق لملف النوع`);
    }
  }
  for (const item of options.dialects) {
    const doc = dialects.get(item.id);
    if (!doc || doc.meta.nameAr !== item.nameAr) {
      throw new PromptError(`اللهجة «${item.id}»: الاسم العربي مش مطابق لدليل اللهجة`);
    }
  }

  const optionLists: OptionLists = {
    formats: named(options.formats),
    dialects: named(options.dialects),
    lengths: named(options.lengths),
    moods: named(options.moods),
    audiences: named(options.audiences),
  };
  const revisions = new Map(options.revisions.map((item) => [item.id, item.instruction]));

  const source: PromptSource = {
    principles: () => principles,
    stepPrompt: (name) => {
      const text = prompts.get(name);
      if (text === undefined) throw new PromptError(`البرومبت «${name}» مش محمّل`);
      return text;
    },
    formatSections: (formatId, sections) => {
      const doc = formats.get(formatId);
      if (!doc) throw new PromptError(`النوع غير معروف: ${formatId}`);
      return renderSections(doc, sections, "ملف النوع");
    },
    dialectSections: (dialectId, sections, context = "") => {
      const doc = dialects.get(dialectId);
      if (!doc) throw new PromptError(`اللهجة غير معروفة: ${dialectId}`);
      const base = renderSections(doc, sections, "دليل اللهجة");
      const extra = selectLexiconRows(lexiconByDialect.get(dialectId) ?? null, sections, context);
      return extra ? `${base}\n\n${extra}` : base;
    },
    optionLists: () => optionLists,
    revisionInstruction: (id) => revisions.get(id),
  };

  const allowed: AllowedIds = {
    formats: ids(options.formats),
    dialects: ids(options.dialects),
    moods: ids(options.moods),
    lengths: ids(options.lengths),
    audiences: ids(options.audiences),
  };

  function policyFor(brief: Brief): ScoringPolicy {
    const doc = formats.get(brief.format);
    if (!doc) throw new PromptError(`النوع غير معروف: ${brief.format}`);
    const criteria = doc.sections.find(
      (section) => section.title === FORMAT_SECTIONS.criteria,
    );
    if (!criteria) {
      throw new PromptError(
        `ملف النوع «${brief.format}»: قسم «${FORMAT_SECTIONS.criteria}» مش محمّل`,
      );
    }
    return buildPolicy(
      parseCriteriaWeights(criteria.body),
      { rhyme: doc.meta.rhyme, rhythm: doc.meta.rhythm },
      brief,
    );
  }

  // بنحل كل خطوة مرة واحدة ونعيد استخدام المزوّد والموديل والإعدادات.
  const resolved = new Map<PromptStep, ResolvedStep>();
  function resolvedStep(step: StepName): ResolvedStep {
    if (step === "taste_summary") {
      throw new PromptError("خطوة taste_summary لسه مش موصّلة في المرحلة 3");
    }
    let found = resolved.get(step);
    if (!found) {
      found = wiringOptions.aiOverride
        ? getStepWithOverride(step, wiringOptions.aiOverride)
        : getStep(step, env);
      resolved.set(step, found);
    }
    return found;
  }

  const providerName = wiringOptions.aiOverride?.providerName ?? getProviderName(env);
  // بنحل الخطوات من دلوقتي عشان أي إعداد غلط يظهر قبل أول طلب، مش في نصه.
  for (const step of PIPELINE_STEPS) resolvedStep(step);
  const isMock = PIPELINE_STEPS.every((step) => resolvedStep(step).provider.isMock);
  const estimatedCost = PIPELINE_STEPS.some((step) => {
    const cost = calculateCost(resolvedStep(step).pricingKey, {
      inputTokens: 0,
      outputTokens: 0,
    });
    return !cost.pricesVerified || cost.usedFallbackPrice;
  });

  async function callStep(
    step: StepName,
    messages: PromptMessages,
    attempt: number,
    signal?: AbortSignal,
  ): Promise<CallStepResult> {
    if (!Number.isInteger(attempt) || attempt < 1) {
      throw new PromptError(`رقم المحاولة غير صالح: ${attempt}`);
    }
    const resolvedForStep = resolvedStep(step);
    const result = await resolvedForStep.provider.complete(
      buildRequest(
        resolvedForStep,
        [
          { role: "system", content: messages.system },
          { role: "user", content: messages.user },
        ],
        { signal },
      ),
    );
    const cost = calculateCost(resolvedForStep.pricingKey, result.usage);
    return {
      text: result.text,
      model: result.model,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      costUsd: cost.usd,
    };
  }

  function describe(): WiringDescription {
    return {
      providerName,
      isMock,
      estimatedCost,
      formats: allowed.formats,
      dialects: allowed.dialects,
      steps: PIPELINE_STEPS.map((step) => {
        const resolvedForStep = resolvedStep(step);
        return {
          step,
          providerName: resolvedForStep.providerName,
          isMock: resolvedForStep.provider.isMock,
          modelId: resolvedForStep.modelId,
          pricingKey: resolvedForStep.pricingKey,
          temperature: resolvedForStep.temperature,
          maxOutputTokens: resolvedForStep.maxOutputTokens,
          expectJson: resolvedForStep.expectJson,
          timeoutMs: resolvedForStep.timeoutMs,
        };
      }),
    };
  }

  function previewStep(step: StepName, messages: PromptMessages): StepPreview {
    const resolvedForStep = resolvedStep(step);
    const estimatedInputTokens = estimateTokens(`${messages.system}\n\n${messages.user}`);
    const cost = calculateCost(resolvedForStep.pricingKey, {
      inputTokens: estimatedInputTokens,
      outputTokens: resolvedForStep.maxOutputTokens,
    });
    return {
      step: step as PromptStep,
      providerName: resolvedForStep.providerName,
      isMock: resolvedForStep.provider.isMock,
      modelId: resolvedForStep.modelId,
      pricingKey: resolvedForStep.pricingKey,
      messages,
      estimatedInputTokens,
      maxOutputTokens: resolvedForStep.maxOutputTokens,
      estimatedMaxCostUsd: cost.usd,
      estimated: !cost.pricesVerified || cost.usedFallbackPrice,
      usedFallbackPrice: cost.usedFallbackPrice,
      pricesVerified: cost.pricesVerified,
    };
  }

  function preview(request: WriteRequest): PipelinePreview {
    return {
      description: describe(),
      firstStep: previewStep(
        "understand_brainstorm",
        buildUnderstandMessages(source, request),
      ),
    };
  }

  return {
    source,
    allowed,
    policyFor,
    callStep,
    estimatedCost,
    options,
    providerName,
    isMock,
    describe,
    preview,
    previewStep,
  };
}

/** اسم قصير لنفس المصنع. */
export const createWiring = createPipelineWiring;
