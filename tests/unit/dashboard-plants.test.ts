import { EventEmitter } from "node:events";
import { Script } from "node:vm";
import minecraftData from "minecraft-data";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { it, expect } from "vitest";
import { perspective } from "../../src/dashboard/perspective.js";
import { displayForm } from "../../src/minecraft/display-block.js";
import { Survey } from "../../src/minecraft/survey.js";

const registry = minecraftData("26.1") as Bot["registry"];
function block(name: string) {
  const b = registry.blocksByName[name];
  if (!b) throw Error(name);
  return b;
}
function render(code: string, data: unknown): unknown {
  return new Script(perspective + "\n" + code).runInNewContext({
    data,
    atob,
    layerModes: "0000000",
    tint: () => "#888888",
  });
}

it("distinguishes all observed crop stages by geometry alone, reserving fruit for maturity", () => {
  for (const name of [
    "wheat",
    "carrots",
    "potatoes",
    "beetroots",
    "nether_wart",
    "sweet_berry_bush",
  ]) {
    const b = block(name);
    const forms = Array.from(
      { length: b.maxStateId - b.minStateId + 1 },
      (_, age) => {
        const form = displayForm(registry, b.minStateId + age);
        expect(form).toEqual({ age });
        return form;
      },
    );
    const shapes = render(
      `
      const shape=form=>cropBoxes(data.name,form).map(v=>v.slice(0,6));
      [shape(),shape({age:-1}),shape({age:99}),...data.forms.map(shape)]`,
      { name, forms },
    ) as number[][][];
    expect(new Set(shapes.map((s) => JSON.stringify(s))).size).toBe(
      forms.length + 1,
    );
    expect(shapes.at(-1)?.length).toBeGreaterThan(shapes.at(-2)?.length ?? 0);
    for (const shape of shapes)
      for (const box of shape)
        for (let i = 0; i < 3; i++) {
          expect(box[i]).toBeGreaterThanOrEqual(0);
          expect(box[i + 3]).toBeGreaterThan(box[i] ?? 0);
          expect(box[i + 3]).toBeLessThanOrEqual(16);
        }
  }
  for (const name of ["cave_vines", "cave_vines_plant"]) {
    const b = block(name);
    const forms = [b.minStateId, b.maxStateId].map((id) =>
      displayForm(registry, id),
    );
    expect(
      render("data.forms.map(f=>cropBoxes(data.name,f).some(b=>b[8]))", {
        name,
        forms,
      }),
    ).toEqual([true, false]);
  }
});
it("invalidates only changed slabs on growth, harvest and replant and replays either direction", () => {
  const pos = new Vec3(1, 65, 1),
    wheat = block("wheat");
  let state = wheat.minStateId;
  const column = {
    getBlockStateId: (p: Vec3) =>
      p.equals(pos) ? state : block("air").defaultState,
  };
  const events = new EventEmitter();
  const bot = Object.assign(events, {
    registry,
    entity: { position: pos },
    game: { minY: -64, height: 384, dimension: "overworld" },
    world: {
      getColumnAt: (p: Vec3) =>
        p.z === 0 && (p.x === 0 || p.x === 16) ? column : null,
    },
  }) as unknown as Bot;
  const survey = new Survey(() => bot, "test");
  survey.watch(bot);
  const neighbour = () => survey.volume().find((p) => p.x === 16);
  const other = neighbour();
  expect(other).toBeDefined();
  const frames = [0, 1, 5, 7, null, 0, 7, null, 0].map((age) => {
    state = age === null ? block("air").defaultState : wheat.minStateId + age;
    events.emit("blockUpdate", null, { position: pos });
    expect(neighbour()).toBe(other);
    return survey.volume().filter((p) => p.x === 0);
  });
  const snapshots = render(
    `
    const cache={};
    function sample(parts){
      const scene=blockScene(parts,cache);
      const boxes=scene.at(1,65,1)?.boxes;
      const mesh=scene.mesh(Infinity);
      return [boxes?Math.max(...boxes.map(b=>b[4])):0,mesh.solid.length>0];
    }
    [...data.map(sample),...data.toReversed().map(sample),sample(JSON.parse(JSON.stringify(data[3])))]
    `,
    frames,
  );
  const heights = [3, 4.5, 10.5, 16, 0, 3, 16, 0, 3];
  expect(snapshots).toEqual(
    [...heights, ...heights.toReversed(), 16].map((h) => [h, h > 0]),
  );
});
