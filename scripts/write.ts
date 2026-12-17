/**
 * واجهة سطر أوامر لخط كتابة «كلام» (المرحلة 3).
 *
 * أمثلة:
 *   npm run write -- --mock "اكتب أغنية مصرية حزينة عن الغربة"
 *   npm run write -- --dry-run --format=song --mood=sad "أغنية عن الغربة"
 *   npm run write -- --mock --json "هوك فيديو عن أول مطرة"
 *   npm run write -- --yes "كابشن دافئ عن قهوة الصبح"
 *
 * من غير --mock بيستخدم AI_PROVIDER من البيئة/.env، ولو المزوّد حقيقي
 * مفيش نداء بيتبعت من غير --yes. --dry-run بيعرض أول نداء وتقديره بس.
 */

import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { formatUsd } from "../src/server/ai/cost";
import { isAiError } from "../src/server/ai/provider";
import { runPipeline } from "../src/server/pipeline/run";
import type {
  PipelineEvent,
  PipelineOutcome,
  WriteRequest,
} from "../src/server/pipeline/types";
import {
  createPipelineWiring,
  type PipelinePreview,
  type WiredPipeline,
} from "../src/server/pipeline/wiring";

export interface WriteCliOptions {
  request: WriteRequest;
  mock: boolean;
  dryRun: boolean;
  json: boolean;
  confirmed: boolean;
  help: boolean;
  maxAttempts: number;
}

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

const VALUE_FLAGS = new Map<string, keyof WriteRequest | "clarificationQuestion" | "clarificationAnswer" | "maxAttempts">([
  ["--format", "format"],
  ["--dialect", "dialect"],
  ["--mood", "mood"],
  ["--length", "length"],
  ["--audience", "audience"],
  ["--clarification-question", "clarificationQuestion"],
  ["--clarification-answer", "clarificationAnswer"],
  ["--max-attempts", "maxAttempts"],
]);

export const HELP = `كلام — خط الكتابة من التيرمنال

الاستخدام:
  npm run write -- [خيارات] "طلب الكتابة"

خيارات:
  --mock                         إجبار الوضع التجريبي (من غير شبكة أو تكلفة)
  --dry-run                      معاينة المزوّد وأول نداء والتكلفة القصوى، من غير إرسال
  --yes                          تأكيد الإرسال لو المزوّد حقيقي وممكن يتحاسب
  --json                         طباعة النتيجة JSON فقط على stdout
  --format=<id>                  النوع: song, rap, hook, caption, script, ad, greeting, poem
  --dialect=<id>                 اللهجة: egyptian
  --mood=<id>                    المزاج، مثال: sad, warm, joyful, nostalgic
  --length=<id>                  الطول: short, medium, long
  --audience=<id>                الجمهور: general, teens, youth, adults, seniors
  --clarification-question=<نص>  سؤال توضيحي سابق من الخطوة الأولى
  --clarification-answer=<نص>    إجابة المستخدم على السؤال السابق
  --max-attempts=<رقم>           محاولات كل خطوة عند رد غير صالح (الافتراضي 2)
  -h, --help                     عرض المساعدة

أمثلة:
  npm run write -- --mock "اكتب أغنية مصرية حزينة عن الغربة"
  npm run write -- --dry-run --format=song --mood=sad "أغنية عن الغربة"
  npm run write -- --mock --json "هوك فيديو عن أول مطرة"
`;

