export const station = String.raw`
const cameras = [],
  clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
let currentRecord = null,
  world3 = null,
  worldRev = "",
  terrainParts = new Map(),
  lastPublicVolume = "",
  clockEpoch = 0,
  playing = false,
  playStamp = 0,
  last3 = 0,
  clockTimer = 0,
  clockBusy = false,
  playStart = 0,
  frameSeq = 0,
  waitingForFrame = false,
  restoredPanels = null;
const presets = {
  観戦: ["mainCam", "activity", "overviewCam", "eyeCam", "watchStats", "decisions"],
  指令: [
    "scene",
    "orders",
    "mission",
    "manual",
    "mainCam",
    "chat",
    "vitals",
    "journal",
    "resources",
  ],
  協業: [
    "mainCam",
    "vitals",
    "chat",
    "scene",
    "mission",
    "manual",
    "orders",
    "journal",
  ],
  建築: [
    "scene",
    "design",
    "resources",
    "mainCam",
    "orders",
    "chat",
    "mission",
    "manual",
    "vitals",
  ],
  分析: [
    "activity",
    "decisions",
    "watchStats",
    "chronicle",
    "inspectPanel",
    "mainCam",
    "overviewCam",
    "eyeCam",
    "journal",
    "mission",
  ],
  リプレイ: [
    "mainCam",
    "overviewCam",
    "eyeCam",
    "watchStats",
    "chronicle",
    "inspectPanel",
    "decisions",
  ],
  一覧: initial.map((w) => w.id),
};
function camerasVisible() {
  return cameras.some((c) => !c.panel.hidden && c.visible);
}
function chooseMode(name) {
  const ids = presets[name];
  if (!ids || popup) return;
  if (name === "リプレイ" && !currentRecord)
    return hint("所有者認証と観測記録が必要です");
  if (name === "リプレイ") {
    seek(Math.max(currentRecord.first, currentRecord.last - 30000));
    return;
  }
  if (historyAt) seek(0);
  restoreLayout(name, layouts.get(name));
  if (currentRecord) diagnostics(currentRecord);
  saveLayout();
}
for (const name of Object.keys(presets))
  byId("desk").append(button(name, () => chooseMode(name)));
if (!popup) {
  const start =
    Object.hasOwn(presets, saved?.workspace) && saved.workspace !== "リプレイ"
      ? saved.workspace
      : "観戦";
  restoreLayout(start, layouts.get(start));
  saveLayout();
}
if (popup) {
  dashboard.classList.add("detached");
  for (const w of initial) {
    w.hidden = w.id !== popup[1];
    if (!w.hidden) w.classList.add("popped");
  }
  const fitPopup = () =>
    panels.style.setProperty(
      "--popup-top",
      Math.ceil(panels.getBoundingClientRect().top + scrollY) + "px",
    );
  const popupSize = new ResizeObserver(fitPopup);
  for (const node of [
    byId("film"),
    byId("interruption"),
    document.querySelector("header"),
  ])
    popupSize.observe(node);
  window.addEventListener("resize", fitPopup);
  document.title = "観測専用 · " + byId(popup[1]).dataset.label;
}
byId("navSlot").append(byId("desk"));
byId("guide").prepend(byId("orders3"));
byId("filmToggle").onclick = () => {
  const open = dashboard.classList.toggle("showFilm");
  byId("filmToggle").setAttribute("aria-expanded", String(open));
};
byId("statusLink").onclick = byId("runtimeLink").onclick = () => {
  byId("runtimeDetail").open = true;
  byId("runtimeDetail").querySelector("summary").focus();
  byId("runtimeDetail").scrollIntoView({ block: "start" });
};
byId("decisionLink").onclick = () => {
  reveal("decisions");
  byId("decisions").focus({preventScroll:true});
};
byId("recordsLink").onclick = () => {
  if (!historyAt) chooseMode("分析");
  reveal("inspectPanel");
};
const observedCameras = new IntersectionObserver((entries) => {
  for (const item of entries) {
    const c = cameras.find((c) => c.panel === item.target);
    if (c) {
      c.visible = item.isIntersecting;
      if (!c.visible) {
        c.sightWorld = null;
        c.base.hidden = true;
        c.pose = null;
        c.g.clearRect(0, 0, c.overlay.width, c.overlay.height);
      } else if (!world3 || (!historyAt && Date.now() - worldTime > 2000))
        scheduleClock(0);
      c.dirty = true;
    }
  }
});
const maxZoom = 6;
function makeCamera(panel) {
  const select = panel.querySelector(".cameraMode"),
    [base, overlay] = panel.querySelectorAll("canvas"),
    g = overlay.getContext("2d");
  const key = pref + "." + panel.id;
  const cam = {
    panel,
    base,
    overlay,
    g,
    turn: 0,
    tilt: 0,
    zoom: 1,
    mode: select.value,
    hud: true,
    allNames: false,
    visible: false,
    dirty: true,
    cut: null,
    step: 0,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved && [...select.options].some((o) => o.value === saved.mode)) {
      cam.mode = saved.mode;
      if (Number.isFinite(saved.highPitch)) cam.highPitch = overheadPitch(saved.highPitch);
      cam.hud = saved.hud !== false;
      cam.caves = saved.caves === true;
      cam.allNames = saved.allNames === true;
      for (const [prop, lo, hi] of [
        ["turn", -7, 7],
        ["tilt", -0.95, 1],
        ["zoom", 0.35, maxZoom],
      ])
        if (Number.isFinite(saved[prop])) cam[prop] = clamp(saved[prop], lo, hi);
      if (saved.cut === 1) cam.cut = 1;
    }
  } catch {}
  if (popup && panel.id === popup[1]) cam.mode = popup[2];
  select.value = cam.mode;
  const title = panel.querySelector(".panelTitle");
  const toggle = button("設定", () => {
    const open = panel.classList.toggle("editingCamera");
    toggle.setAttribute("aria-expanded", String(open));
    cam.dirty = true;
  });
  toggle.className = "editCamera";
  toggle.setAttribute("aria-label", panel.dataset.label + "のカメラ設定");
  toggle.setAttribute("aria-expanded", "false");
  title.after(toggle);
  panel.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && panel.classList.contains("editingCamera")) {
      toggle.click();
      toggle.focus();
    }
  });
  const cut = panel.querySelector(".cut3");
  const cavities=panel.querySelector(".caves3");
  cavities.onclick=()=>{cam.caves=!cam.caves;sync()};
  const hand = panel.querySelector(".hud3");
  const scope = panel.querySelector(".labelScope");
  scope.onclick = () => {
    cam.allNames = !cam.allNames;
    sync();
  };
  hand.onclick = () => {
    cam.hud = !cam.hud;
    sync();
  };
  function sync() {
    title.textContent = select.selectedOptions[0].textContent;
    cut.classList.toggle("selected", cam.cut !== null);
    cavities.hidden=cam.mode!=="high";
    cavities.classList.toggle("selected",!!cam.caves);
    cavities.setAttribute("aria-pressed",String(!!cam.caves));
    scope.hidden = cam.mode === "eye" || cam.mode === "back";
    scope.setAttribute("aria-pressed", String(cam.allNames));
    scope.textContent = cam.allNames ? "名称・範囲内すべて" : "名称・可視のみ";
    scope.classList.toggle("selected", cam.allNames);
    hand.hidden = cam.mode !== "eye" && cam.mode !== "back";
    hand.classList.toggle("selected", cam.hud);
    hand.setAttribute("aria-pressed", String(cam.hud));
    hand.textContent = cam.hud ? "手元 ON" : "手元 OFF";
    cam.dirty = true;
    const { mode, turn, tilt, zoom, cut: height } = cam;
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          mode,
          turn,
          tilt,
          highPitch: cam.highPitch,
          zoom,
          cut: height,
          hud: cam.hud,
          caves: !!cam.caves,
          allNames: cam.allNames,
        }),
      );
    } catch {}
    panel.querySelector(".camStatus").textContent =
      cam.mode === "eye"
        ? "目線に追従  ·  中央は視線方向"
        : cam.mode === "orbit"
          ? "ドラッグで旋回  ·  Shift＋ドラッグで移動"
          : cam.mode === "high"
            ? "左右で旋回・上下で俯角を調整  ·  ホイールで拡大"
            : "ドラッグで旋回  ·  ホイールで拡大";
  }
  const reset = () => {
    cam.turn = 0;
    cam.tilt = 0;
    cam.highPitch = undefined;
    cam.zoom = 1;
    cam.target = null;
    sync();
  };
  select.onchange = () => {
    cam.mode = select.value;
    reset();
  };
  panel.querySelector(".center3").onclick = reset;
  cut.onclick = () => {
    if(cam.autoSection){
      cam.surface=!cam.surface;
      cam.cut=null;
    }else cam.cut = cam.cut === null ? 1 : null;
    sync();
  };
  panel.querySelector(".pop3").onclick = () =>
    window.open(
      "/#view=" + panel.id + "&mode=" + cam.mode,
      "_blank",
      "noopener,popup,width=940,height=680",
    );
  if (popup) panel.querySelector(".pop3").hidden = true;
  let drag, hoverTimer;
  function hideHint() {
    clearTimeout(hoverTimer);
    overlay.removeAttribute("title");
  }
  overlay.onpointerleave = hideHint;
  overlay.onpointerdown = (e) => {
    if (e.button !== 0 || !cam.pose) return;
    hideHint();
    overlay.setPointerCapture(e.pointerId);
    drag = {
      x: e.clientX,
      y: e.clientY,
      turn: cam.turn,
      tilt: cam.tilt,
      pitch: cam.mode === "high" ? Math.asin(cam.pose.forward[1]) : 0,
      shift: e.shiftKey,
      target: cam.target?.slice(),
      moved: false,
    };
  };
  overlay.onpointermove = (e) => {
    if (!cam.pose) return;
    if (!drag) {
      hideHint();
      if (e.pointerType === "mouse") {
        const x = (e.offsetX * 2) / overlay.clientWidth - 1,
          y = 1 - (e.offsetY * 2) / overlay.clientHeight;
        hoverTimer = setTimeout(() => {
          const view = historyAt ? currentRecord?.sample?.view : live;
          if (view && cam.pose && world3 && !drag && !cam.base.hidden)
            overlay.title = viewLabel(inspectAt(
              cam.pose,
              world3,
              view,
              x,
              y,
              Number(val("horizon")),
            ));
        }, 160);
      }
      return;
    }
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (cam.mode === "eye") return;
    if (drag.shift && cam.mode === "orbit" && drag.target) {
      cam.target = drag.target.map(
        (v, i) =>
          v + (-dx * cam.pose.right[i] + dy * cam.pose.above[i]) * 0.03 * cam.zoom,
      );
    } else {
      cam.turn = (drag.turn + dx * 0.007) % (2 * Math.PI);
      if (cam.mode === "high") {
        if (dy || cam.highPitch !== undefined) cam.highPitch = overheadPitch(drag.pitch + dy * 0.005);
      } else cam.tilt = clamp(drag.tilt + dy * 0.005, -0.95, 1);
    }
    cam.dirty = true;
  };
  overlay.onpointercancel = () => (drag = null);
  overlay.onpointerup = (e) => {
    const click = drag && !drag.moved;
    drag = null;
    sync();
    if (!click || !cam.pose || !world3) return;
    const b = pickBlock(
      cam.pose,
      world3,
      (e.offsetX * 2) / overlay.clientWidth - 1,
      1 - (e.offsetY * 2) / overlay.clientHeight,
      Number(val("horizon")),
    );
    if (!b) return hint("観測範囲内のブロックを選択してください");
    if (historyAt || popup) return hint("観測専用  " + fmt(b) + " " + b.name);
    if (
      !online ||
      cam.dimension !== live?.dimension ||
      Date.now() - cam.terrainAt > 4000
    )
      return hint("地形の再取得を待っています");
    selectCell(b, false);
    if (b.stride > 1) hint("遠景の代表地点を選択 ・ " + fmt(b));
  };
  overlay.onwheel = (e) => {
    hideHint();
    e.preventDefault();
    cam.zoom = clamp(cam.zoom * Math.exp(e.deltaY * 0.001), 0.35, maxZoom);
    sync();
  };
  new ResizeObserver(() => (cam.dirty = true)).observe(overlay);
  base.onwebglcontextlost = (e) => {
    e.preventDefault();
    cam.draw = null;
    cam.lost = true;
  };
  base.onwebglcontextrestored = () => {
    cam.dirty = true;
    cam.lost = false;
  };
  sync();
  observedCameras.observe(panel);
  return cam;
}
for (const panel of document.querySelectorAll(".camFeed"))
  cameras.push(makeCamera(panel));
function changeLayers(modes) {
  setLayers(modes);
  try {
    localStorage.setItem(layerKey, modes);
  } catch {}
  for (const c of cameras) c.dirty = true;
  mapCycle++;
  terrain.clear();
  targets.length = 0;
  dirty = true;
}
for (const control of layerControls)
  control.onchange = () => changeLayers(layerControls.map((c) => c.value).join(""));
byId("resetLayers").onclick = () => changeLayers(normalLayers);
function annotate(c, v, r, w, h) {
  const g = c.g,
    pose = c.pose;
  g.clearRect(0, 0, w, h);
  const xy = (p) => {
    const [x, y, z] = projectView(pose, p.x, p.y, p.z);
    if (z < 0.08 || Math.abs(x) > 1.1 || Math.abs(y) > 1.1) return null;
    return [(x + 1) * w * 0.5, (1 - y) * h * 0.5];
  };
  if (pose.mode === "eye" || pose.mode === "back") {
    c.sightWorld = null;
    if (!pose.first || !c.hud) return;
    g.strokeStyle = "#ffffffdb";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(w / 2 - 3.5, h / 2);
    g.lineTo(w / 2 + 3.5, h / 2);
    g.moveTo(w / 2, h / 2 - 3.5);
    g.lineTo(w / 2, h / 2 + 3.5);
    g.stroke();
    return;
  }
  const marks = markerLayer(g, w, h);
  const sightKey = JSON.stringify([pose, layerModes]);
  if (c.sightWorld !== world3 || c.sightKey !== sightKey) {
    c.sightKey = sightKey;
    c.sightWorld = world3;
    c.sightCache = new Map();
  }
  const visibleMark = (p, offsets) => {
    if (c.allNames) return true;
    const key = [p.x, p.y, p.z, offsets[0]].join(",");
    if (!c.sightCache.has(key)) {
      if (c.sightCache.size >= 1024) c.sightCache.clear();
      c.sightCache.set(
        key,
        offsets.some((y) => world3.sight(pose, [p.x, p.y + y, p.z])),
      );
    }
    return c.sightCache.get(key);
  };
  if (pose.mode === "high" || pose.mode === "orbit") {
    function path(points, color, dash = []) {
      g.setLineDash(dash);
      g.beginPath();
      let line = false;
      for (const p of points) {
        const a = xy(p);
        if (!a) {
          line = false;
          continue;
        }
        if (line) g.lineTo(...a);
        else g.moveTo(...a);
        line = true;
      }
      g.strokeStyle = color;
      g.lineWidth = 2;
      g.stroke();
      g.setLineDash([]);
    }
    const marker = (p, label, color) => marks.mark(xy(p), label, color);
    if (v.underground||visibleMark(v.position, [1.5, 0.8, 0.2])) marker(v.position, v.sleeping?"BOT・就寝中":"BOT", "#60f5db");
    if(pose.mode==="high"){
      navigationMarks(marks,v,q=>{
        const [x,y]=projectView(pose,q.x,q.y,q.z);return [(1+x)*w/2,(1-y)*h/2];
      },w,h);
      if(v.underground){
        const a=xy(v.position),b=xy({...v.position,x:v.position.x-1.4*Math.sin(v.yaw),z:v.position.z-1.4*Math.cos(v.yaw)});
        if(a&&b){
          const t=Math.atan2(b[1]-a[1],b[0]-a[0]);
          g.save();g.translate(...a);g.rotate(t);g.fillStyle="#60f5db";g.strokeStyle="#123331";g.beginPath();
          g.moveTo(19,0);g.lineTo(7,-5);g.lineTo(7,5);g.closePath();g.fill();g.stroke();g.restore();
        }
      }
    }
    path(
      r ? r.points.map((p) => ({ x: p[5], y: v.position.y, z: p[6] })) : trail,
      "#a3e5ff",
    );
    path([v.position, ...v.path], "#ffeb75", [6, 4]);
    for (const b of world3.features
      .filter(
        (b) =>
          layerModes[b.layer] !== "2" &&
          b.y <= pose.cut &&
          (!pose.caves || world3.exposed(b,pose.cut)) &&
          b.y >= Math.floor(v.position.y) - 1,
      )
      .slice(0, 22)) {
      const point = { x: b.x + 0.5, y: b.y + 1, z: b.z + 0.5 };
      if (!xy(point) || !visibleMark(point, [0.01])) continue;
      marker(
        point,
        /chest|_ore/.test(b.name) ? b.name : "",
        /fire|lava|magma|cactus/.test(b.name) ? "#fe715f" : "#ffdc78",
      );
    }
    if (!historyAt) {
      const a = readPoint("a"),
        b = readPoint("b");
      if (a) marker(a, "A", "#ffe773");
      if (b) marker(b, "B", "#ffe773");
      if (a && b)
        path([a, { ...a, x: b.x }, b, { ...b, x: a.x }, a], "#ffe773", [4, 3]);
      path(route, "#d8aaff");
    }
  }
  const range = Number(val("horizon"));
  marks.creatures(v.entities, (e) => {
    if (
      Math.hypot(e.x - pose.anchor[0], e.y - pose.anchor[1], e.z - pose.anchor[2]) >
      range
    )
      return;
    const at = xy(e),
      height = e.height || 1.55;
    const anchor = at && at[1] <= h ? at : xy({ x: e.x, y: e.y + height, z: e.z });
    if (!anchor || !visibleMark(e, [height * 0.88, height * 0.48, 0.14])) return;
    return anchor;
  });
  marks.draw();
}
function drawStation(now) {
  requestAnimationFrame(drawStation);
  if (
    document.hidden ||
    dashboard.hidden ||
    now - last3 < 1000 / Number(val("fps")) - 1
  )
    return;
  last3 = now;
  const v = historyAt ? currentRecord?.sample?.view : live;
  refreshBag(v);
  const stamp = performance.now();
  const sun = v && daylight(v);
  let actorKey;
  for (const c of cameras) {
    if (!c.visible || c.panel.hidden || c.lost) continue;
    const w = c.overlay.clientWidth,
      h = c.overlay.clientHeight;
    if (!w || !h) continue;
    const key = [
      v?.at,
      freshPosition(),
      waitingForFrame,
      historyFailed,
      Date.now() - worldTime > 4500,
      frameSeq,
      val("resolution"),
      c.hud,
      val("horizon"),
      val("a"),
      val("b"),
      historyAt,
      online,
    ].join("/");
    if (!c.dirty && key === c.key) continue;
    c.key = key;
    c.dirty = false;
    const stale =
      waitingForFrame ||
      historyFailed ||
      !v ||
      !world3 ||
      currentRecord?.gap ||
      (!historyAt &&
        (!freshPosition() ||
          Date.now() - worldTime > 4500 ||
          v.dimension !== mapDimension));
    const badge = c.panel.querySelector(".camBadge");
    badge.textContent = stale
      ? "○ 未観測"
      : (historyAt ? "◷ REPLAY" : "● LIVE") +
        "   " +
        (v ? clockLabel(v.at) + " · " + sun.label : "");
    c.base.hidden = stale;
    if (stale) {
      if (c.heldNotice) c.heldNotice.hidden = true;
      c.g.clearRect(0, 0, c.overlay.width, c.overlay.height);
      c.pose = null;
      c.overlay.removeAttribute("title");
      c.panel.querySelector(".camReadout").textContent = currentRecord?.gap
        ? "観測の空白"
        : "地形の観測待ち";
      continue;
    }
    if (!c.draw) {
      c.lastMesh = null;
      const render = gpu(c.base);
      if (render) c.draw = render;
      else {
        const fresh = c.base.cloneNode();
        c.base.replaceWith(fresh);
        c.base = fresh;
        c.draw = software(fresh);
        c.soft = true;
      }
    }
    const ratio = Number(val("resolution"));
    for (const [canvas, factor] of [
      [c.base, ratio],
      [c.overlay, 1],
    ]) {
      const x = Math.round(w * factor),
        y = Math.round(h * factor);
      if (canvas.width !== x || canvas.height !== y) {
        canvas.width = x;
        canvas.height = y;
      }
    }
    const p = v.position;
    if (
      c.dimension !== v.dimension ||
      (historyAt && Math.abs(v.at - (c.at || 0)) > 1500)
    )
      c.target = null;
    if (c.last) c.step += Math.min(0.65, Math.hypot(p.x - c.last.x, p.z - c.last.z));
    c.last = p;
    c.dimension = v.dimension;
    c.at = v.at;
    c.terrainAt = worldTime;
    c.autoSection=c.mode==="high"&&v.underground&&c.cut===null;
    if(!c.autoSection)c.surface=false;
    const section=c.panel.querySelector(".cut3");
    section.textContent=c.autoSection?(c.surface?"地下断面":"断面解除"):"屋内";
    section.title=c.autoSection?(c.surface?"Botの高さで切る":"自動断面を解除"):"足元から2段目までを表示";
    section.classList.toggle("selected",c.cut!==null||!!(c.autoSection&&!c.surface));
    const pose = (c.pose = cameraPose(c, v, world3, w / h));
    const action = (currentRecord?.sample?.status ?? lastRuntime)?.currentOperation
      ?.kind;
    const sky = sun.sky;
    // Timestamps, trail and labels can change without changing any 3D pixels.
    actorKey ??= JSON.stringify([p, v.yaw, v.sleeping,v.bedPose, v.equipment, v.entities, action, sky]);
    const sceneKey = JSON.stringify([
      pose,
      c.step,
      c.base.width,
      c.base.height,
      val("horizon"),
    ]);
    const mesh = world3.mesh(pose.cut, Number(val("horizon")), pose.anchor, pose);
    if (c.lastMesh !== mesh || c.actorKey !== actorKey || c.sceneKey !== sceneKey) {
      c.draw(
        mesh,
        figure(v, pose.first, action, c.step, pose, Number(val("horizon"))),
        pose,
        sky,
        Number(val("horizon")),
        sun,
      );
      c.lastMesh = mesh;
      c.actorKey = actorKey;
      c.sceneKey = sceneKey;
    }
    annotate(c, v, currentRecord, w, h);
    const hud = c.hud && (c.mode === "back" || c.mode === "eye");
    c.panel.querySelector(".viewport").classList.toggle("withHud", hud);
    if (hud) drawInventory(c.g, v, w, h, pose.first);
    const selected = v.slots?.[36 + v.selected],
      held = v.selected + "/" + selected?.name;
    if (c.held !== held && c.held && hud && selected && !historyAt) {
      if (!c.heldNotice) {
        c.heldNotice = elt("span", undefined, "heldNotice");
        c.panel.querySelector(".viewport").append(c.heldNotice);
      }
      c.heldNotice.hidden = false;
      c.heldNotice.textContent =
        itemLabel(selected.name) +
        (selected.max ? " ・ 耐久 " + selected.left + " / " + selected.max : "");
      clearTimeout(c.heldTimer);
      c.heldTimer = setTimeout(() => {
        c.heldNotice.hidden = true;
      }, 1800);
    } else if (c.heldNotice && (historyAt || !hud || !selected))
      c.heldNotice.hidden = true;
    c.held = held;
    c.panel.querySelector(".camReadout").textContent =
      (pose.cut === Infinity ? "" : "断面 Y" + pose.cut + " · ") +
      (world3.coverage < (2 * Math.ceil(Number(val("horizon")) / 16) + 1) ** 2
        ? "一部未読込 · "
        : "") +
      (c.zoom !== 1 ? c.zoom.toFixed(1) + "× · " : "") +
      (operationLabels[action] || action || itemLabel(v.equipment[0]) || "空手") +
      "  " +
      (c.soft ? "CPU" : "3D");
    const readout = c.panel.querySelector(".camReadout");
    readout.title = readout.textContent;
    badge.title = badge.textContent;
    if (
      c.panel.clientWidth < 570 &&
      panels.classList.contains("cinema") &&
      !c.panel.classList.contains("editingCamera")
    ) {
      badge.textContent = historyAt ? "◷ " + clockLabel(v.at) : "● LIVE";
      readout.textContent =
        (pose.cut !== Infinity ? "断面 " : "") +
        (c.zoom !== 1 ? c.zoom.toFixed(1) + "× " : "") +
        (readout.title.includes("未読込") ? "一部未読込" : sun.label);
    }
    if(v.sleeping||v.justSlept)badge.textContent=(v.sleeping?"就寝中":"就寝を確認")+" · "+badge.textContent;
    if(c.autoSection&&!c.surface)readout.textContent="地下断面 Y"+pose.cut+" · "+(c.soft?"CPU":"3D");
  }
  renderMs = Math.round((performance.now() - stamp) * 10) / 10;
}
requestAnimationFrame(drawStation);

let historyFailed = false,
  recordAt = 0,
  worldTime = 0,
  mapDimension = "";
function healthLine() {
  if (document.hidden || dashboard.hidden) return;
  const stamp = (t) => (t ? clockLabel(t) : "—");
  const flags = [];
  const watch = camerasVisible();
  if (!historyAt) {
    if (!freshPosition() && (watch || canWrite))
      flags.push("位置 " + stamp(positionAt));
    if (watch && (!world3 || Date.now() - worldTime > 4500))
      flags.push("地形 " + stamp(worldTime));
    if (!popup && canWrite && !roomFresh()) flags.push("指令 " + stamp(roomAt));
  }
  if (historyFailed) flags.push("履歴 " + stamp(recordAt));
  const e = byId("interruption");
  e.hidden = !flags.length;
  setText(
    "interruption",
    flags.length ? "再取得中 ・ 最終観測  " + flags.join("  ／  ") : "",
  );
  setText(
    "freshness",
    "最終観測  位置 " +
      stamp(positionAt) +
      "  地形 " +
      stamp(worldTime) +
      "  履歴 " +
      stamp(recordAt) +
      "  指令 " +
      stamp(roomAt),
  );
  if (!freshPosition() || !roomFresh()) syncCommands();
}
setInterval(healthLine, 1000);
function scheduleClock(ms) {
  clearTimeout(clockTimer);
  clockTimer = setTimeout(() => void refreshClock(), ms);
}
function seek(at) {
  if (at && !localAccess && !bearerToken) return hint("履歴には所有者認証が必要です");
  const past = !!at;
  playing = false;
  clockEpoch++;
  if (past && !historyAt && !popup) restoredPanels = initial.filter((w) => w.hidden);
  if (!past && restoredPanels) {
    for (const w of restoredPanels) w.hidden = true;
    restoredPanels = null;
  }
  waitingForFrame = past;
  historyAt = at;
  resetDecisions("観測待ち");
  resetActivity("観測待ち");
  clearTrace();
  dashboard.classList.toggle("past", past);
  if (past) byId("tray").hidden = true;
  byId("liveStop").hidden = !past || !!popup;
  if (past && !popup) {
    for (const id of [
      "activity",
      "mainCam",
      "overviewCam",
      "eyeCam",
      "watchStats",
      "chronicle",
      "inspectPanel",
      "decisions",
    ])
      byId(id).hidden = false;
  }
  arrange();
  if (!past) {
    online = false;
    currentRecord = null;
    worldRev = "";
    terrainParts.clear();
    world3 = null;
    lastPublicVolume = "";
    dirty = true;
    void loadSnapshot();
  }
  for (const c of cameras) {
    c.pose = null;
    c.base.hidden = true;
    c.g.clearRect(0, 0, c.overlay.width, c.overlay.height);
  }
  syncCommands();
  setText("returnLive", past ? "● LIVEに戻る" : "● LIVE");
  setText("positionTime", at ? "再現 " + clockLabel(at) : "LIVE");
  if (!past && !popup) layoutMenu();
  setText("playback", "▶");
  scheduleClock(0);
}
function applyRecord(r) {
  waitingForFrame = false;
  historyFailed = false;
  recordAt = r.at;
  currentRecord = r;
  showActivity(r);
  showDecisions(r);
  if (r.parts) {
    const next = new Map();
    for (const key of r.keys) next.set(key, terrainParts.get(key));
    r.added.forEach((key, i) => next.set(key, r.parts[i]));
    if ([...next.values()].some((part) => !part)) {
      worldRev = "";
      throw Error("Missing terrain");
    }
    terrainParts = next;
    world3 = blockScene([...next.values()]);
    lastPublicVolume = "";
    worldRev = r.rev;
  }
  mapDimension = r.sample.view.dimension;
  worldTime = r.terrainAt;
  const scrub = byId("scrub");
  scrub.min = r.first;
  scrub.max = r.last;
  scrub.value = historyAt || r.last;
  paintScrub(scrub);
  setText("fromTime", clockLabel(r.first));
  setText("toTime", clockLabel(r.last));
  setText(
    "positionTime",
    historyAt ? "再現 " + clockLabel(historyAt) : clockLabel(r.at),
  );
  setText(
    "filmMessage",
    r.gap
      ? "未観測 ・ 直近の記録 " + clockLabel(r.at)
      : historyAt
        ? "過去を表示中 ・ 現地は進行中"
        : "",
  );
  byId("lastDeath").disabled = !r.death;
  if (!tracePinned && r.gap) clearTrace();
  if (!popup) {
    diagnostics(r);
    showEvents(r);
  }
  frameSeq++;
}
async function refreshClock() {
  if (clockBusy) return;
  if (dashboard.hidden || document.hidden) {
    scheduleClock(950);
    return;
  }
  const epoch = clockEpoch;
  clockBusy = true;
  let wait = 1000 * Number(val("worldRate"));
  try {
    if (!localAccess && !bearerToken) {
      resetDecisions("所有者の観測記録が必要です");
      setText("filmMessage", "履歴と判断詳細は所有者認証後に利用できます");
      for (const el of document.querySelectorAll(
        "#film button,#film input,#film select:not(#npcLanguage),#watchStats select,#chronicle button,#chronicle select,#inspectPanel button",
      ))
        el.disabled = true;
      if (!popup && !byId("trendChart").hidden) {
        byId("trendChart").hidden = true;
        setText(
          "observed",
          "現在の値は「状態と所持品」で確認できます。グラフには所有者認証が必要です。",
        );
        setText(
          "eventList",
          "記録は無効です。認証を設定すると、起動中の活動をさかのぼれます。",
        );
        setText("decisionTitle", "履歴の設定");
        setText(
          "summaryTrace",
          "Botの設定で DASHBOARD_AUTH_TOKEN を指定して再起動し、管理画面で認証してください。観測と再現は閲覧専用でも使えます。",
        );
      }
      if (camerasVisible() && online) {
        const dim = live?.dimension;
        const r = await api("/api/volume");
        if (epoch !== clockEpoch || dim !== live?.dimension) return;
        // Public snapshots have no recorder revision. Retain the mesh when unchanged.
        const signature = JSON.stringify(r.parts);
        if (!world3 || signature !== lastPublicVolume || dim !== mapDimension) {
          world3 = blockScene(r.parts);
          terrainParts.clear();
          worldRev = "";
          lastPublicVolume = signature;
        }
        historyFailed = false;
        worldTime = Date.now();
        mapDimension = dim;
        frameSeq++;
      }
      return;
    }
    if (
      !historyAt &&
      !camerasVisible() &&
      ["watchStats", "chronicle", "inspectPanel"].every((id) => byId(id).hidden)
    ) {
      if (!popup) {
        const sample = await api("/api/history?at=0&lite=1");
        if (epoch === clockEpoch) {
          historyFailed = !!sample.empty;
          if (!sample.empty) {
            recordAt = sample.at;
            currentRecord = sample;
            showActivity(sample);
            showDecisions(sample);
          } else {
            resetActivity("最初の観測待ち");
            resetDecisions("最初の観測待ち");
          }
        }
      }
      return;
    }
    if (playing && currentRecord) {
      const t = performance.now();
      historyAt = Math.min(
        currentRecord.last,
        Math.round(playStart + (t - playStamp) * Number(val("rate"))),
      );
      if (historyAt >= currentRecord.last) {
        playing = false;
        setText("playback", "▶");
      }
    }
    const r = await api(
      "/api/history?at=" +
        historyAt +
        (worldRev ? "&rev=" + worldRev : "") +
        "&delta=1",
    );
    if (epoch !== clockEpoch) return;
    if (r.empty) {
      historyFailed = true;
      resetDecisions("最初の観測待ち");
      resetActivity("最初の観測待ち");
      setText("filmMessage", "最初の観測待ち");
      return;
    }
    applyRecord(r);
    if (historyAt && !playing) wait = 3500;
    if (playing) wait = clamp(450 / Number(val("rate")), 85, 500);
  } catch {
    if (epoch !== clockEpoch) return;
    historyFailed = true;
    resetDecisions("観測中断");
    resetActivity("観測中断");
    setText("filmMessage", "記録の取得中断 ・ 前回値");
    wait = 2500;
    if (playing) {
      playing = false;
      setText("playback", "▶");
    }
  } finally {
    clockBusy = false;
    scheduleClock(epoch === clockEpoch ? wait : 0);
  }
}
scheduleClock(0);
document.addEventListener("visibilitychange", () => {
  if (!historyAt) {
    for (const c of cameras) {
      c.dirty = true;
      c.base.hidden = true;
      c.pose = null;
    }
    if (document.hidden) {
      online = false;
      refreshPilot();
    }
  }
  if (!document.hidden) scheduleClock(0);
});
byId("returnLive").onclick = () => seek(0);
function paintScrub(input) {
  const duration = input.max - input.min;
  const at = duration > 0 ? (input.valueAsNumber - input.min) / duration : 1;
  input.style.setProperty("--at", at * 100 + "%");
}
byId("scrub").oninput = (event) => {
  paintScrub(event.currentTarget);
  if (currentRecord) seek(Number(val("scrub")));
};
byId("rate").onchange = () => {
  playStamp = performance.now();
  playStart = historyAt;
};
byId("playback").onclick = () => {
  if (!currentRecord) return;
  if (playing) {
    playing = false;
    setText("playback", "▶");
    return;
  }
  if (!historyAt || historyAt >= currentRecord.last)
    seek(Math.max(currentRecord.first, currentRecord.last - 30000));
  playing = true;
  playStamp = performance.now();
  playStart = historyAt;
  tracePinned = false;
  setText("playback", "Ⅱ");
  scheduleClock(0);
};
byId("prior").onclick = () => {
  if (currentRecord) seek(currentRecord.prev || currentRecord.first);
};
byId("later").onclick = () => {
  if (currentRecord) seek(currentRecord.next || currentRecord.last);
};
byId("back30").onclick = () => {
  if (currentRecord)
    seek(Math.max(currentRecord.first, (historyAt || currentRecord.last) - 30000));
};
byId("lastDeath").onclick = () => {
  if (currentRecord?.death)
    seek(Math.max(currentRecord.first, currentRecord.death - 30000));
};
function seekEvent(dir) {
  const filter = val("eventType");
  const at = filter
    ? currentRecord?.bySource?.[filter]?.[dir]
    : currentRecord?.[dir + "Event"];
  if (at) seek(at);
}
byId("backEvent").onclick = () => seekEvent("previous");
byId("nextEvent").onclick = () => seekEvent("next");
byId("metric").onchange = byId("readings").ontoggle = () => {
  if (currentRecord) diagnostics(currentRecord);
};
byId("eventType").onchange = byId("followTrace").onclick = () => {
  clearTrace();
  if (currentRecord) showEvents(currentRecord);
};
byId("seekTrace").onclick = () => {
  if (traceSelection) seek(traceSelection.at);
};
byId("liveStop").onclick = () => send({ op: "stop" });
refreshOrder();
syncCommands();
byId("aimMode").onchange = () => {
  put("pick", val("aimMode"));
  byId("pick").onchange();
  if (["add", "delete"].includes(val("pick")) && byId("design").hidden) {
    chooseMode("建築");
    reveal("design");
  }
};
byId("pick").addEventListener("change", () => {
  put("aimMode", val("pick"));
  if (["add", "delete"].includes(val("pick")) && byId("design").hidden) {
    chooseMode("建築");
    reveal("design");
  }
});
byId("go3").onclick = () => byId("go").click();
byId("look3").onclick = () => byId("look").click();
byId("orders3").onclick = () => {
  chooseMode("指令");
  reveal("orders");
};
let priorMode = null;
function refreshPilot() {
  const blocked =
    !canWrite ||
    !freshPosition() ||
    !roomAt ||
    Date.now() - roomAt > 5000 ||
    !!historyAt ||
    state.mode === "pause" ||
    !!lastRuntime?.stopped;
  byId("takeover").disabled = blocked;
  for (const b of document.querySelectorAll("[data-move]"))
    b.disabled = blocked || (!!b.closest("#pilotPad") && state.mode !== "manual");
}
byId("takeover").onclick = async () => {
  const before = state.mode;
  if (before === "pause" || lastRuntime?.stopped)
    return hint("停止状態を確認してください");
  if (!online) return hint("接続と現在位置の確認が必要です");
  if (await send({ op: "mode", mode: "manual", locks: state.locks })) {
    priorMode = before;
    setText(
      "releasePilot",
      before === "auto" ? "自律に戻す" : before === "queue" ? "予約に戻す" : "操縦終了",
    );
    byId("pilotPad").hidden = false;
    byId("takeover").hidden = true;
  }
};
byId("releasePilot").onclick = async () => {
  if (
    state.mode !== "manual" ||
    (await send({ op: "mode", mode: priorMode || "auto", locks: state.locks }))
  ) {
    priorMode = null;
    byId("pilotPad").hidden = true;
    byId("takeover").hidden = false;
  }
};
`;
