import type { PipelineEvent } from "../pipeline/types";
import { clientErrorMessage } from "./http";

/**
 * بث Server-Sent Events (المرحلة 6).
 *
 * طبقة صغيرة فوق ReadableStream بتاعة الويب، عشان route handlers
 * في Next تبعت أحداث الخط (PipelineEvent) للمتصفح أول بأول:
 * اسم الحدث = event.type، والبيانات = الحدث نفسه JSON.
 *
 * - نبضة (heartbeat) تعليق كل فترة، عشان البروكسيات ما تقفلش
 *   الاتصال الخامل أثناء خطوات الموديل الطويلة.
 * - قطع العميل (request.signal أو إلغاء قراءة الجسم) بيقفل
 *   البث وينضّف النبضة، وsignal اللي بيوصّل للمعالج بيتلغي
 *   عشان الشغل اللي وراه يوقف بدل ما يكمل على الفاضي.
 * - خطأ المعالج ما بيكسرش البث بصمت: بيتبعت حدث error
 *   برسالة عربي آمنة (من غير تفاصيل داخلية) وبعدين يقفل.
 */

export const SSE_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  // منع nginx من تخزين البث وتأخيره.
  "X-Accel-Buffering": "no",
};

/** كل قد إيه نبعت نبضة لو مفيش أحداث. */
export const DEFAULT_HEARTBEAT_MS = 15_000;

export interface SseEventInput {
  /** اسم الحدث (event:). من غير أسطر جديدة. الافتراضي message. */
  event?: string;
  /** البيانات: بتتسرّب JSON. */
  data: unknown;
  /** معرّف اختياري (id:) لاستئناف الاتصال. من غير أسطر جديدة. */
  id?: string | number;
  /** مهلة إعادة اتصال العميل بالملي ثانية (retry:). */
  retryMs?: number;
}

export class SseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SseError";
  }
}

function singleLine(value: string, name: string): string {
  if (!value || /[\r\n]/.test(value)) {
    throw new SseError(`${name} لازم يكون نص سطر واحد غير فاضي.`);
  }
  return value;
}

/** بيحوّل حدث واحد لنص SSE جاهز للإرسال (بينتهي بسطر فاضي). */
export function formatSseEvent(input: SseEventInput): string {
  const lines: string[] = [];
  if (input.event !== undefined) {
    lines.push(`event: ${singleLine(input.event, "اسم الحدث")}`);
  }
  if (input.id !== undefined) {
    lines.push(`id: ${singleLine(String(input.id), "معرّف الحدث")}`);
  }
  if (input.retryMs !== undefined) {
    if (!Number.isInteger(input.retryMs) || input.retryMs < 0) {
      throw new SseError("retryMs لازم يكون عدد صحيح صفر أو أكتر.");
    }
    lines.push(`retry: ${input.retryMs}`);
  }
  const json = JSON.stringify(input.data);
  if (json === undefined) {
    throw new SseError("بيانات الحدث مش قابلة للتحويل لـJSON.");
  }
  // JSON.stringify ما بيطلّعش أسطر خام، بس بنقسّم احتياطيًا
  // عشان أي سطر جديد يبقى data: مستقل زي ما البروتوكول بيطلب.
  for (const line of json.split("\n")) lines.push(`data: ${line}`);
  return `${lines.join("\n")}\n\n`;
}

/** تعليق SSE (سطر بيبدأ بـ:) — العميل بيتجاهله، بيصلح نبضة. */
export function formatSseComment(text = "ping"): string {
  const safe = text.replace(/[\r\n]+/g, " ").trim() || "ping";
  return `: ${safe}\n\n`;
}

/* ------------------------------------------------------------------ */
/* قناة الإرسال                                                        */
/* ------------------------------------------------------------------ */

