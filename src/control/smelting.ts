import type { Point } from "../minecraft/survey.js";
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
  input?: { ore: string; count: number; fuel: string; units: number };
}
export function heat(c: Context, p: Point, input?: Heat["input"]): Heat {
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
      input ? "鉄を精錬" : "精錬した鉄を回収",
    ),
    furnace: p,
    ...(input ? { input } : {}),
  };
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
    if (input) {
      if (win.slots.slice(0, 3).some(Boolean) || s.smelting) return false;
      const fuel = await execute(
        {
          kind: "window_transfer",
          direction: "inventory_to_window",
          item: input.fuel,
          count: input.units,
        },
        "空の炉に燃料を入れる",
      );
      const f = fuel?.window;
      if (
        !current() ||
        f?.id !== win.id ||
        f.slots[1]?.name !== input.fuel ||
        f.slots[1].count !== input.units ||
        f.slots[0] ||
        f.slots[2]
      )
        return false;
      const ore = await execute(
        {
          kind: "window_transfer",
          direction: "inventory_to_window",
          item: input.ore,
          count: input.count,
        },
        "鉄の原料を投入",
      );
      if (
        ore?.window?.id !== win.id ||
        ore.window.slots[0]?.name !== input.ore ||
        ore.window.slots[0].count !== input.count
      )
        return false;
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
    if (batch?.dimension !== c.dimension) return false;
    const [remaining, , output] = win.slots;
    if (
      (remaining && remaining.name !== batch.ore) ||
      (output && output.name !== "iron_ingot") ||
      (remaining?.count ?? 0) + (output?.count ?? 0) !== batch.count
    ) {
      delete s.smelting;
      return false;
    }
    if (remaining) {
      batch.check = Date.now() + 8000;
      return true;
    }
    const taken = await execute(
      {
        kind: "window_transfer",
        direction: "window_to_inventory",
        item: "iron_ingot",
        count: batch.count,
      },
      "精錬したインゴットを回収",
    );
    if (
      taken?.window?.id !== win.id ||
      taken.window.slots[2] ||
      (w.context().stock.iron_ingot ?? 0) - (c.stock.iron_ingot ?? 0) !==
        batch.count
    )
      return false;
    delete s.smelting;
    return true;
  } finally {
    if (current()) await execute({ kind: "window_close" }, "炉を閉じる");
  }
}
