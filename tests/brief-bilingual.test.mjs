import test from "node:test";
import assert from "node:assert/strict";
import {
  briefInLang,
  briefLangs,
  cleanBriefText,
  mergeBriefTranslation,
  normalizeBriefData,
  resolveBriefLang,
} from "../lib/brief.ts";

const valid = new Set([1, 5, 12, 24, 40]);

test("cleanBriefText strips ==markers== and converts em/en dashes including Chinese double em-dashes", () => {
  assert.equal(cleanBriefText("==Key finding== — 89.8%–92.3%"), "Key finding - 89.8%-92.3%");
  assert.equal(cleanBriefText("核心结论——实验在 10–20 轮间收敛"), "核心结论 - 实验在 10-20 轮间收敛");
});

test("normalizeBriefData parses paired bilingual JSON and populates en, zh, and backwards-compatible top-level fields", () => {
  const raw = {
    gist: {
      en: "The model reaches 91.2% accuracy—without extra supervision.",
      zh: "该模型在无需额外监督的情况下达到了 91.2% 的准确率——且推理成本更低。",
    },
    claims: [
      {
        en: "==Self-training== lifts accuracy from 84.0% to 91.2%.",
        zh: "==自训练==将准确率从 84.0% 提升到 91.2%。",
        cite: 12,
      },
      {
        en: "Out-of-range citation drops to zero.",
        zh: "越界引用号会归零。",
        cite: 999,
      },
    ],
    caveats: [
      {
        en: "Tested only on English benchmarks.",
        zh: "仅在英文基准集上测试。",
        cite: 40,
      },
    ],
    sections: [
      { en: "Results on tables", zh: "表格实验结果", start: 24 },
      { en: "Problem setup", zh: "问题设定", start: 1 },
      { en: "Invalid section", zh: "无效章节", start: 888 },
    ],
  };

  const brief = normalizeBriefData(raw, valid);

  assert.deepEqual(briefLangs(brief), { en: true, zh: true });
  assert.equal(resolveBriefLang(brief, "zh"), "zh");
  assert.equal(resolveBriefLang(brief, "en"), "en");

  // Top-level stays canonical English for backwards compatibility
  assert.equal(brief.gist, "The model reaches 91.2% accuracy - without extra supervision.");
  assert.equal(brief.claims[0].text, "Self-training lifts accuracy from 84.0% to 91.2%.");
  assert.equal(brief.claims[0].cite, 12);
  assert.equal(brief.claims[1].cite, 0);
  // Sections sorted ascending by start and filtered by valid paragraph numbers
  assert.deepEqual(
    brief.sections.map((s) => s.start),
    [1, 24]
  );

  // Switching between zh and en returns matching citations and localized titles
  const zh = briefInLang(brief, "zh");
  const en = briefInLang(brief, "en");
  assert.equal(zh.gist, "该模型在无需额外监督的情况下达到了 91.2% 的准确率 - 且推理成本更低。");
  assert.equal(zh.claims[0].text, "自训练将准确率从 84.0% 提升到 91.2%。");
  assert.equal(zh.claims[0].cite, 12);
  assert.deepEqual(
    zh.sections.map((s) => s.title),
    ["问题设定", "表格实验结果"]
  );
  assert.deepEqual(
    en.sections.map((s) => s.title),
    ["Problem setup", "Results on tables"]
  );
});

test("legacy single-language English brief reports only en available and merges zh translation cleanly", () => {
  const legacy = {
    gist: "A legacy English brief stored before bilingual support.",
    claims: [{ text: "First claim.", cite: 5 }],
    caveats: [{ text: "Single study.", cite: 0 }],
    sections: [{ title: "Introduction", start: 1 }],
  };

  assert.deepEqual(briefLangs(legacy), { en: true, zh: false });
  // Before backfill, preferred zh safely resolves to the available en copy
  assert.equal(resolveBriefLang(legacy, "zh"), "en");
  assert.equal(briefInLang(legacy, "en").gist, legacy.gist);

  const merged = mergeBriefTranslation(
    legacy,
    {
      gist: "双语功能上线前缓存的英文摘要。",
      claims: [{ text: "第一条论断。", cite: 999 }], // wrong cite from translator must be ignored
      caveats: [{ text: "单一研究。", cite: 123 }],
      sections: [{ title: "引言", start: 777 }], // wrong start from translator must be ignored
    },
    "zh"
  );

  assert.deepEqual(briefLangs(merged), { en: true, zh: true });
  assert.equal(resolveBriefLang(merged, "zh"), "zh");
  assert.equal(briefInLang(merged, "zh").gist, "双语功能上线前缓存的英文摘要。");
  assert.equal(briefInLang(merged, "zh").claims[0].cite, 5);
  assert.equal(briefInLang(merged, "zh").caveats?.[0].cite, 0);
  assert.equal(briefInLang(merged, "zh").sections[0].start, 1);
  assert.equal(briefInLang(merged, "en").gist, legacy.gist);
});
