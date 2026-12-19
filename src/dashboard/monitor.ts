import { panelWidths } from "./panel-width.js";
export const monitor = String.raw`
const panels = byId("panels"),
  initial = [...panels.children],
  settings = [
    "radius",
    "hz",
    "tileRate",
    "fps",
    "resolution",
    "horizon",
    "worldRate",
  ];
const pref = popup ? "companion.pop." + popup[1] : "companion.ui.v2";
${panelWidths}
let saved;
try {
  saved = JSON.parse(localStorage.getItem(pref) || "null");
} catch {}
function saveLayout({ widthChange = false } = {}) {
  if (popup || widthDrag || (historyAt && !widthChange)) return;
  try {
    localStorage.setItem(
      pref,
      JSON.stringify({
        items: [...panels.children].map((w) => ({
          id: w.id,
          // Replay temporarily reveals cameras that may be hidden in live mode.
          hidden: historyAt ? restoredPanels.includes(w) : w.hidden,
          size: w.classList.contains("wide")
            ? "wide"
            : w.classList.contains("full")
              ? "full"
              : "",
          span: customSpan(w),
          height: w.style.height,
        })),
        options: Object.fromEntries(settings.map((id) => [id, val(id)])),
      }),
    );
  } catch {}
}
function layoutMenu() {
  const tray = clear("widgets");
  for (const w of [
    byId("scene"),
    ...[...panels.children].filter((w) => w.id !== "scene"),
  ]) {
    const b = button(w.dataset.label, () => {
      w.hidden = !w.hidden;
      layoutMenu();
      dirty = true;
      saveLayout();
    });
    if (!w.hidden) b.className = "selected";
    tray.append(b);
  }
}
let dragging;
for (const [index, w] of initial.entries()) {
  const head = elt("div", undefined, "panelHead");
  head.draggable = true;
  head.append(
    elt("span", String(index + 1).padStart(2, "0")),
    elt("div", w.dataset.label),
    elt("div", "", "spacer"),
  );
  const resize = button("⤢", () => {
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
  const hide = button("×", () => {
    w.hidden = true;
    layoutMenu();
    saveLayout();
  });
  hide.title = "非表示";
  head.append(resize, hide);
  w.prepend(head);
  installWidthGrip(w);
  head.ondragstart = (e) => {
    dragging = w;
    e.dataTransfer.setData("text/plain", w.id);
  };
  head.ondragend = () => (dragging = null);
  w.ondragover = (e) => {
    if (dragging) e.preventDefault();
  };
  w.ondrop = (e) => {
    e.preventDefault();
    if (dragging && dragging !== w) {
      const children = [...panels.children];
      panels.insertBefore(
        dragging,
        children.indexOf(dragging) < children.indexOf(w) ? w.nextSibling : w,
      );
      saveLayout();
      layoutMenu();
    }
  };
}
if (Array.isArray(saved?.items))
  for (const item of saved.items) {
    const w = initial.find((w) => w.id === item?.id);
    if (!w) continue;
    panels.append(w);
    w.hidden = item.hidden === true;
    setSpan(w, item.span);
    w.classList.remove("wide", "full");
    if (["wide", "full"].includes(item.size)) w.classList.add(item.size);
    if (/^\d{2,4}px$/.test(item.height)) w.style.height = item.height;
  }
for (const id of settings) {
  if ([...byId(id).options].some((o) => o.value === saved?.options?.[id]))
    put(id, saved.options[id]);
  byId(id).onchange = () => {
    saveLayout();
    dirty = true;
  };
}
byId("layout").onclick = () => {
  byId("tray").hidden = !byId("tray").hidden;
  layoutMenu();
};
panels.addEventListener("pointerup", (e) => {
  if (!e.target.closest(".widthGrip")) saveLayout();
});
byId("resetLayout").onclick = () => {
  for (const w of initial) {
    panels.append(w);
    w.hidden = false;
    w.style.height = "";
    setSpan(w);
    w.classList.remove("full");
    w.classList.toggle(
      "wide",
      ["journal", "scene", "resources", "mainCam", "inspectPanel"].includes(
        w.id,
      ),
    );
  }
  layoutMenu();
  saveLayout();
};
const localDrafts = new Map();
let lastStats = 0;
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
  online = true;
  refreshPilot();
  const last = trail.at(-1);
  if (!last || Math.hypot(p.x - last.x, p.z - last.z, p.y - last.y) > 0.3) {
    trail.push(p);
    if (trail.length > 160) trail.shift();
  }
  if (Date.now() - lastStats < 400) return;
  lastStats = Date.now();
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
  setText("threat", "敵対 " + threats.length);
  byId("threat").className = threats.length ? "metric danger" : "metric";
  setText(
    "coords",
    v.dimension + " " + [p.x, p.y, p.z].map((n) => n.toFixed(1)).join(" / "),
  );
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
  pair(eq, "装備", v.equipment.filter(Boolean).join(" · ") || "なし");
  setText(
    "nearby",
    v.entities
      .slice(0, 5)
      .map(
        (e) =>
          e.name +
          " " +
          Math.round(Math.hypot(e.x - p.x, e.y - p.y, e.z - p.z)) +
          "m",
      )
      .join(" / ") || "周囲に対象なし",
  );
  const stock = clear("stock");
  for (const [name, n] of Object.entries(v.stock)) pair(stock, name, n);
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
    refreshPilot();
    setText("signal", "○ 観測中断");
    setText("threat", "前回の観測");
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
  const op = runtime.currentOperation?.kind;
  setText(
    "current",
    runtime.stopped
      ? "永続停止中"
      : op
        ? operationLabels[op] || op
        : runtime.thinking
          ? "判断中"
          : state.mode === "pause"
            ? "一時停止中"
            : "待機",
  );
  const task = state.jobs.find((j) => j.status === "working");
  const target = task ? task.title + " ・ " + task.phase : runtime.goal?.title;
  if (target && !runtime.stopped)
    byId("current").append(
      document.createTextNode(" / " + target.slice(0, 45)),
    );
  setText("budget", "LLM " + runtime.usage.requests + " 回");
  void update();
}
`;
