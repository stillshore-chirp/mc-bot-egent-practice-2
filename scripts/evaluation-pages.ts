import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { format } from "prettier";
import { z } from "zod";
import { article, benchmark, type Archive } from "./evaluation-articles.js";
import { history } from "./evaluation-history.js";
import { publicResults } from "./evaluation-data.js";

const slug = z.string().regex(/^[a-z]+(?:-[a-z]+)*$/u);
const catalog = z.strictObject({
  articles: z
    .array(
      z.strictObject({
        slug,
        title: z.string().regex(/^[\p{L}\d ・ー]+$/u),
        benchmark: z
          .strictObject({ series: z.int().positive(), subject: z.string() })
          .optional(),
      }),
    )
    .min(1),
  featured: z.array(slug).min(1),
});
const root = "docs/evaluation/";
const start = "<!-- evidence -->",
  end = "<!-- /evidence -->";
const read = (path: string) => readFileSync(path, "utf8");

export async function replaceSection(text: string, generated: string) {
  const [before, tail, ...extra] = text.split(start);
  const [old, after, ...more] = (tail ?? "").split(end);
  if (
    before === undefined ||
    !tail ||
    extra.length ||
    before.includes(end) ||
    old === undefined ||
    after === undefined ||
    more.length
  )
    throw Error("one generated section required");
  return (
    before +
    start +
    "\n\n" +
    (await format(generated, { parser: "markdown" })).trim() +
    "\n\n" +
    end +
    after
  );
}

export function checkLinks(
  page: string,
  markdown: string,
  pages: Map<string, string>,
) {
  for (const m of markdown.matchAll(/!?\[[^\]\n]*\]\(([^)\n]*)\)/gu)) {
    const href = m[1] ?? "";
    if (href.startsWith("https://")) continue;
    const [path, anchor] = decodeURIComponent(href).split("#");
    const target = path ? normalize(join(dirname(page), path)) : page;
    if (
      !href ||
      target.startsWith("..") ||
      path?.startsWith("/") ||
      (!pages.has(target) && !existsSync(target))
    )
      throw Error("missing link in " + page + " " + href);
    if (anchor) {
      const title = pages.get(target) ?? read(target);
      const headings = Array.from(title.matchAll(/^#{1,6} (.+)$/gmu), (h) =>
        (h[1] ?? "")
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s_-]/gu, "")
          .replaceAll(" ", "-"),
      );
      if (!headings.includes(anchor))
        throw Error("missing heading in " + page + " " + href);
    }
  }
}

export async function generate(
  input: unknown,
  archive: Archive,
  results: ReturnType<typeof publicResults>,
  source = read,
) {
  const { articles, featured } = catalog.parse(input);
  const pages = new Map<string, string>();
  const rows = new Map<string, string>();
  const toc: string[] = [];
  for (const entry of articles) {
    const { slug, title, benchmark: spec } = entry;
    if (rows.has(slug) || slug === "template")
      throw Error("reserved or duplicate page");
    const path = root + slug + ".md",
      body = source(path);
    if (!body.startsWith("# " + title + "\n"))
      throw Error("report title " + path);
    const data = spec
      ? benchmark(results, spec.series, spec.subject)
      : article(slug, archive);
    const rendered = await replaceSection(body, data.detail);
    const manual = [rendered.split(start)[0], rendered.split(end)[1]].join(" ");
    if (
      /\d(?:[\d,.]*\d)?\s*(?:%|ms|秒|本|字|件|往復|回|チャンク|KiB|→|\/\d)/u.test(
        manual,
      )
    )
      throw Error("measurements belong in generated section " + path);
    pages.set(path, rendered);
    toc.push(
      `- [${title}](${slug}.md) ・ ${data.context.replaceAll("<br>", "・")}`,
    );
    rows.set(
      slug,
      `| ${title} | ${data.result} | ${data.context} | [読む](${path}) |`,
    );
  }
  if (new Set(featured).size !== featured.length)
    throw Error("duplicate selection");
  const listing = featured.map((key) => {
    const row = rows.get(key);
    if (!row) throw Error("unregistered article");
    return row;
  });
  pages.set(
    "README.md",
    await replaceSection(
      source("README.md"),
      [
        "| 検証テーマ | 主な結果 | 条件・対象版 | 詳細 |",
        "| --- | --- | --- | --- |",
        ...listing,
        "",
        "[全レポートと集計手順](docs/evaluation/README.md)　各行は当時の試験結果です。現行版の性能や実際の請求額はこの表から推定できません。",
      ].join("\n"),
    ),
  );
  pages.set(
    root + "README.md",
    await replaceSection(source(root + "README.md"), toc.join("\n")),
  );
  return pages;
}

export async function reportPages() {
  const pages = await generate(
    JSON.parse(read(root + "catalog.json")),
    history(),
    publicResults(),
  );
  for (const name of readdirSync(root)) {
    if (
      name.endsWith(".md") &&
      !pages.has(root + name) &&
      name !== "template.md"
    )
      throw Error("unlisted report");
  }
  for (const [path, body] of pages) {
    const section =
      path === "README.md"
        ? body.split("## 検証実績\n")[1]?.split("## 動作の流れ\n")[0]
        : body;
    if (!section?.includes(start)) throw Error("missing section " + path);
    checkLinks(path, section, pages);
  }
  checkLinks(root + "template.md", read(root + "template.md"), pages);
  return pages;
}

export function differences(pages: Map<string, string>, source = read) {
  return [...pages.keys()].filter((path) => pages.get(path) !== source(path));
}
