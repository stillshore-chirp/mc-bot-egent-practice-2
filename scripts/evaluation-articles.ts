import {
  type Historical,
  type history,
  repository,
} from "./evaluation-history.js";
import { type publicResults } from "./evaluation-data.js";

export type Archive = ReturnType<typeof history>;
export interface Article {
  result: string;
  context: string;
  detail: string;
}
const comma = new Intl.NumberFormat("en-US");
const num = (value: number) => comma.format(value);

export function reduction(
  before: number | null,
  after: number | null,
  comparable: boolean,
) {
  if (!comparable || before === null || after === null || before <= 0)
    return "";
  const rate = ((before - after) / before) * 100;
  return rate === 0
    ? "増減なし"
    : `約${Math.abs(rate).toFixed(1)}%${rate > 0 ? "減" : "増"}`;
}

function single(row: Historical, name: string) {
  const cell = row.values[name];
  if (cell?.length !== 1)
    throw Error(`unit or denominator: ${row.key}/${name}`);
  return cell[0];
}

function pair(row: Historical, name: string, precision: number) {
  const a = single(row, "before_" + name);
  const b = single(row, "after_" + name);
  const label = (n: number) => (precision ? n.toFixed(precision) : num(n));
  return {
    a,
    b,
    from: label(a),
    to: label(b),
    range: `${label(a)} → ${label(b)}`,
  };
}

function evidence(
  archive: Archive,
  rows: Historical[],
  path?: string,
  anchor?: string,
) {
  const row = rows[0];
  if (!row) throw Error("empty article");
  const pr = row.key.split(".")[0];
  const sources = [...new Set(rows.flatMap((r) => r.sources))];
  const links = sources
    .filter((s) => s.includes("/pull/"))
    .map(
      (s) =>
        `[${s.includes("#") ? "補足" : "PR #" + s.slice(s.lastIndexOf("/") + 1)}](${s})`,
    );
  if (path) {
    const doc = archive.book.pulls.find((p) => String(p.pr) === pr);
    const source = [
      ...(doc?.documents ?? []),
      ...(doc?.priorDocuments ?? []),
    ].find((s) => s.endsWith("/" + path));
    if (!source) throw Error("missing protocol source");
    links.push(`[当時の手順](${source}#${anchor})`);
  }
  const keys = rows.map((r) => r.key);
  return `### 公開記録と出典

[回収台帳](../../evaluation/history/ledger.json) で ${keys.join("、")} を検索できます。

${links.join(" ・ ")}

\`npm run eval:summary -- --pr ${pr}\` で対象の集計を取り出せます。`;
}

function requests(archive: Archive, row: Historical): Article {
  if (
    row.conditions?.procedure !== "mock-api" ||
    row.protocol !== "stub-sequence" ||
    row.environment !== "synthetic"
  )
    throw Error("mock conditions");
  const calls = pair(row, "calls", 0),
    chars = pair(row, "chars", 0);
  const rate = reduction(chars.a, chars.b, true);
  const same = single(row, "final_state_flag") === 1;
  const state = same ? "一致" : "不一致";
  return {
    result: `${calls.range} 回<br>総文字数 ${chars.range}${rate ? "（" + rate + "）" : ""}`,
    context: "旧実装 #148<br>同一の模擬操作",
    detail: `## 比較結果

| 指標 | 変更前 | 変更後 | 増減 |
| --- | ---: | ---: | ---: |
| LLM 呼び出し（回） | ${calls.from} | ${calls.to} | ${reduction(calls.a, calls.b, true)} |
| リクエスト総文字数（字） | ${chars.from} | ${chars.to} | ${rate} |

**所持品・装備・目標の最終状態は${state}。** 割合は変更前と変更後の差を変更前で割り、最後に小数第1位へ丸めました。

${evidence(archive, [row])}`,
  };
}

