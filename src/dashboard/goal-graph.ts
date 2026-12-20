// Owner-only: derive the graph from one recording sample. Never join a replay
// to live jobs, or treat evidence of a previous action as a running operation.
export const goalModel = String.raw`
// Parents precede dependants. Walk backwards from the dispatched operation
// to light shared inputs without lighting the alternatives that were skipped.
function goalDiagram(s, a, replay) {
  const { field: w, mission: j, daily, previous, nextStep } = a.context;
  const stopped = s.stopped || !s.running || s.mode === "pause";
  const diverted = !!(
    s.currentOperation &&
    ((w && s.workInterrupted) ||
      (!w && !daily && !j && s.executingHead === false && s.plan?.steps?.length))
  );
  const running = !!s.currentOperation && !stopped && !s.interrupting;
  const status = stopped
    ? "paused"
    : s.interrupting
      ? "paused"
      : previous
        ? { complete: "done", done: "done", blocked: "blocked", waiting: "waiting", paused: "paused" }[
            w?.status || j?.status
          ] || "pending"
        : running
          ? "current"
          : a.judgment[2] === "bad"
            ? "blocked"
            : "waiting";
  const nodes = [];
  function add(label, parents = [], state = "pending", detail = "") {
    const id = nodes.length;
    nodes.push({ label, parents, state, detail });
    return id;
  }
  if (a.context.resting) {
    // Chronological results, not a dependency graph or proof of goal completion.
    for (const row of a.context.history) {
      const result = outcomeLabels[row.status] || "未確認";
      const time = new Date(row.at).toTimeString().slice(0, 8);
      const label = [time, row.task?.title, actName(row) + (row.count > 1 ? " ×" + row.count : ""), result]
        .filter(Boolean).join(" ・ ");
      add(label, nodes.length ? [nodes.length - 1] : [], "recorded", row.task?.phase || "");
    }
    if (!nodes.length) add(a.verb, [], "waiting", a.intention);
    return { nodes, current: nodes.length - 1, replay, live: false };
  }
  if(s.expedition){
    const e=s.expedition, stage=e.phase;
    const root=add("ダイヤのツルハシを作り帰宅");
    const recovering=stage==="補給";
    const rest=recovering?add("食料を確保",[root],"pending","空腹度 "+e.food+" / 20 ・ 体力 "+e.health+" / 20"):root;
    const gathering=recovering&&e.composting;
    const greens=gathering?add("草と葉 "+e.greens+" 個",[rest],"pending","畑周辺の草と天然の葉をハサミで集める"):rest;
    const meal=gathering?add("骨粉 "+e.meal+" 個",[greens],e.meal?"done":"pending","コンポスターで作り、小麦に使う"):rest;
    const food=recovering&&(e.wheat||gathering)?add("小麦 "+e.wheat+" / 3",[meal],e.wheat>=3?"done":"pending","パンの材料。成熟を確認して収穫し、植え直す"):rest;
    const ready=recovering?add("体力回復 "+e.health+" / 20",[food],e.health>=12?"done":"pending"):root;
    const operation=(parent)=>add(daily?.phase||stage,[parent],stopped?"paused":running?"current":"waiting");
    const supply=gathering?(e.converting?meal:greens):(e.wheat&&e.wheat<3?food:ready);
    const gettingFood=recovering?operation(supply):null;
    const source=add("木材・棒 "+e.sticks+" 本",[root],e.sticks>=4||e.crafted?"done":"pending");
    const stone=add("石のツルハシ "+e.stone+" 本",[root],e.stone||e.iron>=3?"done":"pending");
    const fuel=add("燃料・かまど",[source,stone],e.tool||e.ingots>=3?"done":"pending",e.planks===undefined?"":"板材 "+e.planks+" 枚");
    const ore=add("鉄の原石 "+e.iron+(e.iron>3?" 個":" / 3"),recovering&&!e.tool?[stone,ready]:[stone],e.iron>=3?"done":"pending","採掘とドロップの回収を照合");
    const smelt=add("鉄を精錬",[ore,fuel],e.tool||e.ingots>=3?"done":"pending");
    const tool=add("鉄のツルハシ",[smelt,source],e.tool?"done":"pending");
    const diamond=add("ダイヤ "+e.diamond+" / 3",recovering&&e.tool?[tool,ready]:[tool],e.diamond>=3?"done":"pending","鉱石の露出、採掘、回収を照合");
    const make=add("ダイヤのツルハシ",[diamond,source],e.crafted?"done":"pending");
    const back=add("屋内で所持確認",[make],e.home?"done":"pending");
    const currentBranch=({補給:supply,木材:source,石工具:stone,鉄採掘:ore,鉄搬送:ore,精錬:smelt,鉄工具:tool,ダイヤ採掘:diamond,ダイヤ搬送:diamond,製作:make,帰宅:back,完了:back})[stage]??root;
    const current=e.home?back:gettingFood??operation(currentBranch);
    function illuminate(i) {
      const node=nodes[i];
      if(node.state==="path")return;
      node.state="path";
      node.parents.forEach(illuminate);
    }
    if((running||e.active&&!stopped)&&!e.home)illuminate(currentBranch);
    return {nodes,current,replay,live:running&&!replay&&!e.home};
  }
  const itemName = (i) => {
    if (Object.hasOwn(actItems, i)) return actItems[i];
    const [mat, part] = i.split("_");
    const material = { wooden: "木", stone: "石", iron: "鉄" }[mat];
    const tool = {
      pickaxe: "ツルハシ",
      hoe: "クワ",
      axe: "斧",
      shovel: "シャベル",
      sword: "剣",
      chestplate: "胸当て",
      leggings: "脚甲",
      boots: "ブーツ",
      helmet: "ヘルメット",
    }[part];
    if (material && tool) return material + "の" + tool;
    return i.endsWith("_planks") ? "板材" : i;
  };
  let tip;
  function chain(label, detail = "") {
    if (label && label !== nodes[tip]?.label)
      tip = add(label, tip == null ? [] : [tip], "pending", detail);
  }
  if (w?.objective) chain(w.objective, "活動を選んだときの上位目的");
  if (a.goal !== "未設定" || w || daily || j) chain(a.goal, a.condition || "");
  if (j) {
    const root = tip;
    chain(j.title);
    const active = tip;
    // Group large sibling sets instead of crossing another branch's labels.
    const family = j.family || [];
    if (family.length > 2) {
      for (const child of [false, true]) {
        const list = family.filter((x) => x.child === child);
        if (list.length && (child || j.parentTitle))
          add(
            "関連 " + list.length + " 件",
            [child ? active : root],
            "pending",
            list.map((x) => x.title).join("、"),
          );
      }
    } else
      for (const rel of family) {
        const parent = rel.child ? active : root;
        if (parent != null && (rel.child || j.parentTitle))
          add(
            rel.title,
            [parent],
            { done: "done", paused: "paused", cancelled: "cancelled", waiting: "waiting" }[rel.status] ||
              "pending",
            "関連する挿入ミッション",
          );
      }
  }
  const farm = j?.cultivation;
  if (farm && !previous) {
    const stages = [
      ["prepare", "耕作・播種"],
      ["grow", "生育の確認"],
      ["harvest", "収穫・回収"],
      ["replant", "植え直し"],
      ["store", "保管"],
    ].filter(
      ([k]) =>
        k === "prepare" ||
        (k === "grow" && farm.finish !== "sow") ||
        (k === "harvest" && ["harvest", "replant"].includes(farm.finish)) ||
        (k === "replant" && farm.finish === "replant") ||
        (k === "store" && farm.store && ["harvest", "replant"].includes(farm.finish)),
    );
    const base = tip,
      remaining = [];
    for (const [k, label] of stages) {
      const done =
        (k === "prepare" && farm.sown >= farm.count) ||
        (k === "grow" && farm.harvested > 0) ||
        (k === "harvest" && farm.stage === "store");
      if (k === farm.stage) tip = add(label, [base]);
      else if (done) add(label, [base], "done");
      else remaining.push(label);
    }
    if (remaining.length)
      add("残り " + remaining.length + " 工程", [base], "pending", remaining.join(" → "));
  }
  const trace = daily?.trace;
  if (trace) {
    if (trace.iron?.length) {
      const demand = [];
      for (const [name, parts] of [
        ["道具", /_(pickaxe|hoe|axe|shovel|sword)$/],
        ["防具", /_(helmet|leggings|boots|chestplate)$/],
        ["盾", /^shield$/],
      ]) {
        const items = trace.iron.filter((x) => parts.test(x.item));
        if (items.length)
          demand.push(
            add(
              name + " ・ 鉄" + items.reduce((sum, x) => sum + x.n, 0),
              [tip],
              "pending",
              items.map((x) => itemName(x.item) + " ×" + x.n).join("、") + "（製作に必要な鉄の総数）",
            ),
          );
      }
      if (demand.length) tip = add("鉄の確保", demand);
    }
    for (const name of trace.route) chain(itemName(name));
  }
  if (w?.needs && w.status !== "complete") {
    const need = w.needs,
      root = tip,
      material = [];
    if (need.walls) material.push(add("壁と屋根", [root], "pending", "板材 " + need.walls + " 枚"));
    if (need.table) material.push(add("作業台", [root], "pending", "板材 4 枚"));
    const stone = need.stone
      ? add(
          need.pick ? "採掘道具" : "丸石",
          [root],
          "pending",
          need.pick ? "丸石を採るための道具" : "基礎の材料",
        )
      : undefined;
    if (need.pick) material.push(stone);
    if (need.wood && material.length && (w.resource === "log" || w.stage === "planks")) {
      tip = add(
        "板材 " + need.wood + " 枚",
        material,
        "pending",
        "建築に必要な板材の合計。所持分を含む",
      );
      if (w.resource === "log") chain("原木の確保");
    } else if (w.stage === "stone" || w.resource === "stone") tip = stone ?? root;
    else if (w.stage === "table" && need.table) tip = material[Number(!!need.walls)];
    else if (w.stage === "build" && need.walls) tip = material[0];
  }
  if (w?.method && w.status !== "complete") {
    const root = tip;
    const actions = [
      ["pickup", "拾う"],
      ["extract", w.resource === "stone" ? "採石する" : "伐採する"],
      ["search", w.resource === "stone" ? "石を探す" : "木を探す"],
    ];
    for (const [key, label] of actions) {
      const chosen = key === w.method;
      const id = add(
        label,
        [root],
        chosen ? "pending" : "alternative",
        chosen ? w.phase : "採取処理の別の手段。対象の有無は選択時に再確認",
      );
      if (chosen) tip = id;
    }
  } else if (w?.activity === "explore" && w.status !== "complete") {
    if (w.returning) tip = add("24ブロック到達", [tip], "done");
    else add("出発地点に戻る", [tip], "pending", "探索後の帰還");
  }
  if (previous && w?.status === "blocked") chain(w.phase);
  else if (!w?.method || previous) {
    if (a.phase && a.phase !== a.goal && (!running || a.phase !== actName(s.currentOperation)))
      chain(a.phase);
  }
  if (diverted) {
    if (tip != null) nodes[tip].state = "paused";
    tip = add("割り込み操作");
  }
  if (running) chain(a.context.timberOp || actName(s.currentOperation), a.verb);
  if (tip == null) chain(a.verb);
  const current = tip;
  const visit = (id) => {
    const node = nodes[id];
    if (!node || node.state !== "pending") return;
    node.state = "path";
    node.parents.forEach(visit);
  };
  if (running) visit(current);
  nodes[current].state = status;
  if (nextStep && !previous && !stopped && !s.interrupting)
    add("次 ・ " + actName(nextStep.operation), [current], "alternative", a.intention);
  return { nodes, current, replay, live: running && !replay };
}
`;

