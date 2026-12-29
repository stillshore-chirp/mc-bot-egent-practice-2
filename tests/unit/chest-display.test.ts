import { describe, expect, it, vi, onTestFinished } from "vitest";
import { roomSchema, type Stock } from "../../src/control/model.js";
import { representative, Stores } from "../../src/control/storage.js";
import type { World, Context } from "../../src/control/planning.js";
import {
  playerDecisionOperationSchema,
  playerOperationSchema,
} from "../../src/minecraft/player-body-schema.js";
import { category, displayNames } from "../../src/minecraft/chest-display.js";
const p = { x: 1, y: 70, z: 1 },
  mate = { ...p, x: 2 },
  front = { ...p, z: 0 };
const site = { position: front, support: p, face: "north" as const };
function scene(stock: Stock, free: Stock) {
  const s = roomSchema.parse({
    storageMemory: [
      { position: p, mate, dimension: "overworld", stock, space: {}, at: 1 },
    ],
  });
  const c = {
    position: { ...p, z: -1 },
    stock: free,
    dimension: "overworld",
  } as Context;
  const w: World = {
    context: () => c,
    recipe: () => undefined,
    block: () => "chest",
    chestMate: () => mate,
    chestDisplay: () => site,
  };
  const stores = new Stores();
  return {
    w,
    stores,
    c,
    s,
    plan: (commit = false, tight = false) =>
      stores.display(s, w, c, free, commit, tight),
  };
}
describe("chest displays", () => {
  it("counts a family across stacks and breaks ties independently of slot order", () => {
    expect(representative({ wheat: 40, andesite: 22, granite: 24 })).toEqual({
      group: "rock",
      names: ["granite", "andesite"],
    });
    expect(representative({ wheat: 30, granite: 30 })).toEqual(
      representative({ granite: 30, wheat: 30 }),
    );
    expect(representative({})).toBeUndefined();
    expect(representative({ unknown: 1 })).toBeUndefined();
    expect(category("oak_log")).toBe("wood");
    expect(category("deepslate_iron_ore")).toBe("ore");
    expect(
      Object.values(displayNames).every((name) =>
        /^[ァ-ヶー一-龯]{1,6}$/u.test(name),
      ),
    ).toBe(true);
  });
  it("separates charcoal fuel from minerals on signs and frames", () => {
    const mixed = {
      charcoal: 112,
      stick: 115,
      iron_axe: 1,
      iron_sword: 1,
      oak_sign: 31,
      item_frame: 64,
    };
    expect(scene(mixed, { oak_sign: 1 }).plan()?.phase).toContain("木材");
    const fuel = { ...mixed, stick: 80 };
    const sign = scene(fuel, { birch_sign: 1 }).plan();
    expect(sign?.phase).toContain("燃料");
    expect(sign?.op).toMatchObject({
      item: "birch_sign",
      chestSample: "charcoal",
    });
    expect(
      scene(fuel, { item_frame: 1, charcoal: 4 }).plan()?.op,
    ).toMatchObject({ item: "item_frame", chestSample: "charcoal" });
    const ore = { charcoal: 64, raw_iron: 36, iron_ingot: 35, stick: 2 };
    expect(scene(ore, { oak_sign: 1 }).plan()?.phase).toContain("鉱物");
    expect(category("coal")).toBe("ore");
    expect(category("coal_ore")).toBe("ore");
  });
  it("prefers a carried example from the winning family and restricts labels to internal operations", () => {
    const { plan } = scene(
      { andesite: 10, granite: 8, wheat: 12 },
      { item_frame: 1, granite: 3, oak_sign: 1 },
    );
    const op = plan()?.op;
    expect(op).toEqual({
      kind: "place",
      item: "item_frame",
      position: front,
      face: "north",
      chestSample: "granite",
    });
    expect(playerOperationSchema.safeParse(op).success).toBe(true);
    expect(playerDecisionOperationSchema.safeParse(op).success).toBe(false);
  });
  it("uses a Japanese sign for equipment instead of spending a tool", () => {
    const { plan } = scene(
      { iron_pickaxe: 2 },
      { item_frame: 1, iron_pickaxe: 2, birch_sign: 1 },
    );
    expect(plan()?.op).toMatchObject({
      kind: "place",
      item: "birch_sign",
      chestSample: "iron_pickaxe",
    });
    expect(plan()?.phase).toContain("道具");
  });
  it("takes only one surplus example and never starts a walk or repeats an immediate withdrawal", () => {
    const { plan } = scene({ andesite: 32 }, { item_frame: 1 });
    expect(plan()).toMatchObject({
      take: { item: "andesite", count: 1 },
      op: { kind: "open_window" },
    });
    expect(plan(true)).toMatchObject({ take: { item: "andesite", count: 1 } });
    expect(plan()).toBeUndefined();
    expect(scene({ diamond: 64 }, { item_frame: 1 }).plan()).toBeUndefined();
    expect(scene({ andesite: 1 }, { item_frame: 1 }).plan()).toBeUndefined();
  });
  it("uses one stored marker only for a reachable unmarked chest with a usable sample", () => {
    const { plan, s } = scene({ andesite: 40, item_frame: 2 }, {});
    expect(plan(false, true)).toBeUndefined();
    s.locks.push("open_window");
    expect(plan()).toBeUndefined();
    s.locks.pop();
    expect(plan(true)).toMatchObject({
      op: { kind: "open_window" },
      displayUse: "marker",
      take: { item: "item_frame", count: 1 },
    });
    expect(plan()).toBeUndefined();
    expect(scene({ diamond: 40, item_frame: 2 }, {}).plan()).toBeUndefined();
    const marked = scene({ wheat: 40, oak_sign: 2 }, {});
    marked.w.chestDisplay = () => undefined;
    expect(marked.plan()).toBeUndefined();
  });
  it.each(["marker", "sample"])(
    "skips the same failed display open without suppressing supplies (%s)",
    async (mode) => {
      const { s, w, c, stores, plan } = scene(
        { andesite: 40, oak_sign: 2, bread: 4 },
        mode === "marker" ? {} : { item_frame: 1 },
      );
      w.baseChests = () => [p];
      stores.refresh(s, w, c);
      const first = plan(true);
      if (!first || !("storage" in first) || !first.displayUse)
        throw Error("expected display trip");
      await stores.run(
        s,
        w,
        first,
        async () => null,
        () => true,
      );
      stores.refresh(s, w, c);
      const meal = stores.fetch(c, ["bread"], 1);
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61000);
      onTestFinished(() => clock.mockRestore());
      stores.refresh(s, w, c);
      expect(plan()).toBeUndefined();
      expect(meal?.op?.kind).toBe("open_window");
      const from = c.position;
      c.position = { ...from, x: from.x + 1 };
      expect(plan()?.op?.kind).toBe("open_window");
      c.position = from;
      expect(plan()).toBeUndefined();
      const record = s.storageMemory?.[0];
      if (!record) throw Error();
      s.storageMemory = [{ ...record, at: Date.now() }];
      expect(plan()?.op?.kind).toBe("open_window");
    },
  );
  it("uses only a visible side of the connected chest for display supplies", () => {
    const { w, plan } = scene({ andesite: 40, oak_sign: 2 }, {});
    w.visibleFloor = (q) => q.x === mate.x;
    expect(plan()?.op).toMatchObject({
      kind: "open_window",
      target: { position: mate },
    });
    w.visibleFloor = () => false;
    expect(plan()).toBeUndefined();
  });
  it("continues with a carried sign if there is no room for a sample", () => {
    expect(
      scene({ andesite: 40 }, { item_frame: 1 }).plan(false, true),
    ).toBeUndefined();
    expect(
      scene({ andesite: 40 }, { birch_sign: 1 }).plan(false, true)?.op,
    ).toMatchObject({ kind: "place", item: "birch_sign" });
  });
  it("fills a single empty frame without spending a second frame or placing a sign", () => {
    const { w, plan } = scene({ andesite: 44 }, { andesite: 5, birch_sign: 1 });
    w.chestDisplay = () => ({
      ...site,
      emptyFrame: { id: 42, item: "item_frame" },
    });
    expect(plan()?.op).toMatchObject({
      item: "item_frame",
      chestSample: "andesite",
      emptyFrameId: 42,
    });
    const noSample = scene({ iron_helmet: 4 }, { birch_sign: 1 });
    noSample.w.chestDisplay = w.chestDisplay;
    expect(noSample.plan()).toBeUndefined();
  });
  it.each([
    "remote",
    "marked",
    "protected mate",
    "different pair",
    "no supply",
    "stop",
    "dimension",
    "unknown",
  ])("leaves the chest alone: %s", (mode) => {
    const { plan, w, s, c } = scene(
      { andesite: 32 },
      mode === "no supply" ? {} : { oak_sign: 1 },
    );
    if (mode === "remote") c.position = { ...p, x: 90 };
    if (mode === "marked") w.chestDisplay = () => undefined;
    if (mode === "protected mate")
      s.zones.push({
        id: 1,
        a: mate,
        b: mate,
        kind: "protect",
        dimension: c.dimension,
      });
    if (mode === "different pair") w.chestMate = () => undefined;
    if (mode === "stop") s.locks.push("use");
    if (mode === "dimension" && s.storageMemory?.[0])
      s.storageMemory[0].dimension = "nether";
    if (mode === "unknown") s.storageMemory = [];
    expect(plan()).toBeUndefined();
  });
});
