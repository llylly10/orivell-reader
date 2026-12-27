import test from "node:test";
import assert from "node:assert/strict";
import { buildDuplicateReport, canonUrl, extractCleanContent } from "../lib/duplicates.ts";

function makeItem(overrides) {
  return {
    id: "1",
    url: "https://x.com/i/status/1001",
    title: "Default title for testing duplicates",
    author: "@alice Alice",
    source: "X",
    topic: "ai",
    addedAt: 1700000000000,
    words: 50,
    rawText: "**@alice** · Alice\n\nDefault body content that is long enough to hash properly.",
    mediaSrcs: [],
    quoteUrls: [],
    hrefs: [],
    highlights: 0,
    glosses: 0,
    pct: 0,
    ...overrides,
  };
}

test("extractCleanContent strips X wrapper lines and normalizes em-dashes", () => {
  const raw = [
    "**@someone** · Someone",
    "",
    "Claude Code — best practices for context management",
    "",
    "♥ 420 🔁 58 💬 12",
    "",
    "_Wed Oct 21 14:22:01 +0000 2026_",
  ].join("\n");

  const res = extractCleanContent(raw);
  assert.equal(res.paragraphs.length, 1);
  assert.equal(res.paragraphs[0], "Claude Code - best practices for context management");
  assert.ok(!res.bodyNorm.includes("someone"));
  assert.ok(!res.bodyNorm.includes("420"));
});

test("viral cross-account reposts match stripped body hash and pre-select annotated or richer item", () => {
  const a = makeItem({
    id: "a1",
    url: "https://x.com/i/status/111",
    title: "10 GitHub repositories every AI engineer should know in 2026",
    author: "@copycat Copycat",
    rawText: "**@copycat** · Copycat\n\n10 GitHub repositories every AI engineer should know in 2026: number one is a great toolkit.\n\n♥ 12\n\n_Thu Oct 22 10:00:00 +0000 2026_",
  });
  const b = makeItem({
    id: "a2",
    url: "https://x.com/i/status/222",
    title: "🚨 10 GitHub repositories every AI engineer should know in 2026",
    author: "@orig Author",
    highlights: 2,
    rawText: "**@orig** · Author\n\n10 GitHub repositories every AI engineer should know in 2026: number one is a great toolkit!\n\n♥ 3500 🔁 800\n\n_Wed Oct 21 08:00:00 +0000 2026_",
  });

  const report = buildDuplicateReport([a, b]);
  assert.equal(report.groups.length, 1);
  const g = report.groups[0];
  assert.equal(g.category, "content");
  assert.equal(g.kind, "text");
  // Annotated item a2 must be the single recommended keep
  assert.deepEqual(g.recommendedKeepIds, ["a2"]);
});

test("quote-chain overlap marks original vs quoter and keeps substantive angles while unchecking water reposts", () => {
  const orig = makeItem({
    id: "orig",
    url: "https://x.com/i/status/90001",
    title: "We just open-sourced our fast Rust PDF parser for local workflows",
    rawText: "**@maker** · Maker\n\nWe just open-sourced our fast Rust PDF parser for local workflows, running in WebAssembly.",
  });
  const deepAngle = makeItem({
    id: "angle",
    url: "https://x.com/i/status/90002",
    title: "实测了一下这个 Rust PDF 解析器，在中文双栏论文上的表现比传统方案稳很多",
    quoteUrls: ["https://x.com/i/status/90001"],
    rawText:
      "**@reviewer** · Reviewer\n\n实测了一下这个 Rust PDF 解析器，在中文双栏论文上的表现比传统方案稳很多，尤其是表格不会乱序。\n\n> 引用 @maker\n> We just open-sourced our fast Rust PDF parser",
  });
  const waterRepost = makeItem({
    id: "water",
    url: "https://x.com/i/status/90003",
    title: "卧槽太强了收藏！",
    quoteUrls: ["https://x.com/i/status/90001"],
    rawText: "**@spam** · Spam\n\n卧槽太强了收藏！\n\n> 引用 @maker\n> We just open-sourced our fast Rust PDF parser",
  });

  const report = buildDuplicateReport([orig, deepAngle, waterRepost]);
  assert.equal(report.groups.length, 1);
  const g = report.groups[0];
  assert.equal(g.category, "media_quote");
  assert.equal(g.kind, "quote");
  assert.equal(g.items.find((x) => x.id === "orig")?.role, "original");
  assert.equal(g.items.find((x) => x.id === "angle")?.role, "quoter");
  // Substantive angle + original are kept by default; water repost (<16 chars own note) is unchecked!
  assert.ok(g.recommendedKeepIds.includes("orig"));
  assert.ok(g.recommendedKeepIds.includes("angle"));
  assert.ok(!g.recommendedKeepIds.includes("water"));
});

test("multiple shared links and images on the same pair collapse into a single group without spam duplicates", () => {
  const p1 = makeItem({
    id: "p1",
    url: "https://x.com/i/status/501",
    title: "Best frontend design inspiration galleries",
    mediaSrcs: ["https://pbs.twimg.com/media/AbCdEf123.jpg", "https://pbs.twimg.com/media/XyZ987.jpg"],
    hrefs: ["https://footer.design/?utm_source=x", "https://60fps.design/", "https://github.com/morluto/rea"],
    rawText: "Frontend design galleries and tools worth bookmarking for UI work.",
  });
  const p2 = makeItem({
    id: "p2",
    url: "https://x.com/i/status/502",
    title: "前端做界面没灵感时我常翻的几个灵感站",
    mediaSrcs: ["https://pbs.twimg.com/media/AbCdEf123.jpg", "https://pbs.twimg.com/media/XyZ987.jpg"],
    hrefs: ["https://www.footer.design", "https://60fps.design", "https://github.com/morluto/rea.git"],
    rawText: "前端做界面没灵感时我常翻的几个网站，做落地页和动效参考非常实用。",
  });

  const report = buildDuplicateReport([p1, p2]);
  assert.equal(report.groups.length, 1);
  const g = report.groups[0];
  assert.equal(g.sharedThumbs.length, 2);
  assert.ok(g.overlapItems.includes("github.com/morluto/rea"));
  assert.ok(g.overlapItems.includes(canonUrl("https://footer.design")));
  // Different-angle resource/media group keeps both checked by default
  assert.equal(g.recommendedKeepIds.length, 2);

  // Once dismissed ("different angles, keep all"), it moves to dismissedGroups
  const afterDismiss = buildDuplicateReport([p1, p2], new Set([g.memberKey]));
  assert.equal(afterDismiss.groups.length, 0);
  assert.equal(afterDismiss.dismissedGroups.length, 1);
});