export function parseArgs(argv: readonly string[]): WriteCliOptions {
  const values = new Map<string, string>();
  const words: string[] = [];
  let mock = false;
  let dryRun = false;
  let json = false;
  let confirmed = false;
  let help = false;
  let positionalOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (positionalOnly) {
      words.push(arg);
      continue;
    }
    if (arg === "--") {
      positionalOnly = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (arg === "--mock") {
      mock = true;
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--yes") {
      confirmed = true;
      continue;
    }

    const equalsAt = arg.indexOf("=");
    const flag = equalsAt === -1 ? arg : arg.slice(0, equalsAt);
    const field = VALUE_FLAGS.get(flag);
    if (field) {
      const value = equalsAt === -1 ? argv[++i] : arg.slice(equalsAt + 1);
      if (value === undefined || value.trim() === "") {
        throw new CliUsageError(`الخيار ${flag} محتاج قيمة.`);
      }
      values.set(field, value.trim());
      continue;
    }
    if (arg.startsWith("-")) {
      throw new CliUsageError(`خيار غير معروف: ${arg}\nشغّل --help لعرض الخيارات.`);
    }
    words.push(arg);
  }

  const text = words.join(" ").trim();
  if (!help && !text) {
    throw new CliUsageError('اكتب طلب الكتابة، مثال: npm run write -- --mock "أغنية عن الغربة"');
  }

  const clarificationQuestion = values.get("clarificationQuestion");
  const clarificationAnswer = values.get("clarificationAnswer");
  if (Boolean(clarificationQuestion) !== Boolean(clarificationAnswer)) {
    throw new CliUsageError(
      "--clarification-question و--clarification-answer لازم يتبعتوا مع بعض.",
    );
  }

  const maxAttemptsText = values.get("maxAttempts");
  const maxAttempts = maxAttemptsText === undefined ? 2 : Number(maxAttemptsText);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    throw new CliUsageError("--max-attempts لازم يكون رقمًا صحيحًا من 1 إلى 5.");
  }

  const request: WriteRequest = { text };
  for (const field of ["format", "dialect", "mood", "length", "audience"] as const) {
    const value = values.get(field);
    if (value) request[field] = value;
  }
  if (clarificationQuestion && clarificationAnswer) {
    request.clarification = {
      question: clarificationQuestion,
      answer: clarificationAnswer,
    };
  }

  return { request, mock, dryRun, json, confirmed, help, maxAttempts };
}

function validateChoices(wiring: WiredPipeline, request: WriteRequest): void {
  const groups = [
    ["format", "--format", wiring.options.formats],
    ["dialect", "--dialect", wiring.options.dialects],
    ["mood", "--mood", wiring.options.moods],
    ["length", "--length", wiring.options.lengths],
    ["audience", "--audience", wiring.options.audiences],
  ] as const;

  for (const [field, flag, items] of groups) {
    const value = request[field];
    if (value && !items.some((item) => item.id === value)) {
      const allowed = items.map((item) => `${item.id} (${item.nameAr})`).join("، ");
      throw new CliUsageError(`قيمة ${flag} غير معروفة: ${value}\nالمسموح: ${allowed}`);
    }
  }
}

function costNote(estimated: boolean): string {
  return estimated ? " (تقديري؛ الأسعار لسه متراجعتش)" : "";
}

