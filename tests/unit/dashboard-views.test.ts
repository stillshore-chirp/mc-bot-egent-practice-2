import { Script } from "node:vm";
import minecraftData from "minecraft-data";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect, it } from "vitest";
import { Survey } from "../../src/minecraft/survey.js";
import { perspective } from "../../src/dashboard/perspective.js";

const registry = minecraftData("26.1") as Bot["registry"];
const position = new Vec3(0, 65, 0);
it("keeps the expanded footprint cheap, signed and selectable from high above", () => {
  let reads = 0;
  const column = {
    getBlockStateId(p: Vec3) {
      reads++;
      return p.y === 64 ? registry.blocksByName.stone?.defaultState : 0;
    },
  };
  const bot = {
    registry,
    entity: { position },
    game: { minY: -64, height: 384 },
    world: { getColumnAt: () => column },
  };
  const survey = new Survey(() => bot as unknown as Bot, "test");
  const parts = survey.volume();
  expect(parts).toHaveLength(196);
  expect(reads).toBe(122112);
  expect(parts.filter((p) => p.stride === 1)).toHaveLength(36);
  const script = new Script(
    perspective +
      `
    const world=blockScene(parts);
    const pose=(mode)=>cameraPose({mode,turn:0,tilt:0,zoom:6,cut:null},{position,yaw:0,pitch:0},world,1);
    const high=pose("high");
    const distance=(p)=>Math.round(Math.hypot(...p.eye.map((c,i)=>c-p.anchor[i]))*10)/10;
    const sample=x=>world.at(x,64,0)?.x??null;
    const pick=(u,r)=>pickBlock(high,world,u,0,r)?.x??null;
    const mesh=world.mesh(Infinity,90,high.anchor);
    [world.coverage,[-95,-64,-1,0,16,33,64,89,256].map(sample),
     ["back","orbit","high","eye"].map(m=>distance(pose(m))),
     pick(0,30),pick(.99,90),pick(.99,30),mesh.solid.length>0,mesh===world.mesh(Infinity,90,high.anchor)]
  `,
  );
  expect(
    script.runInNewContext({
      atob,
      parts,
      position,
      layerModes: "0000000",
      tint: () => "#ffffff",
    }),
  ).toEqual([
    676,
    [-96, -64, -1, 0, 16, 32, 64, 88, null],
    [28.8, 60, 132, 0],
    0,
    64,
    null,
    true,
    true,
  ]);
});
