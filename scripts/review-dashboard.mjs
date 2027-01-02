// Page globals are injected by the renderer below. No external URLs or game files.
/* global daylight, blockScene, cameraPose, canvas, figure, layerModes:writable, preview, render, performance, requestAnimationFrame */
import { Buffer } from "node:buffer";
import process from "node:process";
import console from "node:console";
import { chromium } from "playwright-core";
import { scene as terrain } from "../src/dashboard/scene.ts";
import { perspective } from "../src/dashboard/perspective.ts";

import {
  displayForm,
  displayBoxes,
  layerOf,
} from "../src/minecraft/display-block.ts";
import minecraftData from "minecraft-data";
import fs from "node:fs";
const reg = minecraftData("26.1"),
  D = process.argv[2];
if (!D || fs.existsSync(D)) throw Error("Choose a new output directory");
fs.mkdirSync(D, { recursive: true });

const fixture = new Map();
function block(x, y, z, name, properties = {}) {
  const b = reg.blocksByName[name];
  if (!b) throw Error("bad block");
  let id = b.defaultState;
  for (const [k, v] of Object.entries(properties)) {
    let shift = 1;
    for (const prop of b.states.toReversed()) {
      if (prop.name === k) {
        let val =
          prop.type === "bool"
            ? v
              ? 0
              : 1
            : (prop.values?.indexOf(String(v)) ?? Number(v));
        id +=
          (val - (Math.floor((id - b.minStateId) / shift) % prop.num_values)) *
          shift;
        break;
      }
      shift *= prop.num_values;
    }
  }
  fixture.set([x, y, z].join(), id);
}
function slabs() {
  let parts = [];
  for (let x = -16; x < 16; x += 8)
    for (let z = -16; z < 16; z += 8) {
      const data = new Uint16Array(64 * 6),
        palette = [null],
        models = {},
        ids = new Map();
      for (let i = 0; i < data.length; i++) {
        const y = Math.floor(i / 64) - 1,
          X = x + ((i >> 3) % 8),
          Z = z + (i % 8);
        const state =
          fixture.get([X, y, Z].join()) ??
          (y === -1 ? reg.blocksByName.grass_block.defaultState : 0);
        if (!state) continue;
        if (!ids.has(state)) {
          const name = reg.blocksByStateId[state].name,
            id = palette.push(name) - 1;
          ids.set(state, id);
          models[id] = {
            layer: layerOf(name),
            boxes: displayBoxes(reg, state),
            form: displayForm(reg, state),
          };
        }
        data[i] = ids.get(state);
      }
      parts.push({
        x,
        y: -1,
        z,
        palette,
        models,
        data: Buffer.from(data.buffer).toString("base64"),
      });
    }
  return parts;
}
for (let x = -15; x <= 15; x++) {
  block(x, 0, -7, "oak_fence", { east: true, west: true });
  if (x % 4 === 0) block(x, 0, -5, x % 8 === 0 ? "poppy" : "dandelion");
}
for (const x of [-8, -6, 7, 10]) {
  for (let y = 0; y <= 3; y++) block(x, y, -9, "oak_log");
  for (let y = 2; y <= 4; y++)
    for (let j = -2; j <= 2; j++)
      for (let k = -2; k <= 2; k++)
        if (Math.abs(j) + Math.abs(k) + (y === 4 ? 1 : 0) <= 3)
          block(x + j, y, -9 + k, "oak_leaves");
}
const meadow = slabs();

for (let i = -5; i <= 5; i++)
  for (let j = -4; j < 5; j++) block(i, -1, j, "spruce_planks");
for (let i = -5; i < 5; i++)
  for (let h = 0; h < 3; h++)
    block(
      i,
      h,
      -4,
      Math.abs(i) === 4 ? "oak_log" : h === 0 ? "oak_planks" : "glass",
    );
for (const [x, z, n, form] of [
  [-3, 0, "red_bed", { part: "head" }],
  [-3, 1, "red_bed", { part: "foot" }],
  [-2, 0, "light_blue_bed", { part: "head" }],
  [-2, 1, "light_blue_bed", { part: "foot" }],
  [-4, -1, "chest", { facing: "south" }],
  [-2, -2, "bookshelf"],
  [-3, -2, "bookshelf"],
  [-3, -2, "lantern", {}, 1],
  [0, -1, "crafting_table"],
  [1, -1, "furnace", { lit: true, facing: "south" }],
  [2, -1, "barrel", { facing: "south" }],
  [3, -1, "chest", { facing: "south" }],
  [3, 1, "campfire"],
  [2, 1, "anvil"],
  [0, 1, "brewing_stand"],
  [1, 1, "cauldron"],
])
  block(x, n === "lantern" ? 1 : 0, z, n, form);
