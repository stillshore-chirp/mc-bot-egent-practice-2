import { z } from "zod";
import type { Intent, Job, RoomState, Message, Plan } from "./model.js";
import { schedule } from "./model.js";
import { unfinished, type Change } from "./queue.js";

export const decision = z.strictObject({
  action: z.enum([
    "start",
    "insert",
    "replace",
    "interrupt",
    "pause",
    "resume",
    "cancel",
    "before",
    "after",
    "detach",
    "schedule",
    "edit",
    "accept",
    "reject",
    "retry",
    "clarify",
    "suggest",
    "answer",
  ]),
  id: z.int().positive().nullable(),
  other: z.int().positive().nullable(),
  title: z.string().min(1).max(96).nullable(),
  priority: z.int().min(0).max(100).nullable(),
  schedule: schedule.nullable(),
});
export type Direction = z.infer<typeof decision>;
const filler =
  /^(?:そのまま|今すぐ|とにかく|すぐに?|早く|お任せ|では|じゃあ|それで|もう|いいから|まず|作業を?|を|、| |お願いして)/u;
export const proceed =
  /^(?:やって|やれ|実行|進め|始め|動いて|着手|お願い|任せる|続けて|行動して|開始)(?:して|て|ろ|ください|いいよ|ね|よ|下さい|する|。|！|!|くれ|くださいね|てよ|てね){0,3}$/u;
export function isGo(text: string) {
  let t = text.normalize("NFKC").trim();
  if (t.length > 64) return false;
  while (filler.test(t)) t = t.replace(filler, "");
  return proceed.test(t);
}
export function questionRoot(s: RoomState, m: Message) {
  if (m.thread === null || (m.channel ?? "dashboard") !== "dashboard") return;
  return s.messages.find(
    (v) =>
      v.id === m.thread &&
      v.id < m.id &&
      v.from === "system" &&
      (v.channel ?? "dashboard") === "dashboard" &&
      v.topic === "question" &&
      v.job !== null,
  );
}
export function consultHistory(s: RoomState, m: Message) {
  const channel = m.channel ?? "dashboard";
  const root = m.thread;
  const question = questionRoot(s, m);
  const recent = s.messages
    .filter((v) => {
      if (
        v.id >= m.id ||
        (v.channel ?? "dashboard") !== channel ||
        v.from === "system"
      )
        return false;
      if (root !== null) return v.id === root || v.thread === root;
      const origin = v.thread ? s.messages.find((r) => r.id === v.thread) : v;
      return (
        (origin?.topic === m.topic || v.topic === m.topic) &&
        m.at - v.at <= 45 * 60_000
      );
    })
    .slice(0, question ? 11 : 12)
    .reverse();
  if (question) recent.unshift(question);
  return recent.map((v) => ({
    from: v.from,
    text: v.text,
    id: v.id,
    job: v.job,
    resolved: v.resolved,
  }));
}
export function taskName(i: Intent) {
  switch (i.kind) {
    case "farm":
      return (
        {
          wheat: "小麦",
          potatoes: "ジャガイモ",
          carrots: "ニンジン",
          beetroots: "ビートルート",
        }[i.crop] +
        " " +
        String(i.count) +
        "株・" +
        {
          sow: "播種",
          mature: "成熟",
          harvest: "収穫",
          replant: "収穫と植え直し",
        }[i.finish] +
        (i.store ? "・保管" : "")
      );
    case "supply":
      return i.item + " × " + String(i.count) + " を確保";
    case "build":
      return "設計 v" + String(i.version) + " を施工";
    default:
      return {
        sleep: "ベッドで就寝",
        move: "移動",
        look: "注視",
        explore: "探索",
        control: "操作",
        patrol: "巡回",
        equip: "装備",
        clear: "整地",
        dig: "掘削",
        timber: "伐採",
      }[i.kind];
  }
}
export function sessionJobs(s: RoomState, m: Message) {
  return s.jobs
    .filter(unfinished)
    .slice(0, 32)
    .map((j) => ({
      id: j.id,
      title: m.channel === "game" ? taskName(j.intent) : j.title,
      intent: j.intent,
      status: j.status,
      phase: m.channel === "game" ? undefined : j.phase,
      priority: j.priority,
      parent: j.parent,
      schedule: j.schedule,
      kind: j.intent.kind,
    }));
}
export const inquiry =
  /(?:できますか|できる[？?]|できるかな|できるか|可能[?？]|[?？]$|教えて|相談だけ|したらどう|しないで|やらないで|作らないで|しなくていい|するな|しないこと|やめてお|提案だけ|案だけ|まだ実行|実行せず|作らず|頼んだら|と言ったら|といったら|もしも|なぜ|どうして|どうやって|どんな|状況は|してる[？?]|[「『])/u;
