import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { key } from "../../src/minecraft/survey.js";
import { setup, target, view } from "./control-room-fixture.js";

const start = 2_000_000;

function clock() {
  const time = vi.spyOn(Date, "now").mockReturnValue(start);
  onTestFinished(() => time.mockRestore());
  return time;
}

it("keeps the repeated idle observations that raise an alarm without starting an expedition", () => {
  const time = clock();
  const { room, store, world, agent, state } = setup();
  for (let i = 0; i < 10; i++) {
    time.mockReturnValue(start + i * 5000);
    expect(room.provision(view, () => false, "preview")).toBeUndefined();
  }
  const alarm = "同じ見送りが反復";
  expect(state().experience).toMatchObject({
    alarm,
    switched: start + 45000,
    repeats: 10,
    sites: [],
  });
  time.mockReturnValue(start + 50000);
  let dimension: "overworld" | "the_nether" = "overworld";
  const reopened = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), dimension }),
    },
    agent,
  );
  reopened.provision(view, () => false, "preview");
  const rows = store.life.read(start).entries;
  expect(rows.map((row) => row.review?.repeats)).toEqual(
    Array.from({ length: 11 }, (_, i) => i + 1),
  );
  expect(rows.map((row) => row.review?.alarm)).toEqual([
    ...Array<string>(9).fill(""),
    alarm,
    alarm,
  ]);
  expect(rows.every((row) => row.stage === "preview" && !row.operations)).toBe(
    true,
  );
  expect(state().experience?.switched).toBe(start + 45000);
  expect(state().expedition).toBeUndefined();

  // Only the new dimension may guide the next decision. The old alarm
  // remains available to anyone investigating the earlier idle period.
  time.mockReturnValue(start + 60000);
  dimension = "the_nether";
  reopened.provision({ ...view, dimension }, () => false, "preview");
  expect(state().experience).toMatchObject({
    dimension,
    alarm: "",
    switched: 0,
  });
  expect(reopened.decisions.map((row) => row.dimension)).toEqual([dimension]);
  const archive = store.life.read(start).entries;
  expect(archive.slice(0, -1)).toEqual(rows);
  expect(archive.at(-1)?.review?.alarm).toBe("");
});

it.each(["transfer", "failed open"] as const)(
  "keeps an interrupted storage choice separate from its retry across SQLite reopen (%s)",
  async (outcome) => {
    const time = clock();
    const directory = mkdtempSync(join(tmpdir(), "provision-test-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "room.sqlite");
    let torches = 6;
    const open = () => {
      const { store, world, agent, state, blocks } = setup(path);
      blocks.set(key(target), "chest");
      const room = new ControlRoom(
        store,
        {
          ...world,
          context: () => ({
            ...world.context(),
            stock: { torch: torches, bread: 4 },
          }),
          baseChests: () => [target],
        },
        agent,
      );
      return { room, store, state };
    };
    // A pre-expedition room has a chest observation but no supply counters.
    const original = setup(path).store;
    const chest = {
      position: target,
      dimension: "overworld",
      at: start,
      stock: { torch: 2 },
      space: {},
    };
    original.writeRoom({ storageMemory: [chest] });
    original.close();
    const first = open();
    const choose = (room: ControlRoom, stage: "preview" | "selection") => {
      const step = room.provision(view, () => false, stage);
      expect(step).toMatchObject({
        op: { kind: "open_window" },
        storage: { position: target },
        take: { item: "torch", count: 2 },
      });
      if (!step) throw Error("missing torch withdrawal");
      return step;
    };
    choose(first.room, "preview");
    choose(first.room, "preview");
    expect(first.state().expedition).toBeUndefined();
    const pending = choose(first.room, "selection");
    const interrupted = vi.fn(async () => null);
    await first.room.supply(pending, interrupted, () => false);
    expect(interrupted).not.toHaveBeenCalled();
    const counters = first.state().expedition;
    expect(counters).toMatchObject({
      started: start,
      initial: 6,
      withdrawn: 0,
      used: 0,
    });
    first.store.close();

    time.mockReturnValue(start + 1000);
    const { room, store, state } = open();
    choose(room, "preview");
    const selected = choose(room, "selection");
    expect(state().expedition).toEqual(counters);
    expect(state().storageMemory).toEqual([chest]);
    expect(state().experience?.sites).toEqual([]);
    expect(store.snapshot().lastOutcome).toBeNull();
    const success = outcome === "transfer";
    const ops: string[] = [];
    await room.supply(
      selected,
      async (operation, phase) => {
        ops.push(operation.kind);
        const active = {
          operation,
          operationId: String(ops.length),
          expectedOutcome: phase,
        };
        store.save({ activeOperation: active });
        store.recordOutcome({
          ...active,
          status: success ? "successful" : "failed",
          summary: phase,
        });
        if (!success) return null;
        if (operation.kind === "window_close") return view;
        if (operation.kind === "window_transfer") {
          expect(operation).toMatchObject({
            item: "torch",
            count: 2,
            direction: "window_to_inventory",
          });
          torches += operation.count;
        }
        return {
          ...view,
          window: {
            id: 1,
            title: "",
            type: "minecraft:generic_9x3",
            inventoryStart: 27,
            inventoryEnd: 63,
            selectedItem: null,
            slots: Array.from({ length: 63 }, (_, slot) =>
              slot === 0 && torches < 8
                ? {
                    slot,
                    name: "torch",
                    count: 8 - torches,
                    itemId: 1,
                    metadata: 0,
                    durability: null,
                    maxDurability: null,
                    customName: null,
                    enchantments: [],
                  }
                : null,
            ),
          },
        };
      },
      () => true,
    );
    expect(ops).toEqual(
      success
        ? ["open_window", "window_transfer", "window_close"]
        : ["open_window"],
    );
    store.close();

    const saved = open();
    const final = saved.state();
    expect(final.expedition).toEqual({
      ...counters,
      withdrawn: success ? 2 : 0,
    });
    expect(final.storageMemory?.map((entry) => entry.stock)).toEqual([
      success ? {} : chest.stock,
    ]);
    expect(final.experience?.sites).toEqual([
      expect.objectContaining({
        key: "storage/2/70/0",
        visits: 1,
        retry: start + 1000 + (success ? 0 : 60000),
      }),
    ]);
    const rows = saved.store.life.read(start).entries;
    expect(rows.map((r) => r.stage)).toEqual([
      "preview",
      "preview",
      "selection",
      "preview",
      "selection",
    ]);
    expect(
      rows.slice(0, -1).every((r) => !r.result && !r.operations && !r.retry),
    ).toBe(true);
    expect(rows.at(-1)?.operations?.map((op) => op.kind)).toEqual(ops);
    expect(rows.at(-1)?.result).toBe(success ? "生活維持" : "未確認");
    expect(rows.at(-1)?.before.torches).toBe(6);
    expect(rows.at(-1)?.after?.torches).toBe(success ? 8 : undefined);
  },
);
