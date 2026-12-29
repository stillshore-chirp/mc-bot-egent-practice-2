import { blockLabels } from "./block-labels.js";
import { goalModel, goalView, goalMarkup, goalStyle } from "./goal-graph.js";
// Back to front, in a 172 × 124 design grid. No image or animation loop.
const terraces = [
  [86, 17],
  [64, 48],
  [108, 40],
  [42, 75],
  [86, 68],
  [130, 61],
  [20, 100],
  [64, 89],
  [108, 83],
  [152, 87],
  [42, 117],
  [86, 111],
  [130, 110],
] as const;

// The snapshot used by read-only viewers has no private plan details or replay.
export const activityMarkup = `
<section id="activity" class="widget historic" data-label="行動と目標" aria-label="行動と進み具合">
  <div class="missionBody">
  <div class="nowBlock">
    <div class="strata" aria-hidden="true">${terraces.map(() => "<i></i>").join("")}</div>
    <div class="actLine"><span id="nowLabel">今していること</span><span id="nowTime"></span></div>
    <div id="nowVerb" role="status">観測待ち</div>
    <div id="nowTarget" class="clip"></div>
    <div id="nowLast" class="clip"></div><div id="taskAmount" hidden></div>
  </div>
  ${goalMarkup}
  <div class="goalBlock">
    <div class="actGoals">
      <div><span id="goalLabel">最終目標</span><div id="actGoal" class="clip"></div></div>
      <span class="actArrow" aria-hidden="true">→</span>
      <div><span id="phaseLabel">目先の目標</span><div id="actPhase" class="clip"></div></div>
      <button type="button" id="expandActivity" aria-expanded="false">手順と達成条件</button>
    </div>
    <div id="actSteps" aria-label="行動の流れ"></div>
    <div id="actCondition"></div>
    <div class="actLine"><span>次の一手</span><div id="actNext" class="clip"></div></div>
    <div id="actSaved"></div>
  </div>
  <div class="resultBlock">
    <div class="actLine"><b id="actJudgment"></b><span id="actProgress"></span></div>
    <div id="actReason" class="clip"></div>
    <div id="actBars" role="group" aria-label="直近60秒の操作結果。5秒ごとの棒を選択して再現"></div>
    <div id="actKey"></div>
  </div>
  <button id="decisionLink" aria-controls="decisions">判断モニターを開く  →</button>
  <div class="actActions"><button id="recordsLink">判断と実行の記録  →</button><button id="runtimeLink">稼働詳細</button></div>
  </div>
</section>`;