// Each pair shares a linear scale with a zero origin. The labels carry the exact value.
function chart(label: string, p: ReturnType<typeof pair>) {
  const peak = Math.max(p.a, p.b);
  function bar(v: number) {
    const eighths = peak ? Math.round((32 * 8 * v) / peak) : 0;
    return "█".repeat(Math.floor(eighths / 8)) + " ▏▎▍▌▋▊▉".charAt(eighths % 8);
  }
  return `${label}
前 ${p.from.padStart(7)} ms  ${bar(p.a).trimEnd()}
後 ${p.to.padStart(7)} ms  ${bar(p.b).trimEnd()}`;
}

function observation(archive: Archive): Article {
  const get = (name: string) => archive.get("211." + name);
  const memory = get("memory"),
    parity = get("parity"),
    file = get("file");
  const rows = ["observation", "common", "close"].map(get);
  const settings = memory.conditions;
  if (
    !settings?.baseline ||
    !settings.game ||
    !settings.node ||
    memory.protocol !== "equivalence" ||
    parity.protocol !== "equivalence" ||
    file.protocol !== "file-db" ||
    [memory, parity, file, ...rows].some(
      (r) =>
        r.environment !== "synthetic" ||
        r.conditions?.baseline !== settings.baseline ||
        r.conditions?.node !== settings.node,
    ) ||
    rows.some(
      (r) =>
        r.protocol !== "paired-memory" ||
        r.conditions?.procedure !== "median-of-three" ||
        r.conditions.game !== settings.game ||
        r.conditions.samples !== 25,
    ) ||
    [memory, parity, file].some(
      (r) => r.conditions?.procedure !== "trial-summary",
    )
  )
    throw Error("paired protocol");
  const labels = ["通常観測", "記憶検索・頻出語", "近距離観測"];
  const series = rows.map((r, i) => ({
    name: labels[i] ?? r.section,
    median: pair(r, "median_ms", 3),
    p95: pair(r, "p95_ms", 3),
  }));
  const table = series
    .map(
      ({ name, median, p95 }) =>
        `| ${name} | ${median.from} | ${median.to} | ${p95.from} | ${p95.to} |`,
    )
    .join("\n");
  const graph = series
    .map(({ name, median }) => chart(name, median))
    .join("\n\n");
  const open = pair(file, "open_ms", 2);
  return {
    result: series
      .slice(0, 2)
      .map((s) => `${s.name} ${s.median.range} ms`)
      .join("<br>"),
    context: "合成データ #211<br>中央値",
    detail: `## 測定条件

Node.js ${settings.node}、Java版 ${settings.game} 用の合成地形 ${single(memory, "chunks_count")} チャンク、メモリ上の合成記憶 ${num(single(memory, "records_count"))} 件。旧版 \`${settings.baseline}\` と #211 の変更版を交互に ${single(memory, "pairs_count")} 組測りました。各回のウォームアップ後に各処理を ${rows[0]?.conditions?.samples} 回測り、各回の中央値どうし、p95 どうしの中央値をそれぞれ取っています。

## 処理時間

表の単位はすべて ms。p95 は遅い側の裾を見るための指標です。

| 処理 | 中央値・前 | 中央値・後 | p95・前 | p95・後 |
| --- | ---: | ---: | ---: | ---: |
${table}

### 中央値の比較

短いほど高速です。各組はゼロ起点で、組ごとに長い方を全幅にしています。処理をまたぐ比較には左の実測値を使ってください。

\`\`\`text
${graph}
\`\`\`

通常観測時のブロック取得は ${pair(memory, "reads_count", 0).range} 回。別途、探索・観測 ${single(parity, "observation_count")} 件と記憶検索 ${single(parity, "recall_count")} 件で新旧の結果が一致しました。

### ファイルを使う場合

別条件の合成記憶 ${num(single(file, "records_count"))} 件では、DB を開く時間が ${open.range} ms、頻出語検索は ${pair(file, "common_ms", 3).range} ms。ファイル容量も ${single(file, "added_kib")} KiB 増えました。こちらの統計量の指定は残っていないため、上の中央値には混ぜていません。

${evidence(archive, [...rows, memory, parity, file], "docs/testing.md", "観測と記憶の処理時間")}`,
  };
}

