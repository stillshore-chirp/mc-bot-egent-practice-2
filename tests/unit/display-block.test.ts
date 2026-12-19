import { Script } from "node:vm";
import minecraftData from "minecraft-data";
import { it, expect } from "vitest";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import {
  displayBoxes,
  layerOf,
  layers,
} from "../../src/minecraft/display-block.js";
import { Survey } from "../../src/minecraft/survey.js";
import { perspective } from "../../src/dashboard/perspective.js";

const registry = minecraftData("26.1") as Bot["registry"];
function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("missing fixture");
  return value;
}
const state = (name: string) =>
  required(registry.blocksByName[name]).defaultState;
it("uses state geometry for steps, thin panels, furniture and connected rails", () => {
  const boxes = (name: string) => displayBoxes(registry, state(name));
  expect(boxes("oak_stairs")).toEqual([
    [0, 0, 0, 16, 8, 16],
    [0, 8, 0, 16, 16, 8],
  ]);
  expect(boxes("oak_slab")).toEqual([[0, 0, 0, 16, 8, 16]]);
  expect(boxes("oak_fence")).toHaveLength(1);
  expect(
    displayBoxes(
      registry,
      required(registry.blocksByName.oak_fence).minStateId,
    ),
  ).toHaveLength(9);
  expect(boxes("oak_door")).toEqual([[0, 0, 13, 16, 16, 16]]);
  expect(boxes("chest")).toEqual([[1, 0, 1, 15, 14, 15]]);
  expect(boxes("stone")).toBeUndefined();
  expect(
    [
      "oak_leaves",
      "oak_log",
      "glass_pane",
      "chest",
      "oak_stairs",
      "water",
      "grass_block",
    ].map(layerOf),
  ).toEqual([0, 1, 2, 3, 4, 5, 6]);
});
it("keeps distinct state models for the same material and reveals surveyed floors through layers", () => {
  const stairs = required(registry.blocksByName.oak_stairs);
  const sample = (p: Vec3) =>
    p.y === 65
      ? p.x === 0
        ? stairs.defaultState
        : stairs.minStateId
      : p.y === 64
        ? state("grass_block")
        : state("air");
  const bot = {
    registry,
    entity: { position: new Vec3(0, 65, 0) },
    game: { minY: -64, height: 384 },
    world: {
      getColumnAt: (p: Vec3) =>
        p.x === 0 && p.z === 0
          ? {
              getBlockStateId: sample,
              getBlockType: (v: Vec3) =>
                required(registry.blocksByStateId[sample(v)]).id,
            }
          : null,
    },
  };
  const survey = new Survey(() => bot as unknown as Bot, "test");
  const part = required(survey.volume()[0]);
  const shapes = part.palette.flatMap((n, i) =>
    n === "oak_stairs" ? [part.models[i]?.boxes] : [],
  );
  expect(shapes).toHaveLength(2);
  expect(shapes[0]).not.toEqual(shapes[1]);
  const tile = (modes: string) =>
    survey.terrain(new URLSearchParams("x=0&z=0&cut=1&layers=" + modes));
  const faded = tile("0000100"),
    hidden = tile("0000200");
  if (!faded || !hidden || !("columns" in faded) || !("columns" in hidden))
    throw Error();
  expect(faded.columns[0]).toEqual([0, 64, 0, "grass_block"]);
  expect(faded.overlays[0]).toEqual([0, 65, 0, "oak_stairs"]);
  expect(hidden.overlays).toEqual([]);
  expect(hidden.columns[0]).toEqual([0, 64, 0, "grass_block"]);
  expect(tile("0")).toBeNull();
  expect(tile("3".repeat(layers.length))).toBeNull();
});
it("draws, picks and follows through gaps and respects cut, opacity and cache changes", () => {
  const part = {
    x: 0,
    y: 0,
    z: 0,
    palette: [null, "oak_fence", "stone"],
    models: {
      1: { layer: 4, boxes: displayBoxes(registry, state("oak_fence")) },
      2: { layer: 6 },
    },
    data: Buffer.from([2, 0, 1, 0]).toString("base64"),
  };
  const script = new Script(
    perspective +
      `
    const world=blockScene([part]);
    const pose={eye:[0.5,0.5,3],right:[1,0,0],above:[0,1,0],forward:[0,0,-1],aspect:1,focal:1,ortho:0,cut:0};
    const pick=()=>pickBlock(pose,world,0,0,10)?.name;
    const distance=()=>cameraPose({mode:"back",turn:0,tilt:0.3,zoom:1,cut:null},{position:{x:0.5,y:-0.62,z:1.02},yaw:0},world,1).eye[2];
    const full=world.mesh(0);
    const first=pick(), blocked=distance();
    pose.eye[0]=0.1;
    const gap=pick();
    pose.eye[0]=0.5;
    layerModes="0000100";
    const fade=world.mesh(0);
    const semi=pick(), clear=distance();
    layerModes="0000200";
    const hide=world.mesh(0);
    const hidden=pick();
    layerModes="0000000";
    [first,gap,semi,hidden,clear>blocked+4,full.solid.length,fade.faded.length,hide.solid.length,world.mesh(-1).solid.length,world.mesh(0).solid.length];
  `,
  );
  expect(
    script.runInNewContext({
      atob,
      part,
      layerModes: "0000000",
      tint: () => "#ffffff",
    }),
  ).toEqual([
    "oak_fence",
    "stone",
    "oak_fence",
    "stone",
    true,
    12 * 32,
    6 * 32,
    6 * 32,
    0,
    12 * 32,
  ]);
});

it("shares one small texture and keeps the software renderer usable with translucent faces", () => {
  const script = new Script(
    perspective +
      `
    const pixels = materialPixels(), alpha = [];
    const context = {fillRect(){},moveTo(){},lineTo(){},beginPath(){},closePath(){},stroke(){},fill(){alpha.push(this.globalAlpha);}};
    const render = software({getContext:()=>context,width:100,height:100});
    const quad=[];
    face(quad,0,0,-3,.5,.5,.5,0,0,1,0xffffff,1,0);
    render({solid:quad,faded:quad.slice()},[],{eye:[0,0,0],right:[1,0,0],above:[0,1,0],forward:[0,0,-1],aspect:1,focal:1,ortho:0},[0,0,0],16);
    [pixels===materialPixels(),pixels.byteLength,new Set(pixels).size>100,quad.length,alpha,context.globalAlpha];
  `,
  );
  expect(script.runInNewContext({})).toEqual([
    true,
    32768,
    true,
    32,
    [1, 0.17],
    1,
  ]);
});
