export const operator = String.raw`
const phaseNames = {
  support: "足場",
  base: "基礎",
  shell: "躯体",
  inside: "内装",
};
const phaseKeys = Object.keys(phaseNames);
const val = (id) => byId(id).value;
const put = (id, value) => (byId(id).value = value);
function elt(tag, text, cls) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function button(label, click) {
  const b = elt("button", label);
  b.type = "button";
  b.onclick = click;
  return b;
}
function clear(id) {
  const el = byId(id);
  el.replaceChildren();
  return el;
}
function pair(el, title, value) {
  const row = elt("div", undefined, "kv");
  row.append(elt("span", title), elt("b", value));
  el.append(row);
}
const label = (id) => byId(id).selectedOptions[0]?.textContent;
let revision = -1,
  online = false,
  live = null,
  canWrite = false,
  topic = "general",
  thread = null,
  timer,
  audio = null,
  alarm = 0,
  modeDirty = false,
  selected = null;
let state = {
  jobs: [],
  versions: [],
  zones: [],
  events: [],
  messages: [],
  locks: [],
  chests: [],
  mode: "auto",
};
const draft = new Map(),
  undo = [],
  route = [],
  fmt = (p) => [p.x, p.y, p.z].join(","),
  time = (t) =>
    new Date(t).toLocaleString("ja-JP", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
function hint(message) {
  setText("hint", message);
  clearTimeout(timer);
  timer = setTimeout(() => (byId("hint").textContent = ""), 4000);
}
async function api(url, command) {
  if (command && command.op !== "stop" && (!roomAt || Date.now() - roomAt > 5000))
    throw Error();
  if (command && (popup || (historyAt && command.op !== "stop"))) throw Error();
  const headers = new Headers();
  if (localAccess) headers.set("X-Companion-Dashboard", "1");
  if (bearerToken) headers.set("Authorization", "Bearer " + bearerToken);
  if (command) headers.set("Content-Type", "application/json");
  const t = bearerToken;
  const r = await fetch(url, {
    headers,
    cache: "no-store",
    redirect: "error",
    credentials: "omit",
    signal: command ? undefined : AbortSignal.timeout(5000),
    method: command ? "POST" : "GET",
    body: command
      ? JSON.stringify({
          request: crypto.randomUUID(),
          dimension: live?.dimension,
          command,
        })
      : undefined,
  });
  if (!r.ok || t !== bearerToken) throw Error();
  return r.json();
}
let roomAt = 0,
  positionAt = 0,
  roomBusy = false,
  posting = false,
  receiptId = null;
function freshPosition() {
  return online && Date.now() - positionAt < 3000;
}
function roomFresh() {
  return !!roomAt && Date.now() - roomAt <= 5000;
}
function syncCommands() {
  const stale = !roomFresh();
  const writable = canWrite && !stale && !historyAt;
  for (const b of document.querySelectorAll("[data-control],[data-move]")) {
    const stop = b.id === "stop" || b.id === "liveStop";
    b.disabled = stop ? !canWrite || !!popup : !writable;
  }
  refreshPilot();
  syncDestination();
  const reason = historyAt
    ? "再現中は下書きのみ"
    : !canWrite
      ? "閲覧専用"
      : stale
        ? "制御の再接続待ち"
        : !freshPosition() && byId("consult").checked
          ? "位置の再取得待ち"
          : roomBusy
            ? "相談中…"
            : "";
  const consult = byId("consult").checked;
  const effortChoice = byId("chatEffort");
  effortChoice.disabled = !consult || posting;
  const configured = lastRuntime?.usage?.requestedReasoningEffort;
  const level =
    configured && [...effortChoice.options].find((o) => o.value === configured);
  const caption = level ? "既定（" + level.textContent + "）" : "既定";
  if (effortChoice.options[0].textContent !== caption)
    effortChoice.options[0].textContent = caption;
  const status =
    (pendingView && writable ? "" : reason) ||
    (posting ? "送信中…" : chatReceipt);
  if (byId("postStatus").textContent !== status)
    byId("postStatus").textContent = status;
  byId("send").textContent = consult ? (thread ? "返信" : "送信") : "保存";
  byId("text").placeholder = consult
    ? thread
      ? "返信を入力"
      : "相談や依頼を入力"
    : "自分用のメモ。Botには送信しません";
  byId("resumeLive").hidden = !historyAt;
  byId("send").disabled = !!reason || posting;
  byId("consultLabel").textContent = byId("consult").checked
    ? "相談・依頼"
    : "記録のみ";
  for (const b of document.querySelectorAll("[data-answer-id]"))
    b.disabled = !writable || activeAnswers.has(Number(b.dataset.answerId));
  for (const id of ["mark", "save", "retreat", "enqueue", "urgent"])
    byId(id).disabled = !writable || !freshPosition();
}
byId("resumeLive").onclick = () => seek(0);
byId("consult").onchange = byId("text").oninput = () => {
  if (chatReceipt) chatReceipt = "";
  syncCommands();
};
let fetching = false,
  refreshPending = [];
async function update() {
  if (document.hidden || dashboard.hidden) return;
  if (fetching) {
    return new Promise((resolve) => refreshPending.push(resolve));
  }
  fetching = true;
  let received = false;
  try {
    const requestedVersion = Number(val("version"));
    const data = await api(
      "/api/room?since=" + revision + "&version=" + requestedVersion,
    );
    canWrite = !popup && data.enabled !== false;
    received = true;
    roomAt = Date.now();
    roomBusy = !!data.busy;
    if (!canWrite) {
      setText(
        "messages",
        "閲覧専用です。設定で操作を有効にすると相談・予約が使えます。",
      );
      return;
    }
    if (data.state) {
      state = data.state;
      refreshState();
      revision = data.revision;
      refreshPilot();
    }
    const el = clear("ledger");
    const p = data.preview;
    if (p && Number(val("version")) === requestedVersion) {
      el.append(
        elt(
          "strong",
          "設計 v" + val("version") + " ・ 現地一致 " + p.matched + "/" + p.total,
        ),
      );
      pair(
        el,
        "未読込 " + p.unknown + " ・ 要整地 " + p.conflicts,
        "足場 " + p.support,
      );
      for (const { stage, total, remaining } of p.phases)
        for (const [name, n] of Object.entries(total))
          pair(
            el,
            phaseNames[stage] + " ・ " + itemLabel(name),
            "残り " + (remaining[name] || 0) + " / " + n,
          );
      for (const [name, n] of Object.entries(p.craft))
        pair(el, "加工 " + itemLabel(name), n + " 回");
      for (const [name, n] of Object.entries(p.raw)) pair(el, "不足原料 " + itemLabel(name), n);
      if (p.smelts) pair(el, "精錬 " + p.smelts + " 回", "石炭換算 " + p.coal);
      if (p.tools.length) pair(el, "必要設備・道具", p.tools.map(itemLabel).join(" / "));
    }
    for (const a of data.allocations) {
      const job = state.jobs.find((j) => j.id === a.id);
      if (!job || !Object.keys(a.need).length) continue;
      el.append(elt("b", "#" + a.id + " " + job.title));
      for (const [item, count] of Object.entries(a.need))
        pair(
          el,
          itemLabel(item),
          "要 " +
            count +
            " 引当 " +
            (a.reserved[item] || 0) +
            " 不足 " +
            (a.short[item] || 0),
        );
      for (const [item, count] of Object.entries(a.ingredients))
        pair(el, "原料 " + itemLabel(item), count);
    }
    for (const c of state.chests)
      pair(
        el,
        "保管庫 #" + c.zone + " ・ " + time(c.at),
        Object.entries(c.stock)
          .map(([k, n]) => itemLabel(k) + " ×" + n)
          .join("、") || "空",
      );
    if (!el.children.length)
      el.append(
        elt(
          "p",
          "建築・調達の登録後に、所持品からの引当を表示します。保管庫は最終確認時点の記録です。",
          "muted",
        ),
      );
  } catch {
    if (!received) roomAt = 0;
    setText("current", received ? "制御画面の更新失敗" : "制御状態を再取得中");
  } finally {
    fetching = false;
    syncCommands();
    if (refreshPending.length) {
      const waiting = refreshPending.splice(0);
      void update().finally(() => waiting.forEach((done) => done()));
    }
  }
}
async function send(command) {
  if (!canWrite) {
    hint("閲覧専用です");
    return false;
  }
  if (command.op !== "stop" && !roomFresh()) {
    hint("制御の再接続を待っています");
    return false;
  }
  try {
    const result = await api("/api/control", command);
    if (command.op === "add") {
      receiptId = result.jobId;
      setText("receipt", "受付済み ・ 現地結果は未確認");
    }
    if (byId("composer").hidden || !["post","message"].includes(command.op)) hint("受け付けました");
    await update();
    return true;
  } catch {
    if (command.op === "add") {
      receiptId = null;
      setText("receipt", "受付を確認できません。再送前にミッションを確認してください");
    }
    if (byId("composer").hidden || !["post","message"].includes(command.op)) hint(command.op==="arrange"?"変更できません。入力、循環する指定、作業の状態を確認してください":"操作を確認できません。入力・接続・停止状態を確認してください");
    return false;
  }
}
function readPoint(id) {
  if (!/^\s*-?\d+(?:\s*[,、]\s*|\s+)-?\d+(?:\s*[,、]\s*|\s+)-?\d+\s*$/.test(val(id)))
    return null;
  const xyz = val(id)
    .trim()
    .split(/[,、\s]+/)
    .map(Number);
  if (xyz.length !== 3 || !xyz.every(Number.isSafeInteger)) return null;
  const [x, y, z] = xyz;
  return { x, y, z };
}
function destination(kind) {
  const a = readPoint("a");
  return a && kind === "look" && selected && ["point", "route"].includes(val("pick"))
    ? selected
    : a;
}
function syncDestination() {
  const move = destination("move"),
    look = destination("look"),
    editing = ["add", "delete"].includes(val("pick"));
  const ok =
    canWrite && freshPosition() && roomAt && Date.now() - roomAt <= 5000 && !historyAt;
  const source = selected ? "選択 " + fmt(selected) + "  " : "";
  setText(
    "targetName",
    editing
      ? "設計のみ ・ " + draft.size + " ブロック"
      : move
        ? source + "移動 " + fmt(move) + "  注視 " + fmt(look)
        : "3Dまたは地図で選択",
  );
  for (const id of ["go", "look", "go3", "look3"]) {
    const b = byId(id),
      target = id.startsWith("go") ? move : look;
    b.disabled = !ok || editing || !target;
    const title = id.startsWith("go") ? "割込移動" : "割込注視";
    b.textContent =
      title +
      ((id === "go" || id === "look") && target && !editing ? " " + fmt(target) : "");
    b.title = "即時割り込み・優先100" + (target ? " ／ " + fmt(target) : "");
  }
  byId("editStatus").hidden = !editing && val("pick") !== "area";
  byId("editStatus").textContent =
    (val("version") ? "v" + val("version") : "下書き") +
    "  " +
    label("pick") +
    "  " +
    val("block") +
    "  Y " +
    (val("layer") || "自動") +
    "  " +
    draft.size +
    "個 ・ " +
    [val("a"), val("b")].filter(Boolean).join(" → ");
}
let placeName = "",
  mapOrder = false;
const stops = [];
function orderMode(kind = val("action")) {
  if (["dig", "clear", "timber"].includes(kind)) return "area";
  if (kind === "patrol") return "route";
  if (["move", "look", "explore", "farm"].includes(kind)) return "point";
  return "";
}
function nearbyPlace(p) {
  if (!live) return fmt(p);
  const x = p.x - Math.floor(live.position.x),
    z = p.z - Math.floor(live.position.z),
    y = p.y - Math.floor(live.position.y);
  const direction = ["東", "南東", "南", "南西", "西", "北西", "北", "北東"][
    (Math.round((Math.atan2(z, x) * 4) / Math.PI) + 8) % 8
  ];
  return (
    (x || z
      ? direction + "へ" + Math.round(Math.hypot(x, z)) + "ブロック"
      : "足元") + (y ? "・" + Math.abs(y) + "段" + (y > 0 ? "上" : "下") : "")
  );
}
function placeChoices() {
  const mode = orderMode();
  const choices = new Map();
  if (!live || !mode || val("action") === "farm") return choices;
  if (mode !== "area") {
    const p = live.position;
    choices.set("here", {
      name: "Botの現在地",
      a: { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) },
    });
    for (const [id, name] of Object.entries({
      home: "本拠点",
      bed: "ベッド",
      spawn: "初期スポーン",
      respawn: "前回の復帰位置",
    })) {
      const a = live.landmarks?.[id];
      if (a) choices.set(id, { name, a });
    }
  }
  for (const z of state.zones) {
    if (z.dimension !== live.dimension) continue;
    const type =
      mode === "area"
        ? z.kind === "source"
          ? "採取範囲"
          : null
        : { supply: "供給保管庫", facility: "作業台", retreat: "退避地点" }[
            z.kind
          ];
    if (type)
      choices.set("zone" + z.id, {
        name: type + " #" + z.id,
        a: z.a,
        b: mode === "area" ? z.b : null,
      });
  }
  return choices;
}
function updatePlaces() {
  const select = byId("place"),
    choices = placeChoices();
  select.hidden = !choices.size;
  const keys = JSON.stringify([...choices].map(([id, p]) => [id, p.name]));
  if (select.dataset.keys === keys) return;
  select.dataset.keys = keys;
  select.replaceChildren(
    new Option(orderMode() === "area" ? "登録した範囲" : "目印を選ぶ", ""),
  );
  for (const [id, p] of choices) select.add(new Option(p.name, id));
}
function setOrderMode(mode) {
  put("pick", mode);
  put("aimMode", mode);
  byId("pick").onchange();
}
byId("place").onchange = () => {
  const choice = placeChoices().get(val("place"));
  put("place", "");
  if (!choice) return;
  if (!freshPosition() || historyAt)
    return hint("最新の位置情報をお待ちください");
  setOrderMode(orderMode());
  placeName = choice.name + "（選択時）";
  put("a", fmt(choice.a));
  if (choice.b) put("b", fmt(choice.b));
  if (orderMode() === "route") {
    route.push(choice.a);
    stops.push(placeName);
  }
  refreshOrder();
};
byId("resetPlace").onclick = () => setOrderMode(orderMode());
byId("undoPoint").onclick = () => {
  route.pop();
  stops.pop();
  setOrderMode("route");
};
byId("chooseMap").onclick = () => {
  if (val("pick") !== orderMode()) setOrderMode(orderMode());
  mapOrder = true;
  refreshOrder();
  reveal("scene");
  byId("canvas").focus();
  byId("canvas").scrollIntoView({ block: "center" });
};
byId("backToOrder").onclick = () => {
  mapOrder = false;
  refreshOrder();
  reveal("orders");
  byId("chooseMap").focus();
};
function showPlace(i) {
  updatePlaces();
  const mode = orderMode(),
    patrol = mode === "route",
    area = mode === "area";
  byId("where").hidden = !mode && val("pick") !== "area";
  byId("manualPoint").hidden = patrol;
  byId("chooseMap").hidden = !mode;
  byId("routeTools").hidden = !patrol || !route.length;
  byId("resetPlace").hidden = !mode || patrol || (!val("a") && !val("b"));
  setText(
    "route",
    patrol
      ? stops.map((name, index) => index + 1 + ". " + name).join(" → ")
      : "",
  );
  const p = area ? i.a : i.target;
  const guidance =
    i.kind === "look"
      ? "見る場所を選んでください"
      : patrol
        ? "巡回する順に2か所以上選択"
        : area
          ? "対象を1つ、または範囲の両端を選択"
          : i.kind === "farm"
            ? "近くの土を自動で探します"
            : "行き先を選んでください";
  const detail = patrol
    ? route.length
      ? "巡回点 " + route.length + "か所"
      : ""
    : p
      ? (placeName || "指定地点") + " ・ " + nearbyPlace(p)
      : "";
  const size =
    area && p
      ? ["x", "z", "y"]
          .map((axis) => Math.abs(p[axis] - i.b[axis]) + 1)
          .join(" × ") + " ブロック"
      : "";
  const text = detail ? detail + (size ? " ・ " + size : "") : guidance;
  setText("placeText", mode ? text : "登録・設計の範囲");
  byId("mapOrder").hidden = !mapOrder || !mode;
  if (mapOrder)
    setText(
      "mapHelp",
      label("action") +
        " ・ " +
        (area && val("a") && !val("b")
          ? "1つ選択済み。範囲を広げるには反対側を選択"
          : i.kind === "farm" && !p
            ? "土を選択"
            : text),
    );
  return detail;
}
function selectCell(c, ghost) {
  const { x, y, z } = c,
    base = { x, y, z };
  if (ghost && !["add", "delete"].includes(val("pick"))) {
    return hint("設計の重ね表示を外して現地を選択してください");
  }
  selected = base;
  setText("cursor", fmt(base) + " " + itemLabel(c.name || c.item));
  const action = val("pick");
  if (action === "add" || action === "delete") {
    const p = {
      x,
      z,
      y:
        val("layer") === ""
          ? y + (action === "delete" ? 0 : 1)
          : Number(val("layer")),
    };
    mutate(() => paint(p, action === "delete"));
    syncDestination();
    hint(
      "設計のみ ・ " +
        fmt(p) +
        " " +
        label("pick") +
        " ／ " +
        draft.size +
        "個",
    );
    return;
  }
  placeName = viewLabel(c.name || c.item) || "地図の地点";
  if (action === "area") {
    if (val("b") || !val("a")) {
      put("a", fmt(base));
      put("b", "");
    } else {
      put("b", fmt(base));
      placeName = "選択範囲";
    }
  } else {
    const dest = { x, z, y: y + 1 };
    put("a", fmt(dest));
    put("b", "");
    if (action === "route") {
      route.push(dest);
      stops.push(placeName + " ・ " + nearbyPlace(dest));
      put("action", "patrol");
    }
  }
  refreshOrder();
  dirty = true;
}
byId("pick").onchange = () => {
  mapOrder = false;
  placeName = "";
  selected = null;
  setText("cursor", "地形を選択");
  put("a", "");
  put("b", "");
  refreshOrder();
  dirty = true;
};
byId("clearRoute").onclick = () => {
  stops.length = 0;
  route.length = 0;
  byId("route").textContent = "";
  refreshOrder();
};
function schedule() {
  const when = val("when"),
    v = val("condition");
  switch (when) {
    case "at":
      return { when, time: Date.parse(v) };
    case "game":
      return { when, tick: Number(v) };
    case "after":
      return { when, id: Number(v) };
    case "stock":
      return { when, item: val("item"), count: Number(val("amount")) };
    case "event":
      return { when, event: val("event") };
    case "repeat":
    case "theme":
      return { when, seconds: Number(v) };
    default:
      return { when };
  }
}
byId("when").onchange = () => {
  const s = val("when"),
    f = byId("condition");
  f.hidden = ["now", "stock", "event"].includes(s);
  byId("event").hidden = s !== "event";
  f.type = s === "at" ? "datetime-local" : "number";
  f.value = "";
  f.placeholder = { game: "tick 0–23999", after: "先行番号" }[s] || "秒数 15以上";
  refreshOrder();
};
function intent() {
  const kind = val("action"),
    a = readPoint("a"),
    b = readPoint("b"),
    item = val("item");
  switch (kind) {
    case "farm":
      return {
        kind,
        crop: val("crop"),
        target: a && selected && val("pick") === "point" ? selected : a,
        count: Number(val("plants")),
        finish: val("finishCrop"),
        store:
          ["harvest", "replant"].includes(val("finishCrop")) &&
          byId("storeCrop").checked,
      };
    case "build":
      return { kind, version: Number(val("version")) };
    case "supply":
      return { kind, item, count: Number(val("amount")) };
    case "equip":
      return { kind, item, slot: val("slot") };
    case "patrol":
      return { kind, route };
    case "clear":
    case "dig":
    case "timber": {
      const start = selected && val("pick") === "point" ? selected : a;
      return { kind, a: start, b: b || start };
    }
    default:
      return { kind, target: destination(kind) };
  }
}
const deadline = () => (val("deadline") ? Date.parse(val("deadline")) : null);
function refreshOrder() {
  const i = intent(),
    k = i.kind,
    area = "a" in i,
    stock = val("when") === "stock";
  const fields = {
    farmOptions: k === "farm",
    a: area || "target" in i || val("pick") === "area",
    b: area || val("pick") === "area",
    item: stock || "item" in i,
    amount: stock || k === "supply",
    slot: k === "equip",
    route: k === "patrol",
    clearRoute: k === "patrol",
  };
  for (const [id, shown] of Object.entries(fields)) byId(id).hidden = !shown;

  byId("storeCrop").disabled = !["harvest", "replant"].includes(i.finish);
  const pending =
    (k !== "farm" && "target" in i && !i.target) ||
    (area && !i.a) ||
    ("item" in i && !i.item) ||
    (k === "build" && !i.version) ||
    (k === "patrol" && route.length < 2);
  const detail = showPlace(i);
  const summary = pending
    ? {
        build: "建築で版を保存",
        patrol: "巡回点を2か所以上",
        supply: "品目・個数を指定",
        equip: "装備を指定",
      }[k] || "地点を指定"
    : detail
      ? k === "farm"
        ? actionText(i).replace(fmt(i.target), placeName || "指定地点")
        : label("action") +
          " ・ " +
          (k === "patrol" ? detail : placeName || "指定地点")
      : actionText(i);
  setText(
    "previewOrder",
    [
      summary,
      byId("condition").hidden || val("condition")
        ? scheduleText(schedule())
        : label("when") + "を指定",
      deadline() ? "期限 " + time(deadline()) : "期限なし",
      val("goal"),
    ]
      .filter(Boolean)
      .join(" ・ "),
  );
  syncDestination();
}
for (const id of [
  "action",
  "plants",
  "finishCrop",
  "crop",
  "storeCrop",
  "when",
  "condition",
  "event",
  "item",
  "amount",
  "slot",
  "goal",
  "deadline",
  "version",
  "block",
  "layer",
  "a",
  "b",
])
  byId(id).addEventListener("input", () => {
    if (id === "a" || id === "b") {
      if (id === "a") selected = null;
      placeName = "";
    }
    if (id === "action") {
      mapOrder = false;
      const mode = orderMode();
      if (
        mode &&
        mode !== val("pick") &&
        !["add", "delete"].includes(val("pick"))
      ) {
        const cell = selected;
        setOrderMode(mode);
        if (cell && mode !== "route") selectCell(cell, false);
      }
    }
    setText("orderError", "");
    refreshOrder();
  });
function invalidOrder(id, msg) {
  setText("orderError", msg);
  hint(msg);
  if (id === "a" && !val("a")) return byId("chooseMap").focus();
  const details = byId(id).closest("details");
  if (details) details.open = true;
  if (!byId(id).hidden) byId(id).focus();
}
async function add(i, urgent = false, quick = false) {
  byId("orderError").textContent = "";
  if (!freshPosition()) return hint("最新の位置情報をお待ちください");
  if (!quick) {
    if (
      (i.kind === "supply" ||
        i.kind === "equip" ||
        (!urgent && val("when") === "stock")) &&
      !val("item").trim()
    )
      return invalidOrder("item", "アイテム ID を入力してください");
    if (!byId("amount").hidden && (!val("amount") || !byId("amount").checkValidity()))
      return invalidOrder("amount", "個数は1〜1024の整数です");
    if (i.kind === "patrol" && route.length < 2)
      return invalidOrder("action", "巡回点は2か所以上必要です");
    if ("a" in i && val("b") && !readPoint("b"))
      return invalidOrder("b", "終点Bは整数3つで指定してください");
    if (!urgent && !byId("condition").hidden && !val("condition"))
      return invalidOrder("condition", "実行条件を入力してください");
    if (!urgent && (!val("priority") || !byId("priority").checkValidity()))
      return invalidOrder("priority", "優先度は0〜100で指定してください");
  }
  if (i.kind === "build" && !i.version) return hint("先に設計を版保存してください");
  if(i.kind==="farm" && (!i.count || !byId("plants").checkValidity())) return invalidOrder("plants","株数は1〜64の整数です");
  if(i.kind==="farm" && val("a").trim() && !i.target) return invalidOrder("a","土の位置は整数3つで指定してください");
  if (i.kind!=="farm" && "target" in i && !i.target)
    return invalidOrder("a", "地図か目印から場所を選んでください");
  if (["dig", "clear", "timber"].includes(i.kind) && !i.a)
    return invalidOrder("a", "対象範囲を選択してください");
  const plan = {
    intent: i,
    priority: urgent ? 100 : Number(val("priority")),
    title: quick
      ? { move: "地点へ移動", control: "手動操作", look: "注視" }[i.kind]
      : val("title").trim() || label("action"),
    schedule: urgent ? { when: "now" } : schedule(),
    goal: quick ? "" : val("goal"),
    deadline: quick ? null : deadline(),
  };
  await send({ op: "add", plan, urgent });
}
byId("enqueue").onclick = () => add(intent());
byId("urgent").onclick = () => add(intent(), true);
byId("go").onclick = () =>
  add({ kind: "move", target: destination("move") }, true, true);
byId("look").onclick = () =>
  add({ kind: "look", target: destination("look") }, true, true);
for (const b of document.querySelectorAll("[data-move]"))
  b.onclick = () => add({ kind: "control", key: b.dataset.move }, true, true);
byId("mark").onclick = () => {
  const kind = val("zoneType"),
    single = ["supply", "facility", "noUse"].includes(kind);
  const a =
    single && selected && val("a") === fmt({ ...selected, y: selected.y + 1 })
      ? selected
      : readPoint("a");
  if (!a) return hint("地図で登録する場所を選択してください");
  if (
    kind === "source" &&
    !confirm("対象範囲のブロックを資材として採取できるようにしますか？")
  )
    return;
  void send({
    op: "zone",
    zone: {
      kind,
      a,
      b: single || kind === "retreat" ? a : readPoint("b") || a,
    },
  });
};
for (const [key, name] of Object.entries({
  dig: "掘削",
  place: "設置",
  use: "使用",
  equip: "装備",
  craft: "加工",
  open_window: "保管庫",
  attack: "攻撃",
  move_to: "移動",
  control: "手動",
})) {
  const l = elt("label", name),
    check = elt("input");
  check.type = "checkbox";
  check.value = key;
  l.prepend(check);
  byId("locks").append(l);
}
byId("mode").onchange = byId("locks").onchange = () => (modeDirty = true);
async function policy(mode, locks) {
  modeDirty = false;
  await send({ op: "mode", mode, locks });
}
byId("policy").onclick = () =>
  policy(
    val("mode"),
    [...byId("locks").querySelectorAll("input:checked")].map((b) => b.value),
  );
byId("pause").onclick = () =>
  policy(state.mode === "pause" ? "queue" : "pause", state.locks);
byId("resume").onclick = () => {
  if (confirm("永続停止を解除し、現在の運転モードで再開しますか？"))
    void send({ op: "resume" });
};
for (const op of ["stop", "seen", "retreat"]) byId(op).onclick = () => send({ op });
function paint(p, remove) {
  if (remove) draft.delete(fmt(p));
  else draft.set(fmt(p), { ...p, item: val("block").trim(), stage: val("stage") });
}
function mutate(fn) {
  const prior = [...draft.values()];
  try {
    fn();
    if (draft.size > 4096) throw Error();
    undo.push(prior);
    if (undo.length > 40) undo.shift();
    put("version", "");
    dirty = true;
    bill();
  } catch {
    loadCells(prior);
    hint("範囲と移動量を確認してください。上限は4096個です");
  }
}
function bounds() {
  const a = readPoint("a"),
    b = readPoint("b") || a;
  if (!a) throw Error();
  const lo = {},
    hi = {};
  let size = 1;
  for (const k of ["x", "y", "z"]) {
    lo[k] = Math.min(a[k], b[k]);
    hi[k] = Math.max(a[k], b[k]);
    size *= hi[k] - lo[k] + 1;
  }
  if (size > 4096) throw Error();
  return { lo, hi };
}
for (const id of ["fill", "erase"])
  byId(id).onclick = () =>
    mutate(() => {
      const { lo, hi } = bounds();
      for (let x = lo.x; x <= hi.x; x++)
        for (let y = lo.y; y <= hi.y; y++)
          for (let z = lo.z; z <= hi.z; z++) paint({ x, y, z }, id === "erase");
    });
for (const id of ["shift", "clone", "rotate"])
  byId(id).onclick = () =>
    mutate(() => {
      const delta = readPoint("offset");
      let cells = [...draft.values()];
      if (byId("part").checked) {
        const { lo, hi } = bounds();
        cells = cells.filter((c) =>
          ["x", "y", "z"].every((k) => c[k] >= lo[k] && c[k] <= hi[k]),
        );
      }
      if (!cells.length) throw Error();
      const x = Math.min(...cells.map((c) => c.x)),
        z = Math.min(...cells.map((c) => c.z)),
        last = Math.max(...cells.map((c) => c.z));
      if (id !== "clone") for (const c of cells) draft.delete(fmt(c));
      for (const c of cells) {
        const p =
          id === "rotate"
            ? { ...c, x: x + last - c.z, z: z + c.x - x }
            : { ...c, x: c.x + delta.x, y: c.y + delta.y, z: c.z + delta.z };
        draft.set(fmt(p), p);
      }
    });
function loadCells(cells) {
  draft.clear();
  for (const p of cells) draft.set(fmt(p), p);
  dirty = true;
  bill();
}
byId("undo").onclick = () => {
  if (undo.length) {
    put("version", "");
    loadCells(undo.pop());
  }
};
byId("newPlan").onclick = () => mutate(() => draft.clear());
byId("save").onclick = async () => {
  if (!draft.size) return hint("地図のブロック追加または範囲指定で設計してください");
  const cells = [...draft.values()],
    title = val("project").trim(),
    dimension = live?.dimension;
  if (await send({ op: "save", design: { title, cells } })) {
    if (
      dimension !== live?.dimension ||
      val("project").trim() !== title ||
      cells.length !== draft.size ||
      cells.some((c) => draft.get(fmt(c)) !== c)
    )
      return;
    const v = state.versions.find(
      (v) =>
        v.dimension === dimension &&
        v.design.title === title &&
        v.design.cells.length === cells.length &&
        v.design.cells.every((c) => {
          const match = draft.get(fmt(c));
          return match && match.stage === c.stage && match.item === c.item;
        }),
    );
    if (v) {
      put("version", v.id);
      bill();
    }
  }
};
byId("discard").onclick = async () => {
  const id = Number(val("version"));
  if (!id) return hint("対象の版を選択してください");
  if (
    !confirm(
      "設計 v" +
        id +
        " を削除しますか？ 未完了の作業や提案に必要な版は削除できません。",
    )
  )
    return;
  if (await send({ op: "discard", id })) {
    put("version", "");
    bill();
  }
};
byId("version").onchange = () => {
  const v = state.versions.find((v) => v.id === Number(val("version")));
  if (!v) return;
  if (v.dimension !== live?.dimension) {
    put("version", "");
    return hint("この設計の対象は " + v.dimension + " です");
  }
  undo.push([...draft.values()]);
  put("project", v.design.title);
  loadCells(v.design.cells);
};
byId("build").onclick = () => {
  if (!val("version")) return hint("施工対象を版保存してください");
  put("title", val("project"));
  put("action", "build");
  refreshOrder();
  reveal("orders");
  hint("実行条件を選び、登録してください");
};
for (const id of ["ghost", "step", "layer", "a", "b"])
  byId(id).oninput = () => {
    dirty = true;
    bill();
  };
function bill() {
  syncDestination();
  const el = clear("bill"),
    counts = Object.create(null),
    phases = phaseKeys.slice(0, Number(val("step"))),
    prior = state.versions.find(
      (v) =>
        v.dimension === live?.dimension &&
        v.design.title === val("project") &&
        v.id !== Number(val("version")) &&
        (!val("version") || v.id < Number(val("version"))),
    );
  for (const c of draft.values())
    if (phases.includes(c.stage)) counts[c.item] = (counts[c.item] || 0) + 1;
  const old = new Map((prior?.design.cells || []).map((c) => [fmt(c), c.item]));
  let changed = 0;
  for (const [id, c] of draft) {
    if (old.get(id) !== c.item) changed++;
    old.delete(id);
  }
  el.append(
    elt(
      "div",
      draft.size +
        " ブロック ・ 工程 " +
        val("step") +
        "/4 ・ " +
        (phases.length ? phaseNames[phases.at(-1)] + "まで" : "着工前") +
        (prior ? " ・ v" + prior.id + "との差 " + (changed + old.size) : ""),
    ),
  );
  for (const [k, n] of Object.entries(counts))
    pair(el, k, "要 " + n + " / 所持 " + (live?.stock[k] || 0));
}
function reveal(id) {
  byId(id).hidden = false;
  if (!historyAt) saveLayout();
  byId(id).scrollIntoView({ block: "nearest" });
  layoutMenu();
}
function showJournal() {
  const el = clear("events"),
    all = state.events.filter((e) => !byId("recap").checked || e.at > state.seen);
  setText(
    "summary",
    all.length + " 件 ・ 未読 " + state.messages.filter((m) => !m.read).length,
  );
  if (!all.length) el.append(elt("small", "該当する記録はありません"));
  for (const e of all) pair(el, time(e.at), e.text);
}
byId("recap").onchange = showJournal;
const topics = {
  general: "全般",
  design: "建築",
  explore: "探索",
  supply: "資材",
  mission: "作業",
  question: "質問履歴",
  urgent: "緊急",
};
function actionText(i) {
  if(i.kind==="sleep")return "就寝 ・ 夜または雷雨に空きベッドを確認";
  if(i.kind==="farm")return ({wheat:"小麦",carrots:"ニンジン",potatoes:"ジャガイモ",beetroots:"ビートルート"})[i.crop]+" "+i.count+"株 ・ "+({mature:"成熟",sow:"播種",harvest:"収穫",replant:"収穫と再植付け"})[i.finish]+(i.store?"・保管":"")+" ・ "+(i.target?fmt(i.target):"自動選地");
  const title = {
    move: "移動",
    look: "注視",
    patrol: "巡回",
    explore: "探索",
    equip: "装備",
    build: "施工",
    supply: "調達",
    clear: "整地",
    dig: "掘削",
    timber: "伐採",
    control: "手動",
  }[i.kind];
  return (
    title +
    " ・ " +
    (i.target
      ? fmt(i.target)
      : i.route
        ? i.route.map(fmt).join(" → ")
        : i.a
          ? fmt(i.a) + " → " + fmt(i.b)
          : i.version
            ? "設計 v" + i.version
            : i.item
              ? i.item + " " + (i.slot || "×" + i.count)
              : i.key)
  );
}
function scheduleText(s) {
  switch (s.when) {
    case "after":
      return "先行 #" + s.id + " の完了後";
    case "at":
      return time(s.time);
    case "stock":
      return s.item + " " + s.count + " 個以上";
    case "game":
      return "ゲーム時刻 " + s.tick;
    case "event":
      return { away: "不在", return: "在席", rain: "雨", lowHealth: "低体力" }[s.event];
    case "repeat":
    case "theme":
      return (s.when === "theme" ? "継続" : "反復") + " " + s.seconds + " 秒間隔";
    default:
      return "即時";
  }
}
let pendingView = false,
  replyId = null,
  chatReceipt = "",
  lastView = "",
  chatSignature;
const inbox = byId("inbox");
const chatDrafts = new Map();
function draftKey() {
  return thread ? "reply:" + thread : topic;
}
function changeConversation(nextTopic, target = null) {
  const key = draftKey();
  if (val("text"))
    chatDrafts.set(key, {
      text: val("text"),
      consult: byId("consult").checked,
      important: byId("important").checked,
    });
  else chatDrafts.delete(key);
  topic = nextTopic;
  thread = target ? target.thread || target.id : null;
  replyId = target?.id ?? null;
  const saved = chatDrafts.get(draftKey());
  put("text", saved?.text || "");
  byId("consult").checked = saved?.consult ?? true;
  byId("important").checked = saved?.important ?? false;
  chatReceipt = "";
  showPending(false);
}
function toLatest() {
  inbox.scrollTop = inbox.scrollHeight;
  byId("latestChat").hidden = true;
}
inbox.onscroll = () => {
  byId("latestChat").hidden =
    pendingView ||
    inbox.scrollHeight - inbox.clientHeight - inbox.scrollTop < 24;
};
byId("latestChat").onclick = () => {
  toLatest();
  inbox.focus();
};
function compose(open) {
  const panel = byId("composer"),
    tab = byId("chatToggle");
  panel.hidden = !open;
  tab.setAttribute("aria-expanded", String(open));
  tab.textContent = open ? "チャット ▾" : "チャット ▴";
  if (open && !pendingView && byId("latestChat").hidden) toLatest();
  (open ? byId(pendingView ? "pendingView" : "text") : tab).focus({
    preventScroll: true,
  });
}
byId("chatToggle").onclick = () => compose(byId("composer").hidden);
byId("compose").onclick = () => {
  showPending(false);
  compose(true);
};
byId("closeChat").onclick = () => compose(false);
byId("composer").onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Escape") compose(false);
  if (
    e.key === "Enter" &&
    (e.metaKey || e.ctrlKey) &&
    e.target === byId("text")
  ) {
    e.preventDefault();
    byId("send").click();
  }
};
for (const [id, n] of Object.entries(topics))
  byId("toTopic").add(new Option(n, id));
byId("toTopic").onchange = () => changeConversation(val("toTopic"));
function speaker(m) {
  if (m.channel === "note") return "自分のメモ";
  return (
    (m.channel === "game" ? "ゲーム内 " : "") +
    { owner: "自分", bot: "Companion", system: "システム" }[m.from]
  );
}
function conversationRow(m, j) {
  const row = elt(
    "article",
    undefined,
    "chatLine " + (m.from === "owner" ? "self" : m.from),
  );
  row.dataset.message = m.id;
  const who = elt("div", undefined, "who");
  who.append(elt("b", speaker(m)), elt("span", time(m.at).slice(0, -3)));
  if (m.important && !m.job) who.append(elt("span", "重要", "warn"));
  if (!m.read) who.append(elt("span", "未読", "warn"));
  if (m.resolved) who.append(elt("span", "対応済み"));
  row.append(who, elt("p", questionText(m), "bubble"));
  if (j)
    row.insertBefore(
      elt("p", "作業 #" + j.id + " " + j.title, "contextLabel"),
      row.lastChild,
    );
  if (m.proposal)
    row.append(elt("p", m.proposalDimension + " / " + actionText(m.proposal)));
  const actions = elt("div", undefined, "chatActions");
  row.append(actions);
  return { row, actions };
}
// Topic is an archive filter. Only an outstanding decision belongs in the inbox.
function pendingGroups(current = pendingQuestions()) {
  const jobs = new Set(
    state.jobs.filter((j) => j.status === "waiting").map((j) => j.id),
  );
  const groups = { work: [], proposal: [], question: [] };
  for (const m of state.messages) {
    if (m.resolved || m.from === "owner" || m.channel === "note") continue;
    if (m.job && m.topic === "question") {
      if (jobs.has(m.job) && current.get(m.job) === m) groups.work.push(m);
    } else if (m.proposal) groups.proposal.push(m);
    else if (m.draft && m.channel !== "game") groups.question.push(m);
  }
  return groups;
}
// Link only by persisted job or conversation id, never by similar wording.
function conversationOrigin(m, origins) {
  const root = origins.get(m.thread || m.id);
  if (!root || (root.channel ?? "dashboard") !== (m.channel ?? "dashboard"))
    return;
  return root;
}
const expandedRequests = new Map();
function pendingByRequest(fragment, groups, current, origins) {
  const jobs = new Map(state.jobs.map((j) => [j.id, j]));
  const labels = {
    waiting: "停止中",
    queued: "実行待ち",
    working: "実行中",
    paused: "保留中",
    done: "完了済み",
    cancelled: "取消済み",
  };
  const requests = new Map();
  for (const m of [...groups.work, ...groups.proposal, ...groups.question]) {
    const root = conversationOrigin(m, origins);
    const jobId = m.job || root?.job;
    const job = jobs.get(jobId);
    const key = jobId
      ? "job-" + jobId
      : "thread-" + (m.channel ?? "dashboard") + "-" + (m.thread || m.id);
    if (!requests.has(key)) requests.set(key, { job, jobId, root, items: [] });
    requests.get(key).items.push(m);
  }
  if (!requests.size) {
    fragment.append(elt("p", "確認待ちはありません。", "muted"));
    return;
  }
  fragment.append(
    elt(
      "p",
      "依頼・会話 " +
        requests.size +
        "件\u3000／\u3000再開待ちの作業 " +
        groups.work.length +
        "件",
      "waitGroup",
    ),
  );
  let first = true;
  for (const [key, { job, jobId, root, items }] of requests) {
    const box = elt("details", undefined, "requestGroup");
    box.dataset.request = key;
    box.open = expandedRequests.get(key) ?? (requests.size <= 3 || first);
    first = false;
    box.ontoggle = () => {
      if (box.isConnected) expandedRequests.set(key, box.open);
    };
    const summary = elt("summary");
    const title = jobId
      ? "作業 #" + jobId + "\u3000" + (job?.title || "作業記録なし")
      : root?.from === "owner"
        ? "相談\u3000" + root.text
        : root
          ? "会話 #" + root.id + "\u3000" + root.text
          : "元の会話なし\u3000#" + (items[0].thread || items[0].id);
    const heading = elt("strong", title);
    heading.title = title;
    const counts = new Map();
    for (const m of items) {
      const type = m.job ? "作業確認" : m.proposal ? "提案" : "質問";
      counts.set(type, (counts.get(type) || 0) + 1);
    }
    const info = [...counts].map(([type, n]) => type + " " + n);
    if (job) info.unshift(labels[job.status]);
    else if (root?.from === "owner") info.unshift("#" + root.id);
    summary.append(heading, elt("span", info.join(" ・ ")));
    box.append(summary);
    for (const m of items) {
      const row = messageEntry(m, true, current);
      const origin = conversationOrigin(m, origins);
      if (m.job) row.querySelector("p.contextLabel")?.remove();
      if (origin && m.thread) {
        const prompt = state.messages.find(
          (x) =>
            x.from === "owner" &&
            x.id < m.id &&
            (x.channel ?? "dashboard") === (m.channel ?? "dashboard") &&
            (x.id === origin.id || x.thread === origin.id),
        );
        if (prompt && (jobId || prompt.id !== origin.id)) {
          row.insertBefore(
            elt("p", "相談\u3000" + prompt.text, "promptContext"),
            row.querySelector(".bubble"),
          );
        }
        if (origin.job && origin.resolved)
          row
            .querySelector(".who")
            .append(elt("span", "元の確認 #" + origin.id + " は対応済み"));
      }
      box.append(row);
    }
    fragment.append(box);
  }
}
function showPending(on) {
  if(pendingView!==on)chatReceipt="";
  pendingView = on;
  byId("talkView").setAttribute("aria-pressed", String(!on));
  byId("pendingView").setAttribute("aria-pressed", String(on));
  byId("chatInput").hidden = on;
  byId("toTopic").hidden = on;
  inbox.setAttribute("aria-label", on ? "確認待ちの一覧" : "会話の履歴");
  messages();
  syncCommands();
}
byId("pendingView").onclick = () => showPending(true);
byId("talkView").onclick = () => showPending(false);
const activeAnswers = new Set();
async function answerMessage(m, j, action) {
  if (activeAnswers.has(m.id) || historyAt || !roomFresh() || !canWrite) return;
  const item = state.messages.find((x) => x.id === m.id);
  if (!item || item.resolved) return;
  if (
    j &&
    (pendingQuestions().get(j.id) !== item ||
      !state.jobs.some((x) => x.id === j.id && x.status === "waiting"))
  )
    return;
  if (
    j &&
    action === "reject" &&
    !confirm("作業 #" + j.id + "「" + j.title + "」を取り消しますか？")
  )
    return;
  const target = j ? "作業 #" + j.id : "確認 #" + m.id;
  activeAnswers.add(m.id);
  chatReceipt = target + " の受付を確認中…";
  syncCommands();
  try {
    const ok = await send({ op: "message", id: m.id, action });
    const updated = state.messages.find((x) => x.id === m.id);
    const job = j && state.jobs.find((x) => x.id === j.id);
    const status = {
      queued: "再開を受け付けました",
      working: "再開を受け付けました",
      waiting: "新しい確認があります",
      done: "完了",
      cancelled: "取り消しました",
      paused: "保留",
    };
    chatReceipt =
      target +
      " ・ " +
      (!ok
        ? "受付を確認できません。最新の状態を確認してください。"
        : !updated?.resolved
          ? updated?.recheckedAt && updated.recheckedAt !== m.recheckedAt
            ? "材料不足が続いています"
            : "受付済み。判定を確認中です"
          : job
            ? status[job.status]
            : action === "accept"
              ? "提案を承認しました"
              : "確認を閉じました");
  } finally {
    activeAnswers.delete(m.id);
    syncCommands();
  }
}
function messages() {
  const signature = JSON.stringify([
    pendingView,
    topic,
    replyId,
    state.messages,
    state.jobs.map((j) => [
      j.id,
      j.status,
      j.status === "waiting" ? j.phase : "",
      j.title,
    ]),
    state.versions.map((v) => v.id),
  ]);
  if (chatSignature === signature) return;
  const view = pendingView ? "pending" : draftKey(),
    sameView = lastView === view;
  const top = inbox.scrollTop,
    follow = !sameView || byId("latestChat").hidden;
  const focused = document.activeElement;
  const focusRow = focused.closest("[data-message]")?.dataset.message;
  const focusGroup = focused.closest("[data-request]")?.dataset.request;
  const origins = new Map(state.messages.map((m) => [m.id, m]));
  put("toTopic", topic);
  const reply = clear("replyTo");
  if (thread) {
    const target = state.messages.find((m) => m.id === replyId);
    const origin = target && conversationOrigin(target, origins);
    const job = state.jobs.find((j) => j.id === origin?.job);
    const label = elt(
      "span",
      target
        ? (job ? "作業 #" + job.id + " " + job.title + " ・ " : "") +
            speaker(target) +
            " #" +
            target.id +
            " に返信\u3000" +
            questionText(target)
        : "返信先の記録なし #" + thread,
    );
    label.title = label.textContent;
    reply.append(
      label,
      button("解除", () => {
        changeConversation(topic);
        byId("text").focus();
      }),
    );
  }
  const nav = clear("topics"),
    root = clear("messages");
  for (const [id, n] of Object.entries(topics)) {
    const count = state.messages.filter(
      (m) => m.topic === id && !m.read,
    ).length;
    const b = button(n + (count ? " " + count : ""), () =>
      changeConversation(id),
    );
    if (id === topic) b.className = "selected";
    nav.append(b);
  }
  const t = clear("thread");
  if (thread)
    t.append(
      button("← 一覧 スレッド #" + thread, () => changeConversation(topic)),
    );
  const items = state.messages.filter((m) =>
    thread
      ? m.id === thread || m.thread === thread
      : m.topic === topic ||
        (m.thread && origins.get(m.thread)?.topic === topic),
  );
  if (!items.length)
    root.append(elt("p", "ここに相談と回答が届きます。", "muted"));
  const current = pendingQuestions();
  const groups = pendingGroups(current);
  const total =
    groups.work.length + groups.proposal.length + groups.question.length;
  const unread = state.messages.filter((m) => !m.read).length;
  setText("alerts", "未読 " + unread + (total ? " ・ 確認 " + total : ""));
  setText("pendingView", "確認待ち " + total);
  byId("pendingView").classList.toggle("hasPending", total > 0);
  const fragment = document.createDocumentFragment();
  for (const m of items) root.append(messageEntry(m, false, current));
  if (pendingView) {
    pendingByRequest(fragment, groups, current, origins);
  } else {
    for (const m of items.toReversed())
      fragment.append(messageEntry(m, true, current));
    if (!items.length)
      fragment.append(
        elt(
          "p",
          "まだ会話はありません。気になることを聞いてみましょう。",
          "muted",
        ),
      );
  }
  inbox.replaceChildren(fragment);
  if (pendingView) {
    byId("latestChat").hidden = true;
    inbox.scrollTop = sameView ? top : 0;
  } else if (follow) toLatest();
  else inbox.scrollTop = top;
  if ((focusRow || focusGroup) && sameView) {
    const summary = [...inbox.querySelectorAll("details")]
      .find((r) => r.dataset.request === focusGroup)
      ?.querySelector("summary");
    const row = [...inbox.querySelectorAll("[data-message]")].find(
      (r) => r.dataset.message === focusRow,
    );
    (
      [...(row?.querySelectorAll("button") || [])].find(
        (b) => b.textContent === focused.textContent,
      ) ||
      summary ||
      inbox
    ).focus({ preventScroll: true });
  }
  chatSignature = signature;
  lastView = view;
}
// Stored questions are also used to match retries. Translate at the display boundary.
function materialHelp(j) {
  if (j?.status !== "waiting") return;
  const item = /^([a-z_]+) が不足。保管庫・採取範囲/.exec(j.phase)?.[1];
  if (!item) return;
  const name = itemLabel(item);
  const supply = j.intent?.kind === "supply";
  const goal = supply
    ? itemLabel(j.intent.item) + " × " + j.intent.count + " の調達に"
    : "";
  // Only suggest areas for known block sources. A drop is not a block ID.
  const area =
    /_(?:log|stem|planks)$/.test(item) ||
    [
      "cobblestone",
      "stone",
      "dirt",
      "sand",
      "gravel",
      "netherrack",
      "obsidian",
      "iron_ore",
      "deepslate_iron_ore",
    ].includes(item);
  const note =
    item === "diamond"
      ? "鉱石の場所だけでは調達できません。"
      : item.endsWith("iron_ore")
        ? "必要なのは鉱石ブロックです。鉄の原石は数に入りません。"
        : "";
  return {
    supply,
    area,
    title:
      supply && j.intent.item === item
        ? name + "が目標の" + j.intent.count + "個に届いていません。"
        : goal + name + "が足りません。",
    steps:
      "今は用意できない場合、返信は不要です。" +
      note +
      "\n" +
      (area
        ? "品物を渡すか、供給保管庫か採取範囲を登録したら再確認してください。"
        : "Botに渡すか、品物が入ったチェストを供給保管庫に登録したら再確認してください。"),
  };
}
function questionText(m) {
  if (m.from === "system" && m.topic === "question" && m.job) {
    const item = /(?:^| ・ )([a-z_]+) が不足。保管庫・採取範囲/.exec(
      m.text,
    )?.[1];
    if (item) return itemLabel(item) + "の不足についての確認";
  }
  return m.text;
}
function askAmount(m) {
  replyToMessage(m);
  if (val("text")) return;
  byId("consult").checked = true;
  put("text", "材料はあと何個必要ですか？");
  byId("text").oninput();
}
function messageEntry(m, chat, current) {
  const j = state.jobs.find((j) => j.id === m.job);
  const { row, actions: e } = conversationRow(m, j);
  if (!chat) row.classList.add("record");
  if (chat && pendingView) row.classList.add("pendingCard");
  const work =
    j?.status === "waiting" &&
    m.topic === "question" &&
    current.get(j.id) === m;
  const decision =
    !m.resolved && m.from !== "owner" && (work || m.proposal || m.draft);
  if (decision) {
    const kind = work
      ? m.approval
        ? "承認待ち"
        : m.recheckedAt
          ? "材料待ち"
          : "再確認待ち"
      : m.proposal
        ? "提案"
        : "追加の質問";
    row
      .querySelector(".who")
      .prepend(elt("strong", kind + " #" + m.id, "contextLabel"));
    if (work) {
      const gap = m.approval ? null : materialHelp(j);
      row.querySelector(".bubble").textContent = gap ? gap.title : j.phase;
      if (gap?.supply && m.channel !== "game" && m.channel !== "note")
        e.append(button("不足数を聞く", () => askAmount(m)));
      row.insertBefore(
        elt(
          "p",
          m.approval
            ? "承認すると変更を許可し、作業を再開します。"
            : (m.recheckedAt
                ? time(m.recheckedAt) +
                  " 再確認済み。材料不足が続いています。\n"
                : "") +
                (gap
                  ? gap.steps
                  : "条件が整ったら再確認してください。返信だけでは再開しません。"),
          "waitHint",
        ),
        e,
      );
    }
  }
  if (m.version && state.versions.some((v) => v.id === m.version))
    e.append(
      button("v" + m.version + " を見る", () => {
        put("version", m.version);
        byId("version").onchange();
        reveal("design");
      }),
    );
  if (m.channel !== "game" && m.channel !== "note") {
    const reply = button(
      work ? "相談する" : decision && m.draft ? "回答する" : "返信",
      () => replyToMessage(m),
    );
    reply.className =
      decision && m.draft && !m.proposal ? "primary" : "quietAction";
    (decision ? e : row.querySelector(".who")).append(reply);
  }
  const act = (name, action) => {
    const b = button(name, () => answerMessage(m, work ? j : null, action));
    b.dataset.answerId = m.id;
    b.dataset.control = "";
    if (action === "accept" || action === "retry") {
      b.className = "primary";
      e.prepend(b);
    } else {
      b.className = work ? "cancelJob" : "quietAction";
      e.append(b);
    }
  };
  if (!m.read) {
    const read = button("既読にする", async () => {
      if (!(await send({ op: "message", id: m.id, action: "read" }))) {
        chatReceipt = "既読にできません。接続を確認してください。";
        syncCommands();
      }
    });
    read.className = "quietAction";
    row.querySelector(".who").append(read);
  }
  if (decision) {
    if (work)
      act(
        m.approval ? "承認して再開" : "再確認する",
        m.approval ? "accept" : "retry",
      );
    else if (m.proposal) act("承認", "accept");
    if (m.proposal) {
      const reserve = button("条件を付けて予約", () => {
        const rule = schedule(),
          priority = Number(val("priority")),
          end = deadline();
        if (
          !confirm(
            "作業指示欄の条件で提案 #" +
              m.id +
              " を承認しますか？\n" +
              actionText(m.proposal) +
              "\n" +
              scheduleText(rule) +
              " ・ 優先 " +
              priority +
              (end ? " ・ 期限 " + time(end) : ""),
          )
        )
          return;
        void send({
          op: "reserve",
          id: m.id,
          schedule: rule,
          priority,
          deadline: end,
        });
      });
      reserve.dataset.control = "";
      e.append(reserve);
    }
    if (work) act("作業を取り消す", "reject");
    else if (m.proposal) act("却下", "reject");
    else act("質問を閉じる", "resolve");
  }
  return row;
}
byId("send").onclick = async () => {
  const text = val("text").trim();
  if (!text || posting || historyAt) return;
  posting = true;
  const key = draftKey(),
    consult = byId("consult").checked;
  chatReceipt = "";
  syncCommands();
  const ok = await send({
    op: "post",
    topic,
    thread,
    text,
    important: byId("important").checked || topic === "urgent",
    consult,
    ...(consult && val("chatEffort") ? { effort: val("chatEffort") } : {}),
    version: Number(val("version")) || null,
  });
  if (key === draftKey()) {
    if (ok && val("text").trim() === text) put("text", "");
    chatReceipt = ok
      ? consult
        ? "送信しました"
        : "メモを保存しました"
      : "送信を確認できません。履歴を確認してから再送してください。";
    if (ok && !pendingView) toLatest();
  } else if (ok && chatDrafts.get(key)?.text.trim() === text)
    chatDrafts.delete(key);
  posting = false;
  syncCommands();
};
byId("alerts").onclick = () => {
  const pending = Object.values(pendingGroups()).flat();
  const next = pending[0] || state.messages.find((m) => !m.read);
  if (byId("chat").hidden || !byId("composer").hidden) {
    if (pending.length) showPending(true);
    else changeConversation(next?.topic || "general");
    compose(true);
  } else {
    changeConversation(next?.topic || "general");
    reveal("chat");
  }
};
byId("sound").onclick = async () => {
  if (audio) {
    await audio.close();
    audio = null;
  } else {
    audio = new AudioContext();
    await audio.resume();
  }
  byId("sound").textContent = audio ? "通知音 オン" : "通知音 オフ";
};
function replyToMessage(m){
  changeConversation(m.topic,m);
  compose(true);
}
function pendingQuestions(){
  return new Map(state.messages.filter(m=>m.job&&m.topic==="question"&&!m.resolved&&m.from!=="owner").reverse().map(m=>[m.job,m]));
}
function queueSignature(){
  return JSON.stringify([state.jobs,state.changes,[...pendingQuestions().values()].map(m=>[m.id,m.recheckedAt])]);
}
function displayPhase(j){
  if(j.status!=="waiting")return j.phase;
  const missing=/^([a-z_]+) が不足。/.exec(j.phase);
  if(missing)return itemLabel(missing[1])+"が足りません。";
  return j.phase;
}
function answerJob(row, j, m) {
  const section = elt("div", undefined, "answerJob");
  section.id = "answer" + j.id;
  section.tabIndex = -1;
  section.setAttribute("role", "group");
  section.setAttribute("aria-label", "作業 #" + j.id + " の回答");
  row.append(section);
  if (!m) {
    section.append(
      elt(
        "p",
        "対応する確認が見つかりません。通知と最新の作業状況をご確認ください。",
      ),
    );
    return;
  }
  const gap = m.approval ? null : materialHelp(j);
  const supply = /手渡すか供給元|供給元に登録|保管庫・採取範囲/.test(j.phase);
  const caption = elt(
    "strong",
    (m.approval ? "承認が必要" : "再開の条件") + " ・ 確認 #" + m.id,
  );
  section.append(
    elt("b", "#" + j.id + " " + j.title),
    caption,
    elt("p", gap ? gap.title : displayPhase(j)),
  );
  const help = elt(
    "p",
    gap
      ? gap.steps
      : m.approval
        ? "承認すると、この変更を許可して作業を再開します。"
        : supply
          ? j.phase.includes("手渡す")
            ? "品物を渡すか、地図でチェストを選び、供給保管庫に登録してください。"
            : "保管先のチェストを地図で選び、供給保管庫に登録してください。"
          : "条件が整ったら再確認してください。",
  );
  help.id = "answerHelp" + j.id;
  const actions = elt("div", undefined, "answerActions");
  const act = (label, fn) => {
    const b = button(label, fn);
    b.dataset.control = "";
    b.id = "answerButton" + m.id + "n" + actions.childElementCount;
    actions.append(b);
    return b;
  };
  const submit = act(
    m.approval ? "承認して再開" : "再確認して再開",
    async () => {
      if (
        historyAt ||
        !roomFresh() ||
        pendingQuestions().get(j.id)?.id !== m.id
      )
        return;
      submit.disabled = true;
      info.textContent = "受付を確認しています…";
      const ok = await send({
        op: "message",
        id: m.id,
        action: m.approval ? "accept" : "retry",
      });
      if (info.isConnected) {
        submit.disabled = false;
        if (ok) info.textContent = "受け付けました。判定結果を待っています。";
      }
      if (!ok && info.isConnected)
        info.textContent =
          "処理を確認できません。接続と最新の作業状況を確認してください。";
    },
  );
  submit.setAttribute("aria-describedby", help.id);
  if (gap?.supply && m.channel !== "game" && m.channel !== "note")
    act("不足数を聞く", () => askAmount(m));
  act("返信する", () => replyToMessage(m));
  if (supply)
    act("供給保管庫の設定", () => {
      put("zoneType", "supply");
      reveal("manual");
      byId("zoneType").focus();
      hint("チェストの位置を確認し「地点・範囲登録」を押してください");
    });
  if (gap?.area)
    act("採取範囲の設定", () => {
      put("zoneType", "source");
      reveal("manual");
      byId("zoneType").focus();
      hint("採取を許可する範囲を選び「地点・範囲登録」を押してください");
    });
  const info = elt(
    "small",
    m.recheckedAt
      ? time(m.recheckedAt) + " 再確認済み。材料不足が続いています。"
      : gap
        ? "チャットでも「#" + m.id + " 再試行」で確認できます。"
        : "返信は相談のみ。再開には上の操作が必要です。",
  );
  info.setAttribute("role", "status");
  section.append(help, actions, info);
}
let movingJob, drawnQueue;
function planMap(queue,jobs,statuses,questions){
  if(!jobs.length)return;
  queue.append(elt("strong","作業一覧 ・ "+jobs.length+"件"),elt("small","優先順を矢印かドラッグで変更","orderHelp"));
  const list=elt("ol",undefined,"planMap");
  function moveJob(id,other,focusId){
    return send({op:"arrange",action:"before",id,other}).then(ok=>{
      if(ok)byId("jump"+focusId)?.focus({preventScroll:true});
    });
  }
  for(const [idx,j] of jobs.entries()){
    const task=elt("li",undefined,"missionTask");
    task.id="job"+j.id;
    const node=elt("div",undefined,"planNode");
    node.dataset.status=j.status;
    const handle=elt("span","⠿","grip");
    handle.draggable=true;
    handle.title="この作業を別の行の前に移動";
    handle.ondragstart=e=>{
      movingJob=j.id;
      e.dataTransfer.setData("text/plain",String(j.id));
      e.dataTransfer.effectAllowed="move";
      e.stopPropagation();
    };
    handle.ondragend=()=>{movingJob=null;for(const n of list.querySelectorAll(".over"))n.classList.remove("over");if(drawnQueue!==queueSignature())refreshState()};
    node.ondragover=e=>{
      if(!movingJob||movingJob===j.id)return;
      e.preventDefault();e.stopPropagation();node.classList.add("over");
    };
    node.ondragleave=e=>{if(!node.contains(e.relatedTarget))node.classList.remove("over")};
    node.ondrop=e=>{
      if(!movingJob)return;
      e.preventDefault();e.stopPropagation();
      if(j.id!==movingJob)void moveJob(movingJob,j.id,movingJob);
      handle.ondragend();
    };
    const waiting=j.status==="waiting";
    const question=questions.get(j.id);
    const jump=button("",()=>{
      const answer=byId("answer"+j.id);
      const edit=byId("editJob"+j.id);
      if(answer){
        answer.hidden=!answer.hidden;
        jump.setAttribute("aria-expanded", String(!answer.hidden));
        if(answer.hidden)return;
      }else edit.open=true;
      const target=answer||edit.querySelector("summary");
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"nearest"});
    });
    jump.id="jump"+j.id;
    jump.className="jump";
    jump.setAttribute("aria-controls",(waiting?"answer":"editJob")+j.id);
    jump.append(elt("b","#"+j.id+"\u3000"+j.title));
    const status=question?.recheckedAt?"材料待ち":statuses[j.status];
    jump.append(elt("span",status+" ・ 優先度 "+j.priority,"taskState"));
    const edges=elt("span",undefined,"edges");
    if(j.parent)edges.append(elt("span","└ 工程 → #"+j.parent+" に復帰","edge"));
    if(j.schedule.when==="after"){
      const source=state.jobs.find(x=>x.id===j.schedule.id);
      const link=source?.cycles?" 完了済み → ":source?.status==="cancelled"?" 取消済み ・ 条件変更が必要 → ":" 完了 → ";
      edges.append(elt("span","#"+j.schedule.id+link+"#"+j.id,"edge"));
    }
    if(edges.childElementCount)jump.append(edges);
    const children=jobs.filter(x=>x.parent===j.id&&!x.cycles);
    const reason=children.length?"工程 "+children.map(x=>"#"+x.id).join("・")+" の終了待ち":displayPhase(j);
    if(!waiting || children.length || question?.recheckedAt)jump.append(elt("small",reason+(j.schedule.when!=="now"?" ／ "+scheduleText(j.schedule):"")));
    if(waiting){
      jump.append(elt("span",question?.approval?"変更の承認を確認":question?.recheckedAt?"不足の詳細を確認":"再開の条件を確認","answerLink"));
    }
    const up=button("↑",()=>moveJob(j.id,jobs[idx-1].id,j.id));
    const down=button("↓",()=>moveJob(jobs[idx+1].id,j.id,j.id));
    up.disabled=!idx;down.disabled=idx+1===jobs.length;
    up.setAttribute("aria-label","#"+j.id+" を上へ");
    down.setAttribute("aria-label","#"+j.id+" を下へ");
    node.append(handle,jump,up,down);task.append(node);list.append(task);
  }
  queue.append(list);
}
function planEditor(edit,j,jobs){
  const choose=elt("select");
  choose.setAttribute("aria-label","関連する作業");
  for(const x of jobs)if(x.id!==j.id)choose.add(new Option("#"+x.id+" "+x.title,x.id));
  const change=(action,extra={})=>send({op:"arrange",id:j.id,action,...extra});
  if(choose.length){
    edit.append(elt("p","関連する作業"),choose,
      button("この中へ挿入",()=>change("insert",{other:Number(choose.value)})),
      button("完了後に開始",()=>change("after",{other:Number(choose.value)})));
  }
  if(j.parent)edit.append(button("独立させる",()=>change("detach")));
  edit.append(elt("p","「作業指示」で入力した内容を適用","muted"),
    button("開始条件を変更",()=>change("schedule",{schedule:schedule()})),
    button("内容を差し替え",()=>{
      const i=intent();
      if(i.kind==="farm"&&val("a").trim()&&!i.target)return hint("土の位置が不正です");
      return change("replace",{intent:i,title:val("title").trim()||label("action")});
    }));
}
function refreshState() {
  const count = state.messages.filter((m) => !m.read).length;
  const first = state.messages.find((m) => !m.read);
  if (audio && first && first.id > alarm) {
    const osc = audio.createOscillator(),
      gain = audio.createGain();
    gain.gain.value = 0.04;
    osc.frequency.value = 660;
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.12);
  }
  if (first) alarm = Math.max(alarm, first.id);

  byId("alerts").className = count ? "selected" : "";
  const v = val("version");
  clear("version").append(new Option("編集中", ""));
  for (const rev of state.versions)
    byId("version").append(
      new Option(
        "v" +
          rev.id +
          " " +
          rev.design.title +
          (rev.dimension === live?.dimension ? "" : " / " + rev.dimension),
        rev.id,
      ),
    );
  put("version", v);
  if (!modeDirty) {
    put("mode", state.mode);
    for (const c of byId("locks").querySelectorAll("input"))
      c.checked = state.locks.includes(c.value);
  }
  setText("pause", state.mode === "pause" ? "予約再開" : "一時停止");
  const queue = byId("queue"),
    zones = clear("zones");
  for (const z of state.zones) {
    const row = elt("div", undefined, "row");
    row.append(
      elt(
        "span",
        "#" +
          z.id +
          " " +
          [...byId("zoneType").options].find((o) => o.value === z.kind)?.text +
          " " +
          z.dimension +
          " " +
          fmt(z.a) +
          (fmt(z.b) !== fmt(z.a) ? " → " + fmt(z.b) : ""),
      ),
      button("解除", () => send({ op: "remove", id: z.id })),
    );
    zones.append(row);
  }
  const signature=queueSignature();
  const questions=pendingQuestions();
  if(!movingJob&&signature!==drawnQueue){
  const open=new Set([...queue.querySelectorAll("details[open]")].map(d=>d.id));
  const shown=new Set([...queue.querySelectorAll(".answerJob:not([hidden])")].map(el=>el.id));
  const activeId=document.activeElement?.closest("#queue [id]")?.id;
  const savedInputs=new Map([...queue.querySelectorAll("details[open] input,details[open] select")].map(el=>[el.id,el.value]));
  clear("queue");
  const statuses = {
    queued: "待機",
    working: "実行中",
    waiting: "中断中",
    paused: "保留",
    done: "完了",
    cancelled: "取消",
  };
  if (!state.jobs.length)
    queue.append(
      elt(
        "p",
        "登録された作業はありません。地図から地点を選ぶか、作業指示で予約できます。",
        "muted",
      ),
    );
  const activeJobs=state.jobs.filter(j=>!["done","cancelled"].includes(j.status)).sort((a,b)=>
    Number(b.urgent)-Number(a.urgent)||b.priority-a.priority||(a.rank??Infinity)-(b.rank??Infinity)||(a.deadline??Infinity)-(b.deadline??Infinity)||a.id-b.id);
  planMap(queue,activeJobs,statuses,questions);
  if(state.changes?.length){
    const changes=elt("details",undefined,"planHistory");
    changes.id="planChanges";
    changes.append(elt("summary","変更履歴 ・ "+state.changes.length+"件"));
    for(const x of state.changes)changes.append(elt("p",time(x.at)+" "+x.text));
    queue.append(changes);
  }
  for (const j of [...activeJobs,...state.jobs.filter(j=>["done","cancelled"].includes(j.status))]) {
    const row = elt("div", undefined, "record");
    const task=byId("job"+j.id);
    if(!task){
    row.id="job"+j.id;row.tabIndex=-1;
    row.append(
      elt("strong", (questions.get(j.id)?.recheckedAt?"材料待ち":statuses[j.status]) + " #" + j.id),
      elt("span", " " + j.title),
      elt(
        "p",
        displayPhase(j) +
          " ・ 優先 " +
          j.priority +
          (j.cycles ? " ・ " + j.cycles + " 回" : "") +
          (j.intent.kind === "build" ? " ・ 一致 " + j.matched : ""),
        "muted",
      ),
    );
    }else{
      task.append(row);
      row.classList.add("taskBody");
      if(j.status==="waiting"){
        answerJob(row,j,questions.get(j.id));
        const answer=byId("answer"+j.id);
        answer.hidden=!shown.has(answer.id);
        byId("jump"+j.id).setAttribute("aria-expanded",String(!answer.hidden));
      }
      if(j.cycles || j.intent.kind==="build")row.append(elt("small",(j.cycles?j.cycles+" 回 ":"")+(j.intent.kind==="build"?"一致 "+j.matched:"")));
    }
    if(j.field)row.append(elt("p",actionText(j.intent)+" ／ 播種 "+j.field.sown.length+" ・ 収穫 "+j.field.harvested.length,"edge"));
    if (j.goal) row.append(elt("p", j.goal));
    if (j.deadline) row.append(elt("p", "期限 " + time(j.deadline), "warn"));
    const spec = elt("details");
    spec.append(
      elt("summary", "条件・対象"),
      elt(
        "p",
        j.dimension + " / " + scheduleText(j.schedule) + " / " + actionText(j.intent),
        "mono",
      ),
    );
    spec.id="jobSpec"+j.id;
    if(j.reason)spec.append(elt("p",j.reason));
    const tools=elt("div",undefined,"jobTools");
    row.append(tools);
    tools.append(spec);
    if (!["done", "cancelled"].includes(j.status)) {
      const priority = elt("input"),
        end = elt("input"),
        edit = elt("details");
      priority.type = "number";
      priority.min = 0;
      priority.max = 100;
      priority.value = j.priority;
      end.type = "datetime-local";
      if (j.deadline)
        end.value = new Date(
          j.deadline - new Date(j.deadline).getTimezoneOffset() * 60000,
        )
          .toISOString()
          .slice(0, 16);
      const a = elt("label", "優先度 "),
        b = elt("label", "期限 ");
      a.append(priority);
      b.append(end);
      edit.id="editJob"+j.id;
      edit.append(elt("summary","作業を操作"),elt("p","優先度・期限を変更"),a,b);
      tools.prepend(edit);
      const controls=elt("div",undefined,"taskControls");
      edit.insertBefore(controls,edit.children[1]);
      const act = (name, action) =>
        (action === "edit" ? edit : controls).append(
          button(name, () => {
            if(action==="cancel"&&!confirm("作業 #"+j.id+"「"+j.title+"」を取り消しますか？"))return;
            return send({
              op: "job",
              id: j.id,
              action,
              priority: Number(priority.value),
              deadline: end.value ? Date.parse(end.value) : null,
            });},
          ),
        );
      if (j.status !== "waiting") {
        if (j.status === "paused") act("再開", "resume");
        else act("保留", "pause");
        act("最優先", "interrupt");
      }
      act("この予約に反映", "edit");
      planEditor(edit,j,activeJobs);
      act(j.status==="waiting"?"作業を取り消す":"取消", "cancel");
    }
    if(!task)queue.append(row);
  }
  for(const el of queue.querySelectorAll("details"))el.open=open.has(el.id);
  queue.querySelectorAll("details").forEach(el=>el.querySelectorAll("input,select").forEach((input,n)=>{
    input.id=el.id+"Value"+n;
    if(savedInputs.has(input.id)&&(!input.options||[...input.options].some(o=>o.value===savedInputs.get(input.id))))input.value=savedInputs.get(input.id);
  }));
  if(activeId)byId(activeId)?.focus({preventScroll:true});
  drawnQueue=signature;
  }
  try {
    showJournal();
  } catch {
    setText("events", "活動記録の表示に失敗しました");
  }
  try {
    messages();
  } catch {
    setText("messages", "通信の表示に失敗しました");
  }
  const last = state.jobs.find((j) => j.id === receiptId);
  if (last) {
    const receipt = clear("receipt");
    receipt.append(
      button(
        "受付 #" + last.id + " → " + statuses[last.status] + " ・ " + displayPhase(last),
        () => reveal("mission"),
      ),
    );
  }
  refreshOrder();
  bill();
  dirty = true;
}
`;
