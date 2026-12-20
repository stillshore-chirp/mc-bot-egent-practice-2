import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { article, reduction } from "../../scripts/evaluation-articles.js";
import { publicResults } from "../../scripts/evaluation-data.js";
import { currentRecords, history } from "../../scripts/evaluation-history.js";
import {
  checkLinks,
  differences,
  generate,
  replaceSection,
  reportPages,
} from "../../scripts/evaluation-pages.js";

const file = (p: string) => readFileSync(p, "utf8");
const config: unknown = JSON.parse(file("docs/evaluation/catalog.json"));

it("keeps checked-in reports reproducible without private inputs", async () => {
  const once = await reportPages();
  expect(differences(once)).toEqual([]);
  expect(
    await generate(
      config,
      history(),
      publicResults(),
      (path) => once.get(path) ?? file(path),
    ),
  ).toEqual(once);
  expect(
    differences(once, (p) => file(p).replace("中央値", "古い値")),
  ).toContain("README.md");
  expect(differences(once, (p) => file(p).replace("█", " "))).toContain(
    "docs/evaluation/observation-performance.md",
  );
});
it("selects entries explicitly and adds a new series using the template", async () => {
  const slug = "observation-repeat",
    title = "通常観測の再測定";
  const articles = [
    { slug, title, benchmark: { series: 1, subject: "observation" } },
    { slug: "terrain-navigation", title: "複雑な地形での往復" },
  ];
  const pages = await generate(
    { articles, featured: [slug] },
    history(),
    publicResults(),
    (path) =>
      path.endsWith(slug + ".md")
        ? file("docs/evaluation/template.md").replace("検証テーマ", title)
        : file(path),
  );
  expect(pages.get("README.md")).toContain(title);
  expect(pages.get("README.md")).not.toContain("terrain-navigation.md");
  expect(pages.get("docs/evaluation/README.md")).toContain(
    "terrain-navigation.md",
  );
  expect(pages.get("docs/evaluation/" + slug + ".md")).toContain(
    "result-1.json",
  );
  await expect(
    generate({ articles, featured: [slug] }, history(), [], file),
  ).rejects.toThrow();
});
it("follows a correction through table, graph and overview while preserving commentary", async () => {
  const { book, get } = history();
  const old = get("211.observation");
  const p = book.pulls.find((p) => p.pr === 211);
  if (!p) throw Error();
  p.records.push({
    ...old,
    key: "211.test-correction",
    supersedes: old.key,
    values: { ...old.values, after_median_ms: [0.713] },
  });
  const path = "docs/evaluation/observation-performance.md";
  const pages = await generate(
    config,
    currentRecords(book),
    publicResults(),
    (p) => file(p) + (p === path ? "手書きの考察" : ""),
  );
  expect(pages.get("README.md")).toContain("0.713 ms");
  expect(pages.get(path)?.match(/0\.713/gu)).toHaveLength(2);
  expect(pages.get(path)).toContain("211.test-correction");
  expect(pages.get(path)).toContain("手書きの考察");
});
it("rejects wrong units, denominator, procedure, measurement revision and broken references", async () => {
  const a = history();
  const leg = a.get("229.final");
  const route = () => article("terrain-navigation", a);
  leg.values.legs_count = [1, 1];
  expect(route).toThrow();
  leg.values.legs_count = [116, 116];
  leg.revision = "aaaaaaaa";
  expect(route).toThrow();
  const row = a.get("211.common");
  const performance = () => article("observation-performance", a);
  row.values.after_median_seconds = row.values.after_median_ms ?? [1];
  delete row.values.after_median_ms;
  expect(performance).toThrow();
  row.values.after_median_ms = [1];
  row.conditions = { procedure: "mock-api" };
  expect(performance).toThrow();
  expect(() => a.get("211.not-found")).toThrow();
  for (const href of [
    "#消えた節",
    "missing.md",
    "missing.png",
    "../outside.md",
  ]) {
    expect(() =>
      checkLinks("README.md", "![x](" + href + ")", new Map()),
    ).toThrow();
  }
  await expect(replaceSection("manual", "new")).rejects.toThrow();
  await expect(
    replaceSection(
      "<!-- evidence --><!-- evidence --><!-- /evidence -->",
      "new",
    ),
  ).rejects.toThrow();
});
it("displays a percentage only for a measured comparable pair with a positive baseline", () => {
  expect(reduction(163399, 88994, true)).toBe("約45.5%減");
  expect(reduction(0, 1, true)).toBe("");
  expect(reduction(1, 0, true)).toBe("約100.0%減");
  expect(reduction(1, null, true)).toBe("");
  expect(reduction(null, 1, true)).toBe("");
  expect(reduction(1, 2, false)).toBe("");
});
