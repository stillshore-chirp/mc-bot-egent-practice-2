import { layers } from "../minecraft/display-block.js";
export const watchStyle = `
#desk{margin:0 0 10px;display:flex;flex-wrap:wrap;align-items:center;gap:5px}
#desk button{box-shadow:none;font-weight:600;border-color:transparent;background:transparent;color:#dedaf4}
#desk button.selected,#desk button:hover{background:#42306b;color:#e8dbff;border-color:#8569c4}
#desk .modeLabel,.caption{font:600 10px ui-monospace,monospace;letter-spacing:.12em;color:#bdb2df;margin:0 9px}
#film{background:var(--surface);border:1px solid var(--line);border-radius:9px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 9px;margin-bottom:10px}
#film input[type=range]{min-width:110px;flex:1}
@media (forced-colors:none){
  #console #scrub{appearance:none;background:transparent;border-color:transparent;cursor:pointer;--played:#b091ff;--rail:repeating-linear-gradient(to right,transparent 0 13px,#231a4c 13px 15px),linear-gradient(to right,var(--played) var(--at,100%),#524873 var(--at,100%))}
  #scrub::-webkit-slider-runnable-track{height:4px;background:var(--rail)}
  #scrub::-moz-range-track{height:4px;background:var(--rail)}
  #scrub::-webkit-slider-thumb{appearance:none;width:13px;height:13px;margin-top:-4.5px;transform:rotate(45deg);border:1px solid #ffd5e8;background:#f34678;box-shadow:0 0 5px #190724}
  #scrub::-moz-range-thumb{width:11px;height:11px;transform:rotate(45deg);border-radius:0;border:1px solid #ffd5e8;background:#f34678}
  #dashboard.past #console #scrub{--played:#ffbe68}
}
#film button{font-size:12px;padding:3px 9px}
#film #returnLive{border-color:#ab446b;color:var(--rose);background:#441e3b}
#film #positionTime{color:#d5cdea;font-variant-numeric:tabular-nums}
#film .muted{font-variant-numeric:tabular-nums}
#film .npcSetting{display:inline-flex;gap:5px;align-items:center;font-size:12px;color:var(--quiet)}
#console #npcLanguage{font-size:12px;padding-inline:5px;min-height:28px}
#nearby{max-height:7em;overflow:auto;overflow-wrap:anywhere}
#dashboard.past #film{border-color:#ca9950;background:#302719;position:sticky;top:0;z-index:7}
#dashboard.past #film input{accent-color:#ffbe68}
#dashboard.past #bar{position:relative;top:auto}
#dashboard.past #bar:before{content:"現在";color:var(--sea)}
#dashboard.past #bar button,#dashboard.past #desk,#dashboard.past #tray,#dashboard.past>.overview,#dashboard.past>.grid,#dashboard.past #panels>.widget:not(.historic),#dashboard.past .liveOnly{display:none!important}
#dashboard.past #panels .historic:not([hidden]){border-color:#896d44}
#dashboard.past .filmHint{color:#ffce8d}
#dashboard.past #inspectPanel,#dashboard.past #watchStats,#dashboard.past #chronicle{order:1}
#dashboard.past #film button#returnLive{background:#473562;color:#e3cdff}
#dashboard.past #panels{margin-top:8px}
.viewport{display:flex;flex-direction:column;position:relative;min-height:80px;flex:1;overflow:hidden;background:#111024}
.viewport canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:crosshair}
.cameraBar{display:flex;align-items:center;gap:5px;padding:7px 9px;flex-wrap:wrap}
.cameraBar button,.cameraBar select{font-size:12px}
.camFeed{overflow:hidden}
#layerPanel{width:min(350px,92vw);max-height:88vh;overflow:auto;background:var(--surface);color:#deedf2;border:1px solid var(--key-edge);border-radius:14px;padding:16px;box-shadow:0 16px 55px #0009}
#layerPanel::backdrop{background:#04101933}
#layerPanel label,#layerPanel header{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 0}
#layerPanel label{border-bottom:1px solid var(--line)}
#console #layerPanel select{width:118px}
#layerPanel p{font-size:12px;line-height:1.6;color:var(--quiet)}
#layerPanel select.active,.layers.active{border-color:#b193ff;color:#d3baff}
.camBadge,.camReadout{position:absolute;pointer-events:none;color:#f3ffff;background:#100b26e6;border:1px solid #ffffff1c;border-radius:6px;left:10px;padding:5px 8px;font:11px ui-monospace,monospace}
.camBadge{top:10px;letter-spacing:.05em}
.withHud .camReadout{bottom:auto;top:10px;max-width:42%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.camReadout{bottom:10px;right:10px;left:auto;max-width:94%}
.camStatus{padding:7px 10px;color:var(--quiet);font-size:12px}
#guide{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:0 0 10px;min-width:0}
#guide #targetName{overflow-wrap:anywhere}
#pilotPad{display:flex;gap:4px;align-items:center;flex-wrap:wrap}
#pilotPad button{touch-action:manipulation}
#inspector{overflow:auto}
#inspector pre{background:#121028;border:1px solid var(--line);border-radius:7px;color:#dad6f5;font:12px/1.65 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;margin:6px 0;max-height:340px;overflow:auto}
#chain{display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-bottom:9px}
#chain button{border-color:transparent;background:#332657;border-radius:3px;box-shadow:inset 0 -2px #a78bfa;padding:5px 9px;line-height:1.55;font-size:12px}
#chain button:last-child{box-shadow:inset 0 -2px var(--rose)}
#chain button.selected{background:var(--violet);border-color:#cbb5ff;box-shadow:var(--key-light)}
#chain button:hover:enabled{background:#51377c;border-color:var(--sea)}
#chain .arrow{color:var(--accent)}
#eventList{display:flex;flex-direction:column;gap:3px}
#console .story{display:grid;grid-template-columns:78px 55px 1fr;gap:5px;align-items:center;text-align:left;background:transparent;border-color:transparent;font-size:12px;padding:3px 5px}
#console .story:hover,#console .story.selected{background:#38265f;border-color:#966ae2}
.story time{color:var(--quiet);font-variant-numeric:tabular-nums}
.story b{color:#c1a3ff}
.story[data-source="LLM"] b{color:#ffa4cb}
.story span{overflow-wrap:anywhere}
#trendChart{width:100%;height:138px;display:block}
#watchStats .kv b{text-align:right}
#watchStats .kv{gap:12px}
#issues{color:#ffbf77;line-height:1.65}
#inspectPanel .record{white-space:pre-wrap}
#film .filmHint{font-size:12px;color:var(--quiet)}
#dashboard.detached #panels{display:block}
#dashboard.detached #panels>.widget:not(.popped),#dashboard.detached>.grid,#dashboard.detached>.overview,#dashboard.detached #desk,#dashboard.detached #guide,#dashboard.detached #bar,#dashboard.detached .panelHead button{display:none!important}
#dashboard.detached #panels>.popped{height:calc(100vh - 150px)!important;min-height:290px}
@media(max-width:590px){#desk .modeLabel,#film .caption{display:none}}
`;
export const cameraSettings = `
<label>画質<select id="resolution"><option value=".6">省電力</option><option value="1" selected>標準</option><option value="1.5">精細</option></select></label>
<label>3D距離<select id="horizon"><option>90</option><option>144</option><option selected>198</option><option>270</option></select></label>
<label>地形の確認<select id="worldRate"><option value="2">2秒</option><option value="1" selected>1秒</option><option value=".5">0.5秒</option></select></label>
`;
export const layerButton =
  '<button class="layers" popovertarget="layerPanel">透過</button>';
