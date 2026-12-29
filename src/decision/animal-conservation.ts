import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import type {
  BodyVisibleEntity,
  PlayerBodyObservation,
} from "../minecraft/player-body-observation.js";

// Evaluate observed stock, not the number of entities in loaded chunks.
const foodAnimals = new Set(["cow", "sheep", "pig", "chicken", "rabbit"]);
const renewable: Record<string, string> = {
  cow: "搾乳と繁殖",
  sheep: "毛刈りと繁殖",
  chicken: "採卵と繁殖",
  pig: "繁殖",
  rabbit: "繁殖",
  mooshroom: "搾乳とシチュー",
  bee: "受粉と採蜜",
  turtle: "繁殖と甲羅",
  armadillo: "ブラッシング",
  goat: "角と搾乳",
  sniffer: "種の採集",
  horse: "乗用",
  donkey: "運搬",
  mule: "運搬",
  llama: "運搬",
  trader_llama: "運搬",
  camel: "乗用",
  strider: "移動",
  axolotl: "繁殖",
  frog: "繁殖",
  panda: "繁殖",
  villager: "交易",
  wandering_trader: "交易",
  squid: "イカスミ資源の維持",
  glow_squid: "発光するイカスミ資源の維持",
  cod: "魚群の維持",
  salmon: "魚群の維持",
  tropical_fish: "観賞と繁殖資源",
  pufferfish: "魚群の維持",
  snow_golem: "雪の採取",
  iron_golem: "村の防衛",
  cat: "同行",
  parrot: "同行",
};

// The wool byte is indexed by the active protocol. Vanilla sends no
// metadata for the default white fleece until the first state change.
const fleeceColors = [
  "white",
  "orange",
  "magenta",
  "light_blue",
  "yellow",
  "lime",
  "pink",
  "gray",
  "light_gray",
  "cyan",
  "purple",
  "blue",
  "brown",
  "green",
  "red",
  "black",
];
export function fleece(bot: Bot, e: Entity) {
  const state: Partial<Entity> = e;
  if (e.name !== "sheep" || state.metadata === undefined) return;
  const i = bot.registry.entitiesByName.sheep?.metadataKeys?.indexOf("wool");
  if (i === undefined || i < 0) return;
  const value: unknown = state.metadata[i];
  if (value === null) return;
  const raw = value ?? 0;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > 31)
    return;
  const color = fleeceColors[raw & 15];
  if (!color) return;
  return { item: color + "_wool", sheared: !!(raw & 16) };
}

export function animalInfo(bot: Bot, e: Entity) {
  const name = e.name;
  if (!name || !Object.hasOwn(renewable, name) || e.username !== undefined)
    return;
  const value = renewable[name];
  if (!value) return;
  const state: Partial<Entity> = e;
  const keys = bot.registry.entitiesByName[name]?.metadataKeys;
  const meta = (key: string) => {
    const i = keys?.indexOf(key);
    return i !== undefined && i >= 0
      ? (state.metadata?.[i] as unknown)
      : undefined;
  };
  const baby = meta("baby");
  // For tracked ageable entities the protocol omits default (adult) flags.
  const age =
    baby === true || baby === 1
      ? "young"
      : baby === false ||
          baby === 0 ||
          (baby === undefined &&
            keys?.includes("baby") &&
            state.metadata !== undefined)
        ? "adult"
        : "unknown";
  return {
    value,
    age,
    kept:
      meta("custom_name") != null ||
      (state.equipment?.some(Boolean) ?? false) ||
      Boolean(e.vehicle) ||
      !!state.passengers?.length,
  } as const;
}

export type AnimalCheck = (
  p: { x: number; y: number; z: number },
  dimension: string,
) => AnimalContext | undefined;
export interface AnimalContext {
  managed: boolean;
  stores: "food" | "unchecked" | "empty";
}

const edible = new Set([
  "bread",
  "apple",
  "golden_apple",
  "golden_carrot",
  "carrot",
  "potato",
  "baked_potato",
  "beetroot",
  "melon_slice",
  "pumpkin_pie",
  "sweet_berries",
  "glow_berries",
  "cookie",
  "dried_kelp",
  "mushroom_stew",
  "rabbit_stew",
  "beetroot_soup",
  "cooked_chicken",
  "cooked_beef",
  "cooked_porkchop",
  "cooked_mutton",
  "cooked_rabbit",
  "cooked_cod",
  "cooked_salmon",
  "beef",
  "porkchop",
  "mutton",
  "rabbit",
  "cod",
  "salmon",
  "hay_block",
]);

export function hasMeal(stock: Record<string, number>) {
  return (
    (stock.wheat ?? 0) >= 3 ||
    Object.entries(stock).some(([name, n]) => n > 0 && edible.has(name))
  );
}

const distance = (
  a: BodyVisibleEntity["position"],
  b: BodyVisibleEntity["position"],
) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// No autonomous hunt is scheduled here. A proposed lethal action must have
// a last-resort food benefit and leave a breeding population plus a reserve.
export function conserve(
  view: PlayerBodyObservation,
  target: BodyVisibleEntity,
  context?: AnimalContext,
): string | undefined {
  const info = target.animal;
  if (!info) return;
  if (!foodAnimals.has(target.name)) return info.value + "を維持";
  if (info.kept || info.age !== "adult")
    return "飼育個体・幼体・年齢未確認の個体を保護";
  if (
    context?.managed ||
    view.perception.blocks.some(
      (b) =>
        distance(b.position, target.position) <= 8 &&
        /(?:_fence|_fence_gate|_bed|_wall|hay_block|chest|barrel|farmland)$/u.test(
          b.name,
        ),
    )
  )
    return "飼育・拠点区域を保護";
  const nearby = view.perception.entities.filter(
    (e) =>
      e.id !== target.id &&
      e.name === target.name &&
      !e.isPlayer &&
      e.health !== 0 &&
      distance(e.position, target.position) <= 12,
  );
  if (nearby.some((e) => e.animal?.age === "young"))
    return "幼体のいる群れを維持";
  const adults = nearby.filter(
    (e) => e.animal?.age === "adult" && !e.animal.kept,
  );
  if (adults.length < 3) return "繁殖個体と予備の成体を確保";
  if (
    view.self.equipment.hand?.name.endsWith("_sword") &&
    nearby.some((e) => distance(e.position, target.position) < 2.5)
  )
    return "範囲攻撃の巻き込みを防止";
  if (view.self.food === null || view.self.food > 6)
    return info.value + "を優先";
  const stock: Record<string, number> = {};
  for (const i of view.self.inventory)
    stock[i.name] = (stock[i.name] ?? 0) + i.count;
  for (const e of view.perception.nearbyDroppedItems?.entities ?? []) {
    const i = e.droppedItem;
    if (i && e.distance <= 12) stock[i.name] = (stock[i.name] ?? 0) + i.count;
  }
  if (
    hasMeal(stock) ||
    view.perception.blocks.some(
      (b) =>
        distance(b.position, target.position) <= 12 &&
        /^(sweet_berry_bush|hay_block|carrots|potatoes|wheat|melon)$/u.test(
          b.name,
        ),
    )
  )
    return "手持ち・落とし物・作物から食料を調達";
  if (context?.stores !== "empty") return "保管庫の確認と補充を優先";
}