export const goalMarkup = `
<section class="orbit" id="goalOrbit" aria-label="目的と実行経路" hidden>
  <header><b>行動経路</b><span id="orbitState"></span>
    <button type="button" id="orbitMotion" aria-pressed="false" aria-label="光の動きを止める" title="光の動きを止める">
      <i aria-hidden="true"></i>
    </button>
    <button type="button" id="orbitExpand" aria-haspopup="dialog" title="経路を拡大" aria-label="経路を拡大">
      <i aria-hidden="true"></i>
    </button>
  </header>
  <div id="orbitMap" role="group" aria-label="経路の各項目を選ぶと関係を表示"></div>
  <div class="orbitFoot"><span id="orbitKey"></span><span id="orbitDetail" role="status" hidden></span></div>
</section>
<dialog id="orbitDialog" aria-label="行動経路の拡大表示"></dialog>`;

export const goalStyle = String.raw`
#activity .orbit{flex:none;position:relative;isolation:isolate;overflow:hidden;min-width:0;
  background:radial-gradient(ellipse at 50% 65%,#43247977,transparent 66%),linear-gradient(165deg,#17132d,#100f23 80%);
  border-block:1px solid #9584db50;margin:0 calc(-1 * clamp(12px,4.5cqw,24px))}
.orbit:before{content:"";position:absolute;inset:0;z-index:-1;background-image:radial-gradient(circle,#c6b4ff3b .65px,transparent 1px);background-size:17px 17px;mask-image:linear-gradient(transparent,#000 35%,#000 80%,transparent)}
#activity .orbit header{display:flex;align-items:center;gap:5px;padding:6px 9px 0 14px;color:#f1edff;font-size:13px;letter-spacing:.06em}
#orbitState{margin-right:auto;color:#c9bcf1;letter-spacing:normal;font-size:12px}
.orbit[data-state="current"] #orbitState{color:#83f4ee}
#activity .orbit header button{padding:0;min-height:30px;min-width:30px;display:grid;place-items:center;border:0;background:transparent;color:#cfbff3}
#orbitMotion i{height:13px;width:10px;border-inline:3px solid currentColor;box-sizing:border-box}
#orbitMotion[aria-pressed=true] i{border:7px solid transparent;border-left:11px solid currentColor;width:0;height:0;margin-left:7px}
#orbitExpand i{width:14px;height:14px;border:2px solid currentColor;box-sizing:border-box;clip-path:polygon(0 0,35% 0,35% 30%,65% 30%,65% 0,100% 0,100% 35%,70% 35%,70% 65%,100% 65%,100% 100%,65% 100%,65% 70%,35% 70%,35% 100%,0 100%,0 65%,30% 65%,30% 35%,0 35%)}
#orbitDialog #orbitExpand i{clip-path:none;transform:rotate(45deg);border:none;background:linear-gradient(currentColor,currentColor) center/2px 100% no-repeat,linear-gradient(currentColor,currentColor) center/100% 2px no-repeat}
#activity .orbit header button:hover{background:#423369;color:white}
#orbitMap{position:relative;margin:0 auto;max-width:1040px}
#orbitMap svg{position:absolute;inset:0;overflow:visible;pointer-events:none}
#orbitMap path{fill:none;stroke:#766e9b;stroke-width:1.2;stroke-linecap:round}
#orbitMap .optional{stroke:#9b8ac1;stroke-dasharray:2 5}
#orbitMap .lit{stroke:#b795ff;stroke-width:1.85}
#orbitMap .aura{stroke:#7944ff;stroke-width:7;opacity:.38;filter:blur(3px)}
#orbitMap .impulse{stroke:#fff;stroke-dasharray:4 96;stroke-width:3;stroke-dashoffset:0px}
@keyframes transmit{to{stroke-dashoffset:-100px}}
@keyframes breathe{0%,100%{opacity:.55;transform:scale(.87)}50%{opacity:1;transform:scale(1.12)}}
#activity .orbit #orbitMap button{--hue:#b8afd5;position:absolute;transform:translate(-50%,-16px);display:flex;flex-direction:column;gap:5px;align-items:center;
 padding:8px 1px 2px;min-width:0;min-height:40px;line-height:1.35;background:none;border:0;box-shadow:none;font-size:13px;color:var(--hue);font-weight:550}
#orbitMap button span{max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 4px;
  background:#17132df5;border-radius:4px;box-shadow:0 0 5px 2px #17132d;text-shadow:0 1px 2px #0a041b}
#orbitMap button i{height:16px;width:16px;box-sizing:border-box;position:relative;background:#1d1836;
  display:grid;place-items:center;border:1.5px solid var(--hue);border-radius:50%;font-style:normal;font-size:12px;line-height:1}
#orbitMap i:after{content:"";width:6px;height:6px;border-radius:50%;background:var(--hue)}
#activity #orbitMap button[data-kind=alternative] i{border-style:dashed}
#activity #orbitMap button[data-kind=alternative] i:after{display:none}
#activity #orbitMap button[data-kind=path]{--hue:#e4d9ff;font-weight:650}
#orbitMap [data-kind=path] i{border-color:#bc9aff;background:radial-gradient(#e6dcff,#9c6aff 42%,#5627c2 62%);box-shadow:0 0 7px #a777ff,0 0 17px 3px #743eff96}
#orbitMap [data-kind=path] i:after{background:white;box-shadow:0 0 7px white}
#orbitMap button:first-of-type i{border-radius:3px;transform:rotate(45deg)}
#activity #orbitMap button[data-kind=current]{--hue:#c3fffd;font-weight:750;font-size:14px;z-index:1}
#orbitMap [data-kind=current] i{background:#57efe8;border:2px solid white;box-shadow:0 0 6px 1px #b0fffa,0 0 24px 5px #24edff99}
#orbitMap [data-kind=current] i:before{content:"";position:absolute;inset:-9px;border:1px solid #74fff1;border-radius:50%;box-shadow:0 0 15px #23eee87d,inset 0 0 10px #23eee850}
#orbitMap [data-kind=current] i:after{background:white;width:8px;height:8px;box-shadow:0 0 5px white}
#orbitMap [data-kind=current] span{margin-top:4px;background:#10303d;color:#adfff9;letter-spacing:.03em}
#activity #orbitMap button:is([data-kind=paused],[data-kind=waiting]){--hue:#ffcd7f}
#activity #orbitMap button[data-kind=blocked]{--hue:#ff8ea7}
#activity #orbitMap button[data-kind=done]{--hue:#71edc3}
#orbitMap [data-kind=done] i:after{content:"✓"}
#orbitMap [data-kind=blocked] i:after{content:"!"}
#orbitMap [data-kind=paused] i:after{content:"Ⅱ"}
#orbitMap [data-kind=cancelled] i:after{content:"×"}
#orbitMap button:is([data-kind=paused],[data-kind=blocked],[data-kind=cancelled],[data-kind=done]) i:after{background:none;height:auto;width:auto;transform:rotate(0)}
#orbitMap button:is(:hover,:focus-visible,[aria-pressed=true]) span{color:white;background:#52328e;box-shadow:0 0 0 2px #a98bf1}
.orbitFoot{padding:4px 12px 10px;text-align:center;line-height:1.55;font-size:12px;color:#c2b7e1;overflow-wrap:anywhere}
#orbitDetail{white-space:pre-line}
#orbitKey{display:flex;gap:5px 14px;justify-content:center;flex-wrap:wrap}
#orbitKey[hidden]{display:none}
#orbitKey span:before{display:inline-block;content:"";width:14px;margin:0 5px 3px 0;border-top:2px solid #b795ff}
#orbitKey span[data-kind=alternative]:before{border-top:2px dotted #b8afd5}
#orbitKey span[data-kind=current]:before{width:7px;height:7px;margin-bottom:1px;border-radius:50%;background:#83f4ee;border:0;box-shadow:0 0 6px #70f0ff}
#orbitKey span[data-kind=pending]:before{border-color:#766e9b}
#activity #orbitDialog{background:#151128;padding:0;color:white;border:1px solid #7965af;border-radius:12px;width:min(94vw,1120px);max-height:93dvh;overscroll-behavior:contain}
#orbitDialog::backdrop{background:#080719ca}
#activity #orbitDialog .orbit{margin:0;border:none}
#activity #orbitDialog .orbit header{position:sticky;top:0;z-index:3;background:#17132df5;padding:10px 16px;font-size:16px}
#activity #orbitDialog #orbitMap button{font-size:clamp(13px,1.5vw,17px)}
#orbitDialog .orbitFoot{font-size:14px;position:sticky;bottom:0;background:#141026f5;padding:12px 18px;z-index:2}
@media(prefers-reduced-motion:no-preference){
  @keyframes glint{0%,32%,100%{opacity:.45}15%{opacity:1;box-shadow:0 0 6px 3px white,0 0 14px 5px #b084ff}}
  .orbit[data-flow="on"] #orbitMap [data-kind=path] i:after{animation:glint 1.85s ease-in-out var(--delay) infinite}
  .orbit[data-flow="on"] #orbitMap .impulse{animation:transmit 1.85s linear var(--delay) infinite}
  .orbit[data-flow="on"] #orbitMap [data-kind=current] i:before{animation:breathe 2.8s ease-in-out infinite}
}
#activity .orbit:not([data-flow=on]) #orbitMap .impulse{display:none}
@media(prefers-reduced-motion:reduce){
  #activity #orbitMotion,#orbitMap .impulse{display:none}
}
`;