export function localTask(raw: string): Intent | undefined {
  const t = raw
    .normalize("NFKC")
    .trim()
    .replace(/[。!]+$/u, "");
  if (
    /^(?:(?:今すぐ|近くの|空いている|空いた|今日は|今夜は?|毎晩|毎夜|夜になったら|夜は|夜に|もう|そろそろ|暗くなったら|ベッドで|ベッドに|、| )*)(?:寝て|眠って|就寝して|寝よう|ベッドを使って|ベッドに入って)(?:ね|よ|ほしい|欲しい|ください|くれ|ほしいです)?$/u.test(
      t,
    )
  )
    return { kind: "sleep" };
  if (
    inquiry.test(t) ||
    /[?？]|なら|あとで|後で|から|ついで|先に|つけて|代わり|以外|条件|中止|キャンセル|変更|ところ|と一緒|頼んだ|言った/u.test(
      t,
    )
  )
    return;
  if (
    /^(?:今すぐ|周囲を|周りを|あたりを|ここで|その場で|一度|一回|ちょっと|、| )*(?:見回して|見渡して|見回す|見て回って)(?:ください|くれ|ね)?$/u.test(
      t,
    )
  )
    return { kind: "explore", target: { x: 0, y: 0, z: 0 } };
  const match =
    /^(?:今すぐ|まず|ちょっと|近くで|近くに|ここに|ここで|付近に|、| )*(?:(小麦|じゃがいも|ジャガイモ|人参|にんじん|ニンジン|ビートルート|作物|畑|農耕|農業)(?:の畑|の種|畑)?)(?:を|の|、| )*(?:(\d{1,2})(?:株|個|つ|マス))?(?:育てて|育てる|育てきって|栽培して|栽培を始めて|植えて|作って|つくって|耕して|始めて|やって|して|お願い|をお願いします|収穫して植え直して|育てて収穫して|育てて収穫して植え直して)(?:ください|ほしい|欲しい|くれ|ね|よ|ほしいです)?$/u.exec(
      t,
    );
  if (
    match &&
    (!match[2] || (Number(match[2]) >= 1 && Number(match[2]) <= 64))
  ) {
    const crop = /ジャガイモ|じゃがいも/u.test(t)
      ? "potatoes"
      : /人参|ニンジン|にんじん/u.test(t)
        ? "carrots"
        : t.includes("ビートルート")
          ? "beetroots"
          : "wheat";
    return {
      kind: "farm",
      crop,
      target: null,
      count: Number(match[2] ?? 1),
      finish: t.includes("植え直")
        ? "replant"
        : t.includes("収穫")
          ? "harvest"
          : /植えて|畑を作|畑をつく/u.test(t)
            ? "sow"
            : "mature",
      store: false,
    };
  }
  const wool =
    /^(?:(白|黒|赤|青|緑|黄|桃|紫|水|茶|灰|黄緑|赤紫|薄灰|橙|青緑)(?:色の|い|の)?)?羊毛(?:を|が)?(?:(\d{1,3})(?:個|つ|枚)?)?(?:ハサミで|はさみで)?(?:集めて|刈って|刈り取って|調達して|用意して|取ってきて)(?:ほしい|ください|くれ)?$/u.exec(
      t,
    );
  if (wool) {
    const colors: Record<string, string> = {
      白: "white",
      黒: "black",
      赤: "red",
      青: "blue",
      緑: "green",
      黄: "yellow",
      桃: "pink",
      紫: "purple",
      水: "light_blue",
      茶: "brown",
      灰: "gray",
      黄緑: "lime",
      赤紫: "magenta",
      薄灰: "light_gray",
      橙: "orange",
      青緑: "cyan",
    };
    const count = Number(wool[2] ?? 1);
    if (count > 0)
      return {
        kind: "supply",
        item: (colors[wool[1] ?? "白"] ?? "white") + "_wool",
        count,
      };
  }
  const bed =
    /^(?:(?:赤い|白い)?ベッド)(?:を|が)?(?:1個|一つ|1つ)?(?:作って|調達して|用意して|確保して|手に入れて|クラフトして)(?:ほしい|ください|くれ)?$/u.exec(
      t,
    );
  if (bed)
    return {
      kind: "supply",
      item: t.startsWith("赤") ? "red_bed" : "white_bed",
      count: 1,
    };
}
export function isTaskTurn(t: string) {
  return (
    isGo(t) ||
    !!localTask(t) ||
    /畑|農業|農耕|栽培|耕し|収穫|植え|播種|作業[をのに]|依頼[をの]|キュー|寝具|ベッド|寝て|眠って|睡眠|就寝|寝よう|寝られ|寝れる|備蓄|育て|見渡して|手伝って|運んで|入手して|取りに行って|集めて|持ってきて|整地して|巡回して|移動して|見に行って|確認して|建て直して|再開して|中止して|いったん保留|まとめて|統合して|分割して|割り込|優先|工程|作業状況|一旦保留|(?:#|＃)\d+|承認|却下|再試行|キャンセル|作って|作成して|調達して|建てて|建築して|用意して|掘って|伐採して|見回して/u.test(
      t,
    )
  );
}
export function localEdit(text: string, jobs: Job[]): Change | undefined {
  const t = text
    .normalize("NFKC")
    .trim()
    .replace(/[。!]+$/u, "");
  const d =
    /^#(\d+)(?:を)?(?:作業)?(?:#(\d+)(?:の|に)?)?(最優先|割り込み|割り込ませて|保留|一時停止|中止|取消|キャンセル|再開|分割|独立|前|後|あと|途中に挿入|挿入|統合|まとめる|優先度(\d{1,3}))(?:へ|に|する|して|させて|ください|移動|変更)*$/u.exec(
      t,
    );
  if (!d) return;
  const id = Number(d[1]),
    j = jobs.find((x) => x.id === id);
  if (!j) throw Error();
  const action = d[3];
  if (!action) throw Error();
  if (/分割|独立/u.test(action)) return { op: "arrange", action: "detach", id };
  if (d[2] && !/前|後|あと|挿入|統合|まとめる/u.test(action)) throw Error();
  if (d[2])
    return {
      op: "arrange",
      action:
        action === "前"
          ? "before"
          : /後|あと/u.test(action)
            ? "after"
            : "insert",
      id,
      other: Number(d[2]),
    };
  if (/前|後|あと|挿入|統合|まとめる/u.test(action)) throw Error();
  const priority = d[4] ? Number(d[4]) : j.priority;
  if (priority > 100) throw Error();
  return {
    op: "job",
    action: d[4]
      ? "edit"
      : /最優先|割り込/u.test(action)
        ? "interrupt"
        : /保留|一時停止/u.test(action)
          ? "pause"
          : action === "再開"
            ? "resume"
            : "cancel",
    id,
    priority,
    deadline: j.deadline,
  };
}
export function asPlan(i: Intent, t: string, d: Direction | undefined): Plan {
  return {
    intent: i,
    title: d?.title ?? taskName(i),
    priority: d?.priority ?? 50,
    schedule:
      d?.schedule ??
      (i.kind === "sleep" && /毎晩|毎夜/u.test(t)
        ? { when: "repeat", seconds: 30 }
        : { when: "now" }),
    goal: t.slice(0, 180),
    deadline: null,
  };
}
