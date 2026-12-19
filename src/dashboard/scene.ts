export const scene = String.raw`
const canvas = byId("canvas"),
  ctx = canvas.getContext("2d"),
  surface = document.createElement("canvas"),
  brush = surface.getContext("2d");
const terrain = new Map(),
  trail = [],
  targets = [];
let rotation = 0,
  scale = 15,
  focus = null,
  pan = null,
  dirty = true,
  lastDraw = 0,
  shown = null,
  mapCycle = 0,
  viewKey = "";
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
  terrain.clear();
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
  terrain.clear();
  trail.length = 0;
  focus = null;
  dirty = true;
  shown = null;
  viewKey = "";
}
function project(p) {
  const [x, z] = rotate(p.x - focus.x, p.z - focus.z);
  const top = val("camera") === "top";
  return top
    ? [canvas.width / 2 + x * scale, canvas.height / 2 + z * scale]
    : [
        canvas.width / 2 + (x - z) * scale,
        canvas.height / 2 + ((x + z) * 0.5 - (p.y - focus.y)) * scale,
      ];
}
function rotate(x, z, q = rotation) {
  return [
    [x, z],
    [-z, x],
    [-x, -z],
    [z, -x],
  ][(q + 4) % 4];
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
function drawTile(p, color, depth, ghost, old = false, faded = false) {
  const [x, y] = project({ x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 }),
    d = scale;
  if (
    x < -d ||
    x > canvas.width + d ||
    y < -depth * d - d ||
    y > canvas.height + d
  )
    return;
  const top = val("camera") === "top",
    h = d / 2;
  // At overview scale a whole block is only one or two pixels wide.
  // Keep its exact selection target, without rasterizing five tiny polygons.
  if (d < 3 && !ghost) {
    brush.globalAlpha = (old ? 0.36 : 1) * (faded ? 0.32 : 1);
    brush.fillStyle = color;
    brush.fillRect(x - (top ? h : d), y - h, top ? d : 2*d, top ? d : d*(depth+1));
    brush.globalAlpha = 1;
    targets.push({ x, y, p, ghost, top });
    return;
  }
  const corners = top
    ? [
        [x - h, y - h],
        [x + h, y - h],
        [x + h, y + h],
        [x - h, y + h],
      ]
    : [
        [x, y - h],
        [x + d, y],
        [x, y + h],
        [x - d, y],
      ];
  const g = brush;
  g.globalAlpha = ghost ? 0.68 : (old ? 0.36 : 1) * (faded ? 0.32 : 1);
  if (!top) {
    const down = ([u, v]) => [u, v + d * depth];
    for (const side of [1, 2]) {
      const a = corners[side],
        b = corners[side + 1],
        wall = [a, b, down(b), down(a)];
      poly(g, wall, color);
      poly(g, wall, side === 1 ? "#04131b88" : "#071a2450");
    }
  }
  poly(g, corners, color, ghost ? "#a9ffed" : d > 10 ? "#101f2930" : color);
  g.globalAlpha = 1;
  targets.push({ x, y, p, ghost, top });
}
function rebuild() {
  dirty = false;
  targets.length = 0;
  surface.width = canvas.width;
  surface.height = canvas.height;
  brush.fillStyle = "#0b151d";
  brush.fillRect(0, 0, canvas.width, canvas.height);
  brush.fillStyle = "#31434a";
  for (let x = 10; x < canvas.width; x += 22)
    for (let y = 10; y < canvas.height; y += 22) brush.fillRect(x, y, 1, 1);
  const visibleCells = [],
    levels = new Map(),
    types = new Map(),
    openings = new Map(),
    r = Number(val("radius")),
    top = val("camera")==="top",
    preview = byId("ghost").checked && draft.size>0,
    stale = Math.max(8000, terrain.size * Number(val("tileRate")) * 3),
    now = Date.now();
  if (val("camera") !== "top")
    for (const tile of terrain.values())
      for (const [x, y, z, name] of tile.openings)
        openings.set(x + "," + z, { x, y, z, name });
  for (const tile of terrain.values())
    for (const [x, y, z, name] of tile.columns) {
      if (Math.abs(x - focus.x) > r || Math.abs(z - focus.z) > r) continue;
      if (!top || preview) levels.set(x + "," + z, y);
      if (preview) types.set(x + "," + y + "," + z, name);
      if (top) {
        drawTile({x,y,z,name}, tint(name, y), 1, false, now - tile.time > stale);
        continue;
      }
      const [u, v] = rotate(x, z);
      visibleCells.push({
        x,
        y,
        z,
        name,
        order: u + v,
        old: now - tile.time > stale,
      });
    }
  visibleCells.sort((a, b) => a.order - b.order);
  for (const cell of visibleCells) {
    const { x, y, z, name, old } = cell;
    let drop = 1;
    for (const [i, j] of [
      [1, 0],
      [0, 1],
    ]) {
      const [dx, dz] = rotate(i, j, -rotation);
      drop = Math.max(drop, y - (levels.get(x + dx + "," + (z + dz)) ?? y));
    }
    const under = openings.get(x + "," + z);
    if (under?.name) {
      types.set(fmt(under), under.name);
      drawTile(under, tint(under.name, under.y), 1, false, old);
    }
    drawTile(cell, tint(name, y), under ? 1 : Math.min(drop, 24), false, old);
  }
  for (const tile of terrain.values())
    for (const [x, y, z, name] of tile.overlays || []) {
      if (Math.abs(x - focus.x) > r || Math.abs(z - focus.z) > r) continue;
      const old = now - tile.time > stale;
      drawTile({ x, y, z, name, old }, tint(name, y), 1, false, old, true);
    }
  if (byId("ghost").checked)
    for (const c of [...draft.values()]
      .filter((p) => phaseKeys.indexOf(p.stage) < Number(val("step")))
      .sort((a, b) => a.y - b.y)) {
      drawTile(
        c,
        types.get(fmt(c)) === c.item
          ? "#81d887"
          : levels.get(c.x + "," + c.z) >= c.y
            ? "#ff926b"
            : "#45f1d0",
        1,
        true,
      );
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
  if (dirty) rebuild();
  ctx.drawImage(surface, 0, 0);
  const marks = markerLayer(ctx,canvas.width,canvas.height,true);
  const dot = (p, color, size, label) => marks.mark(project(p),label,color,size);
  dot(shown, "#4effda", 8, "BOT");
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
    (val("camera") === "top" ? ["↑", "→", "↓", "←"] : ["↗", "↘", "↙", "↖"])[
      rotation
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
    const t = targets[i],
      dx = Math.abs(t.x - x),
      dy = Math.abs(t.y - y);
    if (t.top ? Math.max(dx, dy) <= scale / 2 : dx + 2 * dy <= scale) return t;
  }
}
canvas.addEventListener("pointerdown", (e) => {
  if (!focus) return;
  canvas.setPointerCapture(e.pointerId);
  pan = { x: e.clientX, y: e.clientY, focus: { ...focus }, moved: false };
});
canvas.addEventListener("pointermove", (e) => {
  if (!pan) return;
  const x = (e.clientX - pan.x) / scale,
    y = (e.clientY - pan.y) / scale;
  if (!pan.moved && Math.hypot(x, y) * scale < 4) return;
  pan.moved = true;
  const [dx, dz] =
    val("camera") === "top"
      ? rotate(x, y, -rotation)
      : rotate(y + x / 2, y - x / 2, -rotation);
  if (val("camera") === "top") return;
  byId("camera").value = "free";
  focus = { ...pan.focus, x: pan.focus.x - dx, z: pan.focus.z - dz };
  dirty = true;
});
canvas.addEventListener("pointerup", (e) => {
  const click = pan && !pan.moved;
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
  rotation = (rotation + 1) % 4;
  dirty = true;
};
byId("center").onclick = () => {
  focus = null;
  scale = 15;
  byId("camera").value = "follow";
  dirty = true;
};
byId("camera").onchange = () => (dirty = true);
byId("roof").onclick = () => {
  byId("cut").value = val("cut") === "0" ? 6 : 0;
  resetScene();
};
byId("cut").oninput = resetScene;
async function tileLoop() {
  tilePending=true;
  const cycle=mapCycle;
  try {
    if (!visible() || !live || !online) return;
    const pos = live.position,
      r = Number(val("radius")),
      cut = Number(val("cut"));
    const tag = [r, cut, live.dimension, Math.floor(pos.y)].join("/");
    if (tag !== viewKey) {
      terrain.clear();
      dirty = true;
      viewKey = tag;
    }
    const candidates = [],
      needed = new Set();
    for (let x = Math.floor((pos.x - r) / 16) * 16; x <= pos.x + r; x += 16)
      for (let z = Math.floor((pos.z - r) / 16) * 16; z <= pos.z + r; z += 16) {
        // Restrict tile requests to the viewport. Even the largest radius
        // should not fetch hundreds of tiles while looking at a small area.
        const [u,v] = rotate(x+8-(focus?.x??pos.x),z+8-(focus?.z??pos.z));
        const top = val("camera")==="top";
        if (Math.abs(top?u:u-v)>canvas.width/2/scale+16 ||
            Math.abs(top?v:(u+v)/2)>canvas.height/2/scale+(top?8:64)) continue;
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
    setText("height", "Y " + (Math.floor(pos.y) + cut));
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