export interface SseSink {
  /** true بعد القفل (خلصنا، أو العميل قطع). */
  readonly closed: boolean;
  /** بيبعت حدث. بيرجّع false لو القناة مقفولة أصلًا. */
  send(input: SseEventInput): boolean;
  /** بيبعت حدث خط كتابة باسمه الطبيعي (event: error مثلًا). */
  sendPipelineEvent(event: PipelineEvent): boolean;
  /** تعليق/نبضة يدوية. */
  comment(text?: string): boolean;
  /** بيقفل البث. آمن يتنده أكتر من مرة. */
  close(): void;
}

export interface SseOptions {
  /** إشارة قطع العميل (request.signal في route handler). */
  signal?: AbortSignal;
  /** فترة النبضة بالملي ثانية. صفر أو أقل = من غير نبضة. */
  heartbeatMs?: number;
  /** حالة HTTP للرد. الافتراضي 200. */
  status?: number;
  /** هيدرز إضافية فوق SSE_HEADERS. */
  headers?: Record<string, string>;
  /**
   * بيحوّل خطأ المعالج لبيانات حدث error. الافتراضي رسالة عربي
   * عامة من غير أي تفاصيل داخلية.
   */
  onError?: (error: unknown) => unknown;
}

export type SseHandler = (
  sink: SseSink,
  signal: AbortSignal,
) => void | Promise<void>;

const encoder = new TextEncoder();

/**
 * بيبني Response بثّي: المعالج بيستلم قناة إرسال وإشارة إلغاء
 * بتتلغي لو العميل قطع. لما المعالج يخلص (أو يرمي) البث بيقفل.
 */
export function createSseResponse(
  handler: SseHandler,
  options: SseOptions = {},
): Response {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const abort = new AbortController();
  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;

  const cleanup = () => {
    if (heartbeat !== undefined) clearInterval(heartbeat);
    heartbeat = undefined;
    options.signal?.removeEventListener("abort", onClientAbort);
  };

  const closeStream = () => {
    if (closed) return;
    closed = true;
    cleanup();
    try {
      controller?.close();
    } catch {
      /* الجسم اتلغى من ناحية العميل أصلًا */
    }
  };

  const onClientAbort = () => {
    if (!abort.signal.aborted) abort.abort();
    closeStream();
  };

  const enqueue = (text: string): boolean => {
    if (closed || !controller) return false;
    try {
      controller.enqueue(encoder.encode(text));
      return true;
    } catch {
      // العميل قطع والجسم اتقفل من تحتنا.
      closed = true;
      cleanup();
      if (!abort.signal.aborted) abort.abort();
      return false;
    }
  };

  const sink: SseSink = {
    get closed() {
      return closed;
    },
    send: (input) => enqueue(formatSseEvent(input)),
    sendPipelineEvent: (event) =>
      enqueue(formatSseEvent({ event: event.type, data: event })),
    comment: (text) => enqueue(formatSseComment(text)),
    close: closeStream,
  };

  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      if (options.signal?.aborted) {
        onClientAbort();
        return;
      }
      options.signal?.addEventListener("abort", onClientAbort, {
        once: true,
      });
      if (heartbeatMs > 0) {
        heartbeat = setInterval(() => sink.comment(), heartbeatMs);
        // ما نمنعش العملية من القفل عشان نبضة.
        (heartbeat as { unref?: () => void }).unref?.();
      }
      // تعليق افتتاحي بيفتح البث فورًا عند البروكسيات.
      sink.comment("connected");
      void (async () => {
        try {
          await handler(sink, abort.signal);
        } catch (error) {
          if (!closed && !abort.signal.aborted) {
            const data = options.onError
              ? options.onError(error)
              : {
                  type: "error",
                  // نفس رسالة ردود JSON الآمنة (http.ts)، من غير تفاصيل داخلية.
                  message: clientErrorMessage(error),
                  step: null,
                };
            sink.send({ event: "error", data });
          }
        } finally {
          closeStream();
        }
      })();
    },
    cancel() {
      // العميل وقف قراءة الجسم.
      if (!abort.signal.aborted) abort.abort();
      closed = true;
      cleanup();
    },
  });

  return new Response(stream, {
    status: options.status ?? 200,
    headers: { ...SSE_HEADERS, ...options.headers },
  });
}
