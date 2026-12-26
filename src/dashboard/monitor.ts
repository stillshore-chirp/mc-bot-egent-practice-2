import { panelWidths } from "./panel-width.js";
export const monitor = String.raw`
const panels = byId("panels"),
  initial = [...panels.children],
  settings = ["radius", "hz", "tileRate", "fps", "resolution", "horizon", "worldRate"];
const pref = popup ? "companion.pop." + popup[1] : "companion.ui.v2";
${panelWidths}
let saved;
try {
  saved = JSON.parse(localStorage.getItem(pref) || "null");
} catch {}
let workspace = "観戦",
  freeGrid = false,
  dragging = null;
const layouts = new Map(Object.entries(saved?.layouts || {}));
if (!layouts.has("一覧") && Array.isArray(saved?.items))
  layouts.set("一覧", { items: saved.items, free: true });
const layoutUndo = new Map();
function snapshotLayout() {
  return {
    free: freeGrid,
    items: [...panels.children].map((w) => ({
      id: w.id,
      hidden: historyAt && restoredPanels ? restoredPanels.includes(w) : w.hidden,
      size: w.classList.contains("wide")
        ? "wide"
        : w.classList.contains("full")
          ? "full"
          : "",
      span: customSpan(w),
      height: w.style.height,
    })),
  };
}
function saveLayout({ widthChange = false } = {}) {
  if (popup || widthDrag || (historyAt && !widthChange)) return;
  layouts.set(workspace, snapshotLayout());
  try {
    localStorage.setItem(
      pref,
      JSON.stringify({
        workspace,
        layouts: Object.fromEntries(layouts),
        rangeVersion: 3,
        options: Object.fromEntries(settings.map((id) => [id, val(id)])),
      }),
    );
  } catch {
    hint("このブラウザでは配置を保存できません");
  }
}
function rememberLayout() {
  if (!historyAt) layoutUndo.set(workspace, snapshotLayout());
  byId("undoLayout").disabled = !layoutUndo.has(workspace);
}
function restoreLayout(name, layout) {
  const ids = presets[name];
  const defaults = [...new Set([...ids, ...initial.map((w) => w.id)])];
  const items = new Map(
    (Array.isArray(layout?.items) ? layout.items : [])
      .filter((x) => x && defaults.includes(x.id))
      .map((x) => [x.id, x]),
  );
  for (const id of new Set([...items.keys(), ...defaults])) {
    const w = byId(id),
      item = items.get(id);
    panels.append(w);
    w.hidden = item ? item.hidden === true : !ids.includes(id);
    const size = item
      ? item.size
      : (name === "分析" && id === "watchStats") ||
          (name === "建築" && id === "design") ||
          ["journal", "scene", "resources", "mainCam", "inspectPanel", "decisions"].includes(id)
        ? "wide"
        : "";
    w.classList.toggle("wide", size === "wide");
    w.classList.toggle("full", size === "full");
    w.style.height = /^\d{2,4}px$/.test(item?.height) ? item.height : "";
    setSpan(w, item?.span);
  }
  workspace = name;
  freeGrid = !!layout?.free;
  dashboard.dataset.workspace = name;
  for (const b of byId("desk").querySelectorAll("button")) {
    b.classList.toggle("selected", b.textContent === name);
    b.setAttribute("aria-pressed", String(b.textContent === name));
  }
  byId("undoLayout").disabled = !layoutUndo.has(name);
  if (byId("guide")) {
    if (name === "観戦") panels.after(byId("guide"));
    else panels.before(byId("guide"));
  }
  layoutMenu();
  dirty = true;
}
function visiblePanels() {
  return [...panels.children].filter(
    (w) => !w.hidden && (!historyAt || w.classList.contains("historic")),
  );
}
function arrange() {
  const list = visiblePanels();
  const cinema = !popup && workspace === "観戦" && !freeGrid && list.length >= 2;
  panels.classList.toggle("cinema", cinema);
  panels.classList.toggle("free", freeGrid);
  byId("freeLayout").hidden = !cinema;
  for (const w of initial) {
    delete w.dataset.slot;
    w.classList.remove("trailingGrip");
  }
  if (cinema) {
    list.slice(0, 5).forEach((w, i) => (w.dataset.slot = String(i)));
    if (list.length >= 4)
      list[Math.min(4, list.length - 1)].classList.add("trailingGrip");
    syncRail();
  }
}
function syncRail() {
  const main = panels.querySelector('[data-slot="0"]');
  if (!main) return;

  if (!matchMedia("(min-width:1100px)").matches) return;
  const step = panels.getBoundingClientRect().width / tracks;
  if (!step) return;
  const lower = visiblePanels().slice(2, 5);
  const min = minimumSpan(step);
  const span = Math.min(tracks - min, Math.max(3 * min, customSpan(main) ?? 336));
  panels.style.setProperty("--main", String(span));
  let rest = span;
  lower.forEach((w, i) => {
    const remaining = lower.length - i - 1;
    const ideal =
      lower.length === 3 ? Math.round(span * 0.31) : Math.round(span / lower.length);
    const n = remaining
      ? Math.max(min, Math.min(rest - remaining * min, customSpan(w) ?? ideal))
      : rest;
    w.style.setProperty("--lower", String(n));
    rest -= n;
  });
}
function unlockGrid() {
  if (!panels.classList.contains("cinema")) return;
  freeGrid = true;
  for (const w of visiblePanels()) {
    if (w.dataset.slot == null) continue;
    setSpan(
      w,
      Math.round(
        ((w.getBoundingClientRect().width + gutter) * tracks) /
          panels.getBoundingClientRect().width,
      ),
    );
  }
  arrange();
}
function togglePanel(w) {
  rememberLayout();
  w.hidden = !w.hidden;

  dirty = true;
  layoutMenu();
  saveLayout();
}
function swapPanels(a, b) {
  if (!a || !b || a === b || historyAt) return;
  rememberLayout();
  const next = document.createTextNode("");
  a.before(next);
  b.before(a);
  next.replaceWith(b);
  // Keep each viewport's footprint when a different feed takes its place.
  if (panels.classList.contains("cinema")) {
    const span = customSpan(a),
      height = a.style.height;
    setSpan(a, customSpan(b));
    setSpan(b, span);
    a.style.height = b.style.height;
    b.style.height = height;
  }
  layoutMenu();
  saveLayout();
  dirty = true;
}
function layoutMenu() {
  arrange();
  const tray = byId("widgets");
  if (!tray.children.length) {
    for (const w of [byId("scene"), ...initial.filter((w) => w.id !== "scene")]) {
      const b = button(w.dataset.label, () => togglePanel(w));
      b.dataset.panel = w.id;
      tray.append(b);
    }
  }
  for (const b of tray.children) {
    const on = !byId(b.dataset.panel).hidden;
    b.classList.toggle("selected", on);
    b.setAttribute("aria-pressed", String(on));
  }
}
const toolsDialog = byId("panelTools");
function editPanel(w) {
  const list = visiblePanels().filter((p) => p !== w);
  setText("toolsTitle", w.dataset.label + "の配置");
  for (const control of toolsDialog.querySelectorAll('[data-axis="w"]')) {
    control.disabled = matchMedia("(max-width:760px)").matches;
    control.title = control.disabled
      ? "狭い画面では全幅表示です"
      : "横幅を約40pxずつ調整";
  }
  const target = clear("swapTarget");
  for (const p of list) target.append(new Option(p.dataset.label, p.id));
  byId("swapPanel").disabled = !list.length;
  byId("swapPanel").onclick = () => {
    swapPanels(w, byId(target.value));
    toolsDialog.close();
    w.scrollIntoView({ block: "nearest" });
  };
  const size = () =>
    setText("panelSize", w.offsetWidth + " × " + w.offsetHeight + " px");
  for (const step of toolsDialog.querySelectorAll("[data-delta]"))
    step.onclick = () => {
      rememberLayout();
      const n = Number(step.dataset.delta);
      if (step.dataset.axis === "h")
        w.style.height = clamp(w.offsetHeight + n, 155, 4000) + "px";
      else {
        if (matchMedia("(max-width:760px)").matches)
          return hint("狭い画面では全幅表示です");
        const plan = widthPlan(w);
        adjustWidth(plan, Math.round((plan.reverse ? -n : n) / plan.step));
      }
      saveLayout();
      size();
    };
  byId("autoSize").onclick = () => {
    rememberLayout();
    w.style.height = "";
    for (const item of widthPlan(w).row) setSpan(item.panel);
    syncRail();
    saveLayout();
    size();
  };
  size();
  toolsDialog.showModal();
}
for (const [index, w] of initial.entries()) {
  const head = elt("div", undefined, "panelHead");
  head.draggable = true;
  const name = elt("div", w.dataset.label, "panelTitle");
  head.append(
    elt("span", String(index + 1).padStart(2, "0")),
    name,
    elt("div", "", "spacer"),
  );
  const settings = button("•••", () => editPanel(w));
  settings.className = "panelConfig";
  settings.title = w.dataset.label + "の入れ替え・寸法";
  settings.setAttribute("aria-label", settings.title);
  const resize = button("⤢", () => {
    rememberLayout();
    unlockGrid();
    setSpan(w);
    const prev = w.classList.contains("wide")
      ? "wide"
      : w.classList.contains("full")
        ? "full"
        : "";
    w.classList.remove("wide", "full");
    if (prev !== "full") w.classList.add(prev === "wide" ? "full" : "wide");
    saveLayout({ widthChange: true });
  });
  resize.className = "widthPreset";
  resize.title = "幅を切替 ／ 右端のドラッグで微調整";
  resize.setAttribute("aria-label", w.dataset.label + "の幅を切り替え");
  const hide = button("×", () => togglePanel(w));
  hide.title = w.dataset.label + "を非表示";
  hide.setAttribute("aria-label", hide.title);
  head.append(settings, resize, hide);
  w.prepend(head);
  installWidthGrip(w);
  head.ondragstart = (e) => {
    if (historyAt || popup) return e.preventDefault();
    dragging = w;
    e.dataTransfer.setData("text/plain", w.id);
    panels.classList.add("swapping");
  };
  head.ondragend = () => {
    dragging = null;
    panels.classList.remove("swapping");
  };
  w.ondragover = (e) => {
    if (dragging) e.preventDefault();
  };
  w.ondrop = (e) => {
    e.preventDefault();
    swapPanels(dragging, w);
    head.ondragend();
  };
}
for (const id of settings) {
  let value = saved?.options?.[id];
  if ((saved?.rangeVersion ?? 1) < 2 && (id === "radius" || id === "horizon"))
    value = String(Number(value) * 3);
  if ((saved?.rangeVersion ?? 1) < 3 && id === "horizon")
    value = String(Number(value) * 3);
  if ([...byId(id).options].some((o) => o.value === value)) put(id, value);
  byId(id).onchange = () => {
    saveLayout();
    dirty = true;
  };
}
byId("layout").onclick = () => {
  byId("tray").hidden = !byId("tray").hidden;
  byId("layout").setAttribute("aria-expanded", String(!byId("tray").hidden));
  layoutMenu();
};
panels.addEventListener("pointerdown", (e) => {
  const w = e.target.closest(".widget");
  if (!w || historyAt) return;
  const box = w.getBoundingClientRect();
  if (e.clientX >= box.right - 20 && e.clientY >= box.bottom - 20) rememberLayout();
});
window.addEventListener("pointerup", () => {
  if (
    !popup &&
    !historyAt &&
    !widthDrag &&
    layouts.get(workspace)?.items.some((i) => byId(i.id)?.style.height !== i.height)
  )
    saveLayout();
});
byId("resetLayout").onclick = () => {
  rememberLayout();
  restoreLayout(workspace, null);
  saveLayout();
};
byId("undoLayout").onclick = () => {
  const snapshot = layoutUndo.get(workspace);
  if (snapshot) {
    rememberLayout();
    restoreLayout(workspace, snapshot);
    saveLayout();
  }
};
byId("freeLayout").onclick = () => {
  rememberLayout();
  unlockGrid();
  saveLayout();
};
const localDrafts = new Map();
let lastStats = 0,
  vitalsKey = "",
  stockKey = "";
function telemetry(v) {
  const p = v.position;
  const changed = live && live.dimension !== v.dimension;
  if (changed) {
    localDrafts.set(live.dimension, {
      cells: [...draft.values()],
      title: val("project"),
      version: val("version"),
    });
    resetScene();
    placeName="";
    mapOrder=false;
    selected = null;
    put("a", "");
    put("b", "");
    byId("clearRoute").onclick();
    setText("cursor", "地形を選択");
    setText("targetName", "対象を選択");
    undo.length = 0;
    const prior = localDrafts.get(v.dimension);
    put("project", prior?.title || "");
    put("version", prior?.version || "");
    loadCells(prior?.cells || []);
    hint("ディメンション変更 ・ 対象を再選択してください");
  }
  live = v;
  if (changed) refreshState();
  const wasOffline = !freshPosition();
  online = true;
  positionAt = Date.now();
  if (wasOffline) syncCommands();
  const last = trail.at(-1);
  if (!last || Math.hypot(p.x - last.x, p.z - last.z, p.y - last.y) > 0.3) {
    trail.push(p);
    if (trail.length > 160) trail.shift();
  }
  if (Date.now() - lastStats < 400) return;
  lastStats = Date.now();
  updatePlaces();
  setText("signal", "● 接続中");
  const minutes = Math.floor(((v.tick + 6000) % 24000) * 0.06);
  setText(
    "clock",
    "Day " +
      v.day +
      " " +
      String(Math.floor(minutes / 60)).padStart(2, "0") +
      ":" +
      String(minutes % 60).padStart(2, "0") +
      " " +
      (v.rain ? "雨" : "晴"),
  );
  const threats = v.entities.filter((e) => e.hostile);
  const nearest = Math.min(
    ...threats.map((e) => Math.hypot(e.x - p.x, e.y - p.y, e.z - p.z)),
  );
  const hit =
    !historyAt &&
    currentRecord?.events?.findLast(
      (e) => e.source === "世界" && e.label === "被弾" && v.at - e.at < 30000,
    );
  setText(
    "threat",
    (threats.length
      ? "敵対 " + threats.length + "体 ・ 最寄り " + nearest.toFixed(1) + " m"
      : "敵対 0体") + (hit ? " ・ 被弾 " + clockLabel(hit.at) : ""),
  );
  byId("threat").title = "観測範囲内の合計 ・ 距離は壁や高低差を含む直線距離";
  setText(
    "vitalLine",
    "体力 " + (v.health ?? "—") + " / 20   満腹 " + (v.food ?? "—") + " / 20",
  );
  byId("threat").className = hit || nearest <= 8 ? "metric danger" : "metric";
  setText(
    "coords",
    v.dimension + " " + [p.x, p.y, p.z].map((n) => n.toFixed(1)).join(" / "),
  );
  const health = JSON.stringify([v.health, v.food, v.oxygen, v.equipment]);
  if (health !== vitalsKey) {
    vitalsKey = health;
    const meters = clear("meters");
    for (const [k, n] of [
      ["体力", v.health],
      ["満腹度", v.food],
      ["酸素", v.oxygen],
    ]) {
      pair(meters, k, n == null ? "未観測" : Math.round(n * 10) / 10 + " / 20");
      if (n == null) continue;
      const track = elt("div", undefined, "track"),
        fill = elt("i");
      fill.style.width = Math.max(0, Math.min(100, n * 5)) + "%";
      if (n <= 8) fill.style.background = "#fb8b69";
      track.append(fill);
      meters.append(track);
    }
    const eq = clear("equipment");
    pair(eq, "装備", v.equipment.filter(Boolean).map(itemLabel).join(" · ") || "なし");
  }
  if (!byId("vitals").hidden) showNearby(v);
  const key = JSON.stringify(v.stock);
  if (key === stockKey) return;
  stockKey = key;
  const stock = clear("stock");
  for (const [name, n] of Object.entries(v.stock)) pair(stock, itemLabel(name), n);
  if (!stock.children.length) stock.append(elt("small", "所持品なし"));
  bill();
}
async function positionLoop() {
  try {
    if (
      !dashboard.hidden &&
      !document.hidden &&
      (canWrite || visible() || camerasVisible() || !byId("vitals").hidden)
    ) {
      const v = await api("/api/live");
      if (!dashboard.hidden) telemetry(v);
    }
  } catch {
    online = false;
    syncCommands();
    setText("signal", "○ 観測中断");
    setText("threat", "前回の観測" + (live ? " " + clockLabel(live.at) : "なし"));
  } finally {
    setTimeout(
      positionLoop,
      !historyAt && (visible() || camerasVisible()) && online
        ? 1000 / Number(val("hz"))
        : 800,
    );
  }
}
setInterval(() => void update(), 1400);
queueMicrotask(() => void positionLoop());
function monitorRuntime(runtime) {
  refreshPilot();
  setText(
    "budget",
    runtime.usage?.requests == null
      ? "LLM 未報告"
      : "LLM " + runtime.usage.requests + " 回",
  );
  void update();
}
`;
