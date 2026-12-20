import type {
  PlayerBodyObservation,
  PlayerOperation,
} from "../minecraft/player-body.js";
import { isAir, key, type Point } from "../minecraft/survey.js";
import { inside, type Intent, type Job, type RoomState } from "./model.js";
import type { World, Context, Step } from "./planning.js";
import type { Stores, Trip } from "./storage.js";
type Farm = Extract<Intent, { kind: "farm" }>;
const crops = {
  wheat: ["wheat_seeds", "wheat", 7],
  carrots: ["carrot", "carrot", 7],
  potatoes: ["potato", "potato", 7],
  beetroots: ["beetroot_seeds", "beetroot", 3],
} as const;
const soil = ["farmland", "grass_block", "dirt", "dirt_path"];
const grasses = ["short_grass", "grass", "fern"];
const up = (p: Point) => ({ ...p, y: p.y + 1 });
const dist = (p: Point, q: Point) =>
  Math.hypot(p.x + 0.5 - q.x, p.y - q.y, p.z + 0.5 - q.z);
function restricted(state: RoomState, c: Context, p: Point) {
  return state.zones.some(
    (z) =>
      ["protect", "noUse", "deny"].includes(z.kind) &&
      z.dimension === c.dimension &&
      inside(p, z),
  );
}
function* near(pos: Point, radius: number) {
  for (let r = 0; r <= radius; r++)
    for (let dx = -r; dx <= r; dx++)
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (const dy of [-1, 0, -2, 1, -3, 2])
          yield {
            x: Math.floor(pos.x) + dx,
            y: Math.floor(pos.y) + dy,
            z: Math.floor(pos.z) + dz,
          };
      }
}
function plots(i: Farm, job: Job, c: Context, w: World, state: RoomState) {
  const reserved = new Set(
    state.jobs
      .filter(
        (j) =>
          j !== job &&
          j.dimension === job.dimension &&
          !["done", "cancelled"].includes(j.status),
      )
      .flatMap((j) => j.field?.plots.map(key) ?? []),
  );
  const good: Point[] = [],
    dry: Point[] = [];
  const center = i.target ? up(i.target) : c.position;
  const water = new Set<string>();
  for (const p of near(center, 14)) {
    if (w.block(p) === "water") water.add(key(p));
  }
  function wet(p: Point) {
    if (!water.size) return false;
    for (let dx = -4; dx <= 4; dx++)
      for (let dz = -4; dz <= 4; dz++)
        for (let y = p.y; y <= p.y + 1; y++)
          if (water.has(key({ x: p.x + dx, y, z: p.z + dz }))) return true;
    return false;
  }
  for (const p of near(center, 10)) {
    if (i.target && p.y !== i.target.y) continue;
    const ground = w.block(p);
    if (
      !ground ||
      !soil.includes(ground) ||
      reserved.has(key(p)) ||
      restricted(state, c, p) ||
      restricted(state, c, up(p))
    )
      continue;
    const plant = w.block(up(p));
    if (
      !plant ||
      (!isAir(plant) && !grasses.includes(plant) && plant !== i.crop)
    )
      continue;
    if (!isAir(w.block(up(up(p))) ?? "")) continue;
    if (
      !i.target &&
      Math.floor(c.position.x) === p.x &&
      Math.floor(c.position.z) === p.z
    )
      continue;
    (plant === i.crop || ground === "farmland" || wet(p) || i.target
      ? good
      : dry
    ).push(p);
    if (good.length === i.count) break;
  }
  return [...good, ...dry].slice(0, i.count);
}
// Optional work only while an actual immature plant has been observed.
// Do not dig up bone blocks or schedule combat to obtain fertiliser.
export function fertilizer(
  growing: NonNullable<Step["growing"]>,
  state: RoomState,
  c: Context,
  w: World,
  view: PlayerBodyObservation,
  stores: Stores,
): Step | Trip | undefined {
  const { plant } = growing;
  if (state.locks.includes("use") || view.window || restricted(state, c, plant))
    return;
  if (c.stock.bone_meal) {
    if (dist(plant, c.position) > 3.7)
      return {
        phase: "施肥する株へ接近",
        op: {
          kind: "move_to",
          position: { x: plant.x + 0.5, y: plant.y, z: plant.z + 0.5 },
          range: 2,
        },
      };
    if (view.self.equipment.hand?.name !== "bone_meal")
      return {
        phase: "骨粉を手に持つ",
        op: { kind: "equip", item: "bone_meal", destination: "hand" },
      };
    return {
      phase: "未成熟の株に骨粉を使用",
      op: { kind: "use", target: { kind: "block", position: plant } },
    };
  }
  if (c.stock.bone || c.stock.bone_block) {
    const r = w.recipe("bone_meal", c.stock);
    if (r && !r.missing && !r.table && (r.input.bone || r.input.bone_block))
      return {
        phase: "骨粉を作成",
        op: { kind: "craft", item: "bone_meal", count: r.count },
      };
  }
  for (const item of ["bone_meal", "bone", "bone_block"]) {
    const drop = view.perception.nearbyDroppedItems?.entities.find(
      (e) =>
        e.droppedItem?.name === item &&
        e.position.dimension === c.dimension &&
        e.distance <= 20 &&
        dist(plant, e.position) <= 24 &&
        !restricted(state, c, e.position),
    );
    if (drop)
      return {
        phase: "施肥用の素材を回収",
        op: { kind: "collect_item", entityId: drop.id },
      };
  }
  stores.refresh(state, w, c, (p) => dist(plant, p) > 40);
  return (
    stores.fetch(c, ["bone_meal"], 3) ??
    stores.fetch(c, ["bone", "bone_block"], 1) ??
    stores.inspect(c)
  );
}
export function farmStep(
  i: Farm,
  j: Job,
  c: Context,
  w: World,
  state: RoomState,
  view: PlayerBodyObservation,
  gather: (name: string, count: number) => Step,
): Step {
  const [seed, produce, age] = crops[i.crop],
    qty = (name: string) => c.stock[name] ?? 0;
  const ask = (text: string) => ({ phase: "栽培条件を確認", ask: text });
  const move = (p: Point, phase: string): Step => ({
    phase,
    op: {
      kind: "move_to",
      position: { x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 },
      range: 2,
    },
  });
  const act = (p: Point, op: PlayerOperation, phase: string): Step =>
    dist(p, c.position) > 3.7 ? move(p, phase + "・接近") : { phase, op };
  const cut = (p: Point, block: string, phase: string): Step => ({
    ...act(p, { kind: "dig", position: p }, phase),
    expectedBlock: block,
  });
  if (!j.field) {
    if (i.target && dist(i.target, c.position) > 12)
      return move(i.target, "指定の農地へ");
    const found = plots(i, j, c, w, state);
    if (
      !found[0] ||
      found.length !== i.count ||
      (i.target && key(found[0]) !== key(i.target))
    )
      return ask(
        "耕作できる土と空間が足りません。農地の場所か株数を変更してください",
      );
    j.field = {
      plots: found,
      harvested: [],
      sown: [],
      baseline: qty(produce),
      stage: "prepare",
      check: 0,
    };
  }
  const f = j.field;
  const acquire = (item: string): Step => {
    const r = gather(item, 1);
    if (!r.ask) return r;
    if (item === "wheat_seeds" && f.check < 32) {
      // Keep the search near the plot even after moving or doing other work.
      const center = f.plots[0] ? up(f.plots[0]) : c.position;
      for (const p of near(center, 24)) {
        const name = w.block(p);
        if (
          name &&
          grasses.includes(name) &&
          !restricted(state, c, { ...p, y: p.y - 1 }) &&
          !restricted(state, c, p) &&
          !j.skipped.includes(key(p))
        ) {
          if (dist(p, c.position) <= 3.7) {
            j.skipped.push(key(p));
            f.check++;
          }
          return cut(p, name, "草から小麦の種を探す");
        }
      }
    }
    return ask(item + " が不足。手渡すか供給元を指定して再開してください");
  };
  const pick = (name: string) =>
    view.perception.nearbyDroppedItems?.entities.find(
      (x) => x.droppedItem?.name === name,
    );
  const needReplant = i.finish === "replant";
  const ripe: number[] = [];
  let growing: Step["growing"];
  let mature = 0,
    observed = 0,
    ageSum = 0;
  for (const [n, p] of f.plots.entries()) {
    const planted = up(p),
      ground = w.block(p),
      plant = w.block(planted);
    if (ground === null || plant === null) return move(p, "農地を再観測");
    if (restricted(state, c, p) || restricted(state, c, planted))
      return ask("作業位置が保護・禁止区域に含まれています");
    if (f.harvested.includes(n) && !needReplant) continue;
    if (plant === i.crop) {
      if (!f.sown.includes(n)) f.sown.push(n);
      // The second generation must not hold up the original harvest.
      if (f.harvested.includes(n)) continue;
      const seenAge = w.cropAge?.(planted);
      if (seenAge != null && Number.isSafeInteger(seenAge)) {
        observed++;
        ageSum += seenAge;
        if (seenAge >= age) {
          mature++;
          ripe.push(n);
        } else if (seenAge >= 0 && !growing)
          growing = { plant: planted, age: seenAge };
      }
      continue;
    }
    if (f.sown.includes(n) && !f.harvested.includes(n))
      return ask(
        "育成中の作物が失われました。農地を確認して植え直しを指示してください",
      );
    if (!soil.includes(ground))
      return ask("農地の地表が変化しました。場所を再指定してください");
    if (!isAir(plant) && !grasses.includes(plant))
      return ask("予定地が使用中です。農地を再指定してください");
    if (!qty(seed)) {
      if (f.harvested.includes(n) && !pick(seed) && f.check++ < 5)
        return { phase: "植え直す種を回収中", delay: 1000 };
      return acquire(seed);
    }
    if (grasses.includes(plant))
      return cut(planted, plant, "播種場所の草を取り除く");
    if (ground !== "farmland") {
      const hoe = [
        "netherite_hoe",
        "diamond_hoe",
        "iron_hoe",
        "stone_hoe",
        "wooden_hoe",
      ].find((name) => qty(name) > 0);
      if (!hoe) return acquire("wooden_hoe");
      if (view.self.equipment.hand?.name !== hoe)
        return {
          phase: "クワを装備",
          op: { kind: "equip", item: hoe, destination: "hand" },
        };
      // The centre of a nearby soil block can be occluded from this angle.
      // Change stance once per plot; a successful walk resets j.tries.
      const stance = "till/" + key(p);
      if (j.tries && !j.skipped.includes(stance)) {
        const alternative = [
          { ...p, x: p.x - 1 },
          { ...p, x: p.x + 1 },
          { ...p, z: p.z - 1 },
          { ...p, z: p.z + 1 },
        ]
          .filter(
            (q) =>
              Math.floor(c.position.y) === q.y + 1 &&
              Math.hypot(c.position.x - q.x - 0.5, c.position.z - q.z - 0.5) >
                0.85 &&
              !f.plots.some((plot) => key(plot) === key(q)) &&
              ["grass_block", "stone", "dirt", "cobblestone"].includes(
                w.block(q) ?? "",
              ) &&
              isAir(w.block(up(q)) ?? "") &&
              isAir(w.block(up(up(q))) ?? "") &&
              ![q, up(q), up(up(q))].some((cell) => restricted(state, c, cell)),
          )
          .sort((a, b) => dist(a, c.position) - dist(b, c.position))[0];
        if (alternative) {
          j.skipped.push(stance);
          return {
            phase: "耕す位置を変えて再確認",
            op: {
              kind: "move_to",
              position: {
                x: alternative.x + 0.5,
                y: alternative.y + 1,
                z: alternative.z + 0.5,
              },
              range: 0.45,
            },
          };
        }
      }
      return act(
        p,
        { kind: "use", target: { kind: "block", position: p } },
        "土を耕す",
      );
    }
    return act(
      planted,
      { kind: "place", position: planted, item: seed, face: "up" },
      f.harvested.includes(n) ? "収穫後の植え直し" : "種をまく",
    );
  }
  if (i.finish === "sow") {
    j.matched = f.sown.length;
    return { done: true, phase: "播種を確認" };
  }
  j.matched = f.harvested.length + mature;
  if (f.stage !== "store" && f.harvested.length) {
    for (const name of new Set([produce, seed])) {
      const drop = pick(name);
      if (
        drop &&
        drop.position.dimension === c.dimension &&
        f.plots.some((p) => dist(up(p), drop.position) <= 4) &&
        !restricted(state, c, drop.position)
      )
        return {
          phase: "次の株の成長中に収穫物を回収",
          op: { kind: "collect_item", entityId: drop.id },
        };
    }
  }
  const remaining = i.count - f.harvested.length;
  if (
    remaining > 0 &&
    (i.finish === "mature" ? mature < remaining : !ripe.length)
  ) {
    f.stage = "grow";
    f.unchanged = f.ageSum === ageSum ? (f.unchanged ?? 0) + 1 : 0;
    f.ageSum = ageSum;
    if (f.unchanged >= 450)
      return ask(
        "約1時間成長が見られません。明るさ、水源、読み込み範囲を確認してください",
      );
    return {
      phase:
        "成長待ち ・ 成熟 " +
        String(mature) +
        " / " +
        String(remaining) +
        " 株" +
        (f.harvested.length
          ? " ・ 収穫済み " + String(f.harvested.length) + " 株"
          : "") +
        (remaining === 1
          ? observed === 1
            ? " ・ 生育段階 " + String(ageSum) + " / " + String(age)
            : " ・ 生育段階を再確認中"
          : observed === remaining
            ? " ・ 生育段階の合計 " +
              String(ageSum) +
              " / " +
              String(age * remaining)
            : " ・ 段階を確認できた株 " + String(observed)),
      ...(growing ? { growing } : {}),
      delay: 8000,
    };
  }
  if (i.finish === "mature") {
    f.ageSum = ageSum;
    f.unchanged = 0;
    return { done: true, phase: "全株の成熟を確認" };
  }
  if (f.stage !== "store") f.stage = "harvest";
  for (const n of ripe) {
    const p = f.plots[n]!;
    if (w.block(up(p)) !== i.crop || (w.cropAge?.(up(p)) ?? -1) < age)
      return ask("成熟が確認できないため収穫を保留");
    if (!f.harvested.length) {
      f.baseline = qty(produce);
      f.check = 0;
    }
    return cut(up(p), i.crop, "成熟した作物を収穫");
  }
  if (qty(produce) <= f.baseline && f.stage === "harvest") {
    if (f.check++ < 5) return { phase: "収穫物を再確認", delay: 1000 };
    return ask("収穫物の増加を確認できません。付近と手荷物を確認してください");
  }
  j.matched = f.harvested.length;
  if (i.store) {
    f.yieldCount ??= qty(produce) - f.baseline;
    const left = f.yieldCount - (f.deposited ?? 0);
    if (left === 0)
      return {
        done: true,
        phase: "収穫物 " + String(f.yieldCount) + " 個の保管を確認",
      };
    if (left < 0 || qty(produce) < left)
      return ask("収穫物と荷物の数が合いません。保管状況を確認してください");
    const chest = state.zones.find(
      (z) => z.dimension === c.dimension && z.kind === "supply",
    );
    if (!chest) return ask("保管先にするチェストを供給元に登録してください");
    if (
      dist(chest.a, c.position) <= 4 &&
      !/^(?:chest|barrel|trapped_chest)$/u.test(w.block(chest.a) ?? "")
    )
      return ask("保管先が変わりました。供給元を再確認してください");
    if (dist(chest.a, c.position) > 4) return move(chest.a, "収穫物を保管庫へ");
    f.stage = "store";
    return {
      phase: "収穫物を保管",
      op: { kind: "open_window", target: { kind: "block", position: chest.a } },
      deposit: { item: produce, count: Math.min(64, left) },
    };
  }
  return {
    done: true,
    phase: needReplant ? "収穫物と植え直しを確認" : "収穫物を確認",
  };
}
