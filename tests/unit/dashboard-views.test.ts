import { EventEmitter } from "node:events";
import { Script } from "node:vm";
import minecraftData from "minecraft-data";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect, it } from "vitest";
import { Survey } from "../../src/minecraft/survey.js";
import { npcLabels, npcNames } from "../../src/dashboard/npc.js";
import { perspective } from "../../src/dashboard/perspective.js";
import { scene } from "../../src/dashboard/scene.js";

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
  const events = new EventEmitter();
  const bot = {
    on: events.on.bind(events),
    registry,
    entity: { position },
    game: { minY: -64, height: 384 },
    world: { getColumnAt: () => column },
  };
  const survey = new Survey(() => bot as unknown as Bot, "test");
  survey.watch(bot as unknown as Bot);
  const parts = survey.volume();
  expect(parts).toHaveLength(1225);
  expect(reads).toBe(1225 * 16 * 16 * 54);
  expect(parts.filter((p) => p.stride === 1)).toHaveLength(1225);
  expect(survey.volume()[0]).toBe(parts[0]);
  expect(reads).toBe(1225 * 16 * 16 * 54);
  events.emit("blockUpdate", null, { position: new Vec3(-269, 64, 1) });
  const refreshed = survey.volume();
  expect(reads).toBe(1226 * 16 * 16 * 54);
  expect(
    refreshed.filter((tile, i) => tile !== parts[i]).map((tile) => tile.x),
  ).toEqual([-272]);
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
    1225,
    [-95, -64, -1, 0, 16, 33, 64, 89, 256],
    [28.8, 60, 132, 0],
    0,
    65,
    null,
    true,
    true,
  ]);
});
it("keeps a zoomed orthographic camera above raised blocks and picks through cuts", () => {
  const runs = (height: number) =>
    Buffer.from(new Uint16Array([height * 64, 2]).buffer).toString("base64");
  const slab = {
    x: 0,
    z: 0,
    y: 46,
    side: 8,
    rle: true,
    palette: [null, "air", "stone"],
  };
  const result: unknown = new Script(
    perspective +
      `
    const w=blockScene([current]), old=blockScene([legacy],{});
    const cam=cameraPose({mode:"high",turn:0,tilt:0,zoom:.35,cut:null},{position:{x:4,y:64,z:4}},w,1);
    const aim=(x,y,z,cut)=>{
      const p=projectView(cam,x,y,z);
      return pickBlock({...cam,cut},w,p[0],p[1],90)?.y;
    };
    const peak={...cam,eye:[4,120,4],above:[0,0,-1],forward:[0,-1,0]};
    [w.floor,w.ceiling,old.ceiling,cam.eye[1]>w.ceiling,aim(4,100,4,Infinity),aim(4,60,4,59),
    w.mesh(59,90,cam.anchor,peak).groups.length,w.at(0,45,0),w.at(0,100,0)]
  `,
  ).runInNewContext({
    current: { ...slab, height: 54, data: runs(54) },
    legacy: { ...slab, data: runs(18) },
    atob,
    layerModes: "0000000",
    tint: () => "#888888",
  });
  expect(result).toEqual([46, 100, 64, true, 99, 59, 1, null, null]);
});

