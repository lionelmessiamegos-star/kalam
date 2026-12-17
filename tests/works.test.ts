import { describe, expect, it } from "vitest";

import { openDatabase } from "../src/server/db/database";
import type { PipelineResult } from "../src/server/pipeline/types";
import {
  WorkError,
  deleteWork,
  getWork,
  listWorks,
  rateVersion,
  recordCompletedWork,
  saveVersionSnapshot,
  setWorkSaved,
} from "../src/server/works/works";

function seedUser(db: ReturnType<typeof openDatabase>, id = "u1") {
  db.prepare(
    `INSERT INTO users (id, email, password_hash, created_at, updated_at)
     VALUES (?, ?, 'x', '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z')`,
  ).run(id, `${id}@example.com`);
}

function outcome(): PipelineResult {
  return {
    status: "done",
    mode: "full",
    brief: {
      format: "song",
      dialect: "egyptian",
      mood: "sad",
      length: "medium",
      audience: "general",
      topic: "أغنية عن الغربة",
      facts: [],
      placeholders: [],
      assumptions: [],
      userAskedRhyme: false,
      userAskedRhythm: false,
      angles: [
        { id: 1, title: "زاوية أولى", idea: "فكرة" },
        { id: 2, title: "زاوية تانية", idea: "فكرة" },
      ],
    },
    drafts: [],
    critique: [],
    selectedDraftIds: [1, 2],
    versions: [
      {
        rank: 1,
        fromDraftId: 1,
        angleTitle: "زاوية أولى",
        title: "يا غربة",
        text: "سطر أول\nسطر تاني",
        note: "ملحوظة",
      },
      {
        rank: 2,
        fromDraftId: 2,
        angleTitle: "زاوية تانية",
        title: null,
        text: "نص النسخة التانية",
        note: null,
      },
    ],
    steps: [],
    cost: { costUsd: 0, inputTokens: 10, outputTokens: 5, estimated: true },
  };
}

function recorded() {
  const db = openDatabase({ path: ":memory:" });
  seedUser(db);
  seedUser(db, "u2");
  const work = recordCompletedWork(
    db,
    "u1",
    { text: "أغنية حزينة عن الغربة", format: "song", mood: "sad" },
    outcome(),
    true,
    { now: () => new Date("2026-12-17T20:00:00.000Z") },
  );
  return { db, work };
}

describe("works record/list/get", () => {
  it("تسجيل نتيجة كاملة بيحفظ العمل ونسختيه في السجل", () => {
    const { db, work } = recorded();
    expect(work.versions).toHaveLength(2);

    const { works, total } = listWorks(db, "u1");
    expect(total).toBe(1);
    expect(works[0]).toMatchObject({
      id: work.workId,
      title: "يا غربة",
      topic: "أغنية عن الغربة",
      format: "song",
      mock: true,
      saved: false,
      versionCount: 2,
      savedVersionCount: 0,
      bestScore: null,
    });

    const detail = getWork(db, "u1", work.workId);
    expect(detail.versions.map((version) => version.rank)).toEqual([1, 2]);
    expect(detail.versions[0]).toMatchObject({
      id: work.versions[0].id,
      angleTitle: "زاوية أولى",
      source: "generated",
      saved: false,
      rating: null,
    });
    expect(detail.brief?.topic).toBe("أغنية عن الغربة");
  });

  it("بحث وفلتر محفوظ وملكية: عمل غيرك مش موجود", () => {
    const { db, work } = recorded();
    expect(listWorks(db, "u1", { query: "غربة" }).total).toBe(1);
    expect(listWorks(db, "u1", { query: "مش موجود" }).total).toBe(0);
    expect(listWorks(db, "u1", { savedOnly: true }).total).toBe(0);
    expect(listWorks(db, "u2").total).toBe(0);
    expect(() => getWork(db, "u2", work.workId)).toThrow(WorkError);
    expect(() => deleteWork(db, "u2", work.workId)).toThrow(WorkError);
  });
});

describe("works save snapshot", () => {
  it("حفظ نسخة معدّلة بيضيف لقطة، وتكرارها ما بيكررش", () => {
    const { db, work } = recorded();
    const saved = saveVersionSnapshot(db, "u1", work.workId, {
      title: "يا غربة",
      text: "سطر أول\nسطر معدّل",
      note: "ملحوظة",
      angleTitle: "زاوية أولى",
    });
    expect(saved.created).toBe(true);
    expect(saved.version).toMatchObject({
      rank: 3,
      source: "saved",
      saved: true,
    });

    const again = saveVersionSnapshot(db, "u1", work.workId, {
      title: "يا غربة",
      text: "سطر أول\nسطر معدّل",
    });
    expect(again.created).toBe(false);
    expect(again.version.id).toBe(saved.version.id);

    const detail = getWork(db, "u1", work.workId);
    expect(detail.saved).toBe(true);
    expect(detail.versionCount).toBe(3);
    expect(detail.savedVersionCount).toBe(1);
    expect(listWorks(db, "u1", { savedOnly: true }).total).toBe(1);
  });

  it("حفظ نص أصلي بيعلّم النسخة الموجودة، وإلغاء الحفظ بينضف العلامات", () => {
    const { db, work } = recorded();
    const saved = saveVersionSnapshot(db, "u1", work.workId, {
      title: "يا غربة",
      text: "سطر أول\nسطر تاني",
    });
    expect(saved.created).toBe(false);
    expect(saved.version.id).toBe(work.versions[0].id);
    expect(saved.version.saved).toBe(true);

    const unsaved = setWorkSaved(db, "u1", work.workId, false);
    expect(unsaved.saved).toBe(false);
    expect(unsaved.savedVersionCount).toBe(0);
    expect(getWork(db, "u1", work.workId).versions).toHaveLength(2);
  });
});

describe("works rating/delete", () => {
  it("تقييم نسخة بيتحدث في مكانه وبيظهر في السجل والتفاصيل", () => {
    const { db, work } = recorded();
    const versionId = work.versions[0].id;
    rateVersion(db, "u1", work.workId, versionId, 4, "حلوة");
    const updated = rateVersion(db, "u1", work.workId, versionId, 5, "دي بتاعتي");
    expect(updated).toEqual({ score: 5, comment: "دي بتاعتي" });

    const detail = getWork(db, "u1", work.workId);
    expect(detail.bestScore).toBe(5);
    expect(detail.versions[0].rating).toEqual({
      score: 5,
      comment: "دي بتاعتي",
    });
    const rows = db.prepare("SELECT COUNT(*) AS n FROM ratings").get() as {
      n: number;
    };
    expect(rows.n).toBe(1);
  });

  it("تقييم غلط أو نسخة من عمل تاني بيترفض", () => {
    const { db, work } = recorded();
    expect(() =>
      rateVersion(db, "u1", work.workId, work.versions[0].id, 6),
    ).toThrow(WorkError);
    expect(() =>
      rateVersion(db, "u1", work.workId, "مش-موجودة", 5),
    ).toThrow(WorkError);
    expect(() =>
      rateVersion(db, "u2", work.workId, work.versions[0].id, 5),
    ).toThrow(WorkError);
  });

  it("حذف العمل بيمسح نسَخه وتقييماته", () => {
    const { db, work } = recorded();
    rateVersion(db, "u1", work.workId, work.versions[0].id, 5);
    deleteWork(db, "u1", work.workId);
    expect(listWorks(db, "u1").total).toBe(0);
    for (const table of ["works", "work_versions", "ratings"]) {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
        n: number;
      };
      expect(row.n).toBe(0);
    }
  });
});