export const activityStyle = `
${goalStyle}
#current{max-width:min(100%,420px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#activity{overflow:hidden;resize:vertical;font-size:13px;font-variant-numeric:tabular-nums;line-height:1.45}
#activity .missionBody>div{padding:10px 14px;min-width:0;background:var(--surface);display:flex;flex-direction:column;gap:4px;justify-content:space-between}
#activity .nowBlock{position:relative;isolation:isolate;overflow:hidden;background:radial-gradient(ellipse at 94% 55%,#7442bd,transparent 63%),linear-gradient(110deg,#32205e,#48238f);box-shadow:inset 3px 0 #b593ff;text-shadow:0 1px 3px #1e083e}
.nowBlock .strata{position:absolute;z-index:-1;pointer-events:none;bottom:0;right:0;width:39%;aspect-ratio:172/124;max-height:100%;overflow:hidden;mask-image:linear-gradient(90deg,transparent,#000 62%);opacity:.75}
.strata i{position:absolute;width:25.58%;height:50%;clip-path:polygon(50% 0,100% 19.35%,100% 80.65%,50% 100%,0 80.65%,0 19.35%);background:linear-gradient(90deg,#7140c8 49%,#a47beb 50%,#351774 51%)}
.strata i:before{content:"";position:absolute;inset:0 0 61.3%;clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%);background:linear-gradient(120deg,#9470eb,#d2bbff)}
${terraces.map(([x, y], i) => `.strata i:nth-child(${i + 1}){left:${((x - 22) * 100) / 172}%;top:${((y - 12) * 100) / 124}%}`).join("\n")}
#activity .nowBlock #nowLast{color:#e4ddfa}
#activity .nowBlock #nowVerb{text-shadow:0 2px 0 #4c2292,0 0 8px #230d49}
#activity.expanded .strata,#activity .nowBlock:has(#nowTime:not(:empty)) .strata{opacity:.32}
#dashboard.past #activity .strata{display:none}
#activity .actLine,#activity .actGoals,#actSteps,#actKey{display:flex;gap:9px;align-items:center}
#activity .actGoals>div{flex:1;min-width:0}
#activity .actGoals span,#activity .actLine>span,#nowLast,#actKey{color:var(--quiet);font-size:12px}
#activity .actGoals .actArrow{font-size:19px}
#activity .actLine>span{flex:none}
#activity .actLine #nowLabel,#activity .actLine #nowTime{color:#e4dbff}
#nowTime,#actProgress{margin-left:auto}
#activity #nowVerb{font-weight:750;font-size:clamp(20px,1.6vw,25px);letter-spacing:.02em;color:#ffffff;line-height:1.2;overflow-wrap:anywhere}
#actGoal,#actPhase{font-size:15px;font-weight:650}
#activity #expandActivity{font-size:12px;min-height:26px;padding:2px 7px}
#activity .clip,#actSteps{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#activity.expanded .clip,#activity.expanded #actSteps{white-space:normal;overflow-wrap:anywhere;flex-wrap:wrap}
#actSteps{gap:6px;color:var(--quiet)}
#actSteps:before{content:"手順";font-size:12px;flex:none;color:var(--quiet)}
#actSteps.pastResults:before{content:"直近"}
#actSteps span:not(.running):not(.upcoming){color:#c2bfdb}
#actSteps span{padding:3px 9px;border:1px solid #534a74;border-radius:6px;background:#2a2644;color:#d2cbea;font-size:12px}
#actSteps .running{border-color:#ae8bff;background:#482d7d;color:#f6f1ff}
#actSteps .upcoming{border-style:dashed;color:#d5c7ff}
#actNext{color:#dfdafa}
#activity:not(.expanded) #actCondition,#actCondition:empty,#activity:not(.expanded) #actSaved,#actSaved:empty{display:none}
#actSaved{border-top:1px solid var(--line);padding-top:7px;color:var(--muted);font-size:13px;overflow-wrap:anywhere}
#actCondition{color:#cecce8;overflow-wrap:anywhere}
#actJudgment{font-size:16px;color:#ded9fa}
#actJudgment[data-tone=good]{color:#86ebc9}
#actJudgment[data-tone=warn]{color:#ffcc78}
#actJudgment[data-tone=bad]{color:#ff91a9}
#actBars[hidden]{display:none}
#actBars{display:grid;grid-template-columns:repeat(12,1fr);gap:3px;align-items:end}
#console #actBars button{height:30px;min-height:0;padding:0;border:0;border-radius:3px;background:#362f53;box-shadow:inset 0 1px 3px #140a2a99;display:flex;flex-direction:column-reverse;overflow:hidden;width:100%}
#console #actBars button:disabled{background:linear-gradient(#17152a,#2f2a48)}
#actBars button:enabled:hover,#actBars button:focus-visible{outline:2px solid #eedfff}
#actBars i{display:block;width:100%}
#actKey{justify-content:space-between;gap:3px;flex-wrap:wrap}
#actKey span:before{content:"";display:inline-block;background:var(--color);width:7px;height:7px;border-radius:1px;margin-right:4px}
#activity .confirmed{--color:#74dec3}
#activity .failure{--color:#ff83a1}
#activity .otherResult{--color:#f4c16c}
#actBars i{background:var(--color)}
#dashboard.past #activity .nowBlock{background:#302719;box-shadow:inset 3px 0 #ffbe68}
#dashboard.past #activity .nowBlock span{color:#ffd093}
#dashboard.detached #activity,#dashboard.past #current{display:none}
@media(max-width:1140px){#activity{grid-template-columns:1fr 1fr}#activity .goalBlock{grid-area:2/1/3/3}}
@media(max-width:620px){#activity{display:flex;flex-direction:column}#activity .missionBody>div{padding:9px 11px}#activity .actGoals{gap:5px}#actGoal,#actPhase{font-size:13px}#activity .actGoals>div>.clip,#activity #nowTarget,#activity #nowLast{white-space:normal;overflow-wrap:anywhere}
#activity:not(.expanded) .clip:not(span){display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}#actSteps{flex-wrap:wrap}#activity #actReason,#activity #actNext{white-space:normal;overflow-wrap:anywhere}}
`;