it("preserves model revisions and map cuts without replacing recorded slabs", () => {
  const stairs = registry.blocksByName.oak_stairs;
  if (!stairs) throw Error();
  let state = stairs.defaultState;
  const column = {
    getBlockStateId: (p: Vec3) =>
      p.y === 70 && p.x === 1 && p.z === 1 ? state : 0,
    getBlockType: (p: Vec3) =>
      p.y === 70 && p.x === 1 && p.z === 1 ? stairs.id : 0,
  };
  const bot = {
    registry,
    on: () => undefined,
    game: { minY: -64, height: 384, dimension: "overworld" },
    entity: { position },
    world: {
      getColumnAt: (p: Vec3) =>
        p.x >= 0 && p.x < 16 && p.z >= 0 && p.z < 16 ? column : undefined,
    },
  } as unknown as Bot;
  const survey = new Survey(() => bot, "test");
  survey.watch(bot);
  const original = survey.volume()[0];
  function get(cut: number, rev = "") {
    const result = survey.terrain(
      new URLSearchParams({
        x: "0",
        z: "0",
        cut: String(cut),
        detail: "1",
        rev,
      }),
    );
    if (!result || !("columns" in result)) throw Error();
    return result;
  }
  const t = get(6);
  expect(t.slab).toMatchObject({ height: 54, y: 18, models: original?.models });
  expect(t.slab?.models[2]?.boxes?.length).toBeGreaterThan(1);
  expect(get(0).slab?.palette).not.toContain("oak_stairs");
  expect(survey.volume()[0]).toBe(original);
  state = stairs.minStateId;
  expect(get(6, t.rev).rev).not.toBe(t.rev);
  expect(
    survey.terrain(new URLSearchParams("x=1&z=0&cut=6&detail=1")),
  ).toBeNull();
});

it("includes every registered creature and preserves transient targets without player information", () => {
  const mobs = registry.entitiesArray.filter(
    (e) => !["other", "projectile", "player"].includes(e.type),
  );
  const entities = [
    ...Array.from({ length: 100 }, () => ({
      name: "item",
      getDroppedItem: () => null,
      type: "other",
      position,
    })),
    ...mobs.map(({ name, type }) => ({ name, type, position })),
    { name: "villager", type: "other", position },
    { name: "private", username: "private", type: "player", position },
    { name: "arrow", type: "projectile", position },
  ].map((e, id) => ({ ...e, id }));
  const bot = {
    registry,
    entity: { position },
    game: {},
    players: {},
    time: {},
    inventory: { items: () => [], slots: [] },
    experience: {},
    player: {},
    getEquipmentDestSlot: () => 0,
    pathfinder: { isMoving: () => false },
    entities,
  };
  const survey = new Survey(() => bot as unknown as Bot, "test");
  const result = survey.live().entities;
  expect(result.filter((e) => e.name === "item")).toHaveLength(96);
  expect(result.filter((e) => e.number != null).map((e) => e.name)).toEqual([
    ...mobs.map((e) => e.name),
    "villager",
  ]);
  for (const mob of mobs) expect(npcNames[mob.name], mob.name).toBeTruthy();
  expect(
    result.filter((e) => e.name === "villager").map((e) => e.number),
  ).toEqual(entities.filter((e) => e.name === "villager").map((e) => e.id));
  expect(result.at(-1)).toEqual({
    name: "player",
    x: 0,
    y: 65,
    z: 0,
    hostile: false,
  });
});
it("honors language priority and explicit overrides, and packs a crowd without overlapping labels", () => {
  const picker = { value: "", options: [{ textContent: "" }] };
  const boxes: number[][] = [];
  const outlined: string[] = [];
  const filled: string[] = [];
  const noop = () => undefined;
  const g = {
    save: noop,
    restore: noop,
    measureText: (s: string) => ({ width: s.length * 6 }),
    beginPath: noop,

    stroke: noop,
    arc: noop,
    fill: noop,
    strokeText: (label: string, x: number, y: number) => {
      outlined.push(label);
      boxes.push([x - 2, y - 12, label.length * 6 + 4, 16]);
    },
    fillText: (label: string) => filled.push(label),
  };
  const script = new Script(
    npcLabels +
      `
    const villager={name:"villager",number:12};
    const auto=npcLabel(villager);
    navigator.languages=["en-US"];
    const en=npcLabel(villager);
    languagePicker.value="ja";
    const ja=npcLabel(villager);
    const unknown=npcName("unknown_mob");
    navigator.languages=["ja"];
    languagePicker.value="raw";
    const layer=markerLayer(g,360,330);
    layer.reserve(165,150,200,176);
    layer.mark([42,60],"BOT","#60f5db");
    layer.mark([255,60],"chest","#ffdc78");
    layer.creatures(Array.from({length:21},(_,number)=>({...villager,number})),()=>[180,165]);
    layer.draw();
    [auto,en,ja,npcLabel(villager),unknown];
  `,
  );
  expect(
    script.runInNewContext({
      navigator: { language: "en", languages: ["ja-JP", "en"] },
      byId: () => picker,
      window: { addEventListener: noop },
      g,
    }),
  ).toEqual([
    "村人 #12",
    "villager #12",
    "村人 #12",
    "villager #12",
    "unknown_mob",
  ]);
  expect(outlined).toEqual(filled);
  expect(filled.slice(0, 3)).toEqual(["BOT", "chest", "villager"]);
  expect(boxes[0]).toEqual([47, 51, 22, 16]);
  expect(boxes).toHaveLength(23);
  for (const [i, box] of boxes.entries()) {
    const [x = 0, y = 0, w = 0, h = 0] = box;
    expect(x >= 0 && y >= 0 && x + w <= 360 && y + h <= 330).toBe(true);
    for (const [l = 0, t = 0, width = 0, height = 0] of [
      ...boxes.slice(0, i),
      [165, 150, 35, 26],
    ]) {
      expect(
        x + w <= l || l + width <= x || y + h <= t || t + height <= y,
      ).toBe(true);
    }
  }
});

