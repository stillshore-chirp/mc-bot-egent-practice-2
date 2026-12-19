// Shared chrome and the initial five-pane spectator workspace.
export const deckStyle = `
:root{--mint:#76e9cf;--sky:#b493ff;--rim:#554979}
html{scroll-padding:12px 0 86px}
body{background:radial-gradient(ellipse 90vw 72vh at 5% -14%,#43267d,transparent 75%),#100e21;font-variant-numeric:tabular-nums;min-height:100vh}
body>header,main{width:calc(100% - clamp(20px,3.5vw,64px));max-width:2400px}
body>header{position:relative;justify-content:flex-start;padding:0;min-height:66px;border-bottom:1px solid var(--line);gap:clamp(12px,2vw,36px);flex-wrap:nowrap}
body>header .brand{gap:10px;flex:none}
body>header h1{font-size:20px;letter-spacing:.05em}
body>header .independent{position:absolute;top:100%;right:0;margin:0;padding-top:3px;font-size:11px;color:#c3bbdd;line-height:16px}
body>header .header-actions{position:absolute;right:0;top:calc(100% + 22px);z-index:3}
body>header .updated{display:none}
body:has(#dashboard[hidden]) :is(#navSlot,#commands),body:has(#dashboard.detached) :is(#navSlot,#commands),body:has(#dashboard.past) :is(#navSlot,#commands){display:none}
body:has(#dashboard.detached)>header:after{content:"閲覧専用";margin-left:auto;color:var(--mint);font-weight:650}
#navSlot{flex:1;min-width:0}
#desk{margin:0;gap:clamp(3px,.8vw,17px);flex-wrap:nowrap;overflow:auto;scrollbar-width:thin}
#desk button{font-size:14px;color:#c9c0e2;white-space:nowrap;padding:0 4px;border-radius:0;border:0;border-bottom:3px solid transparent;height:65px}
#desk button:focus-visible{outline-offset:-4px}
#desk button.selected,#desk button:hover{background:linear-gradient(0deg,#a172ff26,transparent 48%);color:white;border-color:var(--sky);text-shadow:0 0 12px #b995ff88}
#commands{display:flex;gap:8px;align-items:center}
#commands button{font-weight:600;min-height:34px}
#commands #stop,#console #liveStop{background:#391b34;color:#ffacbf;border-color:#af4c6b;margin-left:7px}
#commands #stop:hover,#console #liveStop:hover{background:#70263f;color:white}
#dashboard{padding-top:24px}
#console{margin-bottom:12px}
#bar{position:static;background:none;box-shadow:none;gap:15px;border:0;padding:0;margin-bottom:10px;min-height:30px;line-height:1.5}
#bar #signal{color:var(--mint);font-size:14px}
#bar .metric{border:0;font-size:13px;padding:0}
#bar #current{max-width:23vw}
#bar #vitalLine{order:0;font-weight:600}
#bar #threat{order:1;color:var(--quiet)}
#bar #threat.danger{color:var(--danger)}
#bar :is(#statusLink,#filmToggle){order:2}
#bar .spacer{order:1}
#bar #current,#bar #budget{order:1}
#dashboard[data-workspace="観戦"] #current{display:none}
#dashboard:is([data-workspace="観戦"],[data-workspace="指令"],[data-workspace="協業"],[data-workspace="建築"]):not(.showFilm,.past) #film,#dashboard:is([data-workspace="一覧"],[data-workspace="分析"]) #filmToggle{display:none}
#film #returnLive{background:#17363d;color:var(--mint);border-color:#326b63}
#interruption{padding:6px 10px;color:#ffd0da;background:#411d36;border-inline-start:3px solid var(--danger);margin-bottom:8px;font-size:13px}
#freshness{margin:0 0 12px;color:var(--mint)}
#tray{background:#211b3c;padding:14px;border-radius:8px;border:1px solid var(--rim)}
#widgets{margin-top:9px}
#panelTools{background:#211d3c;color:var(--ink);border:1px solid #9074d0;border-radius:10px;padding:18px;width:min(360px,94vw)}
#panelTools::backdrop{background:#09061e88}
#panelTools form,#panelTools .line{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:12px}
#panelTools h2{font-size:16px}
#panelTools button{min-height:36px}
#console #swapTarget{flex:1}
#panelSize{font:14px ui-monospace,monospace;color:var(--mint)}
#panels{--gutter:12px;grid-auto-flow:row}
#panels .widget{border-color:var(--rim);background:linear-gradient(150deg,#272143,#1b1831 56%);container-type:inline-size}
#panels .panelHead{padding:0 8px 0 12px;background:linear-gradient(100deg,#382960,#251f40);gap:6px;box-shadow:none;user-select:none}
.panelHead .spacer:after{display:none}
.panelHead .panelConfig{letter-spacing:1px}
.panelHead button{min-height:28px;min-width:28px}
.panelHead .editCamera{display:none}
.panelHead button:focus-visible,.widget :focus-visible{outline-offset:-2px}
#panels.swapping .widget:hover{outline:2px dashed var(--sky);outline-offset:2px}
#panels .widget .camBadge{line-height:1.4;color:#f6f2ff;font-weight:550}
#panels .camStatus{padding:6px 10px;font-size:11px}
#panels .camReadout{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:48%;line-height:1.4}
@container(max-width:460px){
  .viewport.withHud .camReadout{top:46px;max-width:92%}
}
#panels.cinema .camFeed{isolation:isolate;overflow:hidden}
#panels.cinema .camFeed .panelHead{position:absolute;inset:10px 10px auto;z-index:1;gap:5px;background:none;border:0;padding:0;height:31px}
.cinema .camFeed .panelHead :is(.panelTitle,span,button){background:#120e26ed;color:#f5f1ff;border-radius:4px;font-size:12px;line-height:29px;height:29px;padding-inline:7px}
.cinema .camFeed .panelHead span{color:#c9b1ff;margin-right:-7px;padding-right:5px}
.cinema .camFeed .panelTitle{border-top-left-radius:0;border-bottom-left-radius:0}
.cinema .camFeed .panelHead .editCamera{display:block}
.cinema .camFeed .panelHead button:hover{background:#542d9c}
.cinema .camFeed .panelHead .spacer{cursor:grab}
.cinema .camFeed:not(.editingCamera) :is(.cameraBar,.camStatus),.cinema .camFeed:not(:hover,:focus-within,.editingCamera) .panelHead :is(.widthPreset,button:last-child){display:none}
.cinema .camFeed .cameraBar{position:absolute;top:46px;left:10px;right:10px;z-index:2;background:#19142cf7;border:1px solid var(--rim);border-radius:7px;max-height:calc(100% - 56px);overflow:auto}
.cinema .camFeed .camBadge{top:auto;bottom:9px;left:9px}
.cinema .camFeed .camReadout{top:49px;bottom:auto;right:9px}
.cinema .camFeed .camStatus{position:absolute;bottom:0;right:0;background:#17122bee}
.cinema .camFeed .widthGrip:not(:hover,:focus-visible,.moving):before{background:#15102777}
@container(max-width:570px){
  .cinema .camFeed .panelHead .widthPreset{display:none}
  #panels.cinema .camFeed .camBadge{max-width:94%;text-overflow:ellipsis;white-space:nowrap;overflow:hidden;bottom:5px;left:5px;font-size:10px}
  #panels.cinema .camFeed .withHud .camBadge{top:46px;bottom:auto;left:10px;max-width:44%}
  #panels.cinema .camFeed .camReadout{bottom:4px;top:auto;max-width:48%;font-size:10px}
  #panels.cinema .camFeed .viewport .camReadout{top:46px;bottom:auto;right:9px;max-width:45%}
  #panels.cinema .camFeed:not(.editingCamera) .camReadout,#panels.cinema .camFeed:not(.editingCamera) .camBadge{padding:2px 4px;font-size:10px;letter-spacing:0}
  #panels.cinema .camFeed:not(.editingCamera) .viewport:not(.withHud) .camReadout{top:auto;bottom:5px}
  #panels.cinema .camFeed:not(.editingCamera) .camBadge{color:var(--mint)}
  #panels.cinema .camFeed .panelHead{top:6px;left:6px;right:6px}
  #panels.cinema .camFeed .panelHead :is(.panelTitle,span,button){line-height:26px;height:26px;padding-inline:5px;font-size:11px}
  #panels.cinema .camFeed .panelHead .widthPreset{display:none}
  #panels.cinema .camFeed .withHud :is(.camBadge,.camReadout){top:40px}
}
#console .missionBody{display:flex;flex-direction:column;flex:1;overflow:auto;padding:8px clamp(12px,4.5cqw,24px);gap:13px}
#panels :where(#activity){height:510px}
@media(min-width:941px){
  #dashboard[data-workspace="分析"] :is(#watchStats,#chronicle){height:510px}
  #dashboard[data-workspace="建築"] :is(#design,#resources),#dashboard[data-workspace="指令"] :is(#orders,#mission){height:476px}
}
@media(min-width:941px) and (max-width:1300px){
  #dashboard[data-workspace="分析"] #watchStats.wide{--preset:var(--column)}
}
#dashboard[data-workspace="分析"] #watchStats #trendChart{height:184px}
#dashboard[data-workspace="分析"] #actCondition:not(:empty){display:block}
#dashboard[data-workspace="分析"] #watchStats .line{justify-content:space-between}
#panels #activity{background:linear-gradient(155deg,#452786,#231f40 42%,#1b1830)}
#activity .missionBody>div{background:none;padding:0;gap:8px;flex-shrink:0;box-shadow:none}
#activity .missionBody .nowBlock{padding-top:5px;gap:10px}
#activity .nowBlock #nowVerb{font-size:clamp(22px,6.2cqw,30px);line-height:1.35;letter-spacing:.02em}
#activity #nowTarget{color:#ede9ff;font-size:14px}
#activity .strata{opacity:.22}
#activity .missionBody .clip,#activity .missionBody #actSteps{white-space:normal;overflow-wrap:anywhere;flex-wrap:wrap;display:block}
#activity .missionBody #actSteps{display:flex}
#activity .missionBody #nowLast{padding:8px 11px;border-left:3px solid var(--sky);background:#19153399;line-height:1.6;letter-spacing:.01em;font-size:13px}
#activity:has([data-tone=bad]) #nowLast{border-color:var(--danger);background:#34192f99;color:#ffc4d3}
#activity .resultBlock{order:1;border-top:1px solid var(--line);padding-top:10px!important}
#activity .goalBlock{order:2;flex:1;gap:13px!important}
#activity .actActions{order:3;flex-direction:row;flex-wrap:wrap}
#activity .actActions button:first-child{flex:1;text-align:left}
#activity .actGoals{display:contents}
#activity .actArrow{display:none}
#activity .actGoals>div,#activity .goalBlock>.actLine{padding-left:22px;position:relative;flex:auto;display:block}
#activity .actGoals>div:before,#activity .goalBlock>.actLine:before{content:"";position:absolute;left:3px;top:6px;width:8px;height:8px;border:2px solid var(--sky);transform:rotate(45deg)}
#activity .actGoals>div:nth-of-type(2):before{background:#d6baff;box-shadow:0 0 10px #ad75ff}
#activity .actGoals>div:after{content:"";position:absolute;left:8px;top:24px;bottom:-9px;width:1px;background:#715899}
#activity .goalBlock>.actLine:before{border-style:dotted}
#activity .goalBlock>div>span,#activity .actGoals span{color:#c8b7f5;font-size:12px}
#actGoal,#actPhase,#actNext{margin-top:3px;font-size:14px;line-height:1.55;color:#f6f4ff}
#activity #expandActivity{align-self:flex-start;order:4}
#activity:not(.expanded) #actSteps{display:none}
#actCondition{font-size:12px}
#activity #actBars button{height:24px}
#activity .panelHead{background:none;border:0}
#activity .panelHead .spacer{min-width:0}
#activity .panelHead button{color:#d3c9f4}
#guide{margin:12px 0;min-height:36px;padding-right:205px;gap:8px}
#console #targetName{font-size:12px}
#guide :is(#go3,#look3):disabled{display:none}
#dashboard:not([data-workspace="観戦"]) #guide{padding-right:0}
#hint{bottom:86px;max-width:min(580px,90vw);width:max-content;overflow-wrap:anywhere;background:#302751;z-index:42}
#inbox{max-height:29dvh;overflow:auto;overscroll-behavior:contain;margin-bottom:8px}
#composer{max-height:calc(100dvh - 90px)}
.heldNotice{position:absolute;left:50%;bottom:20%;max-width:88%;transform:translateX(-50%);color:white;font-size:14px;overflow-wrap:anywhere;padding:4px 8px;background:#151024e6;pointer-events:none}
#bag .slots .dim:not(:focus,:hover){opacity:.35}
#bag .slots .match{outline:2px solid var(--mint);outline-offset:-2px;background:#274749}
#bagCount{color:var(--mint)}
#bagSearch{min-width:0}
#dock{bottom:16px;right:clamp(10px,1.75vw,32px)}
#dock button{min-height:36px;padding:6px 14px}
#dock #bagToggle{background:var(--key-face);border-color:var(--key-edge)}
#dock #chatToggle{background:linear-gradient(#c8afff,#9671f8);border-color:#c4adff;color:#130d2b}
#runtimeDetail{margin:8px 0 80px}
#runtimeDetail>summary{cursor:pointer;padding:10px 0 14px;color:var(--muted);font-size:12px}
#dashboard.past #runtimeDetail,#dashboard.past #runtimeLink,#dashboard.detached :is(#runtimeDetail,#chatToggle,#composer,#tray){display:none}
#dashboard.past #bar,#dashboard.past .panelHead :is(.panelConfig,button:last-child){display:none}
#dashboard.detached .panelConfig{display:none}
#dashboard.detached #panels>.popped{height:calc(100dvh - var(--popup-top,192px) - 66px)!important;resize:none}
#dashboard.detached,#dashboard.detached #console{margin-bottom:0}
body:has(#dashboard.detached) :is(main,#page-notice){padding-bottom:0;min-height:0;margin-bottom:0}
body:has(#dashboard.detached) #page-notice:empty{display:none}
body:has(#dashboard.detached) .camStatus{padding-right:110px}
#console .line:has(>input[hidden]):not(:has(>:not([hidden]))){display:none}
#observed pre,#values{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.65}
#values{max-height:180px;overflow:auto}
#taskAmount .track{height:9px;border-radius:1px;transform:skew(-18deg);margin:6px 3px}
#taskAmount .track i{background:repeating-linear-gradient(90deg,var(--mint) 0 28px,#2d2346 28px 31px)}
#taskAmount b{color:var(--mint)}
#chartValue:not(:empty){display:block;color:var(--mint);padding:4px}
#trendChart:focus-visible{outline:2px solid #ffda9c}
#previewOrder,#receipt,#editStatus{line-height:1.65;overflow-wrap:anywhere}
#receipt,#editStatus{color:var(--mint)}
#editStatus{padding-inline:10px}
#orders #previewOrder{padding:10px 12px;margin:10px 0;background:#14102b;border-left:2px solid var(--sky)}
@media(min-width:1100px){
  #panels.cinema{--hero:var(--main,336)}
  #panels.cinema [data-slot="0"]{grid-column:1 / span var(--hero);grid-row:1;height:clamp(330px,calc(74dvh - 174px),80vw)}
  #panels.cinema [data-slot="1"]{grid-column:calc(var(--hero) + 1) / -1;grid-row:1/3;height:auto;contain:size;align-self:stretch}
  #panels.cinema :is([data-slot="1"],.trailingGrip)>.widthGrip{left:0;right:auto}
  #panels.cinema :is([data-slot="1"],.trailingGrip)>.widthGrip:before{right:auto;left:1px}
  #panels.cinema :is([data-slot="1"],.trailingGrip)>.widthGrip:after{left:14px;right:auto}
  #panels.cinema :is([data-slot="2"],[data-slot="3"],[data-slot="4"]){height:clamp(164px,calc(26dvh - 53px),320px);--preset:max(var(--left),var(--min-span,1));grid-row:2;grid-column:span var(--lower,110)}

  #panels.cinema #watchStats .panelHead{height:31px}
  #panels.cinema #watchStats .content{padding:4px 12px}
  #panels.cinema #watchStats .line{margin-bottom:0}
  #panels.cinema #trendChart{height:clamp(92px,calc(26dvh - 129px),220px)}
}
@media(max-width:1099px){
  body>header{flex-wrap:wrap;gap:0;padding-top:10px}
  #commands{margin-left:auto}
  #navSlot{order:4;flex-basis:100%}
  #desk{justify-content:space-between}
  #desk button{height:42px}
  #bar{gap:6px 12px}
  #bar #current,#bar #budget{display:none}
  #panels.cinema [data-slot="0"]{--preset:288;height:clamp(360px,54vh,580px)}
  #panels.cinema [data-slot="1"]{--preset:192;height:clamp(360px,54vh,580px)}
  #panels.cinema :is([data-slot="2"],[data-slot="3"],[data-slot="4"]){--preset:160;height:250px}
}
@media(max-width:760px){
  #panels{grid-template-columns:minmax(0,1fr)}
  #panels>.widget{grid-column:auto;min-width:0}
  #panels.cinema [data-slot="0"]{height:clamp(214px,57vw,360px)}
  #panels.cinema [data-slot="1"]{height:490px}
  .widthGrip,.widthPreset{display:none}
  body>header{align-items:center;gap:2px}
  body>header h1{font-size:15px}
  body>header .brand{gap:4px}
  .mark,.mark:before{width:20px;height:23px}
  #desk button{font-size:12px;padding-inline:3px;min-height:40px}
  body>header .independent{position:static;order:5;display:block;font-size:10px;line-height:1.35;margin:2px 0}
  body>header .brand,body>header .brand>div:not(.mark){display:contents}
  .independent span{display:inline;margin-left:4px}
  #commands{gap:4px}
  #commands button{font-size:11px;padding:3px 6px;min-height:34px}
  #commands #stop{margin:0}
  #commands #alerts{position:fixed;bottom:16px;left:10px;z-index:40;background:#292043;max-width:42vw}
  #dashboard{padding-top:6px}
  #bar #statusLink,#bar #threat,.camFeed .camStatus{display:none}
  #bar,#bar #signal,#bar .metric{font-size:11px}
  #bar{margin-bottom:6px;gap:5px 10px}
  #bar .spacer{display:none}
  #guide,#dashboard:not([data-workspace="観戦"]) #guide{position:static;padding:0}
  #film{max-height:35dvh;overflow:auto}
  #dock{right:10px}
  body:after{content:"";position:fixed;bottom:0;left:0;right:0;height:62px;background:#100e21f5;z-index:6;pointer-events:none}
  .widget,#panels #activity{min-height:180px}
  #composer{right:3vw}
}
@media(min-width:1100px) and (max-height:780px){
  body>header,#desk button{min-height:48px;height:48px}
  #dashboard{padding-top:21px}
  #bar{margin-bottom:6px}
  #console .missionBody{gap:8px}
  #activity .missionBody>div{gap:5px!important}
  #activity .goalBlock>div,#activity #actGoal,#activity #actPhase,#activity #actNext{font-size:13px}
  #activity .missionBody #nowLast{padding:5px 9px}
}
@media(pointer:coarse){
  #commands button,#console button:not(#actBars button),#console select{min-height:40px}
  .panelHead{height:44px}
}
`;
