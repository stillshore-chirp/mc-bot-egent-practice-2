import {
  watchMarkup,
  deskMarkup,
  cameraSettings,
  layerButton,
} from "./observatory.js";
import { decisionMarkup } from "./decisions.js";
import { activityMarkup } from "./activity.js";
import { widthTracks } from "./panel-width.js";
export const consoleStyle = `
:root{--ink:#eeeefa;--sea:var(--accent);--line:var(--border);--quiet:var(--muted);--body:#0f0f23}
body{background:radial-gradient(ellipse 1200px 540px at 19% 0,#322256,transparent),var(--body);color:var(--ink);font-size:13px}
header,main{width:calc(100% - 32px);max-width:2000px}
header{padding:12px 0;border-bottom:0;gap:10px}
main{padding:0 0 40px}
.mark{border:0;background:none;filter:drop-shadow(0 2px 6px #976eff55);width:36px;height:36px}
h1{font-size:18px;letter-spacing:.01em;color:white;text-shadow:0 2px #6234b3}
.subtitle{font:10px ui-monospace,monospace;color:var(--quiet);letter-spacing:.16em;margin-top:3px}
button,#console input,#console select,#console textarea{border:1px solid var(--key-edge);border-radius:6px;background:var(--key-face);color:var(--ink);font:inherit;min-height:30px;width:auto;padding:4px 9px;max-width:100%}
#console input,#console select,#console textarea{background:#15142b;min-width:0}
#console input[type=checkbox]{min-height:0;accent-color:var(--sea)}
#console input[type=number]{width:72px}
#console input[type=range]{accent-color:var(--sea);width:96px}
button:where(:not(.story,.widthGrip,.widthPreset)){box-shadow:var(--key-light)}
button:hover:enabled{border-color:#b79afa;background:#4c3a77;color:white}
button.selected,button.primary{background:var(--violet);color:white;border-color:#aa86ff}
button:active:enabled{box-shadow:inset 0 2px 4px #0f0b2999}
#console :is(input,select,textarea):focus-visible{border-color:var(--sea)}
button:disabled{opacity:.45;cursor:default}
button.primary{font-weight:700}
button.emergency{background:linear-gradient(#ff839c,#f45171);color:#260b1b;border-color:#ffa2b3;font-weight:700}
button.emergency:hover:enabled{background:#ff9bab;color:#260b1b;border-color:#ffd2dc}
#console{margin-bottom:72px}
#dock{position:fixed;bottom:12px;right:14px;z-index:40;display:flex;gap:6px;filter:drop-shadow(0 3px 8px #0008)}
#dock button{background:var(--violet);border:1px solid #b291ff;color:white;padding:9px 15px;font-weight:700;border-radius:7px}
#dock #chatToggle{background:linear-gradient(#ff92b2,#f76190);border-color:#ffb3ca;color:#250d23}
#dock button:hover,#dock button[aria-expanded=true]{filter:brightness(1.13);box-shadow:0 0 0 2px #f2eaff}
#composer,#bag{background:#201c38;color:var(--ink);border:1px solid #645786;box-shadow:0 10px 44px #01081099;border-radius:14px;padding:16px}
#composer{position:fixed;bottom:62px;right:14px;z-index:41;width:min(450px,94vw);height:min(680px,100dvh - 84px);overflow:auto;display:flex;flex-direction:column;gap:10px;padding:14px}
#composer textarea{min-height:52px;max-height:18dvh;line-height:1.55;padding:9px 11px;resize:vertical;font-size:14px}
#composer textarea::placeholder{color:var(--muted)}
#composer .line{margin:0}
#composer .chatHead strong{font-size:17px;color:var(--ink)}
#composer #inbox{flex:1;max-height:none;min-height:72px;margin:0;overflow:auto;overscroll-behavior:contain;scroll-padding:6px;padding:0 5px 0 1px}
.chatLine{width:fit-content;max-width:92%;margin:0 0 14px;overflow-wrap:anywhere}
.chatLine:last-child{margin-bottom:2px}
.chatLine.self{margin-left:auto}
.chatLine .who{font-size:12px;color:var(--muted);display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.chatLine.self .who{justify-content:flex-end}
.chatLine .who b:not(.contextLabel){color:var(--accent);font-size:13px}
.chatLine .bubble{background:var(--surface-raised);padding:9px 12px;border-radius:3px 13px 13px;margin:4px 0;font-size:14px;line-height:1.65;white-space:pre-wrap}
.chatLine.self .bubble{background:#513590;border-radius:13px 3px 13px 13px}
.chatLine.system .bubble{border-left:3px solid var(--warning)}
.chatLine .chatActions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.chatLine.self .chatActions{justify-content:flex-end}
#composer .quietAction{background:none;box-shadow:none;color:var(--accent);border-color:transparent;font-size:12px;padding:2px 5px}
#composer .quietAction:hover{background:var(--key-face);color:white}
#composer #replyTo:not(:empty){border-left:3px solid var(--accent);padding:4px 8px;background:var(--surface-raised);border-radius:4px}
#replyTo span{flex:1;min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
#composer #postStatus:empty,#composer #replyTo:empty{display:none}
#composer #postStatus{font-size:13px;line-height:1.5}
#composer #send{min-width:80px;min-height:38px}
#composer .composeActions label{min-height:36px;cursor:pointer}
#composer #latestChat{align-self:center}
#chatInput{display:grid;grid-template-columns:minmax(0,1fr);gap:4px;min-width:0}
#chatInput #chatEffort{color:var(--ink);font-size:13px;max-width:38vw}
#chatEffort:disabled{opacity:.55}
#chatInput .effortChoice{gap:8px}
@media(min-width:460px){#chatInput{grid-template-columns:minmax(0,1fr) auto;column-gap:10px}#chatInput :is(#replyTo,.line:has(textarea)){grid-column:1/-1}}
#chatViews{display:flex;border-bottom:1px solid var(--line)}
#chatViews button{flex:1;background:none;color:var(--muted);font-size:14px;box-shadow:none;border:none;border-radius:0;border-bottom:3px solid transparent;padding:6px}
#chatViews button[aria-pressed=true]{color:var(--ink);border-color:var(--accent);font-weight:700}
#chatViews button:hover{background:var(--surface-raised)}
#chatViews #pendingView.hasPending{color:var(--warning)}
#chatViews #pendingView[aria-pressed=true]{border-color:var(--warning)}
#composer .waitGroup{font-weight:700;color:var(--warning);margin:14px 0 8px}
#composer .waitGroup:first-child{margin:0 0 8px;color:var(--muted);font-weight:400}
.requestGroup{background:var(--surface-raised);border:1px solid var(--key-edge);border-radius:10px;margin:0 0 10px;overflow-wrap:anywhere}
#inbox .requestGroup summary{cursor:pointer;padding:10px 12px;color:var(--accent);border-radius:9px}
.requestGroup summary:hover{background:#ffffff0a}
.requestGroup summary:focus-visible{outline:2px solid var(--warning);outline-offset:-2px}
.requestGroup summary strong{color:var(--ink);font-size:14px;line-height:1.55;vertical-align:top;display:inline-block;width:calc(100% - 22px)}
.requestGroup:not([open]) summary strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.requestGroup summary span{display:block;margin:3px 0 0 16px;color:var(--muted);font-size:12px}
#inbox .requestGroup .pendingCard{background:none;padding:9px 12px;border:0;border-top:1px solid var(--key-edge);border-radius:0;margin:0}
.promptContext{font-size:13px;color:var(--muted);padding-left:8px;border-left:2px solid var(--accent);line-height:1.45;white-space:pre-wrap;margin:4px 0}

#inbox .pendingCard{width:100%;max-width:100%;background:var(--surface-raised);padding:12px;border:1px solid var(--key-edge);border-radius:10px;margin:0 0 10px}
.pendingCard .bubble{padding:0;background:none;border:0;border-radius:0}
.pendingCard .chatActions{margin-top:10px}
.chatLine .contextLabel{color:var(--warning);font-size:13px;font-weight:700;margin:4px 0}
.chatLine .waitHint,#queue .answerJob p{white-space:pre-line}
.chatLine .waitHint{color:var(--muted);margin:4px 0;line-height:1.55}
#composer .chatActions button{min-height:36px}
#inbox .pendingCard.system .bubble{border:0;padding:0}
#composer .chatLine .who strong{color:var(--warning)}
@media(max-width:500px){#composer .chatActions button,#composer #closeChat,#composer #chatViews button{min-height:44px}}
#composer .chatActions .cancelJob{color:var(--danger);background:none;box-shadow:none;border-color:transparent}
#composer .chatActions .primary{background:var(--accent);color:var(--body)}
#composer .chatActions .primary:hover{filter:brightness(1.1)}
#composer :is(button,select,textarea):focus-visible{outline:2px solid var(--warning);outline-offset:1px}
#composer #inbox:focus-visible{outline:1px solid var(--accent)}
@media(pointer:coarse){#composer :is(.chatActions,#chatViews) button{min-height:44px}}

#composer .chatHead #closeChat{min-width:36px;min-height:36px}
@media(max-height:610px){#composer textarea{height:54px}#composer #replyTo:not(:empty){padding-block:0}}
@media(max-width:500px){
 #composer{padding:10px;gap:6px}
 #composer #send{flex-shrink:0}
 #composer textarea{font-size:16px}
 #composer :is(button,select),#composer #send,#composer .composeActions label{min-height:44px}
 #composer .composeActions{gap:3px}
 #composer #send{min-width:62px}
}

#bag{width:min(570px,98vw);max-width:98vw;padding:clamp(8px,2vw,18px)}
#bag::backdrop{background:#010a10aa}
#bag .slots{display:grid;grid-template-columns:repeat(9,minmax(0,1fr));gap:3px;margin:5px 0 12px}
#bag .slots button{padding:0;min-height:0;aspect-ratio:1;background:#2d2947;border:1px solid #504772}
#bag .slots button:hover,#bag .slots button:focus{border-color:#c7adff;background:#4a386e}
#bag button.current{box-shadow:0 0 0 2px #ffce75 inset;background:#493922}
#bag canvas{display:block;width:100%;height:auto}
#slotInfo{min-height:2.6em;overflow-wrap:anywhere;color:#ffdb99}
#gear{display:flex;align-items:center;gap:12px}
#gear .slots{grid-template-columns:repeat(5,minmax(0,1fr));flex:1;max-width:290px}
#gear label{display:block;text-align:center;color:var(--quiet);font-size:11px}
#gear button{display:block;width:100%}
#bar,.line,.panelHead,.kv,.row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
#bar{position:sticky;top:0;z-index:6;background:var(--surface);border:1px solid var(--line);border-radius:9px;padding:8px 10px;gap:9px;margin-bottom:10px}
#bar .metric{font-size:12px;border-right:1px solid var(--line);padding-right:10px}
#bar b,#console strong,.accent{color:var(--sea)}
#bar .warn,.warn{color:#ffbd70}
#console .danger{color:var(--danger)}
#panels{--gutter:10px;--column:${widthTracks / 4};display:grid;grid-template-columns:repeat(${widthTracks},minmax(0,1fr));row-gap:var(--gutter);margin-inline:calc(var(--gutter)/-2);align-items:stretch;grid-auto-flow:dense}
#panels.sizing{user-select:none}
#panels.sizing,#panels.atGrip{cursor:ew-resize}
.widget{cursor:auto;position:relative;margin-inline:calc(var(--gutter)/2);--preset:var(--column);grid-column:span max(var(--min-span,1),var(--panel-span,var(--preset)))}
.widthGrip{position:absolute;right:0;top:0;bottom:17px;width:8px;z-index:2;cursor:ew-resize;touch-action:none;user-select:none}
.widthGrip:before{content:"";position:absolute;right:1px;top:calc(50% - 17px);height:34px;width:5px;border-radius:4px;background:#786b9e}
.widthGrip:hover:before,.widthGrip:focus-visible:before,.widthGrip.moving:before{background:var(--sea);box-shadow:0 0 0 2px #271c45}
.widthGrip:hover,.widthGrip:focus-visible,.widthGrip.moving{background:#af88ff26;outline:none}
.widthGrip.moving:after,.widthGrip:focus-visible:after{content:attr(data-width);position:absolute;right:12px;top:46px;white-space:nowrap;padding:5px 9px;border-radius:5px;background:var(--sea);color:#18102b;font:bold 13px monospace;pointer-events:none}
.widget:has(>.widthGrip.moving){border-color:var(--sea)}
@media(pointer:coarse){.widthGrip{width:18px}.widthGrip:before{width:6px;right:3px}}
.widget{border:1px solid var(--line);background:var(--surface);border-radius:8px;box-shadow:0 3px 9px #08051b44;min-width:0;display:flex;flex-direction:column;height:362px;overflow:auto;resize:vertical;min-height:155px}
.widget.wide{--preset:calc(2*var(--column))}
.widget.full{--preset:${widthTracks}}
.widget.tall{height:476px}
.panelHead{height:40px;flex-shrink:0;gap:8px;border-bottom:1px solid var(--line);background:linear-gradient(110deg,#40306b,#292540 63%);box-shadow:inset 0 1px #c5abff33;padding:0 10px;cursor:grab;font-weight:650;flex-wrap:nowrap}
.panelHead>div:first-of-type{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.panelHead .spacer{height:12px;overflow:hidden}
.panelHead .spacer:after{content:"";display:block;margin-left:auto;width:22px;height:100%;background:repeating-linear-gradient(115deg,#bba0ff88 0 3px,transparent 3px 6px)}
.panelHead span{font:italic 11px ui-monospace,monospace;letter-spacing:.06em;color:var(--sea)}
.panelHead button{box-shadow:none;border:0;background:none;padding:1px 4px;color:var(--quiet);font:15px system-ui;min-height:22px}
.spacer{flex:1}
.content{padding:11px;min-height:0;overflow:auto;flex:1}
#console .line{margin-bottom:7px}
#console .line:last-child{margin-bottom:0}
#console .line label{color:var(--quiet);display:flex;align-items:center;gap:4px}
#orders .line:has(#item[hidden] + #amount[hidden] + #slot[hidden]){display:none}
#orders #previewOrder{margin:4px 0;padding:6px 9px}
#orders summary{color:var(--accent);cursor:pointer;min-height:32px;line-height:32px}
#orders :is(button,select){min-height:36px}
#orders #place{min-width:126px;flex:1}
#orders #resetPlace{background:none;border:0;box-shadow:none;color:var(--accent);padding:4px}
#orders .where{background:var(--surface-raised);padding:9px;border-radius:8px;margin:8px 0}
#orders #placeText,#scene #mapHelp{line-height:1.55;overflow-wrap:anywhere}
#orders #route{overflow-wrap:anywhere}
#orders .where .line{margin:6px 0 0}
#orders #orderAction{display:flex;align-items:center;gap:10px}
#orders #action{flex:1}
#orders #title{width:100%}
#console .stretch{flex:1;min-width:75px}
#console .scroll{overflow:auto;min-height:0;flex:1}
#console .stack{display:flex;flex-direction:column;gap:7px;min-height:0}
.kv,.row{padding:7px 0;border-bottom:1px solid #383451;justify-content:space-between;overflow-wrap:anywhere}
.kv b{font:600 13px ui-monospace,monospace}
.muted,#console small{color:var(--quiet);font-size:12px;line-height:1.65}
#console .record{border-bottom:1px solid var(--line);padding:9px 0;overflow-wrap:anywhere;line-height:1.6}
#console .record p{white-space:pre-wrap;margin:4px 0}
#console .record button{min-height:24px;font-size:12px;padding:2px 7px;margin:3px 3px 0 0}
#queue .planMap{padding:0;margin:6px 0 12px;list-style:none}
#queue .planNode{position:relative;display:flex;align-items:center;gap:6px;padding:5px 3px 5px 14px;margin-left:6px;border-left:2px solid #786598}
#queue .planNode:before{content:"";position:absolute;left:-5px;top:calc(50% - 4px);width:8px;height:8px;transform:rotate(45deg);background:var(--nodeColor,var(--accent));box-shadow:0 0 0 3px #211c3b}
#queue [data-status=working]{--nodeColor:#72efc3}
#queue [data-status=waiting],#queue [data-status=paused]{--nodeColor:#ffba7d}
#queue .planNode.over{box-shadow:inset 0 3px 0 var(--accent);background:#433368}
#queue .planNode button{min-width:30px;min-height:32px}
#queue .planNode .jump{flex:1;text-align:left;white-space:normal;overflow-wrap:anywhere;background:transparent;border:none;box-shadow:none;min-width:0;padding:4px}
#queue .jump:hover{background:#342959}
#queue .jump b,#queue .jump small{display:block}
#queue .jump b,#queue .edge{color:var(--nodeColor,var(--accent))}
#queue .grip{padding:6px 2px;cursor:grab;font:700 16px monospace;color:var(--quiet)}
#queue .record:focus{outline:2px solid var(--accent);outline-offset:-2px}
#queue .record select{max-width:100%}
#queue .answerLink{display:inline-block;color:#ffcb92;text-decoration:underline;text-underline-offset:3px;margin-top:4px}
#queue .answerJob{margin:7px 0;padding:8px 10px;background:#342940;border-left:3px solid #ffbc7b;font-size:13px;scroll-margin:8px}
#queue .answerJob:focus{outline:2px solid #ffcb92;outline-offset:1px}
#queue .answerJob strong{display:block;color:#ffcb92;font-size:12px}
#queue .answerActions{display:flex;gap:6px;flex-wrap:wrap;margin:7px 0 5px}
#console #queue .answerActions button{margin:0;min-height:34px;padding:4px 9px;font-size:13px}
#console #queue .answerActions button:first-child{background:#ffd09c;color:#291b30;border-color:#ffe7c9;text-shadow:none;font-weight:700}
#console #queue .answerActions button:first-child:hover{background:#ffe3bf}
#queue .orderHelp{display:block;color:var(--muted);margin-top:4px}
#queue .missionTask{background:var(--surface-raised);border:1px solid var(--line);border-radius:9px;padding:7px 8px;margin-bottom:10px}
#queue .missionTask .planNode{border:0;padding:0;margin:0;gap:3px}
#queue .missionTask .planNode:before{content:none}
#queue .missionTask .jump b{color:var(--ink);font-size:14px}
#queue .missionTask .jump small{font-size:12px;color:var(--muted)}
#queue .taskState{display:block;font-size:12px;color:var(--nodeColor,var(--accent));margin:4px 0}
#queue .jump[aria-expanded] .answerLink:after{content:" ▾"}
#queue .jump[aria-expanded=true] .answerLink:after{content:" ▴"}
#console #queue .taskBody{border:none;padding:0}
#queue .jobTools{display:flex;gap:4px 12px;flex-wrap:wrap;margin:4px 0 0 22px}
#queue .jobTools details{max-width:100%;margin:0}
#queue .jobTools details[open]{flex-basis:100%}
#queue .jobTools summary{cursor:pointer;color:var(--accent);padding:4px 0;font-size:13px}
#queue .taskControls{display:flex;gap:4px;flex-wrap:wrap}
#queue .taskControls button:last-child{color:var(--danger)}
#queue .missionTask .answerJob{margin:6px 0;border-radius:5px}
#queue .missionTask .answerJob small{display:block;color:var(--muted);line-height:1.5}
#queue .missionTask :is(button,summary):focus-visible{outline:2px solid var(--warning);outline-offset:1px}
@media(pointer:coarse){#console #queue .missionTask :is(button,summary){min-height:44px;min-width:44px}}
#queue .planHistory{border-bottom:1px solid var(--line);font-size:12px;overflow-wrap:anywhere}
#queue .planHistory p{margin:6px 0 10px;line-height:1.6}
#queue .edges{display:block;margin:0;padding:0 0 0 11px;border-left:2px solid #786598}
#queue .edge{display:block;font-size:12px;line-height:1.8}
#console .record.unread{border-left:2px solid var(--sea);padding-left:8px}
#console .track{height:6px;border-radius:5px;background:#322d4c;overflow:hidden;margin:2px 0 7px}
.track i{display:block;height:100%;background:linear-gradient(90deg,#8757f6,#c8a5ff)}
#console summary{cursor:pointer;padding:5px 0;color:#c9c2df}
#console details[open]>summary{color:var(--sea)}
#scene{background:#101022}
#scene .content{padding:0;position:relative;display:flex;flex-direction:column;overflow:hidden}
#scene .line{padding:6px 9px;margin:0;background:#211d3b}
#scene .content:has(#mapOrder:not([hidden])) :is(#editStatus,#canvas+.line){display:none}
#scene .content:has(#mapOrder:not([hidden]))>.line:first-child{max-height:30%;overflow:auto;flex-shrink:0}
#scene #mapOrder:not([hidden]){min-height:62px;align-items:center}
#scene #backToOrder{min-height:36px}
#canvas{width:100%;min-height:60px;flex:1;touch-action:none;display:block;cursor:crosshair}
#hint{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);z-index:10;background:#342959;border:1px solid #836ac5;border-radius:9px;padding:10px 16px;box-shadow:0 6px 18px #0006}
#hint:empty{display:none}
#tray{margin-bottom:8px}
#console .mono{font:12px ui-monospace,monospace}
#console .line textarea{width:100%;resize:vertical}
#console .pills{display:flex;gap:4px;flex-wrap:wrap}
#console .pills button{font-size:12px;min-height:25px;padding:3px 7px}
#console [data-move]{font-size:15px;min-width:32px}
.card{border-radius:10px}
@media(max-width:1300px){#panels{--column:${widthTracks / 3}}}
@media(max-width:940px){#panels{--column:${widthTracks / 2}}header,main{width:calc(100% - 18px)}.widget.tall{height:420px}}
@media(max-width:590px){#panels{grid-template-columns:1fr}.widget{grid-column:auto}.widthGrip,.widthPreset,.widthHelp{display:none}#bar{position:static}.subtitle{display:none}}
`;
export const consoleMarkup = `
<div id="console">
 <div id="bar">
  <b id="signal">○ 接続待ち</b><span id="clock" class="metric"></span><span class="metric" id="threat"></span><span id="current" class="metric"></span><span id="budget"></span><span class="spacer"></span>
  <span id="vitalLine"></span><button id="statusLink">稼働詳細</button><button id="filmToggle" aria-expanded="false">時刻・再生</button>
 </div>
 <div id="interruption" role="status" hidden></div>
 <div id="tray" hidden>
  <p id="freshness"></p>
  <div class="muted widthHelp">見出しをドラッグして入れ替え&emsp;／&emsp;右端で幅、右下で高さを調整&emsp;／&emsp;••• でも入れ替え・寸法変更&emsp;／&emsp;以前の配置は「一覧」</div>
  <div id="widgets" class="line"></div>
  <div class="line">
   <label>半径<select id="radius"><option>48</option><option selected>96</option><option>144</option><option>192</option></select></label>
   <label>描画上限<select id="fps"><option>10</option><option selected>30</option><option>60</option></select>fps</label>
   <label>位置更新<select id="hz"><option>2</option><option selected>10</option><option>20</option></select>Hz</label>
   <label>地形更新<select id="tileRate"><option value="250">省電力</option><option value="80" selected>標準</option><option value="32">高速</option></select></label>
   ${cameraSettings}
   <button id="sound">通知音 オフ</button><button id="freeLayout">自由配置に展開</button><button id="resetLayout">この画面を初期化</button><button id="undoLayout">配置を元に戻す</button>
  </div>
 </div>
 ${deskMarkup}
 <dialog id="panelTools" aria-labelledby="toolsTitle">
  <form method="dialog"><h2 id="toolsTitle"></h2><button aria-label="閉じる">×</button></form>
  <div class="line"><select id="swapTarget" aria-label="入れ替え先"></select><button id="swapPanel" class="primary">入れ替え</button></div>
  <div class="line"><button data-axis="w" data-delta="-40">幅 −</button><button data-axis="w" data-delta="40">幅 ＋</button><button data-axis="h" data-delta="-40">高さ −</button><button data-axis="h" data-delta="40">高さ ＋</button></div>
  <div class="line"><output id="panelSize"></output><button id="autoSize">標準寸法</button></div>
 </dialog>
 <div id="hint" role="status"></div>
 <div id="panels">
  ${watchMarkup}
  ${activityMarkup}
  <section id="scene" class="widget wide tall" data-label="周辺地形">
   <div class="content">
    <div class="line"><select id="camera" aria-label="カメラ"><option value="follow">追従</option><option value="free">自由</option><option value="top">真上</option></select>
    <button id="turn">↻ 90°</button><span class="muted">Shift＋ドラッグで旋回・俯角調整</span><button id="center">中央</button>
    <label>断面<input id="cut" type="range" min="-48" max="48" value="6"><span id="height"></span></label>
    <button id="roof">屋内</button><button id="mapCaves" aria-pressed="false" title="地形の断面を隠し、空洞の床と壁を表示">空洞のみ</button>${layerButton}<span id="coverage" class="mono muted"></span></div>
    <div class="line" id="mapOrder" hidden><span id="mapHelp" class="stretch" role="status"></span><button id="backToOrder">作業指示に戻る</button></div>
    <div id="editStatus" class="muted" hidden></div><canvas id="canvas" tabindex="0" aria-describedby="mapHelp" aria-label="周辺の立体図。ドラッグで移動、Shift＋ドラッグで旋回と俯角調整、ホイールで拡大、クリックで選択"></canvas>
    <div class="line"><b id="cursor" class="mono">地形を選択</b><span class="spacer"></span>
    <select aria-label="地図操作" id="pick"><option value="point">地点選択</option><option value="area">範囲 A → B</option><option value="route">巡回点追加</option><option value="add">ブロック追加</option><option value="delete">ブロック削除</option></select>
    <button id="go" class="primary" data-control>割込移動</button></div>
   </div>
  </section>
  <section id="vitals" class="widget tall" data-label="状態と所持品">
   <div class="content"><div id="coords" class="mono"></div><div id="meters"></div><div id="equipment"></div><div id="nearby" class="muted"></div><div id="stock"></div></div>
  </section>
  <section id="chat" class="widget tall" data-label="通信">
   <div class="content stack">
    <div id="topics" class="pills"></div>
    <div id="thread" class="muted"></div>
    <div id="messages" class="scroll"></div>
    <button id="compose">メッセージを書く</button>
   </div>
  </section>
  <section id="mission" class="widget" data-label="ミッション">
   <div class="content"><div id="queue"></div></div>
  </section>
  <section id="orders" class="widget" data-label="作業指示">
   <div class="content">
    <label id="orderAction">作業<select id="action" aria-label="作業種別"><option value="move">移動</option><option value="explore">探索</option><option value="patrol">巡回</option><option value="timber">伐採</option><option value="dig">掘削</option><option value="clear">整地</option><option value="farm">栽培</option><option value="supply">調達</option><option value="equip">装備</option><option value="build">建築・修復</option><option value="look">注視</option></select></label>
    <div class="where" id="where">
     <div id="placeText" role="status"></div>
     <div id="route" class="muted"></div>
     <div class="line"><button id="chooseMap">地図で選ぶ</button><select id="place" aria-label="場所を選ぶ"></select><button id="resetPlace" aria-label="場所の選択を解除">解除</button></div>
     <div class="line" id="routeTools"><button id="undoPoint">最後の点を戻す</button><button id="clearRoute">経路消去</button></div>
     <details id="manualPoint"><summary>座標を確認・手入力</summary>
     <div class="line"><input id="a" aria-label="地点 A" class="stretch" placeholder="地点 A x,y,z"><input id="b" aria-label="終点 B" class="stretch" placeholder="終点 B x,y,z"></div></details>
    </div>
    <div id="farmOptions" hidden>
     <div class="line"><select id="crop" aria-label="作物"><option value="wheat">小麦</option><option value="carrots">ニンジン</option><option value="potatoes">ジャガイモ</option><option value="beetroots">ビートルート</option></select>
     <label>株数<input id="plants" type="number" min="1" max="64" value="1"></label>
     <select id="finishCrop" aria-label="栽培の完了条件"><option value="mature">成熟まで</option><option value="sow">播種まで</option><option value="harvest">収穫まで</option><option value="replant">収穫して植え直す</option></select>
     <label><input type="checkbox" id="storeCrop">収穫物を保管</label></div>
     <p class="muted">土を選ぶか、自動で探せます。保管には供給元の登録が必要です。</p>
    </div>
    <div class="line"><input id="item" aria-label="アイテム ID" class="stretch" placeholder="アイテム ID"><input type="number" id="amount" min="1" max="1024" value="1" aria-label="個数">
    <select id="slot" aria-label="装備先"><option>hand</option><option>off-hand</option><option>head</option><option>torso</option><option>legs</option><option>feet</option></select></div>
    <details id="orderOptions"><summary>作業名・実行条件・優先度</summary>
    <input id="title" aria-label="作業名" placeholder="作業名・テーマ（任意）" maxlength="96">
    <div class="line"><select id="when" aria-label="実行条件"><option value="now">即時</option><option value="after">先行作業完了</option><option value="at">日時</option><option value="game">ゲーム時刻</option><option value="stock">所持数以上</option><option value="event">状況</option><option value="repeat">定期</option><option value="theme">継続テーマ</option></select>
    <input id="condition" aria-label="条件値" class="stretch" hidden><select id="event" aria-label="状況" hidden><option value="away">所有者が不在</option><option value="return">所有者が在席</option><option value="rain">降雨</option><option value="lowHealth">HP 10 以下</option></select>
    <label>優先度<input type="number" id="priority" min="0" max="100" value="50"></label></div>
    <div class="line"><label>期限<input type="datetime-local" id="deadline"></label></div>
    <div class="line"><input id="goal" aria-label="完了条件" class="stretch" placeholder="完了条件メモ" maxlength="180"></div>
    </details>
    <div id="previewOrder" class="record"></div><div id="orderError" role="alert" class="warn"></div>
    <div class="line"><button id="enqueue" data-control class="primary">予約に追加</button><button id="urgent" data-control>即時割込・優先100</button></div><div id="receipt" role="status"></div>
   </div>
  </section>
  <section id="design" class="widget" data-label="建築スタジオ">
   <div class="content">
    <div class="line"><input id="project" aria-label="設計名" class="stretch" value="新規設計" maxlength="96"><select id="version" aria-label="保存版"><option value="">編集中</option></select><button id="save" data-control>版保存</button></div>
    <div class="line"><input id="block" class="stretch" value="oak_planks" aria-label="ブロック名"><select id="stage" aria-label="工程"><option value="base">基礎</option><option value="shell">躯体</option><option value="inside">内装</option><option value="support">足場</option></select>
    <label>Y<input id="layer" type="number" placeholder="自動"></label></div>
    <div class="line"><button id="fill">範囲を埋める</button><button id="erase">範囲削除</button><button id="undo">元に戻す</button><button id="newPlan">新規</button></div>
    <div class="line"><input id="offset" class="stretch" value="0,1,0" aria-label="移動量"><button id="clone">複製</button><button id="shift">設計を移動</button><button id="rotate">回転</button><label><input id="part" type="checkbox">範囲のみ</label></div>
    <div class="line"><label>工程<input type="range" id="step" min="0" max="4" value="4"></label><label><input id="ghost" type="checkbox" checked>重ねる</label><button id="build" data-control class="primary">施工予約へ</button></div>
    <div id="bill" class="muted"></div>
    <details><summary>保存版の整理</summary><button id="discard" data-control>選択中の版を削除</button></details>
   </div>
  </section>
  <section id="manual" class="widget" data-label="介入と区域">
   <div class="content">
    <div class="line"><select id="mode" aria-label="運転モード"><option value="auto">自律＋予約</option><option value="queue">予約のみ</option><option value="manual">手動のみ</option><option value="pause">一時停止</option></select><button id="policy" data-control>適用</button><button id="resume" data-control>停止解除</button></div>
    <div class="line"><button data-move="left">←</button><button data-move="forward">↑</button><button data-move="back">↓</button><button data-move="right">→</button><button data-move="jump">跳</button><button id="look" data-control>割込注視</button><button id="retreat" data-control class="emergency">退避</button></div>
    <details><summary>禁止する操作</summary><div id="locks" class="line"></div></details>
    <div class="line"><select id="zoneType" aria-label="区域種別"><option value="protect">保護範囲</option><option value="deny">進入禁止</option><option value="source">採取許可範囲</option><option value="supply">供給保管庫</option><option value="noUse">使用禁止</option><option value="retreat">退避地点</option><option value="facility">作業台</option></select><button id="mark" data-control>地点・範囲登録</button></div>
    <div id="zones"></div>
   </div>
  </section>
  <section id="journal" class="widget wide" data-label="活動記録">
   <div class="content"><div class="line"><button id="seen" data-control>ここまで確認</button><label><input type="checkbox" id="recap">未確認のみ</label><span id="summary" class="muted"></span></div><div id="events"></div></div>
  </section>
  <section id="resources" class="widget wide" data-label="資材と引当"><div class="content" id="ledger"></div></section>
  ${decisionMarkup}
 </div>
 <div id="dock"><button id="bagToggle" aria-haspopup="dialog">バッグ</button><button id="chatToggle" aria-controls="composer" aria-expanded="false">チャット ▴</button></div>
 <section id="composer" aria-label="チャット送信" hidden>
 <div class="line chatHead"><strong>チャット</strong><select id="toTopic" aria-label="会話の話題"></select><span class="spacer"></span><button id="closeChat" aria-label="閉じる">×</button></div>
 <div id="chatViews" role="group" aria-label="チャットの表示">
  <button id="talkView" aria-pressed="true" aria-controls="inbox">会話</button>
  <button id="pendingView" aria-pressed="false" aria-controls="inbox">確認待ち 0</button>
 </div>
 <div id="inbox" role="region" aria-label="会話の履歴" tabindex="0"></div>
 <button id="latestChat" hidden>最新の発言へ ↓</button>
 <div id="postStatus" role="status" class="warn"></div><button id="resumeLive" hidden>LIVEに戻る</button>
 <div id="chatInput"><div class="line" id="replyTo"></div>
    <div class="line"><textarea id="text" aria-label="メッセージ" maxlength="1600" rows="2" placeholder="相談や依頼を入力"></textarea></div>
    <div class="line composeActions"><label class="effortChoice">推論強度<select id="chatEffort" aria-label="推論強度" title="この画面の相談に適用。強くすると応答時間や消費量が増える場合があります。"><option value="">既定</option><option value="none">なし</option><option value="low">低</option><option value="medium">中</option><option value="high">高</option><option value="xhigh">非常に高い</option><option value="max">最大</option></select></label><span class="spacer"></span><label><input id="important" type="checkbox">重要</label></div>
    <div class="line composeActions"><label><input id="consult" type="checkbox" checked><span id="consultLabel">相談・依頼</span></label><span class="spacer"></span><button id="send" data-control class="primary">送信</button></div></div>
 </section>
 <dialog id="bag" aria-labelledby="bagTitle">
 <div class="line"><h2 id="bagTitle">バッグ</h2><strong id="bagTime"></strong><span class="spacer"></span><button id="closeBag">閉じる ×</button></div>
 <div class="line"><input type="search" id="bagSearch" class="stretch" placeholder="日本語名・アイテムIDで探す" aria-label="持ち物を検索"><output id="bagCount"></output></div>
 <div id="gear"><small>装備</small><div id="armorSlots" class="slots"></div></div>
 <small>持ち物</small><div id="bagSlots" class="slots"></div>
 <small>ホットバー</small><div id="barSlots" class="slots"></div>
 <div id="slotInfo" role="status"></div>
 </dialog>
</div>
`;