it("serializes only canonical drop types, anonymous players and finite poses", () => {
  const position = new Vec3(0, 64, 0);
  const drop = () => ({
    name: "item",
    type: "other",
    position,
    getDroppedItem: () => ({
      type: registry.itemsByName.chest?.id,
      name: "private",
      nbt: { text: "private" },
    }),
  });
  const bot = {
    registry,
    entity: { position },
    game: {},
    players: {},
    time: {},
    inventory: { items: () => [], slots: [] },
    experience: {},
    player: {},
    getEquipmentDestSlot: () => 0,
    pathfinder: { isMoving: () => false },
    entities: [
      drop(),
      drop(),
      {
        ...drop(),
        getDroppedItem: () => {
          throw Error("private");
        },
      },
      {
        name: "cow",
        type: "animal",
        id: 1,
        position,
        yaw: Math.PI,
        height: 0.7,
      },
      { name: "private", type: "player", position, yaw: NaN },
    ],
  };
  const live = new Survey(() => bot as unknown as Bot, "test").live();
  expect(Object.keys(live.icons)).toEqual(["chest"]);
  expect(live.entities[0]).toMatchObject({ drop: "chest" });
  expect(live.entities[2]).not.toHaveProperty("drop");
  expect(live.entities[3]).toMatchObject({ yaw: Math.PI, scale: 0.5 });
  expect(live.entities[4]).not.toHaveProperty("yaw");
  expect(JSON.stringify(live)).not.toContain("private");
});

it("checks each camera ray against visible opaque boxes and stops at missing observations", () => {
  const probe = new Script(
    perspective +
      `
    const eye=[3.5,9,3.5],origin=[3.5,.5,3.5],top={eye,forward:[0,-1,0],ortho:11,cut:Infinity};
    const cases=[];
    for(const [name,boxes] of [["stone",null],["glass",null],["stone",[[0,0,0,4,16,16]]]]){
      const world=blockScene([{x:0,y:0,z:0,data,palette:[null,name],models:{1:{layer:0,boxes}}}]);
      for(const mode of ["0","1","2"]){
        layerModes=mode;
        cases.push(world.sight(top,origin));
      }
      layerModes="0";
      cases.push(world.sight({...top,cut:1},origin));
      cases.push(world.sight({...top,ortho:0},origin));
      cases.push(world.sight({...top,ortho:0,eye:[12,.8,3.5]},origin));
    }
    cases
  `,
  );
  const ids = new Uint16Array(8 * 8 * 4);
  ids[2 * 64 + 3 * 8 + 3] = 1;
  expect(
    probe.runInNewContext({
      atob,
      data: Buffer.from(ids.buffer).toString("base64"),
      layerModes: "0",
      tint: () => "#fff",
    }),
  ).toEqual([
    false,
    true,
    true,
    true,
    false,
    false,
    true,
    true,
    true,
    true,
    true,
    false,
    true,
    true,
    true,
    true,
    true,
    false,
  ]);
});

