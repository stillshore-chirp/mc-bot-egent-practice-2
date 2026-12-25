import { activityModel } from "../../src/dashboard/activity.js";
import { Script } from "node:vm";
import minecraftData from "minecraft-data";
import type { Bot } from "mineflayer";
import { it, expect } from "vitest";
import { perspective } from "../../src/dashboard/perspective.js";
import { npcNames } from "../../src/dashboard/npc.js";
import {
  displayBoxes,
  displayForm,
  layerOf,
} from "../../src/minecraft/display-block.js";

const registry = minecraftData("26.1") as Bot["registry"];
function render(script: string, args: Record<string, unknown> = {}): unknown {
  return new Script(perspective + "\n" + script).runInNewContext({
    atob,
    layerModes: "0000000",
    tint: () => "#888888",
    ...args,
  });
}
function model(name: string) {
  const state = registry.blocksByName[name]?.defaultState;
  if (state === undefined) throw Error(name);
  return {
    layer: layerOf(name),
    form: displayForm(registry, state),
    boxes: displayBoxes(registry, state),
  };
}
it("maps every supported species to finite, unique close silhouettes and caches reduced distant meshes", () => {
  const names = Object.keys(npcNames).filter((n) => n !== "item");
  const result = render(
    `
 const shapes=new Set(), failures=[];
 for(const name of names){
   const boxes=makeCreature(name,true),far=makeCreature(name,false);
   const signature=JSON.stringify(boxes);
   if(!boxes?.length||!far?.length||boxes.flat().some(n=>!Number.isFinite(n))||shapes.has(signature))failures.push(name);
   shapes.add(signature);
   const baked=actorVertices({name},true);
   if(baked!==actorVertices({name},true)||baked.length<actorVertices({name},false).length)failures.push(name);
 }
 failures`,
    { names },
  );
  expect(result).toEqual([]);
});
it("turns silhouettes in world space, culls behind the view and preserves outlines at a distance", () => {
  const result = render(`
 const pose={eye:[0,1,0],anchor:[0,1,0],right:[1,0,0],above:[0,1,0],forward:[0,0,-1],aspect:2,focal:1,ortho:0};
 const crowd=(z,yaw)=>actorsInView([],{entities:[{name:"cow",x:0,y:0,z,yaw}]},pose,60);
 const close=crowd(-5,0),turned=crowd(-5,Math.PI/2);
 [close.length===crowd(-40,0).length,crowd(-40,0).length>32*6,crowd(20,0).length===0,crowd(-72,0).length===0,
  close.length<=actorVertices({name:"cow"},true).length/2,
  Math.max(...turned.filter((_,i)=>i%8===0))>Math.max(...close.filter((_,i)=>i%8===0)),close.every(Number.isFinite)];
 `);
  expect(result).toEqual(Array(7).fill(true));
});
it("draws all registered items with bounded geometry and distinguishes tools, drops and furniture", () => {
  const items = registry.itemsArray.map((i) => i.name);
  const icons = Object.fromEntries(
    items.filter((i) => registry.blocksByName[i]).map((i) => [i, model(i)]),
  );
  const bad = render(
    `
 const bad=[];
 for(const name of items){
   const parts=itemParts(name,icons[name]);
   if(!parts.length||parts.length>40||parts.some(p=>p.slice(0,7).some(n=>!Number.isFinite(n))||p.slice(3,6).some(n=>n<=0)))bad.push(name);
 }
 const distinct=["diamond_pickaxe","iron_axe","golden_sword","iron_sword","wooden_hoe","bucket","water_bucket","apple","carrot","beetroot","sweet_berries","glow_berries","flint","coal","charcoal","wheat_seeds","pumpkin_seeds","paper","map","filled_map","book","written_book","writable_book","bread","chest","lantern","crafting_table","stone","oak_planks","oak_fence","red_bed"];
 if(new Set(distinct.map(n=>JSON.stringify(itemParts(n,icons[n])))).size!==distinct.length)bad.push("similar");
 bad`,
    { items, icons },
  );
  expect(bad).toEqual([]);
});
it("links bedding to head, foot, facing and color; keeps the pillow only on the head end", () => {
  const bed = registry.blocksByName.red_bed;
  if (!bed) throw Error();
  const states = Array.from(
    { length: bed.maxStateId - bed.minStateId + 1 },
    (_, i) => displayForm(registry, bed.minStateId + i),
  );
  const results = render(
    `
 states.map(form=>{
   const boxes=furniture("red_bed",form);
   const pillow=boxes.find(b=>b[6]===0xfffef6);
   if(form.part==="foot")return !pillow && boxes.some(b=>b[6]===dyes.red);
   return !!pillow && boxes.some(b=>b[6]===dyes.red) && ({north:pillow[5]<8,south:pillow[2]>8,east:pillow[0]>8,west:pillow[3]<8})[form.facing];
 });`,
    { states },
  );
  expect(results).toHaveLength(16);
  expect(results).toEqual(Array(16).fill(true));
});
it("retains opaque faces behind native transparent blocks and composes manual layer modes", () => {
  const part = {
    x: 0,
    y: 0,
    z: 0,
    palette: [null, "stone", "glass"],
    models: { 1: model("stone"), 2: model("glass") },
    data: Buffer.from([1, 0, 2, 0]).toString("base64"),
  };
  const result = render(
    `
 const w=blockScene([part]),original=w.mesh(0);layerModes="0010000"; const dim=w.mesh(0);
 layerModes="0020000";const hidden=w.mesh(0);
 [original.solid.length/32,original.faded.length/32,Math.floor(original.faded[6]),Math.floor(dim.faded[6]),hidden.faded.length,
 ...["water","ice","tinted_glass","red_stained_glass_pane","honey_block","slime_block","lava","packed_ice"].map(materialOpacity)]
 `,
    { part },
  );
  expect(result).toEqual([
    6, 5, 82, 94, 0, 0.56, 0.53, 0.69, 0.39, 0.64, 0.64, 1, 1,
  ]);
});
it("separates scene lighting from mesh state and keeps lamps visible in the CPU renderer", () => {
  const results = render(`
 const noon=daylight({tick:6000}),night=daylight({tick:18000});
 const colors=[];
 const ctx={fillRect(){},moveTo(){},lineTo(){},beginPath(){},closePath(){},stroke(){},fill(){colors.push(this.fillStyle)}};
 const draw=software({getContext:()=>ctx,width:80,height:60});
 const pose={eye:[0,0,0],anchor:[0,0,0],right:[1,0,0],above:[0,1,0],forward:[0,0,-1],aspect:1,focal:1,ortho:0};
 const solid=[];for(const lit of [false,true])face(solid,0,0,-3,.1,.1,.1,0,0,1,0xffffff,1,0,0,1,lit);
 for(const sun of [noon,night])draw({solid,faded:[]},[],pose,sun.sky,15,sun);
 [noon.label,night.label,daylight({tick:12100}).label,daylight({tick:0}).label,daylight({tick:18000,dimension:"the_nether"}).label,
 noon.sky[2]>night.sky[2], colors[0]!==colors[2],colors[1]===colors[3]]`);
  expect(results).toEqual([
    "☀ 昼 12:00",
    "☾ 夜 00:00",
    "夕暮れ 18:06",
    "朝焼け 06:00",
    "ネザー",
    true,
    true,
    true,
  ]);
});
it("keeps every registry variant of a special furnishing finite and non-degenerate", () => {
  const states = registry.blocksArray.flatMap((b) =>
    Array.from({ length: b.maxStateId - b.minStateId + 1 }, (_, offset) => {
      const state = b.minStateId + offset,
        form = displayForm(registry, state);
      return form
        ? { name: b.name, form, boxes: displayBoxes(registry, state) }
        : null;
    }).filter(Boolean),
  );
  const result = render(
    `
 let count=0;const bad=[];
 for(const {name,form,boxes} of states){
   const parts=furniture(name,form,boxes);
   if(parts===boxes)continue;
   count++;
   if(parts.some(p=>p.slice(0,7).some(n=>!Number.isFinite(n))||p[0]>=p[3]||p[1]>=p[4]||p[2]>=p[5]))bad.push(name);
 }
 ({enough:count>4000,bad})`,
    { states },
  );
  expect(result).toEqual({ enough: true, bad: [] });
});
it("identifies the nearest visible drop without intercepting selection or disclosing a hidden object", () => {
  const part = {
    x: 0,
    y: 0,
    z: 0,
    palette: [null, "stone"],
    models: { 1: model("stone") },
    data: Buffer.from([1, 0]).toString("base64"),
  };
  const labels = render(
    `
 const world=blockScene([part]);
 const pose={eye:[.5,.31,3],anchor:[.5,.31,3],right:[1,0,0],above:[0,1,0],forward:[0,0,-1],aspect:1,focal:1,ortho:0,cut:2};
 const drop=(z)=>({entities:[{name:"item",drop:"gold_ingot",x:.5,y:0,z}]});
 [inspectAt(pose,world,drop(2),0,0,8),inspectAt(pose,world,drop(-1),0,0,8),
 pickBlock(pose,world,0,0,8).name,inspectAt(pose,world,drop(2),.99,.99,8)];
 `,
    { part },
  );
  expect(labels).toEqual(["gold_ingot", "stone", "stone", ""]);
});

it("labels every registered block in Japanese while retaining unknown identifiers", () => {
  const ids = registry.blocksArray.map((b) => b.name);
  const result: unknown = new Script(
    activityModel +
      `
 [ids.filter(id=>!/[ぁ-んァ-ン一-龯]/u.test(viewLabel(id))),...["minecraft:stone","deepslate_iron_ore","wall_torch","raw_iron","demo:unknown",""].map(viewLabel)]
 `,
  ).runInNewContext({ ids });
  expect(result).toEqual([
    [],
    "石",
    "深層鉄鉱石",
    "壁の松明",
    "鉄の原石",
    "demo:unknown",
    "",
  ]);
});