export const activityModel = String.raw`
${goalModel}
function actDuration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds >= 3600)
    return Math.floor(seconds / 3600) + "時間" + Math.floor((seconds % 3600) / 60) + "分";
  return (seconds >= 60 ? Math.floor(seconds / 60) + "分" : "") + (seconds % 60) + "秒";
}
function actName(op) {
  return operationLabels[op?.kind] || op?.kind || "操作";
}
const actItems = {
  gravel:"砂利",sand:"砂",granite:"花崗岩",diorite:"閃緑岩",andesite:"安山岩",tuff:"凝灰岩",deepslate:"深層岩",cobbled_deepslate:"深層岩の丸石",calcite:"方解石",clay:"粘土",clay_ball:"粘土玉",sandstone:"砂岩",grass_block:"草ブロック",moss_block:"苔ブロック",mossy_cobblestone:"苔むした丸石",obsidian:"黒曜石",netherrack:"ネザーラック",basalt:"玄武岩",blackstone:"ブラックストーン",
  raw_iron:"鉄の原石",raw_gold:"金の原石",raw_copper:"銅の原石",copper_ingot:"銅インゴット",gold_ingot:"金インゴット",gold_nugget:"金塊",iron_nugget:"鉄塊",netherite_ingot:"ネザライトインゴット",coal_block:"石炭ブロック",quartz:"ネザークォーツ",nether_quartz_ore:"ネザークォーツ鉱石",nether_gold_ore:"ネザー金鉱石",ancient_debris:"古代の残骸",lapis_lazuli:"ラピスラズリ",redstone:"レッドストーンダスト",diamond:"ダイヤモンド",emerald:"エメラルド",amethyst_shard:"アメジストの欠片",
  wheat:"小麦",wheat_seeds:"小麦の種",beetroot_seeds:"ビートルートの種",potato:"ジャガイモ",baked_potato:"ベイクドポテト",sugar_cane:"サトウキビ",sugar:"砂糖",pumpkin:"カボチャ",melon_slice:"スイカの薄切り",egg:"卵",hay_block:"干草の俵",beef:"生の牛肉",cooked_beef:"ステーキ",porkchop:"生の豚肉",cooked_porkchop:"焼き豚",chicken:"生の鶏肉",cooked_chicken:"焼き鳥",mutton:"生の羊肉",cooked_mutton:"焼き羊肉",salmon:"生鮭",cooked_salmon:"焼き鮭",cod:"生鱈",cooked_cod:"焼き鱈",golden_apple:"金のリンゴ",
  rotten_flesh:"腐った肉",bone:"骨",bone_meal:"骨粉",leather:"革",feather:"羽根",string:"糸",spider_eye:"クモの目",gunpowder:"火薬",slime_ball:"スライムボール",ender_pearl:"エンダーパール",lead:"リード",shears:"ハサミ",bucket:"バケツ",water_bucket:"水入りバケツ",lava_bucket:"溶岩入りバケツ",bow:"弓",arrow:"矢",crossbow:"クロスボウ",fishing_rod:"釣竿",flint_and_steel:"火打石と打ち金",compass:"コンパス",clock:"時計",ladder:"はしご",glass:"ガラス",barrel:"樽",smoker:"燻製器",blast_furnace:"溶鉱炉",lantern:"ランタン",campfire:"焚き火",rail:"レール",minecart:"トロッコ",anvil:"金床",stone_bricks:"石レンガ",cobblestone_slab:"丸石のハーフブロック",cobblestone_stairs:"丸石の階段",cobblestone_wall:"丸石の塀",
  furnace:"かまど",stick:"棒",apple:"リンゴ",bread:"パン",beetroot:"ビートルート",carrot:"ニンジン",coal:"石炭",charcoal:"木炭",flint:"火打石",paper:"紙",map:"白紙の地図",filled_map:"地図",book:"本",shield:"盾",iron_ingot:"鉄インゴット",iron_pickaxe:"鉄のツルハシ",stone_axe:"石の斧",spruce_planks:"トウヒの板材",birch_planks:"シラカバの板材",
  oak_log: "オークの原木",
  birch_log: "シラカバの原木",
  spruce_log: "トウヒの原木",
  oak_planks: "オークの板材",
  cobblestone: "丸石",
  stone: "石",
  dirt: "土",
  crafting_table: "作業台",
  chest: "チェスト",
  trapped_chest: "トラップチェスト",
  leaf_litter: "落ち葉",
  wildflowers: "野花",
  torch: "松明",
  wooden_pickaxe: "木のツルハシ",
  stone_pickaxe: "石のツルハシ",
  player: "プレイヤー",
  zombie: "ゾンビ",
  skeleton: "スケルトン",
  creeper: "クリーパー",
};
function nameSeries(prefixes,suffixes) {
  for(const [id,material] of Object.entries(prefixes))
    for(const [part,label] of Object.entries(suffixes))
      actItems[id+"_"+part]=material+"の"+label;
}
nameSeries({wooden:"木",stone:"石",copper:"銅",iron:"鉄",golden:"金",diamond:"ダイヤモンド",netherite:"ネザライト",leather:"革",chainmail:"チェーン"},
 {pickaxe:"ツルハシ",axe:"斧",shovel:"シャベル",hoe:"クワ",sword:"剣",helmet:"ヘルメット",chestplate:"チェストプレート",leggings:"レギンス",boots:"ブーツ"});
nameSeries({oak:"オーク",birch:"シラカバ",spruce:"トウヒ",jungle:"ジャングル",acacia:"アカシア",dark_oak:"ダークオーク",pale_oak:"ペールオーク",mangrove:"マングローブ",cherry:"サクラ"},
 {log:"原木",wood:"木",leaves:"葉",sapling:"苗木",planks:"板材",slab:"ハーフブロック",stairs:"階段",fence:"フェンス",fence_gate:"フェンスゲート",door:"ドア",trapdoor:"トラップドア",boat:"ボート",sign:"看板",button:"ボタン",pressure_plate:"感圧板"});
nameSeries({white:"白色",black:"黒色",gray:"灰色",light_gray:"薄灰色",red:"赤色",pink:"桃色",orange:"橙色",yellow:"黄色",lime:"黄緑色",green:"緑色",cyan:"青緑色",light_blue:"空色",blue:"青色",purple:"紫色",magenta:"赤紫色",brown:"茶色"},{bed:"ベッド",wool:"羊毛",carpet:"カーペット",dye:"染料",stained_glass:"色付きガラス"});
for(const [id,label] of Object.entries({iron:"鉄",copper:"銅",gold:"金",coal:"石炭",diamond:"ダイヤモンド",redstone:"レッドストーン",lapis:"ラピスラズリ",emerald:"エメラルド"})){
  actItems[id+"_ore"]=label+"鉱石";
  actItems["deepslate_"+id+"_ore"]="深層"+label+"鉱石";
  actItems[id+"_block"]=label+"ブロック";
}
function itemLabel(id){
  const key=id?.replace(/^minecraft:/,"");
  return Object.hasOwn(actItems,key)?actItems[key]:id;
}
${blockLabels}
function actVerb(op, name) {
  if (!op) return "";
  const noun = op.kind === "attack" && name ? npcName(name) : itemLabel(name);
  const verb = {
    dig: "採掘",
    attack: "攻撃",
    collect_item: "回収",
    place: "設置",
    equip: "装備",
    craft: "クラフト",
    consume: "食べる",
    toss: "落とす",
  }[op.kind];
  return noun && verb ? noun + "を" + verb : actName(op);
}
function actTarget(op) {
  if (!op) return "";
  const p = op.position || op.offset || op.target?.position || op.target;
  const entity = op.entityId ?? op.target?.entityId;
  const keys = {
    forward: "前進",
    back: "後退",
    left: "左",
    right: "右",
    jump: "ジャンプ",
    sprint: "ダッシュ",
    sneak: "スニーク",
  };
  return [
    op.item && itemLabel(op.item) + (op.count ? " ×" + op.count : ""),
    Number.isFinite(p?.x) &&
      (op.offset ? "相対 " : "") + [p.x, p.y, p.z].map((n) => +n.toFixed(1)).join(", "),
    entity && "対象 #" + entity,
    op.controls &&
      Object.keys(keys)
        .filter((k) => op.controls[k])
        .map((k) => keys[k])
        .join("・"),
    op.slot != null && "スロット " + op.slot,
    op.sourceSlot != null && "スロット " + op.sourceSlot + " → " + op.destinationSlot,
  ]
    .filter(Boolean)
    .join(" ・ ");
}
function actDescription(op) {
  return [actName(op), actTarget(op)].filter(Boolean).join(" ・ ");
}
// Read the frame's own bounded result window. Do not remember UI state:
// scrubbing backwards, changing dimensions and opening a second tab must agree.
function recentActivity(results) {
  const rows = [];
  for (const r of results) {
    if (!Number.isFinite(r.at) || (r.status === "successful" && (r.kind === "look" || r.kind === "look_sweep")))
      continue;
    const last = rows.at(-1);
    if (last && last.kind === r.kind && last.task?.title === r.task?.title && last.status === r.status) {
      last.count++;
      last.at = r.at;
      last.task = r.task;
    } else rows.push({ ...r, count: 1 });
  }
  return rows.slice(-3);
}
function nextCheck(reason) {
  switch (reason) {
    case "autonomous budget check": return "自律判断の利用枠を再確認";
    case "verify mission against fresh world": return "作業後の状況を再確認";
    case "Recheck furnace after processing": return "かまどの状態を再確認";
    case "recheck worksite safety": return "作業場所の安全を再確認";
    case "await scheduled work": return "予約の開始条件を確認";
    case "continue fieldwork": return "作業の続きを判断";
    default: return "";
  }
}
// The operation that is running is still the first saved step until recordOutcome.
function activityAt(s, at, speed, results, position) {
  results = results.filter((r) => r.at == null || (r.at <= at && r.at >= at - 60000));
  const paused = s.stopped || !s.running || s.mode === "pause";
  const op = !paused && s.currentOperation;
  const steps = s.plan?.steps || [];
  const running = op && s.executingHead ? steps[0]?.operation : null;
  const job = s.mission?.status === "working" ? s.mission : null;
  const next = paused || s.interrupting ? [] : op ? (running ? steps.slice(1) : []) : steps;
  if (
    running?.kind === "look" &&
    !s.interrupting &&
    !next.length &&
    ["dig", "place", "open_window"].includes(job?.selected?.kind)
  ) {
    next.push({ operation: job.selected, expectedOutcome: "現地確認後に試行" });
  }
  const work = !job && !s.dailyTask && s.work?.status === "active" ? s.work : null;
  // An old completed job must not take over a new, unrelated goal.
  const daily = !job && !work && s.dailyTask;
  const idle = !daily && !job && !work && !op && !s.thinking && !steps.length;
  // ControlRoom.progress() may return the newest archived reservation.
  // Neither its position in the list nor a completed work record dates it.
  // In auto mode the queue can wait for a reply while daily work continues.
  // Keep the question in notifications, never splice it between operations.
  const pending = ["waiting", "queued", "paused"].includes(s.mission?.status) &&
    !(s.mode === "auto" && s.mission.status === "waiting");
  const prior =
    idle && pending && (!s.goal || s.goal.source === "self")
      ? s.mission
      : null;
  const previousWork = idle && !s.goal && !prior && s.work?.status === "blocked" ? s.work : null;
  const waiting = idle && !paused && !prior && !previousWork && !s.expedition &&
    (!s.goal || s.goal.source === "self") &&
    (!s.mode || s.mode === "auto");
  // A saved goal can coexist with a local check, but unrelated history
  // must never be attributed to that goal.
  const resting = waiting && !s.goal;
  const wake = Date.parse(s.nextWakeAt);
  const check = waiting && wake > at ? nextCheck(s.wakeReason) : "";
  // A budget timer and the local world checks are independent. Only
  // retain a prior assessment from this wait, using the sample's clock.
  const budgetWait = !!check && s.wakeReason === "autonomous budget check";
  const upkeep = waiting && !s.interrupting && s.upkeep && s.upkeep.at <= at &&
    (at - s.upkeep.at < 15000 || (budgetWait && wake - s.upkeep.at <= 181000)) &&
    (!s.lastOutcome || !(Date.parse(s.lastOutcome.observedAt) > s.upkeep.at)) ? s.upkeep : null;
  const history = resting ? recentActivity(results) : [];
  const latest = history.at(-1);
  const activeGoal = prior || daily ? null : s.goal;
  const local = !job && !work && !daily && !activeGoal && running && s.plan?.purpose;
  const goal =
    job?.goal ||
    job?.title ||
    (work && s.workGoal?.title) ||
    daily?.title ||
    activeGoal?.title ||
    local ||
    prior?.goal ||
    prior?.title ||
    (previousWork && s.workGoal?.title) ||
    latest?.task?.title ||
    (upkeep && "生活物資と拠点の管理") ||
    "未設定";
  const phase =
    job?.phase ||
    work?.phase ||
    daily?.phase ||
    (local && actName(op)) ||
    s.plan?.purpose ||
    (op && actName(op)) ||
    prior?.phase ||
    previousWork?.phase ||
    latest?.task?.phase ||
    (latest && actName(latest)) ||
    upkeep?.reason ||
    check ||
    (paused ? "停止中" : s.thinking ? "次の行動を判断中" : "次の行動は未決定");
  const blocked = previousWork?.status === "blocked";
  const reason = {
    no_path: "経路が見つからない",
    path_timeout: "経路探索が時間切れ",
    path_failed: "経路探索に失敗",
    target_unobservable: "対象を観測できない",
    entity_removed: "対象が消失",
    goto_rejected: "移動できない",
    pickup_out_of_range: "回収範囲外",
    item_not_in_inventory: "所持品にない",
    no_recipe_for_current_inventory_and_surface: "素材または作業台が不足",
    deadline_expired: "制限時間を超過",
  }[s.lastReason];
  const timberOp = work?.resource === "log" && !s.workInterrupted &&
    (op?.kind === "dig" ? "原木を切る" : op?.kind === "collect_item" ? "原木を拾う" : "");
  const verb = s.stopped
    ? "永続停止中"
    : !s.running
      ? "停止中"
      : s.mode === "pause"
        ? "一時停止中"
        : op
          ? (timberOp || actVerb(op, s.targetName || running?.item)) +
            (s.interrupting ? " ・ 中断処理中" : "")
          : s.thinking
            ? "次の行動を判断中"
            : s.mode === "manual"
              ? "手動入力待ち"
              : prior?.status === "waiting"
                ? "確認待ち"
                : prior?.status === "queued" || s.mode === "queue"
                  ? "予約待ち"
                  : "待機中";
  const since = Date.parse(op?.startedAt);
  const elapsed = Number.isFinite(since) ? actDuration(at - since) + " 経過" : "";
  const dest = running?.kind === "move_to" && running.position;
  const target =
    [
      actTarget(running),
      op && !Number.isFinite(speed) && !running && "操作中",
      dest &&
        position &&
        "直線 " +
          Math.hypot(position.x - dest.x, position.y - dest.y, position.z - dest.z).toFixed(1) +
          " m",
      op && Number.isFinite(speed) && "水平 " + speed.toFixed(1) + " m/s",
    ]
      .filter(Boolean)
      .join(" ・ ") ||
    (paused
      ? "操作を停止しています"
      : s.thinking
        ? "判断の完了待ち"
        : blocked && s.usage?.budget?.lastBlock === "no_progress"
          ? "前回の自律判断制限 ・ 進展なし"
          : blocked
            ? "前の作業を保留中"
            : prior?.status === "waiting"
              ? prior.phase
              : upkeep ? (at - upkeep.at < 15000 ? "" : "前回の判断 ・ ") + upkeep.reason
              : wake > at
                ? check ? actDuration(wake - at) + "後に" + check : "次の確認まで " + actDuration(wake - at)
                : "実行中の操作なし");
  const last = s.lastOutcome;
  const ago = Date.parse(last?.observedAt);
  const recent =
    last && ago <= at
      ? "直前 " +
        (operationLabels[last.operationKind] || last.operationKind) +
        " ・ " +
        (outcomeLabels[last.status] || last.status) +
        (reason ? "（" + reason + "）" : "") +
        " ・ " +
        actDuration(at - ago) +
        "前"
      : "直前の操作記録なし";
  const proposed = next[0]?.operation;
  const intention = paused
    ? "再開後に再判断"
    : s.interrupting
      ? "中断後に再判断"
      : proposed
        ? actDescription(proposed) +
          (next[0].expectedOutcome ? " ／ " + next[0].expectedOutcome : "")
        : op
          ? "操作結果を確認後に再判断"
          : s.thinking
            ? "判断待ち"
            : prior?.status === "waiting"
              ? "回答待ち"
              : prior?.status === "queued"
                ? "開始条件待ち"
                : upkeep ? (check ? actDuration(wake-at) + "後に" + check : "周囲と持ち物を再確認")
                : check ? "再確認後に判断" : "未決定";
  const route = [];
  const pastResults = !op && !next.length && results.length > 0;
  if (op && results.length) {
    const prev = results.at(-1);
    route.push(["直前 " + actName(prev) + "・" + outcomeLabels[prev.status], ""]);
  }
  if (op) route.push([(s.interrupting ? "中断中 " : "実行中 ") + actName(op), "running"]);
  for (const [i, step] of next.entries())
    route.push([(i ? "" : "候補 ") + actName(step.operation), "upcoming"]);
  if (!route.length) {
    for (const r of results.slice(-3))
      route.push([actName(r) + "・" + outcomeLabels[r.status], ""]);
    if (!route.length) route.push([paused ? "停止中" : upkeep ? "状況を再確認" : "操作計画なし", ""]);
  }
  const mission = job || prior;
  const field = work || previousWork;
  const progress = mission?.total
    ? "設計一致 " + mission.matched + " / " + mission.total
    : job
      ? "再試行 " + job.tries + " 回"
      : field
        ? "進展 " + field.changes + " 回"
        : "";
  const judge = () => {
    if (paused) return ["停止中", "再開まで判定を保留", ""];
    if (prior?.status === "waiting" || prior?.status === "paused")
      return ["要確認", prior.phase, "warn"];
    if (blocked) return ["作業を保留", previousWork.phase, "warn"];
    if (latest) {
      const result = outcomeLabels[latest.status] || "未確認";
      const title = [latest.task?.title, latest.task?.phase || actName(latest)].filter(Boolean);
      return ["直近の操作 ・ " + result, title.join(" ・ "),
        latest.status === "successful" ? "" : latest.status === "failed" ? "bad" : "warn"];
    }
    if (upkeep?.needs?.length) return ["残っている作業",upkeep.needs.join(" ・ "),""];
    if (resting && !results.length)
      return ["判定保留", "直近60秒の観測範囲に操作の記録なし", ""];
    if (job?.tries >= 2) return ["苦戦中", job.tries + " 回連続で再試行", "bad"];
    if (work?.idle >= 4) return ["進展が停滞", work.idle + " 操作連続で進展なし", "warn"];
    if (job?.tries) return ["再試行中", job.phase, "warn"];
    if (work?.changes > 0 && work.idle === 0) return ["順調", "直近の作業で進展を確認", "good"];
    const tail = results.slice(-3);
    if (tail.length >= 2 && tail.slice(-2).every((x) => x.status === "failed"))
      return ["操作に苦戦", "直近の操作が2回連続で失敗", "bad"];
    if (tail.length === 3 && tail.every((x) => x.status === "successful"))
      return ["操作は順調", "直近3操作の成功を確認", "good"];

    if (tail.at(-1)?.status === "failed")
      return ["直近の操作に失敗", reason || actName(tail.at(-1)) + " の結果を確認", "warn"];
    return [
      "判定保留",
      results.length ? "操作の成否と目標の進展は別集計" : "観測範囲に操作結果なし",
      "",
    ];
  };
  return {
    context: {field, mission, daily, history, resting, previous: !!(prior || previousWork), nextStep: next[0], timberOp},
    verb,
    elapsed,
    target,
    recent,
    goal,
    phase: blocked ? s.workGoal?.successCondition || phase : phase,
    condition: mission
      ? mission.condition
      : field
        ? s.workGoal?.successCondition
        : activeGoal?.successCondition,
    intention,
    route,
    pastResults,
    progress,
    judgment: judge(),
    saved: s.savedGoal?.title ? "目標の記録 ・ " + s.savedGoal.title : "",
    goalLabel:
      local ? "現在の作業" : latest ? "直近の作業" : field?.objective && !previousWork ? "取り組み中の目標" : prior?.status === "queued"
        ? "予約の目標"
        : prior?.status === "waiting" ? "回答待ちの目標"
        : prior || previousWork
          ? "前の作業"
          : upkeep && !activeGoal ? "確認対象" : "最終目標",
    phaseLabel:
      local ? "操作" : latest ? "直近の手順" : blocked && s.workGoal?.successCondition
        ? "達成条件"
        : prior || previousWork
          ? "作業の状態"
          : upkeep ? "直近の判断" : check ? "次の確認" : "目先の目標",
  };
}
`;