it("cuts only underground high views automatically and preserves manual control", () => {
  const poses: unknown = new Script(
    perspective +
      `
 const v={position:{x:0,y:-30,z:0},yaw:0,pitch:0,underground:true};
 const c={mode:"high",turn:0,zoom:1,tilt:0,cut:null};
 [cameraPose(c,v,{},1).cut,cameraPose({...c,surface:true},v,{},1).cut,cameraPose({...c,cut:1},v,{},1).cut,cameraPose(c,{...v,underground:false},{},1).cut,cameraPose({...c,mode:"eye"},v,{},1).cut]
 `,
  ).runInNewContext();
  expect(poses).toEqual([-30, Infinity, -29, Infinity, Infinity]);
});

it("shows only observed cavity floors and walls without picking cut rock or leaking the mode", () => {
  const ids = new Uint16Array(8 * 8 * 4).fill(1);
  ids[64 + 3 * 8 + 3] = 0;
  const parts = [
    {
      x: 0,
      y: 0,
      z: 0,
      palette: [null, "stone"],
      data: Buffer.from(ids.buffer).toString("base64"),
    },
  ];
  const result: unknown = new Script(
    perspective +
      `
 const world=blockScene(parts);
 const pose={anchor:[3.5,1,3.5],eye:[3.5,9,3.5],forward:[0,-1,0],right:[1,0,0],above:[0,0,1],aspect:1,focal:1,ortho:4,cut:2};
 const near={...pose,caves:true};
 const count=(p)=>world.mesh(p.cut,16,p.anchor,p).groups.reduce((n,g)=>n+g.solid.length/32,0);
 const pick=(p,x)=>pickBlock(p,world,x,0,16)?.y??null;
 const normal=count(pose);
 [normal>5,count(near),pick(near,0),pick(near,.25),pick(pose,.25),count(pose)===normal,count({...near,cut:Infinity}),count({...near,cut:0})];
 `,
  ).runInNewContext({
    atob,
    parts,
    layerModes: "0000000",
    tint: () => "#888888",
  });
  expect(result).toEqual([true, 5, 0, null, 2, true, 5, 0]);
});

it("uses a continuous overhead angle without crossing the horizon or changing the cut", () => {
  const result: unknown = new Script(
    perspective +
      `
 const v={position:{x:0,y:30,z:0},underground:true};
 const high=(highPitch)=>cameraPose({mode:"high",turn:0.4,zoom:1,cut:null,highPitch},v,{ceiling:50},1);
 const a=high(-.75), b=high(-.74);
 [high().forward[1]===Math.sin(-1.34),a.forward[1]<b.forward[1],a.cut,b.cut,high(-2).forward[1],high(2).forward[1]<0,high(2).eye[1]>30]
 `,
  ).runInNewContext();
  expect(result).toEqual([true, true, 30, 30, -1, true, true]);
});

it("inverts map drags at intermediate angles, retaining the default diamond and square views", () => {
  const code = scene.slice(
    scene.indexOf("function terrainAxes"),
    scene.indexOf("function tint"),
  );
  const result: unknown = new Script(
    perspective +
      `
 const canvas={width:640,height:380},scale=15,focus={x:0,y:0,z:0};
 const defaultElevation=Math.asin(1/Math.sqrt(3)),mapCaves={getAttribute:()=>null};
 let mode="follow", rotation=0,elevation=defaultElevation;
 const val=()=>mode;
 ${code}
 function check(){
   const pose=terrainPose();
   const [x,y]=projectView(pose,3,0,1);
   const u=x*canvas.width/2/scale,v=-y*canvas.height/2/scale;
   const [dx,dz]=terrainDelta(u,v,terrainAxes());
   return [u,v,dx,dz].map(n=>Math.round(n*1e6)/1e6);
 }
 const base=check();
 rotation=.72;elevation=.44;
 const angled=check();
 rotation=0;mode="top";
 [base,angled.slice(2),check()]
 `,
  ).runInNewContext();
  expect(result).toEqual([
    [2, 2, 3, 1],
    [3, 1],
    [3, 1, 3, 1],
  ]);
});
