export const scene = String.raw`
const canvas = byId("canvas"),
  ctx = canvas.getContext("2d"),
  surface = document.createElement("canvas"),
  brush = surface.getContext("2d");
const terrain = new Map(),
  trail = [],
  targets = [];
const defaultElevation = Math.asin(1 / Math.sqrt(3));
let rotation = 0,
  elevation = defaultElevation,
  scale = 15,
  focus = null,
  pan = null,
  dirty = true,
  lastDraw = 0,
  shown = null,
  mapCycle = 0,
  viewKey = "";
// Keep map tiles separate from the replay/live scene: their Y cuts,
 // revisions and lifetimes differ, but they share all material and mesh code.
const mapCache = {};
let mapBase, drawMap, mapWorld, mapPose, mapRange, mapLight;
function clearTerrain(){
  terrain.clear();
  mapCache.tiles = mapWorld = mapPose = null;
}
const layerControls = [...document.querySelectorAll("#layerPanel select")];
const layerKey = "companion.layers.v1." + (popup?.[1] || "desk");
let layerModes = "";
function setLayers(modes) {
  layerModes = modes;
  layerControls.forEach((control, i) => {
    control.value = modes[i];
    control.classList.toggle("active", modes[i] !== "0");
  });
  const count = modes.replaceAll("0", "").length;
  for (const button of document.querySelectorAll(".layers")) {
    button.classList.toggle("active", count > 0);
    button.textContent = count ? "透過 · " + count : "透過";
  }
}
const normalLayers = "0".repeat(layerControls.length);
setLayers(normalLayers);
try {
  const stored = localStorage.getItem(layerKey);
  if (stored?.length === normalLayers.length && /^[012]+$/.test(stored))
    setLayers(stored);
} catch {}
let mapVisible=false, tileTimer, tilePending=false;
const mapObserver=new IntersectionObserver(entries=>{
  const next=entries.at(-1).isIntersecting;
  if(mapVisible===next)return;
  mapVisible=next;
  mapCycle++;
  targets.length=0;
  clearTerrain();
  dirty=true;
  setText("coverage","再取得中");
  if(next&&!tilePending){clearTimeout(tileTimer);void tileLoop();}
});
mapObserver.observe(canvas);
function visible() {
  return (
    mapVisible && !historyAt &&
    !popup &&
    !document.hidden &&
    !dashboard.hidden &&
    !byId("scene").hidden
  );
}
function resetScene() {
  mapCycle++;
  clearTerrain();
  trail.length = 0;
  focus = null;
  dirty = true;
  shown = null;
  viewKey = "";
}
const mapCaves=byId("mapCaves");
mapCaves.onclick=()=>{
  const on=mapCaves.getAttribute("aria-pressed")!=="true";
  mapCaves.setAttribute("aria-pressed",String(on));
  mapCaves.classList.toggle("selected",on);
  dirty=true;
};
// Preserve the original 2:1 diamonds at rest and blend to square tiles
// overhead. Drawing, inverse dragging and tile requests use the same basis.
function terrainAxes(){
  const top=val("camera")==="top", angle=top?Math.PI/2:elevation;
  const yaw=rotation+(top?0:Math.PI/4), c=Math.cos(yaw), s=Math.sin(yaw);
  const up=Math.sin(angle), f=Math.cos(angle);
  const mix=Math.max(0,(angle-defaultElevation)/(Math.PI/2-defaultElevation));
  const sx=1+(1-mix)*(Math.SQRT2-1), sy=1+(1-mix)*(Math.sqrt(1.5)-1);
  return {c,s,up,f,sx,sy};
}
function terrainDelta(x,y,{c,s,up,sx,sy}){
  const u=x/sx,v=y/(sy*up);
  return [c*u+s*v,-s*u+c*v];
}
function terrainPose(){
  const {c,s,up,f,sx,sy}=terrainAxes();
  const right=[c,0,-s],above=[-s*up,f,-c*up],forward=[-s*f,-up,-c*f];
  const anchor=[focus.x,focus.y,focus.z];
  return {right,above,forward,anchor,eye:anchor.map((v,i)=>v-480*forward[i]),
    aspect:canvas.width/canvas.height*sy/sx,
    ortho:canvas.height/(2*scale*sy),focal:1,cut:Infinity,caves:mapCaves.getAttribute("aria-pressed")==="true"};
}
function project(p) {
  const [x,y]=projectView(mapPose,p.x,p.y,p.z);
  return [(1+x)*canvas.width/2,(1-y)*canvas.height/2];
}
function tint(name, y) {
  const rules = [
    [/lava|magma|_fire|cactus|powder_snow|berry_bush/, "#fc755d"],
    [/water|ice/, "#367ead"],
    [/chest|barrel|furnace|table|door|lever|bed|button/, "#f7bc60"],
    [/leaves|moss/, "#45846a"],
    [/grass|fern|azalea/, "#73a678"],
    [/sand|birch/, "#ceb57f"],
    [/snow|quartz/, "#c8dbdf"],
    [/log|planks|wood|dirt|mud/, "#987457"],
    [/ore|copper/, "#65b5af"],
    [/brick|terracotta/, "#b56e5b"],
  ];
  return (
    rules.find(([r]) => r.test(name))?.[1] ||
    ["#69828a", "#708890", "#758892"][Math.abs(y) % 3]
  );
}
function poly(g, points, fill, stroke) {
  g.beginPath();
  for (const [x, y] of points) g.lineTo(x, y);
  g.closePath();
  if (fill) {
    g.fillStyle = fill;
    g.fill();
  }
  if (stroke) {
    g.strokeStyle = stroke;
    g.stroke();
  }
}
function drawGhost(p, color) {
  const [x, y] = project({ x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 }),
    d = scale;
  if (
    x < -d ||
    x > canvas.width + d ||
    y < -2*d ||
    y > canvas.height + d
  )
    return;
  const corners = [[0,0],[1,0],[1,1],[0,1]].map(([dx,dz])=>
    project({x:p.x+dx,y:p.y+1,z:p.z+dz}));
  const g = brush;
  g.globalAlpha = 0.68;
  const height=mapPose.above[1]*canvas.height/(2*mapPose.ortho);
  if(height>0.001){
    const down = ([u,v]) => [u,v+height];
    for(let i=0;i<4;i++){
      const a=corners[i], b=corners[(i+1)%4];
      if(a[0]<=b[0])continue;
      const wall=[a,b,down(b),down(a)];
      poly(g,wall,color);
      poly(g,wall,i%2?"#04131b88":"#071a2450");
    }
  }
  poly(g, corners, color, "#a9ffed");
  g.globalAlpha = 1;
  targets.push({ x, y, p, ghost:true });
}
function rebuild() {
  dirty = false;
  targets.length = 0;
  surface.width = canvas.width;
  surface.height = canvas.height;
  if (!mapBase) {
    mapBase = document.createElement("canvas");
    drawMap = gpu(mapBase);
    if(!drawMap){
      mapBase = document.createElement("canvas");
      drawMap = software(mapBase);
    }
  }
  if(mapBase.width!==canvas.width) mapBase.width=canvas.width;
  if(mapBase.height!==canvas.height) mapBase.height=canvas.height;
  mapPose=terrainPose();
  const r=Number(val("radius"));
  const tiles=[...terrain.values()];
  mapRange=Math.hypot(r,r,108)+32;
  const sun=daylight(live);
  mapLight=sun.light.map(v=>Math.round(v*20)).join();
  mapCache.bounds=[Math.ceil(focus.x-r),Math.floor(focus.x+r),Math.ceil(focus.z-r),Math.floor(focus.z+r)];
  mapWorld=blockScene(tiles.map(t=>t.slab).filter(Boolean),mapCache);
  drawMap(mapWorld.mesh(Infinity,mapRange,mapPose.anchor,mapPose),new Float32Array(),mapPose,[.043,.082,.114],mapRange,sun);
  brush.drawImage(mapBase,0,0);
  if (byId("ghost").checked && draft.size) {
    const levels=new Map();
    for(const tile of tiles)for(const [x,y,z] of tile.columns)levels.set(x+","+z,y);
    for (const c of [...draft.values()]
      .filter((p) => phaseKeys.indexOf(p.stage) < Number(val("step")))
      .sort((a, b) => a.y - b.y)) {
      drawGhost(
        c,
        mapWorld.at(c.x,c.y,c.z)?.name === c.item
          ? "#81d887"
          : levels.get(c.x + "," + c.z) >= c.y
            ? "#ff926b"
            : "#45f1d0",
      );
    }
  }
  for (const area of state.zones.filter(
    (z) => z.dimension === live?.dimension,
  )) {
    const a = area.a,
      b = area.b,
      h = Math.max(a.y, b.y) + 1.05;
    const x1 = Math.min(a.x, b.x),
      x2 = Math.max(a.x, b.x) + 1,
      z1 = Math.min(a.z, b.z),
      z2 = Math.max(a.z, b.z) + 1;
    const color =
      area.kind === "deny"
        ? "#fa8077"
        : area.kind === "protect"
          ? "#eabbfe"
          : "#ffcc73";
    poly(
      brush,
      [
        [x1, z1],
        [x2, z1],
        [x2, z2],
        [x1, z2],
      ].map(([x, z]) => project({ x, y: h, z })),
      color + "28",
      color,
    );
  }
  const a = readPoint("a"),
    b = readPoint("b");
  if (a && b && val("pick") === "area") {
    const flat = [a, { ...a, z: b.z }, b, { ...b, z: a.z }];
    poly(
      brush,
      flat.map((p) => project({ x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 })),
      "#53fddd24",
      "#58f9cb",
    );
  }
}
function track(points, color, dash) {
  if (!points.length) return;
  ctx.setLineDash(dash);
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (const v of points) ctx.lineTo(...project(v));
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.setLineDash([]);
}
function frame(t) {
  requestAnimationFrame(frame);
  if (
    !visible() ||
    !live ||
    !live.position ||
    t - lastDraw < 1000 / Number(val("fps")) - 1
  )
    return;
  const delta = Math.min(1, (t - lastDraw) / 100);
  lastDraw = t;
  const p = live.position;
  if (!shown) shown = { ...p };
  for (const axis of ["x", "y", "z"])
    shown[axis] += (p[axis] - shown[axis]) * delta;
  if (
    canvas.width !== canvas.clientWidth ||
    canvas.height !== canvas.clientHeight
  ) {
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
    dirty = true;
  }
  if (
    !focus ||
    (val("camera") !== "free" &&
      Math.hypot(p.x - focus.x, p.y - focus.y, p.z - focus.z) > 3)
  ) {
    focus = { ...p };
    dirty = true;
  }
  if (!canvas.width || !canvas.height) return;
  if (dirty || mapLight!==daylight(live).light.map(v=>Math.round(v*20)).join()) rebuild();
  ctx.drawImage(surface, 0, 0);
  const marks = markerLayer(ctx,canvas.width,canvas.height,true);
  const dot = (p, color, size, label) => marks.mark(project(p),label,color,size);
  dot(shown, "#4effda", 8, live.sleeping?"BOT・就寝中":"BOT");
  navigationMarks(marks,live,project,canvas.width,canvas.height);
  for (const tile of terrain.values())
    for (const [x, y, z, name] of tile.features) {
      if (/chest|barrel|table|furnace|lever|bed$/.test(name))
        dot(
          { x: x + 0.5, y: y + 1, z: z + 0.5 },
          "#ffca68",
          4,
          scale >= 13 ? name : "",
        );
    }
  for (const mark of state.zones) {
    if (
      mark.dimension !== live.dimension ||
      !["supply", "retreat", "facility"].includes(mark.kind)
    )
      continue;
    const known = state.chests.find((c) => c.zone === mark.id);
    if (!known) continue;
    const age = Math.floor((Date.now() - known.at) / 1000);
    dot(
      { x: mark.a.x + 0.5, y: mark.a.y + 1, z: mark.a.z + 0.5 },
      "#ffca68",
      5,
      "保管庫 #" + mark.id + " ・ " + age + "秒前",
    );
  }
  track(trail, "#b0e6fc99", []);
  track([p, ...live.path], "#fff59e", [5, 4]);
  track(route, "#e8b9ff", [3, 3]);
  for (const e of live.entities) if(e.name === "item") dot(e,"#d8ecf4",4,"");
  const a = readPoint("a");
  if (a) dot({ x: a.x + 0.5, z: a.z + 0.5, y: a.y }, "#ffca68", 5, "A");
  marks.creatures(live.entities,project);
  marks.draw();
  track(
    [
      shown,
      {
        ...shown,
        x: shown.x - Math.sin(live.yaw) * 1.3,
        z: shown.z - Math.cos(live.yaw) * 1.3,
      },
    ],
    "#edfffc",
    [],
  );
  ctx.fillStyle = "#0b141edb";
  ctx.fillRect(9, 9, 133, 25);
  ctx.fillStyle = "#e4f1f4";
  ctx.font = "12px monospace";
  ctx.fillText(
    ["↑","↗","→","↘","↓","↙","←","↖"][
      Math.round(Math.atan2(-mapPose.right[2]/mapPose.aspect,-mapPose.above[2]*canvas.width/canvas.height)*4/Math.PI)&7
    ] +
      " N   " +
      (live.dimension || "").toUpperCase(),
    17,
    26,
  );
  ctx.fillStyle = "#0b141edb";
  ctx.fillRect(9, canvas.height - 28, 250, 22);
  ctx.fillStyle = "#bfd2d9";
  ctx.fillText("● 自機 ◆ 設備 赤 危険 点線 経路", 16, canvas.height - 13);
}
function cellAt(event) {
  const x = event.offsetX,
    y = event.offsetY;
  for (let i = targets.length - 1; i >= 0; i--) {
    const t=targets[i];
    const [dx,dz]=terrainDelta((x-t.x)/scale,(y-t.y)/scale,terrainAxes());
    if(Math.max(Math.abs(dx),Math.abs(dz))<=0.5)return t;
  }
  if (!mapWorld || !mapPose || dirty) return;
  const hit=pickBlock(mapPose,mapWorld,2*x/canvas.width-1,1-2*y/canvas.height,mapRange);
  if(!hit)return;
  const tile=terrain.get([hit.x & ~15,hit.z & ~15].join());
  const stale=Math.max(8000,terrain.size*Number(val("tileRate"))*3);
  if(!tile || Date.now()-tile.time>stale)return;
  return {p:{x:hit.x,y:hit.y,z:hit.z,name:hit.name},ghost:false};
}
canvas.addEventListener("pointerdown", (e) => {
  if (!focus || e.button!==0) return;
  canvas.setPointerCapture(e.pointerId);
  const top=val("camera")==="top";
  pan = { x:e.clientX,y:e.clientY,focus:{...focus},moved:false,turn:e.shiftKey,
    rotation:rotation-(top?Math.PI/4:0),elevation:top?Math.PI/2:elevation };
});
canvas.addEventListener("pointermove", (e) => {
  if (!pan) return;
  const x = (e.clientX - pan.x) / scale,
    y = (e.clientY - pan.y) / scale;
  if (!pan.moved && Math.hypot(x, y) * scale < 4) return;
  pan.moved = true;
  if(pan.turn){
    if(val("camera")==="top")byId("camera").value="follow";
    rotation=(pan.rotation+(e.clientX-pan.x)*0.007)%(Math.PI*2);
    elevation=-overheadPitch(-pan.elevation+(e.clientY-pan.y)*0.005);
    dirty=true;
    return;
  }
  if (val("camera") === "top") return;
  const [dx,dz]=terrainDelta(x,y,terrainAxes());
  byId("camera").value = "free";
  focus = { ...pan.focus, x: pan.focus.x - dx, z: pan.focus.z - dz };
  dirty = true;
});
canvas.addEventListener("pointerup", (e) => {
  const click = pan && !pan.moved && !pan.turn;
  pan = null;
  if (!click) return;
  const t = cellAt(e);
  if (!visible() || !terrain.size || !t || !freshPosition() || t.p.old)
    return hint("最新の観測がある場所を選択してください");
  selectCell(t.p, t.ghost);
});
canvas.onpointercancel = () => (pan = null);
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    scale = Math.max(1, Math.min(55, scale * (e.deltaY < 0 ? 1.12 : 0.89)));
    dirty = true;
  },
  { passive: false },
);
byId("turn").onclick = () => {
  rotation = (rotation + Math.PI/2) % (2*Math.PI);
  dirty = true;
};
byId("center").onclick = () => {
  focus = null;
  scale = 15;
  rotation=0;
  elevation=defaultElevation;
  byId("camera").value = "follow";
  dirty = true;
};
byId("camera").onchange = () => (dirty = true);
let manualSection=false;
byId("roof").onclick = () => {
  manualSection=true;
  byId("cut").value = val("cut") === "0" ? 6 : 0;
  resetScene();
};
byId("cut").oninput = ()=>{manualSection=true;resetScene()};
async function tileLoop() {
  tilePending=true;
  const cycle=mapCycle;
  try {
    if (!visible() || !live || !online) return;
    if(!live.underground)manualSection=false;
    const pos = live.position,
      r = Number(val("radius")),
      cut = live.underground&&!manualSection?0:Number(val("cut"));
    const tag = [r, cut, live.dimension, Math.floor(pos.y)].join("/");
    if (tag !== viewKey) {
      clearTerrain();
      dirty = true;
      viewKey = tag;
    }
    const axes=terrainAxes();
    const candidates = [],
      needed = new Set();
    for (let x = Math.floor((pos.x - r) / 16) * 16; x <= pos.x + r; x += 16)
      for (let z = Math.floor((pos.z - r) / 16) * 16; z <= pos.z + r; z += 16) {
        // Restrict tile requests to the viewport. Even the largest radius
        // should not fetch hundreds of tiles while looking at a small area.
        const dx=x+8-(focus?.x??pos.x),dz=z+8-(focus?.z??pos.z);
        const {c,s,sx,sy,up,f}=axes;
        if (Math.abs(c*dx-s*dz)*sx>canvas.width/2/scale+16 ||
            Math.abs(s*dx+c*dz)*up*sy>canvas.height/2/scale+14+108*f*sy) continue;
        const id = x + "," + z;
        needed.add(id);
        candidates.push({
          x,
          z,
          id,
          score:
            (terrain.get(id)?.time || 0) +
            Math.hypot(x + 8 - pos.x, z + 8 - pos.z) * 2,
        });
      }
    for (const id of terrain.keys()) if (!needed.has(id)) { terrain.delete(id); dirty=true; }
    if (!candidates.length) return;
    const pick = candidates.sort((a, b) => a.score - b.score)[0];
    const rev = terrain.get(pick.id)?.rev || "",
      epoch = mapCycle;
    const result = await api(
      "/api/terrain?" +
        new URLSearchParams({
          x: pick.x,
          z: pick.z,
          cut,
          detail:1,
          rev,
          ...(layerModes === normalLayers ? {} : { layers: layerModes }),
        }),
    );
    if (!visible() || epoch !== mapCycle) return;
    if (result.dimension && result.dimension !== live.dimension) return;
    if (result.columns) {
      terrain.set(pick.id, result);
      dirty = true;
    }
    const tile = terrain.get(pick.id);
    if (tile) tile.time = Date.now();
    setText("coverage", terrain.size + "/" + needed.size);
    setText("height", (live.underground&&!manualSection?"地下断面 Y ":"Y ") + (Math.floor(pos.y) + cut));
  } catch {
    setText("coverage", "更新待ち");
  } finally {
    tilePending=false;
    tileTimer=setTimeout(tileLoop, visible() ? (cycle===mapCycle?Number(val("tileRate")):0) : 700);
  }
}
requestAnimationFrame(frame);
void tileLoop();
`;