export const activity = String.raw`
${activityModel}
const activityBox = byId("activity");
${goalView}
byId("expandActivity").onclick = function () {
  const expanded = activityBox.classList.toggle("expanded");
  this.setAttribute("aria-expanded", String(expanded));
  this.textContent = expanded ? "手順を閉じる" : "手順と達成条件";
};
function actText(id, value) {
  const el = byId(id);
  if (el.textContent !== value) el.textContent = el.title = value;
}
const resultClasses = ["confirmed", "failure", "otherResult"];
const bars = Array.from({ length: 12 }, () => {
  const bar = button("", () => seek(Number(bar.dataset.at)));
  bar.disabled = true;
  for (const className of resultClasses) bar.append(elt("i", "", className));
  byId("actBars").append(bar);
  return bar;
});
function resultChart(r) {
  const totals = [0, 0, 0],
    start = r.at - 60000;
  const buckets = bars.map(() => ({ counts: [0, 0, 0], items: [] }));
  for (const item of r.results) {
    const pos = Math.min(11, Math.floor((item.at - start) / 5000));
    if (pos < 0) continue;
    const k = item.status === "successful" ? 0 : item.status === "failed" ? 1 : 2;
    totals[k]++;
    buckets[pos].counts[k]++;
    buckets[pos].items.push(item);
  }
  const peak = Math.max(1, ...buckets.map((b) => b.items.length));
  const first = r.points[0]?.[0] ?? r.at;
  bars.forEach((bar, i) => {
    const b = buckets[i],
      from = start + i * 5000,
      until = from + 5000;
    bar.disabled = until < first;
    bar.dataset.at = String(Math.max(from, first));
    const info = b.items.map((x) => actName(x) + "・" + outcomeLabels[x.status]);
    const tip =
      clockLabel(from) +
      " ～ " +
      clockLabel(until) +
      " ／ " +
      (bar.disabled ? "未観測" : info.join(" → ") || "操作結果なし") +
      (bar.disabled ? "" : " ／ 選択して再現");
    bar.title = tip;
    bar.setAttribute("aria-label", tip);
    b.counts.forEach((n, k) => {
      bar.children[k].style.height = (100 * n) / peak + "%";
    });
  });
  const key = clear("actKey");
  key.append(
    document.createTextNode("直近" + Math.min(60, Math.round((r.at - first) / 1000)) + "秒"),
  );
  ["成功", "失敗", "中断等"].forEach((v, k) =>
    key.append(elt("span", v + " " + totals[k], resultClasses[k])),
  );
  key.title = "1本5秒。高さは操作件数、右端が最新。中断等は中断・取消・未確認。";
}
byId("actBars").onkeydown=e=>{
  if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
  const choices=bars.filter(b=>!b.disabled),n=choices.indexOf(e.target);
  if(n<0)return;
  e.preventDefault();
  choices[clamp(({Home:0,End:choices.length-1,ArrowLeft:n-1,ArrowRight:n+1})[e.key],0,choices.length-1)].focus();
};
function showTaskAmount(s,v){
  const box=byId("taskAmount"),job=s.mission?.status==="working"?s.mission:null;
  let total,count,task,unit;
  if(job?.total){
    total=job.total;count=job.matched;task="設計一致";unit="ブロック";
  }else if(job?.supply&&v?.stock){
    total=job.supply.count;count=v.stock[job.supply.item]||0;
    task=itemLabel(job.supply.item)+" ・ 所持";unit="個";
  }else if(!job&&s.work?.activity==="timber"&&s.work.status==="active"&&v?.stock){
    total=s.work.targetLogs;
    count=Object.entries(v.stock).reduce((n,[key,value])=>key.endsWith("_log")?n+value:n,0);
    task="原木 ・ 所持";unit="個";
  }
  box.hidden=!(total>0&&Number.isFinite(count));
  if(box.hidden)return;
  const text=task+"  "+count+" / "+total+" "+unit+"  "+(count<total?"残り "+(total-count):"数量到達");
  if(box.title===text)return;
  box.title=text;box.replaceChildren(elt("b",text));
  const gauge=elt("div",undefined,"track"),fill=elt("i");
  fill.style.width=Math.min(100,100*count/total)+"%";
  gauge.append(fill);box.append(gauge);
  if(unit==="個")box.append(elt("small","所持数のみ ・ 納品は別途確認"));
}
let activityTimer;
function resetActivity(reason) {
  if (popup) return;
  clearTimeout(activityTimer);
  routeDisplay(null);
  byId("taskAmount").hidden=true;
  for (const id of [
    "nowTime",
    "nowTarget",
    "nowLast",
    "actGoal",
    "actPhase",
    "actNext",
    "actJudgment",
    "actProgress",
    "actReason",
  ])
    actText(id, "");
  clear("actSteps");
  actText("actKey", "");
  byId("actBars").hidden = true;
  actText("nowLabel", historyAt ? "再現時の行動" : "今していること");
  actText("actCondition", "");
  actText("actSaved", "");
  actText("goalLabel", "最終目標");
  actText("phaseLabel", "目先の目標");
  actText("nowVerb", reason);
  if (!historyAt) actText("current", reason);
}
function showActivity(r) {
  if (popup) return;
  if (r.gap) return resetActivity("観測の空白");
  const a = activityAt(
    r.sample.status,
    r.at,
    r.sample.speed,
    r.results || [],
    r.sample.view?.position,
  );
  actText("nowLabel", historyAt ? "再現時の行動 ・ " + clockLabel(r.at) : "今していること ・ "+clockLabel(r.at));
  const status=r.sample.status;
  routeDisplay(goalDiagram(status,a,!!historyAt));
  const blocked=status.work?.status==="blocked"&&a.judgment[0]==="作業を保留";
  actText("nowVerb", blocked?"待機中 ・ 作業保留":a.verb);
  showTaskAmount(status,r.sample.view);
  actText("nowTime", a.elapsed);
  const wake=Date.parse(status.nextWakeAt);
  actText("nowTarget",a.target+(blocked&&wake>r.at?" ・ 次の確認 "+clockLabel(wake):""));
  actText("nowLast", a.recent);
  actText("goalLabel", a.goalLabel);
  actText("phaseLabel", a.phaseLabel);
  actText("actGoal", a.goal);
  actText("actPhase", a.phase);
  actText(
    "actCondition",
    a.condition && a.condition !== a.phase ? "達成条件 ・ " + a.condition : "",
  );
  actText("actSaved", a.saved);
  actText("actNext", a.intention);
  const steps = clear("actSteps");
  steps.classList.toggle("pastResults", a.pastResults);
  for (const [label, cls] of a.route) {
    if (steps.childElementCount) steps.append(document.createTextNode("→"));
    steps.append(elt("span", label, "clip " + cls));
  }
  actText("actJudgment", a.judgment[0]);
  byId("actJudgment").dataset.tone = a.judgment[2];
  actText("actProgress", a.progress);
  actText("actReason", a.judgment[1]+(r.sample.speed===0&&status.currentOperation?.kind==="move_to"?" ・ 直近の水平移動なし":""));
  byId("actBars").hidden = !r.results;
  if (r.results) resultChart(r);
  else actText("actKey", "操作の推移には観測記録が必要です");
  clearTimeout(activityTimer);
  if (!historyAt) {
    actText("current", a.verb + (r.sample.status.currentOperation ? " ・ " + a.target : ""));
    activityTimer = setTimeout(() => {
      resetActivity("観測中断");
      resetDecisions("観測中断");
    }, 5000);
  }
}
`;