export const deskMarkup = `
<div id="layerPanel" popover aria-label="ブロックの表示">
<header><strong>ブロックの表示</strong><button popovertarget="layerPanel" popovertargetaction="hide" aria-label="表示設定を閉じる">閉じる</button></header>
<p>この画面の全視点と周辺地形に反映します。建材は種類で分類し、設置者は判定しません。</p>
${layers.map(([name]) => `<label>${name}<select aria-label="${name}"><option value="0">通常</option><option value="1">半透明</option><option value="2">非表示</option></select></label>`).join("")}
<p>半透明のブロックは選択できます。奥を選ぶときは非表示にしてください。移動時の障害物は残ります。</p>
<button id="resetLayers">すべて通常に戻す</button>
</div>
<div id="desk" aria-label="表示モード"></div>
<div id="film">
 <span class="caption">TIMELINE</span><button id="returnLive">● LIVE</button>
 <span id="positionTime">接続待ち</span><span id="filmMessage" class="filmHint"></span>
 <button id="back30" aria-label="30秒戻る">−30秒</button>
 <button id="prior" aria-label="前の観測">Ι◀</button><button id="playback" aria-label="再生・一時停止">▶</button><button id="later" aria-label="次の観測">▶Ι</button>
 <select id="rate" aria-label="再生速度"><option value=".25">0.25×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="5">5×</option></select>
 <span id="fromTime" class="muted"></span><input type="range" aria-label="観測時刻" id="scrub" min="0" max="1" step="1" value="1"><span id="toTime" class="muted"></span>
 <label class="npcSetting">NPC名<select id="npcLanguage"><option value="auto">自動</option><option value="ja">日本語</option><option value="raw">原名</option></select></label>
 <button id="lastDeath">死亡の30秒前</button><button id="liveStop" class="emergency" data-control hidden>現在のBotを永続停止</button>
</div>
<div id="guide" class="liveOnly">
 <select id="aimMode" aria-label="3D操作"><option value="point">地点選択</option><option value="area">範囲 A → B</option><option value="route">巡回点</option><option value="add">ブロック追加</option><option value="delete">ブロック削除</option></select>
 <span id="targetName" class="muted">3Dまたは地図で選択</span>
 <button id="go3" data-control>割込移動</button><button id="look3" data-control>割込注視</button>
 <button id="orders3" class="primary">作業指示</button><span class="spacer"></span>
 <button id="takeover" data-control>直接操縦</button>
 <div id="pilotPad" hidden><button data-move="left">←</button><button data-move="forward">↑</button><button data-move="back">↓</button><button data-move="right">→</button><button data-move="jump">跳</button><button id="releasePilot" data-control>操縦終了</button></div>
</div>`;
function viewport(id: string, title: string, mode: string, wide = false) {
  return `<section id="${id}" class="widget camFeed historic tall${wide ? " wide" : ""}" data-label="${title}">
 <div class="cameraBar">
 <select class="cameraMode" aria-label="${title}の視点">${[
   ["back", "三人称"],
   ["eye", "一人称"],
   ["high", "戦略俯瞰"],
   ["orbit", "自由カメラ"],
 ]
   .map(
     ([v, n]) =>
       `<option value="${v}"${v === mode ? " selected" : ""}>${n}</option>`,
   )
   .join("")}</select>
 <button class="labelScope" aria-pressed="false" title="カメラから見える名称のみ / 範囲内すべて">名称・可視のみ</button>
 <button class="center3">追従に戻す</button><button class="cut3" title="足元から2段目までを表示">屋内断面</button><button class="caves3" aria-pressed="false" title="地形の断面を隠し、空洞の床と壁を表示" hidden>空洞のみ</button><button class="hud3" title="手元と所持品の表示切替" aria-pressed="true">手元 ON</button>${layerButton}
 <span class="spacer"></span><button class="pop3" title="独立した閲覧ウィンドウで開く">別窓 ↗</button></div>
 <div class="viewport"><canvas aria-label="${title}の3D空間"></canvas><canvas aria-label="${title}の対象選択と経路"></canvas><span class="camBadge"></span><span class="camReadout">地形を取得中</span></div>
 <div class="camStatus"></div></section>`;
}
export const watchMarkup =
  viewport("mainCam", "メインビュー", "back", true) +
  viewport("overviewCam", "作戦図", "high") +
  viewport("eyeCam", "観測カメラ", "eye") +
  `
<section id="watchStats" class="widget historic tall" data-label="観測値と推移">
<div class="content"><div class="line"><select id="metric" aria-label="グラフ"><option value="1">体力</option><option value="2">満腹度</option><option value="3">酸素</option><option value="4" selected>水平速度</option><option value="7">敵対数</option><option value="8">通信遅延</option><option value="9">LLM呼び出し</option><option value="10">所持数</option><option value="11">作業進捗</option></select><span class="muted" id="interval"></span></div>
<canvas id="trendChart" tabindex="0" aria-label="直近の観測推移。左右キーで値、Enterで再現"></canvas><output id="chartValue" aria-live="polite"></output><details id="readings"><summary>観測値一覧  × 失敗  ＼ 中断・未確認</summary><pre id="values"></pre></details><div id="issues"></div><div id="observed"></div></div>
</section>
<section id="chronicle" class="widget historic tall" data-label="行動タイムライン">
<div class="content stack"><div class="line"><select id="eventType" aria-label="記録の種類"><option value="">すべて</option><option>LLM</option><option>指令</option><option>操作</option><option>結果</option><option>照合</option><option>世界</option><option>記憶</option><option>実行系</option><option>自律</option></select><button id="backEvent">前の事象</button><button id="nextEvent">次の事象</button></div><div id="eventList" class="scroll"></div></div>
</section>
<section id="inspectPanel" class="widget wide historic tall" data-label="判断と実行の照合">
<div class="content" id="inspector"><div class="line"><b id="decisionTitle">記録待ち</b><span class="spacer"></span><button id="followTrace">最新に追従</button><button id="seekTrace">この時刻を再現</button></div><div id="chain"></div><div id="summaryTrace" class="record"></div><div id="traceDetail"></div></div></section>`;