export function formatPreview(preview: PipelinePreview): string {
  const { description, firstStep } = preview;
  const lines = [
    description.isMock
      ? "الوضع: تجريبي [mock] — مفيش شبكة ولا تكلفة، والنصوص مش كتابة حقيقية."
      : `المزوّد: ${description.providerName} — نداءات حقيقية ممكن تتحاسب.`,
    "خطوات الكتابة:",
  ];

  for (const step of description.steps.filter((item) =>
    ["understand_brainstorm", "draft", "critique", "rewrite"].includes(item.step),
  )) {
    lines.push(
      `  - ${step.step}: ${step.modelId} (أقصى خرج ${step.maxOutputTokens} توكن)`,
    );
  }

  lines.push(
    `أول نداء (${firstStep.step}): دخل تقديري ${firstStep.estimatedInputTokens} توكن، ` +
      `وأقصى تكلفة له ${formatUsd(firstStep.estimatedMaxCostUsd)}${costNote(firstStep.estimated)}.`,
    "باقي الخطوات بتتبني على نتائج اللي قبلها، فتكلفتها النهائية بتظهر بعد التشغيل.",
  );
  return lines.join("\n");
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function formatOutcome(
  outcome: PipelineOutcome,
  request: WriteRequest,
  isMock: boolean,
): string {
  const lines: string[] = [];
  if (isMock) {
    lines.push("[وضع تجريبي] دي نصوص اختبار ثابتة، مش كتابة حقيقية ولا تصلح للنشر.", "");
  }

  if (outcome.status === "question") {
    lines.push("محتاج توضيح قبل الكتابة:", outcome.question, "");
    lines.push(
      "بعد الإجابة، شغّل نفس الطلب وضيف:",
      `  npm run write -- --clarification-question=${shellQuote(outcome.question)} ` +
        `--clarification-answer='إجابتك' ${shellQuote(request.text)}`,
    );
  } else {
    const { brief } = outcome;
    lines.push(
      `الفهم: ${brief.topic}`,
      `النوع: ${brief.format} | اللهجة: ${brief.dialect} | الطول: ${brief.length}` +
        `${brief.mood ? ` | المزاج: ${brief.mood}` : ""} | الجمهور: ${brief.audience}`,
    );
    if (brief.assumptions.length) {
      lines.push("افتراضات:", ...brief.assumptions.map((item) => `  - ${item}`));
    }
    if (brief.placeholders.length) {
      lines.push("ناقص واتكتب بين أقواس:", ...brief.placeholders.map((item) => `  - ${item}`));
    }
    lines.push(
      "",
      `المسودات المختارة: ${outcome.selectedDraftIds.join(" و")}`,
      `تقييم المحرر: ${outcome.critique.map((item) => `${item.draftId}=${item.total}`).join("، ")}`,
    );

    for (const version of outcome.versions) {
      lines.push("", `--- النسخة ${version.rank}${version.title ? `: ${version.title}` : ""} ---`);
      lines.push(version.text);
      if (version.note) lines.push(`ملاحظة: ${version.note}`);
    }
  }

  lines.push(
    "",
    `الخطوات: ${outcome.steps.map((step) => `${step.step} (${step.model})`).join(" ← ")}`,
    `التوكنز: دخل ${outcome.cost.inputTokens} / خرج ${outcome.cost.outputTokens}`,
    `التكلفة: ${formatUsd(outcome.cost.costUsd)}${costNote(outcome.cost.estimated)}`,
  );
  return lines.join("\n");
}

const STEP_LABELS: Record<string, string> = {
  understand_brainstorm: "فهم الطلب والعصف الذهني",
  draft: "كتابة المسودات",
  critique: "المحرر الصارم",
  rewrite: "إعادة كتابة أفضل نسختين",
};

function progress(event: PipelineEvent): void {
  if (event.type === "step_start") {
    console.error(`[${event.index}/${event.total}] ${STEP_LABELS[event.step] ?? event.step}...`);
  } else if (event.type === "brief") {
    console.error(`الفهم جاهز: ${event.brief.topic}`);
  } else if (event.type === "scored") {
    console.error(`المحرر اختار المسودتين: ${event.selectedDraftIds.join(" و")}`);
  }
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(HELP);
    return 0;
  }

  if (existsSync(".env")) process.loadEnvFile(".env");
  const wiring = await createPipelineWiring({ forceMock: options.mock });
  validateChoices(wiring, options.request);
  const preview = wiring.preview(options.request);

  if (options.dryRun) {
    if (options.json) {
      console.log(JSON.stringify({ dryRun: true, ...preview }, null, 2));
    } else {
      console.log(formatPreview(preview));
      console.log("\nDry-run: ما اتبعتش أي نداء للموديل.");
    }
    return 0;
  }

  if (!wiring.isMock && !options.confirmed) {
    console.error(formatPreview(preview));
    console.error("\nالمزوّد ده حقيقي، والتشغيل ممكن يتحاسب عليك.");
    console.error("لو موافق، شغّل نفس الأمر وضيف --yes. أو استخدم --mock للتجربة.");
    return 1;
  }

  const outcome = await runPipeline(wiring, options.request, {
    maxAttempts: options.maxAttempts,
    onEvent: options.json ? undefined : progress,
  });

  if (options.json) {
    console.log(
      JSON.stringify(
        { provider: wiring.providerName, isMock: wiring.isMock, outcome },
        null,
        2,
      ),
    );
  } else {
    console.log(formatOutcome(outcome, options.request, wiring.isMock));
  }
  return 0;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      if (error instanceof CliUsageError) {
        console.error(error.message);
      } else if (isAiError(error)) {
        console.error(`فشل [${error.code}]: ${error.userMessage}`);
        console.error(`  قابل للإعادة: ${error.retryable ? "أيوه" : "لأ"}`);
        console.error(`  تفصيل تقني: ${error.message}`);
      } else if (error instanceof Error) {
        console.error(`فشل: ${error.message}`);
      } else {
        console.error("خطأ غير متوقع:", error);
      }
      process.exitCode = 1;
    });
}