block(-2, 1, -2, "flower_pot");
block(3, 1, -1, "lantern");
for (const x of [-4, 4]) block(x, 3, -4, "oak_log");
const room = slabs();
fixture.clear();
for (const [i, n] of [
  "glass",
  "light_blue_stained_glass",
  "tinted_glass",
  "ice",
  "water",
  "honey_block",
].entries()) {
  for (let x = 0; x < 2; x++)
    for (let y = 0; y < 2; y++) block(i * 2 + x - 6, y, 0, n);
}
const panels = slabs();
const browser = await chromium.launch({
  headless: true,
  channel: "chrome",
  args: [
    "--mute-audio",
    "--no-first-run",
    "--disable-background-networking",
    "--enable-unsafe-swiftshader",
  ],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1080, height: 460 },
  });
  page.on("pageerror", () => console.log("page error"));
  await page.setContent(
    "<style>body{margin:0} canvas{display:block}</style><canvas width=1080 height=460></canvas>",
  );
  await page.addScriptTag({
    content:
      'let layerModes="0000000";function tint(){return "#79868c"};' +
      perspective +
      `
 const canvas=document.querySelector("canvas"),render=gpu(canvas);
 function mapPose(pos,zoom,turn){
   const defaultElevation=Math.asin(1/Math.sqrt(3)),elevation=defaultElevation,rotation=turn,
     scale=canvas.height/(22*zoom),focus={x:pos[0],y:pos[1]-1,z:pos[2]},
     val=()=>"iso",mapCaves={getAttribute:()=>"false"};
   ${terrain.slice(terrain.indexOf("function terrainAxes("), terrain.indexOf("function project("))}
   return terrainPose();
 }
 function preview({parts,entities,pos,zoom,tilt,turn,tick,mode,fade}){
   layerModes=fade?"1111111":"0000000";const view={pitch:-0.12,position:{x:pos[0],y:pos[1]-1,z:pos[2]},yaw:0,equipment:[],entities,tick,dimension:'overworld',rain:false};
   const scene=blockScene(parts),pose=mode==="map"?mapPose(pos,zoom,turn):cameraPose({mode,turn,tilt,zoom,cut:null},view,scene,canvas.width/canvas.height);
   view.icons=Object.fromEntries(parts.flatMap(part=>part.palette.map((name,i)=>[name,part.models[i]])));
   const day=typeof daylight==="function"?daylight(view):{sky:[.54,.76,.91]};
   const mesh=scene.mesh(10,50,pose.anchor);
   const a=mode==="map"?new Float32Array():figure(view,mode==="orbit"||pose.first,"",0,pose,50);
   if(!render)throw Error("no gpu");
   render(mesh,a,pose,day.sky,50,day);
   return [a.length/32,mesh.solid.length/32,mesh.faded.length/32,canvas.getContext("webgl").getError()];
 }
 `,
  });
  const snap = async (
    file,
    parts,
    entities,
    pos,
    zoom,
    tilt,
    turn,
    tick = 6000,
    mode = "orbit",
    fade = false,
  ) => {
    const stats = await page.evaluate((o) => preview(o), {
      parts,
      entities,
      pos,
      zoom,
      tilt,
      turn,
      tick,
      mode,
      fade,
    });
    if (stats.at(-1)) throw Error("WebGL error");
    await page.screenshot({ path: D + "/" + file + ".png" });
  };
  fixture.clear();
  for (const [i, name] of [
    "wheat",
    "carrots",
    "potatoes",
    "beetroots",
    "sweet_berry_bush",
  ].entries()) {
    for (let x = -4; x < 4; x++) {
      const z = 2 - i;
      block(x, -1, z, i === 4 ? "grass_block" : "farmland");
      block(x, 0, z, name, { age: i < 3 ? x + 4 : Math.floor((x + 4) / 2) });
    }
  }
  const farm = slabs();
  fixture.clear();
  function tuft(x, z, tall) {
    block(x, 0, z, tall ? "tall_grass" : "short_grass", { half: "lower" });
    if (tall) block(x, 1, z, "tall_grass", { half: "upper" });
  }
  for (let x = -9; x < 9; x++) {
    if (x !== 1) {
      if (x === -2)
        block(x, 0, 0, "oak_fence_gate", { open: true, facing: "south" });
      else if (x < 1)
        block(x, 0, 0, "oak_fence", { east: x !== 0, west: x !== -9 });
      else
        block(x, 0, 0, "cobblestone_wall", {
          east: "low",
          west: x === 2 ? "none" : "low",
          up: x === 2,
        });
    }
    for (const z of [-2, -1, 1, 2]) tuft(x, z, (x + z) % 3 === 0);
  }
  const verge = slabs();
  for (const [name, parts] of [
    ["farm", farm],
    ["verge", verge],
  ]) {
    await snap(
      name,
      parts,
      [],
      [0, 1.4, 0],
      name === "farm" ? 0.56 : 0.67,
      -0.42,
      0.08,
    );
    await snap(
      name + "-night",
      parts,
      [],
      [0, 1.4, 0],
      0.7,
      -0.21,
      -0.25,
      18000,
    );
    await snap(
      name + "-fade",
      parts,
      [],
      [0, 1.4, 0],
      0.7,
      -0.21,
      -0.25,
      6000,
      "orbit",
      true,
    );
    await snap(name + "-eye", parts, [], [0, 1, 5], 1, 0, 0, 6000, "eye");
    await snap(name + "-back", parts, [], [0, 1, 3], 1, -0.15, 0, 6000, "back");
    await snap(name + "-high", parts, [], [0, 1, 0], 0.42, 0, 0, 6000, "high");
    await snap(name + "-map", parts, [], [0, 1, 0], 0.43, 0, -0.4, 6000, "map");
    await snap(name + "-far", parts, [], [0, 1, 0], 2, -0.15, 0.32);
  }
  // Render actual palette changes, including a multi-stage jump and a seek.
  const cycle = [0, 1, 5, 7, null, 0, 7, null, 0, 7, 5, 1, 0].map((age) => {
    fixture.clear();
    block(0, -1, 0, "farmland");
    if (age !== null) block(0, 0, 0, "wheat", { age });
    return slabs();
  });
  const plants = { cycle: {}, dense: [] };
  for (const mode of ["eye", "back", "high", "map"]) {
    const counts = await page.evaluate(
      ({ mode, cycle }) => {
        const gl = canvas.getContext("webgl"),
          pixels = new Uint8Array(canvas.width * canvas.height * 4),
          hashes = [];
        for (const parts of cycle) {
          const pos =
            mode === "eye"
              ? [0.5, 1, 4]
              : mode === "back"
                ? [-0.7, 1, 2]
                : [0.5, 1, 0.5];
          preview({
            parts,
            entities: [],
            pos,
            zoom: mode === "eye" || mode === "back" ? 1 : 0.25,
            tilt: -0.15,
            turn: 0,
            tick: 6000,
            mode,
            fade: false,
          });
          gl.readPixels(
            0,
            0,
            canvas.width,
            canvas.height,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            pixels,
          );
          let h = 0;
          for (const pixel of pixels) h = Math.imul(h ^ pixel, 16777619);
          hashes.push(h);
        }
        return hashes.map((v) => hashes.indexOf(v));
      },
      { mode, cycle },
    );
    plants.cycle[mode] = counts;
  }
  for (const kind of ["empty", "grass", "wheat"]) {
    fixture.clear();
    if (kind !== "empty")
      for (let x = -16; x < 16; x++)
        for (let z = -16; z < 16; z++) {
          if (kind === "grass") tuft(x, z, false);
          else block(x, 0, z, "wheat", { age: (x + 16) % 8 });
        }
    const stats = await page.evaluate(
      ({ parts, kind }) => {
        layerModes = "0000000";
        const gl = canvas.getContext("webgl"),
          view = {
            position: { x: 0, y: 0, z: 0 },
            yaw: 0,
            tick: 6000,
            entities: [],
            equipment: [],
          };
        const t = performance.now(),
          scene = blockScene(parts, {}),
          pose = cameraPose(
            { mode: "high", turn: 0.2, zoom: 0.8, highPitch: -0.95, cut: null },
            view,
            scene,
            1080 / 460,
          );
        const mesh = scene.mesh(10, 50, pose.anchor),
          day = daylight(view);
        const draw = () =>
          render(mesh, new Float32Array(), pose, day.sky, 50, day);
        const pixels = new Uint8Array(4),
          sync = () =>
            gl.readPixels(500, 220, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        draw();
        sync();
        const update = performance.now() - t;
        const ref = new Uint8Array(400 * 200 * 4);
        gl.readPixels(340, 130, 400, 200, gl.RGBA, gl.UNSIGNED_BYTE, ref);
        if (kind === "empty") globalThis.groundReference = ref;
        let match = 0;
        for (let i = 0; i < ref.length; i += 4)
          if (
            ref[i] === globalThis.groundReference[i] &&
            ref[i + 1] === globalThis.groundReference[i + 1] &&
            ref[i + 2] === globalThis.groundReference[i + 2]
          )
            match++;
        // Seven warmup frames, then 35 synchronous draws (including readback).
        const frame = [],
          cpu = [];
        for (let i = 0; i < 42; i++) {
          const start = performance.now();
          draw();
          const submit = performance.now();
          sync();
          if (i > 6) {
            cpu.push(submit - start);
            frame.push(performance.now() - start);
          }
        }
        const median = (a) => a.sort((a, b) => a - b)[Math.floor(a.length / 2)];
        return {
          kind,
          groundMatchPercent: match / 800,
          firstDrawMs: update,
          vertexBytes: mesh.solid.byteLength,
          syncMs: median(frame),
          submitMs: median(cpu),
          heapBytes: performance.memory?.usedJSHeapSize ?? null,
          err: gl.getError(),
        };
      },
      { parts: slabs(), kind },
    );
    if (stats.err) throw Error("WebGL error during vegetation comparison");
    plants.dense.push(stats);
  }
  const row = (list, z, s, yaw = -2.69) =>
    list.map((name, i) => ({
      x: (i - (list.length - 1) / 2) * s,
      y: 0,
      z,
      yaw,
      name,
    }));
  const crowd = row(
    ["horse", "cow", "sheep", "pig", "goat", "llama"],
    -1.6,
    2.15,
  ).concat(
    row(
      ["wolf", "cat", "fox", "rabbit", "chicken", "bee", "turtle"],
      1.2,
      1.55,
    ),
  );
  await snap("herd", meadow, crowd, [0, 0.74, 0], 0.525, -0.02, 0);
  await snap(
    "other",
    meadow,
    row(
      ["villager", "skeleton", "witch", "iron_golem", "zombie", "spider"],
      0,
      1.8,
    ),
    [0, 1, 0],
    0.44,
    0.15,
    0,
  );
  await snap("room", room, [], [0, 0.73, -0.15], 0.535, -0.17, 0.22);
  await snap("night", room, [], [0, 0.73, -0.15], 0.535, -0.17, 0.22, 18000);
  await snap(
    "panels",
    panels,
    row(["cow", "pig", "chicken", "zombie", "sheep", "villager"], -0.65, 2.31),
    [0, 1, 0],
    0.75,
    0.28,
    0,
  );
  const items = [
    "diamond_pickaxe",
    "iron_axe",
    "golden_sword",
    "apple",
    "water_bucket",
    "bread",
    "emerald",
    "oak_log",
    "chest",
  ];
  await snap(
    "drops",
    room,
    row(
      items.map(() => "item"),
      3,
      0.83,
    ).map((e, i) => ({ ...e, drop: items[i] })),
    [0, 0.35, 3],
    0.27,
    0,
    0,
  );

  const relics = [
    "totem_of_undying",
    "armor_stand",
    "golden_helmet",
    "iron_chestplate",
  ];
  await snap(
    "relics",
    room,
    row(
      relics.map(() => "item"),
      3,
      0.83,
    ).map((e, i) => ({ ...e, drop: relics[i] })),
    [0, 0.35, 3],
    0.19,
    0,
    0,
  );
  const sentries = row(
    ["creeper", "enderman", "warden", "ghast", "blaze", "wither"],
    0,
    2.65,
  );
  await snap("sentries", meadow, sentries, [0, 1.25, 0], 0.68, 0.19, 0);
  await snap(
    "watch",
    meadow,
    row(
      ["guardian", "shulker", "magma_cube", "slime", "breeze", "allay", "vex"],
      0,
      1.7,
    ),
    [0, 0.8, 0],
    0.53,
    0.1,
    0,
  );
  await snap("far", meadow, sentries, [0, 1.1, 0], 2.4, 0.21, 0);
  for (const m of ["eye", "back", "high"])
    await snap(m, meadow, sentries, [0, 1, 5], 0.8, 0, 0, 6000, m);
  await snap(
    "fade",
    panels,
    crowd,
    [0, 1, 0],
    0.75,
    0.28,
    0,
    6000,
    "orbit",
    true,
  );
  const client = await browser.newBrowserCDPSession();
  const processes = async () =>
    (await client.send("SystemInfo.getProcessInfo")).processInfo;
  const before = await processes();
  const stats = await page.evaluate(async (parts) => {
    if (layerModes !== "0000000") layerModes = "0000000";
    const gl = canvas.getContext("webgl");
    const timer = gl.getExtension("EXT_disjoint_timer_query");
    const cases = [];
    for (const mode of ["orbit", "high", "eye", "back"])
      for (const count of [12, 160]) {
        const names = [
          "cow",
          "sheep",
          "villager",
          "creeper",
          "pig",
          "ghast",
          "spider",
          "warden",
          "enderman",
          "zombie",
          "wolf",
          "cat",
        ];
        const entities = Array.from({ length: count }, (_, i) => {
          const a = i * 2.39996,
            d = 0.9 + Math.sqrt(i) * 5.8;
          return {
            name: names[i % names.length],
            yaw: a,
            x: d * Math.sin(a),
            y: 0,
            z: d * Math.cos(a),
            hostile: i % 4 === 2,
          };
        });
        const view = {
          position: { x: 0, y: 0, z: 0 },
          yaw: 0,
          pitch: -0.1,
          equipment: ["iron_axe"],
          entities,
          tick: 6000,
        };
        const scene = blockScene(parts),
          pose = cameraPose(
            { mode, turn: 0.3, tilt: -0.1, zoom: 1, cut: null },
            view,
            scene,
            1080 / 460,
          );
        const mesh = scene.mesh(10, 90, pose.anchor);
        const prep = () => figure(view, pose.first, "", 0, pose, 90);
        const submit = () =>
          render(mesh, prep(), pose, [0.52, 0.76, 0.95], 90, {
            light: [1, 1, 1],
          });
        const sample = () =>
          gl.readPixels(
            400,
            150,
            1,
            1,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            new Uint8Array(4),
          );

        for (let i = 0; i < 8; i++) {
          submit();
          sample();
        }
        const queries = [],
          cpu = [],
          frame = [];
        const start = performance.now();
        for (let i = 0; i < 35; i++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          if (timer) {
            queries.push(timer.createQueryEXT());
            timer.beginQueryEXT(timer.TIME_ELAPSED_EXT, queries.at(-1));
          }
          const t = performance.now();
          submit();
          const sent = performance.now();
          if (timer) timer.endQueryEXT(timer.TIME_ELAPSED_EXT);
          sample();
          cpu.push(sent - t);
          frame.push(performance.now() - t);
        }
        const elapsed = performance.now() - start;
        const median = (a) =>
          +a.sort((a, b) => a - b)[Math.floor(a.length / 2)].toFixed(3);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const samples = queries.filter((q) =>
          timer.getQueryObjectEXT(q, timer.QUERY_RESULT_AVAILABLE_EXT),
        );
        const gpuMs =
          samples.length >= 18 && !gl.getParameter(timer.GPU_DISJOINT_EXT)
            ? median(
                samples.map(
                  (q) =>
                    timer.getQueryObjectEXT(q, timer.QUERY_RESULT_EXT) / 1e6,
                ),
              )
            : null;
        for (const q of queries) timer.deleteQueryEXT(q);
        if (gl.getError()) throw Error("WebGL error");
        cases.push({
          mode,
          count,
          fps: Math.round(35000 / elapsed),
          gpuMs,
          submitMs: median(cpu),
          syncMs: median(frame),
        });
      }
    return {
      cases,
      heapMB: Math.round(performance.memory.usedJSHeapSize / 1048576),
    };
  }, room);
  const after = await processes();
  for (const type of ["renderer", "GPU"]) {
    stats[type + "CpuSeconds"] = +after
      .filter((p) => p.type === type)
      .reduce(
        (n, p) =>
          n + p.cpuTime - (before.find((q) => q.id === p.id)?.cpuTime ?? 0),
        0,
      )
      .toFixed(2);
  }
  console.log(JSON.stringify({ ...stats, plants }));
} finally {
  await browser.close();
}
