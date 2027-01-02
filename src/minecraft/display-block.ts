import type { Bot } from "mineflayer";

// A material is observable even when the origin of a structure is not.
export const layers = [
  [
    "葉・草花",
    /leaves|sapling|vine|fern|flower|grass$|mushroom|azalea|bush|petals|roots|tulip|poppy|dandelion|orchid|lily|daisy|cornflower|bamboo$|sugar_cane|wheat|carrots|potatoes|kelp|cactus|moss_carpet|lichen|dripleaf|rose|peony|lilac|allium|beetroot|nether_wart$|propagule|snowdrop/u,
  ],
  ["幹・原木", /_log$|_wood$|_stem$|_hyphae$/u],
  ["ガラス・鉄格子", /glass|iron_bars/u],
  [
    "設備・家具",
    /chest|barrel|furnace|table|_bed$|torch|lantern|campfire|anvil|hopper|cauldron|bookshelf|lectern|rail|ladder|sign$|banner|carpet|shulker|workstation|smoker|redstone|piston|dispenser|dropper|lever|button|bell$|grindstone|loom$/u,
  ],
  [
    "建材・柵・扉",
    /planks|stairs|slab|fence|_wall$|door|brick|cobblestone|stone_tile|polished|smooth_|cut_|chiseled|terracotta|concrete|wool|scaffolding|quartz_block|copper|plank|bamboo_mosaic|mud_brick|purpur/u,
  ],
  ["水・溶岩", /^(water|lava|bubble_column)$/u],
  ["地形・その他", /.*/u],
] as const;
export function layerOf(name: string) {
  return layers.findIndex(([, pattern]) => pattern.test(name));
}

type Registry = Bot["registry"];
type Box = [number, number, number, number, number, number];
const post: Box = [6, 0, 6, 10, 16, 10];

function blockProperties(
  block: Registry["blocksByStateId"][number],
  offset: number,
) {
  // Registry values are ordered with the last property varying fastest.
  const properties = new Map<string, unknown>();
  for (const s of (block.states ?? []).toReversed()) {
    const value = offset % s.num_values;
    properties.set(
      s.name,
      s.type === "bool" ? value === 0 : (s.values?.[value] ?? value),
    );
    offset = Math.floor(offset / s.num_values);
  }
  return properties;
}

// Send orientation and visible state once per local palette, never block entities.
export function displayForm(registry: Registry, state: number) {
  const block = registry.blocksByStateId[state];
  if (!block) return;
  if (
    /^(wheat|carrots|potatoes|beetroots|sweet_berry_bush|nether_wart)$/u.test(
      block.name,
    )
  ) {
    const value = blockProperties(block, state - block.minStateId).get("age");
    return value === undefined ? undefined : { age: Number(value) };
  }
  if (block.name === "cave_vines" || block.name === "cave_vines_plant") {
    return {
      berries:
        blockProperties(block, state - block.minStateId).get("berries") ===
        true,
    };
  }
  if (
    !/(?:^tall_grass|_bed|chest|furnace|smoker|barrel|table|lectern|bookshelf|loom|grindstone|anvil|hopper|campfire|torch|ladder|rail|lantern|beehive|bee_nest|observer|dispenser|dropper|piston|pumpkin|bell|stonecutter|brewing_stand|cauldron|candle|cake|composter|jukebox|decorated_pot|repeater|comparator|_sign|_banner|_door|copper_bulb|redstone_lamp|_button|pressure_plate|lever|flower_pot|mushroom|_rod|beacon|chain|_head|_skull|tnt|_tulip|dandelion|orchid|poppy|daisy|cornflower|lily_of_the_valley|allium|eyeblossom|azure_bluet|_sapling|_fungus|sea_pickle|end_portal_frame)$/u.test(
      block.name,
    )
  )
    return;
  const props = blockProperties(block, state - block.minStateId);
  return Object.fromEntries(
    [...props].filter(([k]) =>
      [
        "facing",
        "face",
        "part",
        "lit",
        "hanging",
        "shape",
        "axis",
        "type",
        "half",
        "level",
        "rotation",
        "powered",
        "open",
      ].includes(k),
    ),
  );
}

// Units of 1/16 block. Omit ordinary cubes from the wire format.
export function displayBoxes(
  registry: Registry,
  state: number,
): Box[] | undefined {
  const block = registry.blocksByStateId[state];
  if (!block) return;
  const { name, minStateId } = block;
  const offset = state - minStateId;
  if (
    name.endsWith("_fence") ||
    name.endsWith("_fence_gate") ||
    name.endsWith("_wall")
  ) {
    const properties = blockProperties(block, offset);
    if (name.endsWith("_gate")) {
      const alongZ = ["east", "west"].includes(
        String(properties.get("facing")),
      );
      const open = properties.get("open");
      const positive = ["south", "east"].includes(
        String(properties.get("facing")),
      );
      const gate: Box[] = [
        [0, 4, 7, 2, 16, 9],
        [14, 4, 7, 16, 16, 9],
      ];
      for (const y of [5, 12]) {
        if (open)
          for (const x of [0, 14])
            gate.push([
              x,
              y,
              positive ? 8 : 0,
              x + 2,
              y + 3,
              positive ? 16 : 8,
            ]);
        else gate.push([2, y, 7, 14, y + 3, 9]);
      }
      return alongZ
        ? gate.map(([x, y, z, X, Y, Z]): Box => [z, y, x, Z, Y, X])
        : gate;
    }
    const wall = name.endsWith("_wall");
    const boxes: Box[] = wall
      ? properties.get("up")
        ? [[4, 0, 4, 12, 16, 12]]
        : []
      : [post];
    for (const dir of ["north", "south", "east", "west"]) {
      const connected = properties.get(dir);
      if (!connected || connected === "none") continue;
      const start = dir === "west" || dir === "north";
      const lo = start ? 0 : wall ? 8 : 10,
        hi = start ? (wall ? 8 : 6) : 16;
      const width = wall ? 3 : 1;
      for (const y of wall ? [0] : [6, 12]) {
        const top = wall ? (connected === "tall" ? 16 : 13) : y + 3;
        boxes.push(
          dir === "west" || dir === "east"
            ? [lo, y, 8 - width, hi, top, 8 + width]
            : [8 - width, y, lo, 8 + width, top, hi],
        );
      }
    }
    return boxes;
  }
  if (name === "snow")
    return [[0, 0, 0, 16, Math.min(16, 2 * (offset + 1)), 16]];
  if (name.endsWith("torch")) return [[7, 0, 7, 9, 10, 9]];
  if (/rail$|lily_pad|redstone_wire/u.test(name)) return [[0, 0, 0, 16, 1, 16]];
  if (/^(water|lava)$/u.test(name)) return;
  const shapes = registry.blockCollisionShapes;
  const ids = shapes.blocks[name];
  const id = Array.isArray(ids) ? ids[offset] : ids;
  const raw: number[][] | undefined =
    id === undefined ? undefined : shapes.shapes[id];
  if (!raw?.length) {
    if (layerOf(name) === 0)
      return [
        [3, 0, 7, 13, 12, 9],
        [7, 0, 3, 9, 12, 13],
      ];
    if (/sign$|banner$/u.test(name))
      return [
        [7, 0, 7, 9, 9, 9],
        [1, 8, 7, 15, 16, 9],
      ];
    return;
  }
  if (raw.length === 1 && raw[0]?.join(",") === "0,0,0,1,1,1") return;
  return raw.map((bounds) => bounds.map((v) => Math.round(v * 16)) as Box);
}
