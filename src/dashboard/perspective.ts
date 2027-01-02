import { plantModels } from "./plants.js";
import { materials as pixelMaterials } from "./materials.js";
import { creatures } from "./creatures.js";
import { itemModels } from "./item-models.js";
import { furnitureModels } from "./furniture.js";
export const perspective = String.raw`
${pixelMaterials}
${creatures}
${itemModels}
${furnitureModels}
${plantModels}
// Natural transparency is independent of the operator's additional layer fade.
function materialOpacity(name) {
  if (name === "glass" || name === "glass_pane") return 0.18;
  if (name === "tinted_glass") return 0.69;
  if (name.includes("stained_glass")) return 0.39;
  if (name === "water" || name === "bubble_column") return 0.56;
  if (name === "ice" || name === "frosted_ice") return 0.53;
  if (name === "honey_block" || name === "slime_block") return 0.64;
  if (name === "nether_portal") return 0.72;
  if (name === "cobweb") return 0.36;
  if (name.endsWith("_grate")) return 0.48;
  return 1;
}
const phases = [
  [0, [1, 0.69, 0.48], [1, 0.81, 0.68]],
  [1300, [0.52, 0.76, 0.95], [1, 1, 1]],
  [11000, [0.52, 0.76, 0.95], [1, 1, 1]],
  [12150, [0.97, 0.49, 0.3], [0.99, 0.69, 0.56]],
  [13200, [0.28, 0.22, 0.42], [0.58, 0.52, 0.72]],
  [14000, [0.055, 0.092, 0.203], [0.38, 0.48, 0.7]],
  [22000, [0.055, 0.092, 0.203], [0.38, 0.48, 0.7]],
  [23000, [0.38, 0.33, 0.53], [0.61, 0.6, 0.76]],
  [24000, [1, 0.69, 0.48], [1, 0.81, 0.68]],
];
function daylight(view) {
  const dim = view.dimension || "";
  if (dim.endsWith("nether"))
    return { sky: [0.36, 0.12, 0.11], light: [1, 0.73, 0.63], label: "ネザー" };
  if (dim.endsWith("end"))
    return {
      sky: [0.13, 0.09, 0.2],
      light: [0.78, 0.7, 0.86],
      label: "エンド",
    };
  if (!Number.isFinite(view.tick))
    return { sky: phases[1][1], light: [1, 1, 1], label: "時刻未取得" };
  const tick = (((Math.floor(view.tick / 50) * 50) % 24000) + 24000) % 24000;
  const i = phases.findIndex(([t]) => t > tick),
    left = phases[i - 1],
    right = phases[i],
    u = (tick - left[0]) / (right[0] - left[0]);
  const mix = (k) => left[k].map((a, j) => a + (right[k][j] - a) * u);
  let sky = mix(1),
    light = mix(2);
  if (view.rain) {
    const grey = (sky[0] + sky[1] + sky[2]) / 3;
    sky = sky.map((v) => 0.4 * v + 0.35 * grey);
    light = light.map((v) => v * 0.85);
  }
  const label =
    tick < 1000 || tick >= 23000
      ? "朝焼け"
      : tick < 11500
        ? "☀ 昼"
        : tick < 13000
          ? "夕暮れ"
          : "☾ 夜";
  const minutes = Math.floor(((view.tick + 6000) % 24000) * 0.06);
  return {
    sky,
    light,
    label:
      label +
      " " +
      String(Math.floor(minutes / 60)).padStart(2, "0") +
      ":" +
      String(minutes % 60).padStart(2, "0"),
  };
}
const unitCube = [[0, 0, 0, 16, 16, 16]];
function containsPoint(b, x, y, z) {
  if(b.tufts){
    const u=(x-b.x)*16, h=(y-b.y)*16, v=(z-b.z)*16;
    return b.boxes.some(p=>h>=0 && h<p[4] &&
      u>=p[0]+h*p.slope[0] && u<p[3]+h*p.slope[2] &&
      v>=p[2]+h*p.slope[1] && v<p[5]+h*p.slope[3]);
  }
  return (
    !b.boxes ||
    b.boxes.some(
      ([a, l, c, A, L, C]) =>
        (x - b.x) * 16 >= a &&
        (x - b.x) * 16 < A &&
        (y - b.y) * 16 >= l &&
        (y - b.y) * 16 < L &&
        (z - b.z) * 16 >= c &&
        (z - b.z) * 16 < C,
    )
  );
}
// Cache only the last observed window. Interior blocks remain palette
// indices and never become millions of independent JavaScript objects.
let lastTiles = new Map(),
  tileSerial = 0;
function blockScene(parts, cache) {
  const previous = cache ? cache.tiles : lastTiles;
  const bounds=cache?.bounds;
  const inside=(x,z)=>x>=bounds[0] && x<=bounds[1] && z>=bounds[2] && z<=bounds[3];
  const cells = new Map(),
    chunks = [],
    features = [],
    lamps = [],
    meshes = new Map();
  const key = (x, z) => (x >> 3) * 8388608 + (z >> 3);
  function lookup(x, y, z, position = false) {
    if(bounds&&!inside(x,z))return null;
    const t = cells.get(key(x, z));
    if (!t) return null;
    const i = ((y - t.y) * t.side + x - t.x) * t.side + z - t.z;
    const m = t.models[t.ids[i]];
    if (!m?.name || m.name === "air") return null;
    if (m.tufts) return { ...m, boxes: tuftBoxes(m, x, z), x, y, z };
    return position ? { ...m, x, y, z } : m;
  }
  const at = (x, y, z) =>
    lookup(Math.floor(x), Math.floor(y), Math.floor(z), true);
  function decode(slab, signature) {
    const bytes = atob(slab.data),
      side = slab.side || 8;
    // Original recordings had no explicit height. Count their runs so
    // both encodings continue to work without assuming a fixed band.
    let length = bytes.length / 2;
    if (slab.rle) {
      length = 0;
      for(let i=0;i<bytes.length;i+=4)length += bytes.charCodeAt(i) + bytes.charCodeAt(i+1)*256;
    }
    const ids = new Uint16Array(length);
    const word = (n) => bytes.charCodeAt(n) + 256 * bytes.charCodeAt(n + 1);
    for (let n = 0, i = 0; n < bytes.length;) {
      if (slab.rle) {
        const end = i + word(n);
        ids.fill(word(n + 2), i, end);
        i = end;
        n += 4;
      } else {
        ids[i++] = word(n);
        n += 2;
      }
    }
    const tiles = slab.palette.map((name, i) => {
      if (!name) return 0;
      if (
        slab.models?.[i]?.form?.half === "upper" &&
        /^(oak|iron|acacia|mangrove|cherry|.*copper)_door$/.test(name)
      )
        return grain.window;
      return pattern(name);
    });
    const models = slab.palette.map((name, id) => {
      const model = slab.models?.[id];
      const tufts = grassVariants(name, model?.form);
      const boxes = tufts ? tufts[0] :
        name
          ? cropBoxes(name, model?.form) ?? furniture(name, model?.form, model?.boxes)
          : model?.boxes;
      return {
        name,
        tile: tiles[id],
        tufts,
        boxes,
        feature:
          /chest|_ore$|barrel|furnace|table|magma|lava|cactus|fire$/.test(name),
        lamp: boxes?.some((b) => b[8]),
        alpha: name ? materialOpacity(name) : 1,
        layer: model?.layer ?? layerModes.length - 1,
        glow:
          !!name &&
          ((model?.form?.lit === true && /_lamp$|bulb$/.test(name)) ||
            /^(glowstone|sea_lantern|shroomlight|lava|fire|soul_fire|jack_o_lantern|ochre_froglight|verdant_froglight|pearlescent_froglight)$/.test(
              name,
            )),
      };
    });
    const tile = {
      x: slab.x,
      y: slab.y,
      z: slab.z,
      height: ids.length / (side * side),
      serial: ++tileSerial,
      signature,
      side,
      ids,
      models,
      features: [],
      lamps: [],
    };
    for (let i = 0; i < ids.length; i++) {
      const m = models[ids[i]];
      if (!m?.name || (!m.feature && !m.lamp && !m.glow)) continue;
      const block = {
        x: tile.x + (Math.floor(i / side) % side),
        y: tile.y + Math.floor(i / (side * side)),
        z: tile.z + (i % side),
        name: m.name,
        layer: m.layer,
      };
      if (m.feature) tile.features.push(block);
      if (tile.lamps.length < 64 && (m.lamp || (m.glow && m.name !== "lava")))
        tile.lamps.push(block);
    }
    return tile;
  }
  for (const slab of parts) {
    const signature = cache ? slab : JSON.stringify(slab),
      old = previous?.get(key(slab.x, slab.z));
    const t = old?.signature === signature ? old : decode(slab, signature);
    chunks.push(t);
    for (let i = 0; i < t.side; i += 8)
      for (let j = 0; j < t.side; j += 8) cells.set(key(t.x + i, t.z + j), t);
    features.push(...t.features);
    if (lamps.length < 64) lamps.push(...t.lamps.slice(0, 64 - lamps.length));
    t.lights = new Map();
  }
  if (cache) cache.tiles = cells;
  else lastTiles = cells;
  for (const lamp of lamps) {
    for (let dx = -3; dx <= 3; dx++)
      for (let dz = -3; dz <= 3; dz++)
        for (let dy = -3; dy <= 3; dy++) {
          const d = dx * dx + dy * dy + dz * dz;
          if (d >= 16) continue;
          const x = lamp.x + dx,
            y = lamp.y + dy,
            z = lamp.z + dz,
            t = cells.get(key(x, z));
          if (!t) continue;
          const i = ((y - t.y) * t.side + x - t.x) * t.side + z - t.z;
          t.lights.set(
            i,
            Math.max(t.lights.get(i) || 0, Math.round(7 / (1 + d * 0.32))),
          );
        }
  }
  for (const t of chunks) {
    const neighbor = (x, z) => cells.get(key(t.x + x, t.z + z))?.serial;
    t.edges = [
      neighbor(-1, 0),
      neighbor(t.side, 0),
      neighbor(0, -1),
      neighbor(0, t.side),
      JSON.stringify([...t.lights]),
    ].join("/");
  }
  // Only faces bordering observed free space describe a passage. A cut,
  // a missing slab or a clipped map edge is not evidence of an opening.
  function opening(x,y,z,cut){
    if(y>cut || (bounds&&!inside(x,z)))return false;
    const tile=cells.get(key(x,z));
    if(!tile || y<tile.y || y>=tile.y+tile.height)return false;
    const block=lookup(x,y,z);
    return !block || !!block.boxes || block.alpha<1;
  }
  function exposed(b,cut){
    return normals.some(([dx,dy,dz])=>dy>=0 && opening(b.x+dx,b.y+dy,b.z+dz,cut));
  }
  function build(t, cut, caves) {
    const clipped = bounds && (!inside(t.x,t.z)||!inside(t.x+t.side-1,t.z+t.side-1));
    const id = [cut, caves, layerModes, t.edges,clipped||caves?bounds:""].join("/");
    if (t.cache?.id === id) return t.cache;
    const solid = [],
      faded = [],
      { side: size, ids, models } = t;
    const plane=size*size;
    const end=Math.min(ids.length,(cut-t.y+1)*plane);
    const covers = models.map(m=>m.name && m.name!=="air" && !m.boxes &&
      m.alpha===1 && !m.name.endsWith("_leaves") ? layerModes[m.layer] : null);
    for (let i = 0; i < end; i++) {
      const b = models[ids[i]];
      if (!b?.name || b.name === "air") continue;
      const { name } = b,
        mode = layerModes[b.layer];
      const y = t.y + Math.floor(i / (size * size));
      if (mode === "2") continue;
      const x = t.x + (Math.floor(i / size) % size),
        z = t.z + (i % size);
      if (clipped && !inside(x,z)) continue;
      const boxes=b.tufts?tuftBoxes(b,x,z):b.boxes;
      // Skip buried cells in the interior without allocating face data
      // or looking up neighbouring chunks. Include cut and glass surfaces.
      if (!clipped && !boxes && i >= plane && i+plane < end &&
          x>t.x && x<t.x+size-1 && z>t.z && z<t.z+size-1 &&
          covers[ids[i-plane]]===mode && covers[ids[i+plane]]===mode &&
          covers[ids[i-size]]===mode && covers[ids[i+size]]===mode &&
          covers[ids[i-1]]===mode && covers[ids[i+1]]===mode) continue;
      const opacity = mode === "1" ? b.alpha * 0.32 : b.alpha;
      const output = opacity < 1 ? faded : solid;
      if(b.tufts){
        grassFaces(output,boxes,x,y,z,opacity,t.lights.get(i)||0);
        continue;
      }
      let color, shadeTop;
      for (const [a, l, c, A, L, C, partColor, partTile, lit] of boxes ||
        unitCube) {
        for (const [nx, ny, nz, light] of normals) {
          const boundary = nx
            ? nx > 0
              ? A === 16
              : a === 0
            : ny
              ? ny > 0
                ? L === 16
                : l === 0
              : nz > 0
                ? C === 16
                : c === 0;
          if (boundary) {
            if(caves && !boxes && (ny<0 || !opening(x+nx,y+ny,z+nz,cut)))continue;
            const near = lookup(
              x + nx,
              y + ny,
              z + nz,
            );
            if (
              near &&
              y + ny <= cut &&
              !near.boxes &&
              layerModes[near.layer] === mode &&
              ((near.alpha === 1 && !near.name.endsWith("_leaves")) ||
                near.name === name)
            )
              continue;
          }
          if (partColor === undefined) color ??= shade(name, x, y, z);
          const tile =
            ny === 0 && name === "grass_block"
                ? grain.bank
                : ny && name.endsWith("_log")
                  ? grain.rings
                  : b.tile;
          const side =
            ny === 0 && name === "grass_block"
              ? 0x947251
              : ny && /_log$/.test(name)
                ? 0xd5ad72
                : ny === 1 && /torch$/.test(name)
                  ? 0xffef83
                  : color;
          if (ny === 1 && !boxes && shadeTop === undefined) {
            shadeTop = 1;
            for (let step = 2; step <= 5 && y + step <= cut; step++) {
              const above = lookup(x, y + step, z);
              if (
                above &&
                !above.tufts && above.alpha === 1 &&
                layerModes[above.layer] === "0"
              ) {
                shadeTop = 0.77;
                break;
              }
            }
          }
          face(
            output,
            x + (a + A) / 32,
            y + (l + L) / 32,
            z + (c + C) / 32,
            (A - a) / 32,
            (L - l) / 32,
            (C - c) / 32,
            nx,
            ny,
            nz,
            partColor ?? side,
            ny === 1 ? (shadeTop ?? 1) : light,
            0,
            ny && partTile === grain.shelves ? grain.plank : (partTile ?? tile),
            opacity,
            lit || b.glow ? true : t.lights.get(i) || 0,
          );
        }
      }
    }
    return (t.cache = {
      id,
      solid: new Float32Array(solid),
      faded: new Float32Array(faded),
    });
  }
  function mesh(cut, range = Infinity, anchor = [0, 0, 0], pose) {
    const id = [
      cut,
      layerModes,
      range,
      ...anchor,
      pose && JSON.stringify(pose),
    ].join("/");
    if (meshes.has(id)) return meshes.get(id);
    const groups = [];
    for (const t of chunks) {
      const x = t.x + t.side / 2,
        z = t.z + t.side / 2;
      if (
        (x - anchor[0]) ** 2 + (z - anchor[2]) ** 2 > (range + 14) ** 2 ||
        t.y > cut
      )
        continue;
      if (pose) {
        // Conservative sphere test includes the entire column, even when
        // looking down, panning or orbiting across a chunk boundary.
        const half = Math.min(t.height, cut + 1 - t.y) / 2,
          r = Math.hypot(t.side / Math.SQRT2, half) + 1,
          dx = x - pose.eye[0],
          dy = t.y + half - pose.eye[1],
          dz = z - pose.eye[2];
        const dot = (v) => dx * v[0] + dy * v[1] + dz * v[2],
          depth = dot(pose.forward);
        const extent = pose.ortho || (depth + r) / pose.focal;
        if (
          depth < -r ||
          Math.abs(dot(pose.right)) > extent * pose.aspect + r ||
          Math.abs(dot(pose.above)) > extent + r
        )
          continue;
      }
      const group = build(t, cut, !!pose?.caves);
      if (group.solid.length || group.faded.length) groups.push(group);
    }
    const join = (k) => {
      const a = new Float32Array(groups.reduce((n, g) => n + g[k].length, 0));
      let i = 0;
      for (const g of groups) {
        a.set(g[k], i);
        i += g[k].length;
      }
      return a;
    };
    const buffer = pose
      ? { groups }
      : { solid: join("solid"), faded: join("faded") };
    if (meshes.size >= 4) meshes.delete(meshes.keys().next().value);
    meshes.set(id, buffer);
    return buffer;
  }
  // Traverse only the segment inside the observed vertical band. An elevated
  // orthographic camera uses parallel rays, not rays to a common eye.
  let floor=Infinity, ceiling=-Infinity;
  for(const t of chunks){
    floor=Math.min(floor,t.y);
    ceiling=Math.max(ceiling,t.y+t.height);
  }
  function sight(pose, point){
    const top=Math.min(ceiling,pose.cut+1);
    if(point[1]<floor||point[1]>=top)return false;
    const d=pose.eye.map((v,i)=>v-point[i]);
    if(pose.ortho){
      const depth=-d.reduce((s,n,i)=>s+n*pose.forward[i],0);
      for(let i=0;i<3;i++)d[i]=-pose.forward[i]*depth;
    }
    const pos=point.map(Math.floor),step=d.map(Math.sign);
    const delta=d.map(v=>v?1/Math.abs(v):Infinity);
    const next=pos.map((n,i)=>d[i]?(n+(step[i]>0?1:0)-point[i])/d[i]:Infinity);
    for(let enter=0;enter<1;){
      const [x,y,z]=pos;
      if(y>=top||y<floor)return true;
      const tile=cells.get(key(x,z));
      if(!tile||y<tile.y||y>=tile.y+tile.height)return false;
      const cell=lookup(x,y,z);
      const exit=Math.min(1,...next);
      if(cell&&cell.alpha===1&&layerModes[cell.layer]==="0"&&exit>enter){
        for(const box of cell.boxes||unitCube){
          let near=enter,far=exit;
          if(cell.tufts){
            if(bladeIntersects(box,point,pos,d,enter,exit))return false;
            continue;
          }
          for(let i=0;i<3&&near<far;i++){
            const lo=pos[i]+box[i]/16-point[i],hi=pos[i]+box[i+3]/16-point[i];
            if(!d[i]){if(lo>0||hi<=0)far=-1;continue}
            const a=lo/d[i],b=hi/d[i];
            near=Math.max(near,Math.min(a,b));
            far=Math.min(far,Math.max(a,b));
          }
          if(near<far)return false;
        }
      }
      for(let i=0;i<3;i++)if(next[i]<=exit){
        pos[i]+=step[i];next[i]+=delta[i];
      }
      enter=exit;
    }
    return true;
  }
  return { mesh, at, sight, opening, exposed, floor, ceiling, coverage: parts.length, features };
}
const normals = [
  [0, 1, 0, 1],
  [0, -1, 0, 0.5],
  [1, 0, 0, 0.84],
  [-1, 0, 0, 0.68],
  [0, 0, 1, 0.76],
  [0, 0, -1, 0.9],
];
// Material families share geometry; hue and grain disambiguate adjacent blocks.
const mineralTints = {
  stone: 0x919396,
  granite: 0xaa786a,
  calcite: 0xe2e0d7,
  andesite: 0x8b8e90,
  diorite: 0xd5d3d2,
  tuff: 0x73786f,
  dripstone_block: 0x956e5b,
  pointed_dripstone: 0xb98a76,
  gravel: 0x897e7b,
  bedrock: 0x494854,
  obsidian: 0x251f38,
  crying_obsidian: 0x47266b,
  clay: 0xa2acc7,
  coarse_dirt: 0x865737,
  rooted_dirt: 0x966449,
  path: 0xc29c59,
  dirt_path: 0xac8855,
  podzol: 0x795335,
  farmland: 0x69432a,
  mud: 0x554c50,
  packed_mud: 0x8c6752,
  mycelium: 0x938491,
  sand: 0xe8d398,
  red_sand: 0xc66a31,
  terracotta: 0xab6349,
  packed_ice: 0x8db6ef,
  blue_ice: 0x608cdc,
  snow: 0xeef8ff,
  snow_block: 0xf0f9ff,
  powder_snow: 0xd6ecff,
  netherrack: 0x7b3536,
  nether_wart_block: 0x8d1921,
  warped_wart_block: 0x157372,
  soul_sand: 0x574036,
  soul_soil: 0x483733,
  basalt: 0x525264,
  smooth_basalt: 0x4c4f53,
  glowstone: 0xf2c366,
  sea_lantern: 0xaef2e9,
  lapis_block: 0x284d9f,
  iron_block: 0xcdd3d6,
  raw_iron_block: 0xb69884,
  gold_block: 0xf9d23a,
  raw_gold_block: 0xdfad3d,
  coal_block: 0x292831,
  emerald_block: 0x2ac47d,
  diamond_block: 0x56d8de,
  netherite_block: 0x493d42,
  redstone_block: 0xb8251c,
  redstone_wire: 0xd12428,
  ancient_debris: 0x684438,
  scaffolding: 0xd6ac40,
  moss_block: 0x62873e,
  hay_block: 0xd3a434,
  sponge: 0xe2c452,
  wet_sponge: 0xa7a349,
  dried_kelp_block: 0x354132,
  cactus: 0x4d943c,
  melon: 0xa1ac32,
  pumpkin: 0xe48117,
  jack_o_lantern: 0xff9821,
  carved_pumpkin: 0xd57214,
  honeycomb_block: 0xe48d24,
  bone_block: 0xe1d5b3,
  bookshelf: 0xdbaa69,
  ladder: 0xaf783d,
  tnt: 0xdc392b,
  beacon: 0x61eee4,
  end_stone: 0xe2e2a4,
  end_portal: 0x17202b,
  end_portal_frame: 0x3c6966,
  shulker_box: 0x9763a4,
  amethyst_block: 0x9367cb,
  budding_amethyst: 0x8158b3,
  crafting_table: 0xd99958,
  tinted_glass: 0x413755,
  slime_block: 0x75c855,
  honey_block: 0xffb237,
  nether_portal: 0x993ccc,
  bubble_column: 0x60b7fa,
  stick: 0x976542,
  dirt: 0x96684b,
  spruce_leaves: 0x326550,
  birch_leaves: 0x7e9c52,
  jungle_leaves: 0x48923c,
  mangrove_leaves: 0x467a32,
  pale_oak_leaves: 0x9fa194,
  azalea_leaves: 0x639f43,
  flowering_azalea_leaves: 0x928c61,
  cherry_leaves: 0xf2a9c5,
  oak_log: 0x765132,
  birch_log: 0xe5e2d4,
  spruce_log: 0x493320,
  dark_oak_log: 0x43291d,
  pale_oak_log: 0x6d695e,
  cherry_log: 0x56313c,
  acacia_log: 0x6e6558,
  mangrove_log: 0x514438,
  jungle_log: 0x644f34,
};
const materialColors = [
  [/oxidized_copper|oxidized_cut_copper/, 0x4aa994],
  [/weathered_copper|weathered_cut_copper/, 0x72a080],
  [/exposed_copper|exposed_cut_copper/, 0xa27a60],
  [/dark_prismarine/, 0x335a58],
  [/prismarine_brick/, 0x63aaa1],
  [/prismarine/, 0x549b8c],
  [/nether_brick/, 0x552731],
  [/end_stone/, 0xe2daa6],
  [/purpur/, 0xab75a0],
  [/pale_oak/, 0xe2d9cc],
  [/jungle/, 0xb77b54],
  [/bamboo/, 0xd5b654],
  [/crimson/, 0x8b395c],
  [/warped/, 0x287575],
  [/red_sandstone/, 0xc87837],
  [/granite/, 0xa57262],
  [/tuff/, 0x73796c],
  [/mud_brick/, 0x886351],
  [/basalt/, 0x5c5d64],
  [/sculk/, 0x13393b],
  [/resin/, 0xdb6530],
  [/amethyst/, 0x9971c5],
  [/copper_torch/, 0x68e5af],
  [/iron_/, 0xabb0b9],
  [/gold_/, 0xe6ab36],
  [/lightning_rod/, 0xd78258],
  [/dead_.*coral/, 0x86817c],
  [/tube_coral/, 0x3556ce],
  [/brain_coral/, 0xdf6fba],
  [/bubble_coral/, 0xa03ab2],
  [/fire_coral/, 0xd3383f],
  [/horn_coral/, 0xd5be35],
  [/pink_tulip|pink_petals|peony/, 0xe98bb8],
  [/allium|lilac/, 0xba78cf],
  [/orchid|cornflower/, 0x5581db],
  [/lily|daisy|white_tulip/, 0xf7f2df],
  [/glass|ice$/, 0x9edce7],
  [/iron_bars|iron_door|iron_trapdoor/, 0xa7b8c6],
  [/torch|lantern/, 0xffb343],
  [/poppy|rose_bush|red_tulip/, 0xed5554],
  [/dandelion|sunflower|wheat/, 0xe8c34f],
  [/fern|sapling|bush|vine|bamboo$|sugar_cane/, 0x6fb44b],
  [/dark_oak/, 0x63442f],
  [/spruce/, 0x926341],
  [/birch/, 0xe7d397],
  [/acacia/, 0xc26940],
  [/cherry/, 0xf2bdbe],
  [/mangrove/, 0x994338],
  [/oak/, 0xcca16b],
  [/deepslate|blackstone/, 0x484a5b],
  [/stone_brick|cobblestone|andesite/, 0x919596],
  [/bricks/, 0xb96b53],
  [/quartz|diorite/, 0xe6e1d7],
  [/sandstone/, 0xe9cd96],
  [/copper/, 0xcd7954],
];
const dyes = {
  white: 0xeeeeea,
  orange: 0xe68129,
  magenta: 0xbf55c1,
  light_blue: 0x57add6,
  yellow: 0xeec539,
  lime: 0x85c43e,
  pink: 0xec92ae,
  gray: 0x555961,
  light_gray: 0xaaa9a2,
  cyan: 0x218e96,
  purple: 0x8540b5,
  blue: 0x3b50a2,
  brown: 0x815338,
  green: 0x607a30,
  red: 0xb43834,
  black: 0x25262d,
};
function shade(name, x, y, z) {
  const dye =
    /^([a-z_]+)_(?:wool|carpet|concrete(?:_powder)?|terracotta|glazed_terracotta|stained_glass(?:_pane)?|bed|shulker_box)$/.exec(
      name,
    );
  if (dye && Object.hasOwn(dyes, dye[1])) return dyes[dye[1]];
  if (Object.hasOwn(mineralTints, name)) return mineralTints[name];
  if (name === "cobweb") return 0xe3e6ea;
  if (name.endsWith("_candle")) return dyes[name.slice(0, -7)] || 0xf5ecd8;
  if (/leaves|moss/.test(name))
    return [0x41775a, 0x478060, 0x507f53][Math.abs(x * 7 + z * 3 + y) % 3];
  if (/grass/.test(name))
    return [0x81b763, 0x84b864, 0x7fb461, 0x85b667][
      Math.abs(x * 13 + z * 7 + x * z) % 4
    ];
  if (/water/.test(name)) return 0x4194bc;
  if (/lava|fire/.test(name)) return 0xff782d;
  if (/chest$/.test(name) && !name.includes("copper")) return 0xf9b553;
  if (/log/.test(name) && !name.startsWith("stripped_")) return 0x896443;
  if (/diamond_ore/.test(name)) return 0x64dcdb;
  if (/coal_ore/.test(name)) return 0x414246;
  if (/gold_ore/.test(name)) return 0xeecc55;
  if (/iron_ore/.test(name)) return 0xd2a489;
  if (/redstone_ore/.test(name)) return 0xcb3833;
  if (/emerald_ore/.test(name)) return 0x43cf83;
  if (/lapis_ore/.test(name)) return 0x375eba;
  for (const [pattern, color] of materialColors)
    if (pattern.test(name)) return color;
  if (/planks/.test(name)) return 0xd1a875;
  if (/_ore/.test(name)) return 0x72d9d1;
  return parseInt(tint(name, y).slice(1), 16);
}
function face(
  out,
  x,
  y,
  z,
  w,
  h,
  d,
  nx,
  ny,
  nz,
  color,
  light,
  angle,
  tile = 0,
  opacity = 1,
  glow = false,
  miniature = false,
) {
  const a = Math.cos(angle),
    b = Math.sin(angle);
  const r = ((color >> 16) * light) / 255,
    g = (((color >> 8) & 255) * light) / 255,
    blue = ((color & 255) * light) / 255;
  // Sub-block parts sample a portion of the same tile, keeping a uniform pixel scale.
  const across = !tile ? 0.5 : nx ? z : x,
    up = !tile ? 0.5 : ny ? z : y;
  // The integer part of the texture coordinate carries per-face material
  // flags. Decode in the vertex shader to keep the existing 32-byte stride.
  const left =
    Math.round((1 - opacity) * 100) +
    ((tile % 8) + (miniature ? 0.5 : across - Math.floor(across))) / 8;
  const top =
    (glow === true ? 8 : Number(glow)) +
    ((tile >> 3) + 1 - (miniature ? 0.5 : up - Math.floor(up))) / 4;
  const du = tile ? (miniature ? 0.5 : nx ? d : w) * 0.122 : 0,
    dv = tile ? (miniature ? 0.5 : ny ? d : h) * 0.244 : 0;
  for (const [u, v] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ]) {
    const dx = w * (nx || u),
      dy = h * (ny || v),
      dz = d * (nz || (nx ? u : v));
    out.push(
      x + dx * a + dz * b,
      y + dy,
      z + dz * a - dx * b,
      r,
      g,
      blue,
      left + u * du,
      top - v * dv,
    );
  }
}
// Bake faces once per species and level of detail. At draw time transform
// only the vertices inside this camera, including in a multi-view layout.
const creatureCache = new Map();
function actorVertices(e, detail, icons) {
  const item = e.name === "item",
    key =
      (detail ? "+" : "-") +
      (item
        ? "item/" + (icons?.[e.drop] ? "block/" : "") + (e.drop || "")
        : e.name);
  if (creatureCache.has(key)) return creatureCache.get(key);
  const boxes = item
    ? detail
      ? itemParts(e.drop || "item", icons?.[e.drop])
      : [[0, 0, 0, 0.27, 0.25, 0.27, 0xffc54e]]
    : makeCreature(e.name, detail) || [
        [0, 0.45, 0, 0.65, 0.9, 0.65, e.hostile ? 0xc44842 : 0xe7c486],
      ];
  const data = [];
  for (const [x, y, z, w, h, d, c, t] of boxes)
    for (const [nx, ny, nz, l] of normals)
      face(
        data,
        x,
        y,
        z,
        w / 2,
        h / 2,
        d / 2,
        nx,
        ny,
        nz,
        c,
        l,
        0,
        t,
        1,
        false,
        !!t,
      );
  const template = new Float32Array(data);
  if (creatureCache.size >= 384)
    creatureCache.delete(creatureCache.keys().next().value);
  creatureCache.set(key, template);
  return template;
}
function actorsInView(out, view, pose, range) {
  const visible = [];
  let total = out.length;
  for (const e of view.entities) {
    const scale = e.scale || 1,
      radius =
        (e.name === "ender_dragon"
          ? 9
          : e.name === "giant"
            ? 6
            : e.name.includes("ghast")
              ? 4
              : 1.85) * scale;
    const y = e.y + (e.name === "item" ? 0.31 : 0);

    if (pose) {
      const dx = e.x - pose.anchor[0],
        dy = y - pose.anchor[1],
        dz = e.z - pose.anchor[2];
      if (dx * dx + dy * dy + dz * dz > (range + radius) ** 2) continue;
      const [u, v, depth] = projectView(pose, e.x, y + radius * 0.5, e.z);
      if (depth < -radius) continue;
      const extent = pose.ortho || depth / pose.focal;
      if (
        (pose.ortho || depth > radius) &&
        (Math.abs(u) * extent * pose.aspect >
          extent * pose.aspect + radius * 2 ||
          Math.abs(v) * extent > extent + radius * 2)
      )
        continue;

    }
    const template = actorVertices(
      e,
      true,
      view.icons,
    );
    // At most one of each pair of opposing faces is visible.
    total += pose ? template.length / 2 : template.length;
    visible.push([e, y, scale, template]);
  }
  const buffer = new Float32Array(total);
  buffer.set(out);
  let off = out.length;
  for (const [e, y, scale, template] of visible) {
    const angle = e.name === "item" ? -2.9 : e.yaw || 0,
      c = Math.cos(angle) * scale,
      s = Math.sin(angle) * scale;
    // Transform the camera into actor space once. For orthographic views
    // all rays have a common direction regardless of the actor's position.
    let cx, cy, cz;
    if (pose) {
      const dx = pose.ortho ? -pose.forward[0] * 1e6 : pose.eye[0] - e.x;
      const dz = pose.ortho ? -pose.forward[2] * 1e6 : pose.eye[2] - e.z;
      cx = (dx * c - dz * s) / (scale * scale);
      cy = pose.ortho ? -pose.forward[1] * 1e6 : (pose.eye[1] - y) / scale;
      cz = (dz * c + dx * s) / (scale * scale);
    }
    for (let f = 0; f < template.length; f += 32) {
      if (pose) {
        const [nx, ny, nz] = normals[(f / 32) % 6];
        if (
          nx * (cx - template[f]) +
            ny * (cy - template[f + 1]) +
            nz * (cz - template[f + 2]) <=
          0
        )
          continue;
      }
      for (let i = f; i < f + 32; i += 8) {
        const x = template[i],
          z = template[i + 2];
        buffer[off++] = e.x + x * c + z * s;
        buffer[off++] = y + template[i + 1] * scale;
        buffer[off++] = e.z + z * c - x * s;
        buffer[off++] = template[i + 3];
        buffer[off++] = template[i + 4];
        buffer[off++] = template[i + 5];
        buffer[off++] = template[i + 6];
        buffer[off++] = template[i + 7];
      }
    }
  }
  return buffer.subarray(0, off);
}
function figure(view, first, action, step, pose, range = Infinity) {
  const out = [];
  function box(x, y, z, w, h, d, color, angle = 0) {
    for (const [nx, ny, nz, l] of normals)
      face(out, x, y, z, w / 2, h / 2, d / 2, nx, ny, nz, color, l, angle);
  }
  const bed = view.sleeping && view.bedPose;
  const p = bed ? {x:bed.head.x+.5,y:bed.head.y,z:bed.head.z+.5} : view.position,
    yaw = bed ? bed.yaw : view.yaw;
  if (!first) {
    const part = (x, y, z, w, h, d, c) => {
      if(bed) [y,z,h,d]=[.86-z,1.5-y,d,h];
      box(
        p.x + x * Math.cos(yaw) + z * Math.sin(yaw),
        p.y + y,
        p.z + z * Math.cos(yaw) - x * Math.sin(yaw),
        w,
        h,
        d,
        c,
        yaw,
      );
    };
    const swing = bed ? 0 : 0.18 * Math.sin(step * 6);
    const working = !bed && /dig|place|use|attack|craft/.test(action || "");
    for (const sign of [-1, 1]) {
      part(0.138 * sign, 0.34, sign * swing, 0.255, 0.68, 0.29, 0x254255);
      part(
        0.138 * sign,
        0.09,
        sign * swing - 0.04,
        0.265,
        0.18,
        0.37,
        0x192936,
      );
      part(
        0.37 * sign,
        1,
        working ? -0.25 : -sign * swing,
        0.19,
        0.57,
        0.25,
        0xf0a356,
      );
      part(
        0.37 * sign,
        0.72,
        working ? -0.36 : -sign * swing,
        0.18,
        0.16,
        0.2,
        0xffd09a,
      );
    }
    part(0, 1, 0, 0.55, 0.65, 0.35, view.equipment[3] ? 0xcbd9e0 : 0x19c3af);
    part(0, 0.98, 0.212, 0.42, 0.48, 0.18, 0x814c37);
    part(0, 1.55, 0, 0.53, 0.51, 0.51, 0xf1bc86);
    part(0, 1.73, 0, 0.57, 0.21, 0.56, view.equipment[2] ? 0xe3edf2 : 0x373444);
    part(0, 1.53, 0.23, 0.54, 0.28, 0.1, 0x373444);
    part(0, 1.54, -0.264, 0.42, 0.1, 0.025, 0x214358);
    for (const sign of [-1, 1])
      part(sign * 0.105, 1.54, -0.28, 0.06, 0.055, 0.02, 0x83f5e0);
    if(!bed) for(const hand of [0,1]){
      const item=view.equipment[hand], sign=hand?-1:1;
      if(!item) continue;
      for (const [x, y, z, w, h, d, c] of itemParts(item, view.icons?.[item]))
        part(
          .52*sign + x*1.3,
          .82+y*1.3,
          (working?-.55:-.28)-sign*swing+z*1.3,
          w*1.3,h*1.3,d*1.3,
          c,
        );
    }
    if(!bed) part(0, 2.15, 0, 0.13, 0.13, 0.13, 0x36f5da);
  }
  return actorsInView(out, view, pose, range);
}
function overheadPitch(pitch) {
  // Keep the viewing plane above the scene, including at maximum zoom.
  return Math.max(-Math.PI / 2, Math.min(-Math.PI / 12, pitch));
}
function cameraPose(cam, v, world, aspect) {
  const p = v.position,
    mode = cam.mode,
    first = mode === "eye",
    free = mode === "orbit",
    high = mode === "high";
  const follow = mode === "back",
    yaw = first ? v.yaw : follow ? v.yaw + cam.turn : cam.turn;
  const pitch = first
    ? v.pitch
    : high
      ? overheadPitch(cam.highPitch ?? (v.underground && !cam.surface ? -1.34 : -0.91))
      : follow
        ? -0.3 + cam.tilt
        : cam.tilt - 0.42;
  const c = Math.cos(yaw),
    s = Math.sin(yaw),
    up = Math.sin(pitch),
    f = Math.cos(pitch);
  const forward = [-s * f, up, -c * f],
    right = [c, 0, -s],
    above = [s * up, f, c * up];
  const target = free
    ? (cam.target ??= [p.x, p.y + 1, p.z])
    : [p.x, p.y + (first ? v.eye || 1.62 : 1.12), p.z];
  let distance = first ? 0 : cam.zoom * (high ? 22 : free ? 10 : 4.8);
  const automatic=high && v.underground && !cam.surface && cam.cut===null;
  const cut=automatic?Math.floor(p.y):cam.cut===null?Infinity:Math.floor(p.y)+cam.cut;
  // Zoom controls the orthographic window. Keep its entire near plane
  // above the observed band, even when zoomed into a hillside.
  if (high && Number.isFinite(world.ceiling)) {
    const headroom = Math.min(world.ceiling, cut+1) - target[1];
    distance = Math.max(distance, (headroom + 11*cam.zoom*f + 2) / -up);
  }
  if (follow) {
    for (let t = 0.2; t < distance; t += 0.18) {
      const point = target.map((v, i) => v - t * forward[i]);
      const b = world.at(...point);
      if (
        b &&
        b.y <= cut &&
        layerModes[b.layer] === "0" &&
        b.name !== "water" &&
        containsPoint(b, ...point)
      ) {
        distance = Math.max(0, t - 0.25);
        break;
      }
    }
  }
  const eye = target.map((v, i) => v - distance * forward[i]);
  return {
    mode,
    caves: high && !!cam.caves,
    first: first || (follow && distance < 0.7),
    eye,
    anchor: target,
    right,
    above,
    forward,
    aspect,
    focal: 1.37 / (first ? cam.zoom : 1),
    ortho: high ? 11 * cam.zoom : 0,
    cut,
  };
}
const vertexSource = [
  "attribute vec3 xyz, color;attribute vec2 uv;",
  "uniform vec3 ambient;varying mediump float alpha;",
  "uniform vec3 eye,right,above,forward,anchor; uniform float aspect,focal,ortho,range;",
  "varying mediump vec3 rgb;varying mediump vec2 edge;varying mediump vec2 fade;",
  "void main(){vec3 d=xyz-eye;float z=dot(d,forward);vec2 v=vec2(dot(d,right)/aspect,dot(d,above));",
  "float w=ortho>0.?1.:z; vec2 xy=ortho>0.?v/ortho:v*focal;",
  "gl_Position=vec4(xy,ortho>0.?z/512.-1.:1.00012*z-.12,w);",
  "float dist=length(xyz-anchor);fade=vec2(smoothstep(range*.94,range,dist),0.);",
  "float pool=floor(uv.y)*.125;",
  "vec3 light=mix(ambient,vec3(1.,.86,.69),pool*(1.-ambient.r));",
  "alpha=1.-floor(uv.x)*.01;rgb=color*mix(light,vec3(1.),step(1.,pool));edge=fract(uv);}",
].join("\n");
const fragmentSource = [
  "precision mediump float; varying mediump vec3 rgb;varying mediump vec2 edge;varying mediump vec2 fade;",
  "uniform vec3 sky;varying mediump float alpha; uniform sampler2D pixels;",
  "void main(){",
  "if(fade.x>=1.)discard;",
  "vec4 sampleColor=texture2D(pixels,edge);",
  "if(sampleColor.a<.1 && fade.y<.85)discard;",
  "vec3 c=rgb*mix(sampleColor.rgb*1.9921875,vec3(1.),fade.y);",
  "float sheen=max(0.,sampleColor.a-.505)*(1.-fade.y);",
  "gl_FragColor=vec4(mix(c,sky,fade.x),min(1.,alpha*(1.+4.*sheen)));}",
].join("\n");
function gpu(canvas) {
  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vertexSource],
    [gl.FRAGMENT_SHADER, fragmentSource],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    128,
    64,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    materialPixels(),
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const buffers = new Map(),
    actors = gl.createBuffer();
  // Reuse triangle indices across chunks, layers and frames. No WebGL2 dependency.
  const batch = 8192;
  const indices = new Uint16Array(batch * 6);
  for (let i = 0; i < batch; i++) {
    const base = i * 4;
    indices.set([base, base + 1, base + 2, base, base + 2, base + 3], i * 6);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  const attributes = [
    ["xyz", 3, 0],
    ["color", 3, 12],
    ["uv", 2, 24],
  ].map(([name, len, offset]) => {
    const pos = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(pos);
    return { pos, len, offset };
  });
  const uniforms = Object.fromEntries(
    [
      "eye",
      "anchor",
      "right",
      "above",
      "forward",
      "sky",
      "aspect",
      "focal",
      "ortho",
      "range",
      "ambient",
    ].map((k) => [k, gl.getUniformLocation(program, k)]),
  );

  function paint(buffer, data, update) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (update)
      gl.bufferData(
        gl.ARRAY_BUFFER,
        data,
        buffer === actors ? gl.STREAM_DRAW : gl.STATIC_DRAW,
      );
    const faces = data.length / 32;
    for (let start = 0; start < faces; start += batch) {
      for (const { pos, len, offset } of attributes)
        gl.vertexAttribPointer(
          pos,
          len,
          gl.FLOAT,
          false,
          32,
          start * 128 + offset,
        );
      gl.drawElements(
        gl.TRIANGLES,
        Math.min(batch, faces - start) * 6,
        gl.UNSIGNED_SHORT,
        0,
      );
    }
  }
  return (terrain, actor, pose, sky, range, sun) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(...sky, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const key of ["eye", "anchor", "right", "above", "forward"])
      gl.uniform3fv(uniforms[key], pose[key]);
    gl.uniform3fv(uniforms.sky, sky);
    for (const key of ["aspect", "focal", "ortho"])
      gl.uniform1f(uniforms[key], pose[key]);
    gl.uniform1f(uniforms.range, range);
    gl.uniform3fv(uniforms.ambient, sun?.light || [1, 1, 1]);
    const groups = terrain.groups || [terrain],
      visible = new Set();
    function layer(k) {
      for (const group of groups) {
        const data = group[k];
        if (!data.length) continue;
        visible.add(data);
        const update = !buffers.has(data);
        if (update) buffers.set(data, gl.createBuffer());
        paint(buffers.get(data), data, update);
      }
    }
    layer("solid");
    paint(actors, actor, true);
    if (groups.some((t) => t.faded.length)) {
      // Composite only the nearest translucent surface, even through thick canopies.
      gl.colorMask(false, false, false, false);
      layer("faded");
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.EQUAL);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      layer("faded");
      gl.disable(gl.BLEND);
      gl.depthFunc(gl.LESS);
    }
    for (const [data, buffer] of buffers)
      if (!visible.has(data)) {
        gl.deleteBuffer(buffer);
        buffers.delete(data);
      }
  };
}
function projectView(pose, x, y, z) {
  const dx = x - pose.eye[0],
    dy = y - pose.eye[1],
    dz = z - pose.eye[2];
  const dot = (v) => dx * v[0] + dy * v[1] + dz * v[2];
  const depth = dot(pose.forward),
    scale = pose.ortho ? 1 / pose.ortho : pose.focal / depth;
  return [
    (dot(pose.right) * scale) / pose.aspect,
    dot(pose.above) * scale,
    depth,
  ];
}
// Software path for browsers without WebGL. Clip faces at the near plane before division.
function software(canvas) {
  const g = canvas.getContext("2d");
  return (terrain, actor, pose, sky, range, sun) => {
    const w = canvas.width,
      h = canvas.height;
    g.fillStyle = "rgb(" + sky.map((c) => Math.round(c * 255)).join(",") + ")";
    g.fillRect(0, 0, w, h);
    const faces = [];
    for(const group of [...(terrain.groups||[terrain]),{solid:actor,faded:[]}])
    for (const a of [group.solid, group.faded])
      for (let i = 0; i < a.length; i += 32) {
        const origin = pose.anchor || pose.eye;
        if (
          (a[i] - origin[0]) ** 2 +
            (a[i + 1] - origin[1]) ** 2 +
            (a[i + 2] - origin[2]) ** 2 >
          (range + 4) ** 2
        )
          continue;
        const v = [0, 8, 16, 24].map((k) => [
          a[i + k],
          a[i + k + 1],
          a[i + k + 2],
        ]);
        const depth = v.map((p) => projectView(pose, ...p)[2]);
        if (Math.max(...depth) < 0.06) continue;
        const poly = [];
        for (let j = 0; j < 4; j++) {
          const k = (j + 1) % 4;
          if (depth[j] >= 0.06) poly.push(v[j]);
          if (depth[k] >= 0.06 !== depth[j] >= 0.06) {
            const t = (0.06 - depth[j]) / (depth[k] - depth[j]);
            poly.push(v[j].map((p, n) => p + (v[k][n] - p) * t));
          }
        }
        const q = poly.map((p) => projectView(pose, ...p));
        if (
          [0, 1].some(
            (k) => q.every((p) => p[k] < -1) || q.every((p) => p[k] > 1),
          )
        )
          continue;
        const color =
          "rgb(" +
          [3, 4, 5]
            .map((k) =>
              Math.floor(
                255 * a[i + k] * (a[i + 7] >= 8 ? 1 : (sun?.light[k - 3] ?? 1)),
              ),
            )
            .join(",") +
          ")";
        faces.push([
          depth.reduce((x, y) => x + y),
          q,
          color,
          a === group.faded
            ? a[i + 6] < 1
              ? 0.17
              : 1 - Math.sqrt(Math.floor(a[i + 6]) * 0.01)
            : 1,
        ]);
      }
    for (const [, q, color, opacity] of faces.sort((a, b) => b[0] - a[0])) {
      g.globalAlpha = opacity;
      g.fillStyle = color;
      g.strokeStyle = color;
      g.beginPath();
      for (const [x, y] of q) g.lineTo(((x + 1) * w) / 2, ((1 - y) * h) / 2);
      g.closePath();
      g.fill();
      g.stroke();
    }
    g.globalAlpha = 1;
  };
}
// Inspect the nearest observed drop or block without changing click targeting.
function inspectAt(pose, world, view, x, y, range) {
  let distance = Infinity,
    drop;
  for (const e of view.entities) {
    if (!e.drop) continue;
    const center = e.y + 0.31;
    if (
      Math.hypot(
        e.x - pose.anchor[0],
        center - pose.anchor[1],
        e.z - pose.anchor[2],
      ) > range
    )
      continue;
    const [u, v, depth] = projectView(pose, e.x, center, e.z);
    if (depth <= 0 || depth >= distance) continue;
    if (
      Math.hypot((u - x) * pose.aspect, v - y) *
        (pose.ortho || depth / pose.focal) >
      0.28
    )
      continue;
    distance = depth;
    drop = e.drop;
  }
  const b = pickBlock(pose, world, x, y, range, distance);
  return b?.name || drop || "";
}
function pickBlock(pose, world, x, y, range, maxDepth = Infinity) {
  const dir = pose.forward.map(
    (f, i) =>
      f +
      (pose.ortho
        ? 0
        : (pose.right[i] * x * pose.aspect + pose.above[i] * y) / pose.focal),
  );
  const eye = pose.eye.map(
    (c, i) =>
      c + pose.ortho * (pose.right[i] * x * pose.aspect + pose.above[i] * y),
  );
  const anchor = pose.anchor || pose.eye;
  const limit = Math.min(
    maxDepth,
    range + Math.hypot(...anchor.map((n, i) => n - eye[i])),
  );
  const step = 0.045 / Math.hypot(...dir);
  const entry = dir[1] < 0 && Number.isFinite(world.ceiling)
    ? (Math.min(world.ceiling,pose.cut+1)-eye[1])/dir[1] : 0;
  for (let t = Math.max(0.06,entry); t < limit; t += step) {
    const point = eye.map((c, i) => c + dir[i] * t);
    if (
      (point[0] - anchor[0]) ** 2 +
        (point[1] - anchor[1]) ** 2 +
        (point[2] - anchor[2]) ** 2 >
      range * range
    )
      continue;
    const cell = world.at(...point);
    if (
      cell &&
      cell.y <= pose.cut &&
      layerModes[cell.layer] !== "2" &&
      containsPoint(cell, ...point)
    ) {
      if (pose.caves && !cell.boxes) {
        // A ray may pass through many omitted rock cells. Pick only the
        // exposed boundary that it actually crosses, on either side.
        let visible=false;
        for(const [dx,dy,dz] of normals){
          if(dy<0)continue;
          const axis=dx?0:dy?1:2;
          const edge=[cell.x,cell.y,cell.z][axis]+Number(dx+dy+dz>0);
          if(!dir[axis] || Math.abs(point[axis]-edge)>Math.abs(dir[axis])*step+1e-7)continue;
          if(world.opening(cell.x+dx,cell.y+dy,cell.z+dz,pose.cut)){
            visible=true; break;
          }
        }
        if(!visible)continue;
      }
      return cell;
    }
  }
}
`;