export const goalView = String.raw`
const routeDisplay = (() => {
  const orbit = byId("goalOrbit"),
    map = byId("orbitMap"),
    dialog = byId("orbitDialog"),
    expand = byId("orbitExpand"),
    motion = byId("orbitMotion"),
    details = byId("orbitDetail"),
    key = byId("orbitKey");
  const states = {
    path: "実行経路",
    current: "実行中",
    pending: "関連項目",
    recorded: "待機 ・ 直近の操作",
    alternative: "候補",
    done: "完了",
    paused: "中断",
    waiting: "待機",
    blocked: "保留",
    cancelled: "取消",
  };
  let last = "",
    model = null,
    selected = -1,
    visible = false,
    still = false,
    width = 0;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const animate = () =>
    (orbit.dataset.flow =
      model?.live && visible && !still && !reduce.matches && !document.hidden ? "on" : "off");
  reduce.addEventListener("change", animate);
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    animate();
  });
  observer.observe(orbit);
  document.addEventListener("visibilitychange", animate);
  motion.onclick = () => {
    still = !still;
    motion.setAttribute("aria-pressed", String(still));
    motion.title = still ? "光の動きを再開" : "光の動きを止める";
    animate();
  };
  const toggleLabel = () => {
    expand.title = dialog.open ? "閉じる" : "経路を拡大";
    expand.setAttribute("aria-label", expand.title);
  };
  expand.onclick = () => {
    if (dialog.open) return dialog.close();
    dialog.append(orbit);
    dialog.showModal();
    toggleLabel();
    layout();
    expand.focus({ preventScroll: true });
  };
  dialog.onclose = () => {
    dialog.before(orbit);
    toggleLabel();
    layout();
    if (!orbit.hidden) expand.focus({ preventScroll: true });
  };
  const svg = (tag, attributes) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
    return el;
  };
  function inspect(index) {
    selected = index;
    details.hidden = index < 0;
    key.hidden = index >= 0;
    for (const [i, b] of map.querySelectorAll("button").entries())
      b.setAttribute("aria-pressed", String(i === index));
    details.textContent = index < 0 ? "" : map.querySelectorAll("button")[index].title;
  }
  function layout() {
    if (!model || !map.clientWidth) return;
    width = map.clientWidth;
    const { nodes } = model,
      levels = [],
      rows = [];
    for (const [i, n] of nodes.entries()) {
      let level = n.parents.length ? 1 + Math.max(...n.parents.map((p) => levels[p])) : 0;
      (rows[level] ??= []).push(i);
      levels.push(level);
    }
    const big = dialog.open,
      gap = big ? Math.min(104, Math.max(74, (innerHeight * 0.8 - 105) / rows.length)) : 56;
    const positions = [];
    let y = big ? 38 : 23;
    for (const row of rows) {
      const cols = Math.max(3, Math.floor(width / 125));
      for (let i = 0; i < row.length; i += cols) {
        const group = row.slice(i, i + cols);
        const unit = width / group.length;
        group.forEach((index, k) => (positions[index] = { x: (k + 0.5) * unit, y, unit }));
        y += gap;
      }
    }
    map.style.height = y - gap + (big ? 65 : 50) + "px";
    const wires = svg("svg", { width: "100%", height: "100%", "aria-hidden": "true" });
    const buttons = map.querySelectorAll("button");
    positions.forEach(({ x, y, unit }, i) => {
      const b = buttons[i];
      b.style.setProperty("--delay", (levels[i] % 4) * 0.46 - 1.85 + "s");
      Object.assign(b.style, { left: x + "px", top: y + "px", width: unit - 3 + "px" });
      const node = nodes[i];
      for (const parent of node.parents) {
        const p = positions[parent],
          mid = (p.y + y) / 2;
        const d =
          "M" + p.x + " " + p.y + " C" + p.x + " " + mid + " " + x + " " + mid + " " + x + " " + y;
        const active = node.state === "current" || node.state === "path";
        const line = (cls) =>
          wires.append(
            svg("path", {
              d,
              class: cls,
              pathLength: 100,
              style: "--delay:" + ((levels[i] % 4) * 0.46 - 1.85) + "s",
            }),
          );
        if (active) line("aura");
        line(active ? "lit" : node.state === "alternative" ? "optional" : "");
        if (active && model.live) line("impulse");
      }
    });
    map.querySelector("svg")?.remove();
    map.prepend(wires);
  }
  new ResizeObserver(() => {
    if (map.clientWidth !== width) layout();
  }).observe(map);
  return function draw(value) {
    const signature = JSON.stringify(value);
    if (signature === last) return;
    last = signature;
    const focus = map.contains(document.activeElement)
      ? Number(document.activeElement.dataset.index)
      : -1;
    const prior = model;
    model = value;
    orbit.hidden = !model;
    map.replaceChildren();
    animate();
    if (!model) {
      if (dialog.open) dialog.close();
      selected = -1;
      details.textContent = "";
      return;
    }
    const { nodes, current, replay } = model;
    const state = nodes[current].state;
    orbit.dataset.state = state;
    byId("orbitState").textContent = (replay ? "再現 ・ " : "") + states[state];
    const kinds = new Set(nodes.map((n) => n.state));
    key.replaceChildren();
    for (const kind of ["path", "current", "pending", "alternative"]) {
      if (!kinds.has(kind)) continue;
      const label = elt("span", states[kind]);
      label.dataset.kind = kind;
      key.append(label);
    }
    nodes.forEach(({ label, state, parents, detail }, i) => {
      const b = button("", () => inspect(i === selected ? -1 : i));
      const lines = [states[state] + " ・ " + label, detail];
      if (parents.length) lines.push((state === "recorded" ? "前の操作 ・ " : "目的 ・ ") + parents.map((p) => nodes[p].label).join("、"));
      const children = nodes.filter((n) => n.parents.includes(i));
      if (children.length) lines.push((state === "recorded" ? "後の操作 ・ " : "手段・条件 ・ ") + children.map((n) => n.label).join("、"));
      b.title = lines.filter(Boolean).join("\n");
      b.setAttribute("aria-label", b.title);
      b.dataset.kind = state;
      b.dataset.index = String(i);
      b.append(elt("i"), elt("span", label));
      map.append(b);
    });
    inspect(selected >= 0 && nodes[selected]?.label === prior?.nodes[selected]?.label ? selected : -1);
    layout();
    if (focus >= 0)
      map
        .querySelectorAll("button")
        [nodes[focus]?.label === prior?.nodes[focus]?.label ? focus : current]?.focus({
          preventScroll: true,
        });
  };
})();
`;
