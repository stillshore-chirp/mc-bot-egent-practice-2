import { key, type Point } from "../minecraft/survey.js";
import type { RoomState } from "./model.js";
import type { Execute } from "./room.js";
import { openContainer } from "./storage.js";
import {
  approach,
  move,
  type Step,
  type Context,
  type World,
} from "./planning.js";

export interface Heat extends Step {
  furnace: Point;
  inspect?: (fuel: string | null | undefined) => void;
  input?: { ore: string; count: number; fuel: string; units: number };
}
const building = new Map([
  ["sand", "glass"],
  ["cobblestone", "stone"],
  ["stone", "smooth_stone"],
]);
export function product(ore: string) {
  const material = building.get(ore);
  if (material) return material;
  return ore.endsWith("_log") ? "charcoal" : "iron_ingot";
}
export function heat(
  c: Context,
  p: Point,
  input?: Heat["input"],
  ore = input?.ore ?? "raw_iron",
): Heat {
  if (
    Math.hypot(
      p.x + 0.5 - c.position.x,
      p.z + 0.5 - c.position.z,
      p.y - c.position.y,
    ) > 3.2
  )
    return { ...move(p, "炉の近くに移動", 1.5), furnace: p };
  return {
    ...approach(
      c,
      p,
      { kind: "open_window", target: { kind: "block", position: p } },
      building.has(ore)
        ? input
          ? "補修用の建材を焼く"
          : "焼成した建材を回収"
        : product(ore) === "charcoal"
          ? input
            ? "松明用の木炭を焼く"
            : "木炭を回収"
          : input
            ? "鉄を精錬"
            : "精錬した鉄を回収",
    ),
    furnace: p,
    ...(input ? { input } : {}),
  };
}

// A distant building-material batch does not own every furnace.
// Keep its exact receipt until the temporary iron batch is settled.
export function settleBatch(s: RoomState) {
  if (s.deferredBatch) {
    s.smelting = s.deferredBatch;
    delete s.deferredBatch;
  } else delete s.smelting;
}
export function canLoadIron(s: RoomState, c: Context, p: Point) {
  const b = s.smelting;
  return (
    !b ||
    (!s.deferredBatch &&
      building.has(b.ore) &&
      (b.dimension !== c.dimension || key(b.position) !== key(p)))
  );
}

// Leave a working furnace alone. Only withdraw our own batch after rechecking
// the same container, the input, and the exact number of completed ingots.
export async function smelt(
  s: RoomState,
  w: World,
  a: Heat,
  execute: Execute,
  current: () => boolean,
) {
  const { op, furnace: p, input } = a;
  if (!op || !current()) return false;
  if (op.kind === "move_to") return !!(await execute(op, a.phase));
  const c = w.context();
  const opened = await openContainer(s, w, p, a, execute, current);
  const win = opened?.window;
  if (!win || !current()) return false;
  try {
    if (
      !/^(minecraft:)?(blast_)?furnace$/u.test(win.type) ||
      win.inventoryStart !== 3 ||
      win.selectedItem ||
      opened.dimension !== c.dimension ||
      !["furnace", "blast_furnace"].includes(w.block(p) ?? "")
    )
      return false;
    if (a.inspect) {
      const [raw, fuel, output] = win.slots;
      a.inspect(raw || output ? null : fuel?.name);
      return true;
    }
    if (input) {
      const [raw, existing, output] = win.slots;
      if (
        raw ||
        output ||
        (existing && existing.name !== input.fuel) ||
        (s.smelting && (input.ore !== "raw_iron" || !canLoadIron(s, c, p))) ||
        (product(input.ore) !== "iron_ingot" && w.block(p) !== "furnace")
      )
        return false;
      const loaded = existing?.count ?? 0;
      const missing = Math.max(0, input.units - loaded);
      if (missing) {
        const fuel = await execute(
          {
            kind: "window_transfer",
            direction: "inventory_to_window",
            item: input.fuel,
            count: missing,
          },
          "炉の不足分の燃料を入れる",
        );
        const f = fuel?.window;
        if (
          !current() ||
          f?.id !== win.id ||
          f.slots[1]?.name !== input.fuel ||
          f.slots[1].count !== loaded + missing ||
          f.slots[0] ||
          f.slots[2]
        )
          return false;
      }
      const ore = await execute(
        {
          kind: "window_transfer",
          direction: "inventory_to_window",
          item: input.ore,
          count: input.count,
        },
        building.has(input.ore)
          ? "補修用の原料を投入"
          : product(input.ore) === "charcoal"
            ? "原木を投入"
            : "鉄の原料を投入",
      );
      if (
        ore?.window?.id !== win.id ||
        ore.window.slots[0]?.name !== input.ore ||
        ore.window.slots[0].count !== input.count
      )
        return false;
      if (s.smelting) s.deferredBatch = s.smelting;
      s.smelting = {
        position: p,
        dimension: c.dimension,
        ore: input.ore,
        count: input.count,
        check:
          Date.now() +
          input.count * (w.block(p) === "blast_furnace" ? 5100 : 10100),
      };
      return true;
    }
    const batch = s.smelting;
    if (batch?.dimension !== c.dimension || key(batch.position) !== key(p))
      return false;
    const item = product(batch.ore);
    const [remaining, , output] = win.slots;
    if (
      (remaining && remaining.name !== batch.ore) ||
      (output && output.name !== item) ||
      (remaining?.count ?? 0) + (output?.count ?? 0) !== batch.count
    ) {
      settleBatch(s);
      return false;
    }
    if (remaining) {
      batch.check = Date.now() + 8000;
      return true;
    }
    // Mineflayer updates the open window before synchronising bot.inventory
    // on close. Compare both sides of the same confirmed transfer.
    const inventory = (slots: typeof win.slots) =>
      slots
        .slice(win.inventoryStart)
        .reduce((sum, slot) => sum + (slot?.name === item ? slot.count : 0), 0);
    const before = inventory(win.slots);
    const taken = await execute(
      {
        kind: "window_transfer",
        direction: "window_to_inventory",
        item,
        count: batch.count,
      },
      building.has(batch.ore)
        ? "焼成した建材を回収"
        : item === "charcoal"
          ? "木炭を回収"
          : "精錬したインゴットを回収",
    );
    if (
      taken?.window?.id !== win.id ||
      taken.window.slots[2] ||
      inventory(taken.window.slots) - before !== batch.count
    )
      return false;
    settleBatch(s);
    return true;
  } finally {
    if (current()) await execute({ kind: "window_close" }, "炉を閉じる");
  }
}
