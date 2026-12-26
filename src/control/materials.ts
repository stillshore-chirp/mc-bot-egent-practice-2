import type { Job, RoomState } from "./model.js";
import {
  due,
  order,
  materialQuestion,
  type Context,
  type World,
} from "./planning.js";
import { revise } from "./queue.js";

// Follow the same first missing ingredient as gather(). A reversible
// storage recipe can unpack existing stock, but is not a new source.
export function materialGap(j: Job, w: World, c: Context) {
  if (j.intent.kind !== "supply" || j.dimension !== c.dimension) return;
  let item = j.intent.item,
    required = j.intent.count;
  const path = new Set<string>();
  for (let depth = 0; depth <= 4; depth++) {
    const missing = required - (c.stock[item] ?? 0);
    if (missing <= 0) return;
    const recipe = w.recipe(item, c.stock);
    if (recipe?.missing === 0) return;
    const part = Object.entries(recipe?.input ?? {}).find(
      ([name, n]) => (c.stock[name] ?? 0) < n,
    );
    if (!part || !recipe || depth === 4 || path.has(part[0]))
      return { item, missing };
    const [source, n] = part;
    const reverse = w.recipe(source, c.stock);
    if (
      recipe.count > 1 &&
      n === 1 &&
      reverse?.input[item] === recipe.count &&
      reverse.count === 1 &&
      reverse.missing > 0 &&
      Object.keys(reverse.input).length === 1
    )
      return { item, missing, packing: source };
    path.add(item);
    item = source;
    required = n * Math.ceil(missing / recipe.count);
  }
}
export function materialStatus(
  j: Job,
  gap: NonNullable<ReturnType<typeof materialGap>>,
) {
  if (j.intent.kind !== "supply") throw Error();
  const label: Record<string, string> = {
    diamond: "ダイヤモンド",
    diamond_sword: "ダイヤモンドの剣",
    stick: "棒",
    iron_ingot: "鉄インゴット",
    gold_ingot: "金インゴット",
  };
  return (
    "#" +
    String(j.id) +
    " " +
    (label[j.intent.item] ?? j.intent.item) +
    "の依頼で、" +
    (label[gap.item] ?? gap.item) +
    "があと" +
    String(gap.missing) +
    "個必要です。" +
    (gap.packing ? "圧縮加工では増えません。" : "") +
    "入手後に手持ちを再確認します。"
  );
}
export function openMaterial(s: RoomState, j: Job) {
  if (
    j.status !== "waiting" ||
    j.intent.kind !== "supply" ||
    !j.phase.endsWith(materialQuestion(""))
  )
    return;
  const questions = s.messages.filter(
    (m) => m.job === j.id && m.topic === "question" && !m.resolved,
  );
  const [q] = questions;
  if (
    questions.length === 1 &&
    q?.from === "system" &&
    q.approval === null &&
    !q.proposal &&
    !q.draft &&
    q.text === j.title + " ・ " + j.phase
  )
    return q;
}

// Older consultations could insert a packing job under the product. Only
// remove that ordering edge on positive inventory evidence. Keep the job,
// unresolved question and any independent orders exactly as entered.
export function revisitPacking(s: RoomState, child: Job, w: World, c: Context) {
  if (
    !child.parent ||
    child.intent.kind !== "supply" ||
    child.intent.count !== 1 ||
    child.cycles ||
    child.schedule.when !== "now" ||
    !openMaterial(s, child)
  )
    return false;
  const parent = s.jobs.find((j) => j.id === child.parent);
  if (
    parent?.status !== "queued" ||
    parent.intent.kind !== "supply" ||
    parent.dimension !== c.dimension ||
    parent.cycles ||
    !parent.triggered ||
    s.jobs.some((j) => j.parent === child.id)
  )
    return false;
  const packed = child.intent.item;
  if (
    child.phase !== materialQuestion(packed) ||
    !s.messages.some(
      (m) =>
        m.job === parent.id &&
        m.from === "system" &&
        m.topic === "question" &&
        m.id < child.id &&
        m.resolved &&
        m.approval === null &&
        m.text.endsWith(" ・ " + materialQuestion(packed)),
    )
  )
    return false;
  const prefix =
    "#" + String(child.id) + " 会話・#" + String(parent.id) + "へ工程を挿入 ";
  if (!s.changes.some((change) => change.text.startsWith(prefix))) return false;
  const recipe = w.recipe(parent.intent.item, c.stock);
  if (!recipe) return false;
  const raw = Object.keys(recipe.input).find((k) => {
    const unpack = w.recipe(k, c.stock);
    return (
      unpack &&
      unpack.count > 1 &&
      unpack.input[packed] === 1 &&
      w.recipe(packed, c.stock)?.input[k] === unpack.count
    );
  });
  if (!raw) return false;
  if (
    recipe.missing > 0 &&
    (c.stock[parent.intent.item] ?? 0) < parent.intent.count
  ) {
    const gap = materialGap(parent, w, c);
    if (gap?.packing !== packed) return false;
    const status = materialStatus(parent, gap);
    if (parent.phase === status) return false;
    parent.phase = status;
    return true;
  }
  revise(
    s,
    { op: "arrange", action: "detach", id: child.id },
    c,
    "材料を確認・圧縮工程を分離",
  );
  parent.phase = "材料を確認 ・ 製作を再評価";
  return true;
}

// One craft at a time. A diamond block can be unpacked, but a recipe
// which packs nine diamonds is not a source of fresh diamonds.
export function diamondShortage(j: Job, w: World, c: Context) {
  const i = j.intent;
  if (
    i.kind !== "supply" ||
    j.dimension !== c.dimension ||
    !w.visibleFloor ||
    !["overworld", "minecraft:overworld"].includes(c.dimension) ||
    (c.stock[i.item] ?? 0) >= i.count
  )
    return 0;
  const needed =
    i.item === "diamond" ? i.count : w.recipe(i.item, c.stock)?.input.diamond;
  if (!needed) return 0;
  const missing = needed - (c.stock.diamond ?? 0);
  if (
    missing <= 0 ||
    (c.stock.diamond_block && w.recipe("diamond", c.stock)?.missing === 0)
  )
    return 0;
  return missing;
}

export function canSource(
  s: RoomState,
  j: Job,
  w: World,
  c: Context,
  now: number,
) {
  return (
    s.mode === "auto" &&
    (!j.deadline || now <= j.deadline) &&
    !s.locks.some((k) => k === "move_to" || k === "dig" || k === "equip") &&
    diamondShortage(j, w, c) > 0
  );
}

export function miningOrder(s: RoomState, w: World, c: Context, now: number) {
  return s.jobs
    .filter(
      (j) =>
        j.sourcingDiamond && due(j, s, c, now) && canSource(s, j, w, c, now),
    )
    .sort(order)[0];
}