function terrain(archive: Archive): Article {
  const row = archive.get("229.final"),
    video = archive.get("229.magma");
  const legs = row.values.legs_count;
  const natural = single(row, "natural_rounds"),
    replica = single(row, "replica_rounds");
  const rounds = natural + replica;
  const median = single(row, "median_seconds"),
    longest = single(row, "max_seconds");
  if (
    row.environment !== "isolated" ||
    video.environment !== "isolated" ||
    row.protocol !== "amp-final" ||
    row.revision !== "166b8cc7" ||
    row.conditions?.procedure !== "server-readback" ||
    !row.conditions.game ||
    !row.conditions.client ||
    legs?.length !== 2 ||
    legs[1] !== rounds * 2 ||
    median > longest
  )
    throw Error("route revision or denominator");
  const calls = single(row, "calls_count");
  return {
    result: `${rounds} 往復で片道 ${legs[0]}/${legs[1]} 本成功<br>中央値 ${median.toFixed(2)} 秒`,
    context: `隔離 Paper・${row.revision}`,
    detail: `## 最終試験

対象は \`${row.revision}\`、隔離 Paper ${row.conditions.game} とクライアント ${row.conditions.client} のバージョン変換構成です。

| 測定対象 | 結果 |
| --- | ---: |
| 自然斜面 ＋ 再現区間 | ${natural} ＋ ${replica} ＝ ${rounds} 往復 |
| 片道の成功本数 / 試行本数 | ${legs[0]} / ${legs[1]} 本 |
| 片道の中央値 / 最長 | ${median.toFixed(2)} / ${longest.toFixed(2)} 秒 |
| 外部推論 | ${calls} 回 |
| 死亡 | ${single(row, "deaths_count")} 回 |

## 観戦例

![深海の再現区間でマグマを避け、折り返して別の足場を通る様子](../observation-examples/magma.webp)

修正後に別途収録した深海の再現区間です。${single(video, "speed_ratio")} 倍速。実時間は往路 ${single(video, "out_seconds").toFixed(2)} 秒、復路 ${single(video, "back_seconds").toFixed(2)} 秒、最長停止 ${single(video, "max_stop_seconds").toFixed(2)} 秒。最終試験の集計とは収録時点が異なります。

${evidence(archive, [row, video], "docs/ai-player-e2e.md", "アンプリファイドの経路判断")}`,
  };
}

export function article(slug: string, archive: Archive): Article {
  switch (slug) {
    case "llm-request-optimization":
      return requests(archive, archive.get("148.provider"));
    case "observation-performance":
      return observation(archive);
    case "terrain-navigation":
      return terrain(archive);
    default:
      throw Error("unknown report");
  }
}

export function benchmark(
  results: ReturnType<typeof publicResults>,
  series: number,
  subject: string,
): Article {
  const run = results.find((s) => s.series === series);
  const g = run?.groups.find((g) => g.subject === subject);
  const t = g?.metrics.durationMs;
  if (
    run?.status !== "finished" ||
    run.context.environment !== "synthetic" ||
    run.context.dirty !== false ||
    !run.context.revision ||
    !g ||
    t?.median == null ||
    t.p95 === null ||
    t.n !== g.denominator
  )
    throw Error("missing complete benchmark");
  const context = `合成データ・${run.context.revision.slice(0, 8)}`;
  const result = `中央値 ${t.median.toFixed(3)} ms、p95 ${t.p95.toFixed(3)} ms`;
  return {
    context,
    result,
    detail: `## 測定結果

${context}、Node.js ${run.context.node}、手順版 ${run.context.protocol}。${subject} を ${t.n} 回測定。${result}。

[公開結果 ${series}](../../evaluation/results/result-${series}.json) ・ [計測版](${repository}/commit/${run.context.revision})

\`npm run eval:summary -- --series ${series}\``,
  };
}
