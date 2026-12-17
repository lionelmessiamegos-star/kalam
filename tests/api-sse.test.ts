import { describe, expect, it } from "vitest";

import {
  SSE_HEADERS,
  SseError,
  createSseResponse,
  formatSseComment,
  formatSseEvent,
} from "../src/server/api/sse";

async function readAll(response: Response): Promise<string> {
  return await response.text();
}

describe("sse formatting", () => {
  it("بيكتب الحدث بالاسم والبيانات وسطر فاضي", () => {
    expect(formatSseEvent({ event: "brief", data: { a: 1 } })).toBe(
      'event: brief\ndata: {"a":1}\n\n',
    );
    expect(formatSseEvent({ data: "تمام" })).toBe('data: "تمام"\n\n');
  });

  it("id وretry اختياريين وبيتحقق منهم", () => {
    expect(
      formatSseEvent({ event: "x", data: null, id: 7, retryMs: 3000 }),
    ).toBe("event: x\nid: 7\nretry: 3000\ndata: null\n\n");
    expect(() => formatSseEvent({ event: "a\nb", data: 1 })).toThrow(SseError);
    expect(() => formatSseEvent({ data: 1, id: "a\rb" })).toThrow(SseError);
    expect(() => formatSseEvent({ data: 1, retryMs: -1 })).toThrow(SseError);
    expect(() => formatSseEvent({ data: undefined })).toThrow(SseError);
  });

  it("التعليق سطر واحد آمن", () => {
    expect(formatSseComment()).toBe(": ping\n\n");
    expect(formatSseComment("a\nb")).toBe(": a b\n\n");
  });
});

describe("sse response", () => {
  it("هيدرز البث صح والأحداث بتوصل بالترتيب", async () => {
    const response = createSseResponse(
      (sink) => {
        sink.sendPipelineEvent({ type: "started", mode: "full" });
        sink.sendPipelineEvent({
          type: "question",
          question: "لمن الكلام؟",
        });
      },
      { heartbeatMs: 0 },
    );
    expect(response.status).toBe(200);
    for (const [name, value] of Object.entries(SSE_HEADERS)) {
      expect(response.headers.get(name)).toBe(value);
    }
    const body = await readAll(response);
    expect(body).toContain(": connected\n\n");
    expect(body).toContain(
      'event: started\ndata: {"type":"started","mode":"full"}\n\n',
    );
    expect(body.indexOf("event: started")).toBeLessThan(
      body.indexOf("event: question"),
    );
  });

  it("خطأ المعالج بيبقى حدث error برسالة آمنة وبعدين يقفل", async () => {
    const response = createSseResponse(
      () => {
        throw new Error("secret internal detail");
      },
      { heartbeatMs: 0 },
    );
    const body = await readAll(response);
    expect(body).toContain("event: error");
    expect(body).toContain("حصلت مشكلة. جرّب تاني بعد شوية.");
    expect(body).not.toContain("secret internal detail");
  });

  it("onError بيخصّص بيانات الخطأ", async () => {
    const response = createSseResponse(
      () => {
        throw new Error("boom");
      },
      {
        heartbeatMs: 0,
        onError: () => ({ type: "error", message: "مخصوص", step: null }),
      },
    );
    expect(await readAll(response)).toContain('"message":"مخصوص"');
  });

  it("النبضة بتتبعت طول ما المعالج شغال", async () => {
    const response = createSseResponse(
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
      },
      { heartbeatMs: 10 },
    );
    const body = await readAll(response);
    expect(body).toContain(": ping\n\n");
  });

  it("قطع العميل بيلغي إشارة المعالج وبيقفل القناة", async () => {
    const client = new AbortController();
    let handlerSignal: AbortSignal | undefined;
    let sinkClosed: (() => boolean) | undefined;
    const response = createSseResponse(
      async (sink, signal) => {
        handlerSignal = signal;
        sinkClosed = () => sink.closed;
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
      { heartbeatMs: 0, signal: client.signal },
    );
    const reading = readAll(response);
    client.abort();
    await reading;
    expect(handlerSignal?.aborted).toBe(true);
    expect(sinkClosed?.()).toBe(true);
  });

  it("الإرسال بعد القفل بيرجّع false والقفل المتكرر آمن", async () => {
    let results: boolean[] = [];
    const response = createSseResponse(
      (sink) => {
        sink.close();
        sink.close();
        results = [sink.send({ data: 1 }), sink.comment()];
      },
      { heartbeatMs: 0 },
    );
    await readAll(response);
    expect(results).toEqual([false, false]);
  });
});
