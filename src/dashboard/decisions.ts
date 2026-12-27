// The owner recording carries the evaluator's decisions, not a second planner.
export const decisionMarkup = `
<section id="decisions" class="widget wide historic tall" data-label="判断モニター" aria-label="生活作業の判断モニター" tabindex="-1">
  <div class="content">
    <div class="dcToolbar"><strong id="dcMode">生活判断の観測待ち</strong><button id="dcFollow" aria-pressed="true">最新を追う</button></div>
    <details id="dcArchive">
      <summary>判断履歴を調べる</summary>
      <form id="dcSearch"><label>開始時刻（端末時刻）<input id="dcFrom" type="datetime-local" required></label>
        <button id="dcRead" type="submit">5分間を表示</button></form>
      <div id="dcReport" role="status"></div>
      <div id="dcPages" hidden>
        <button type="button" id="dcPrev" aria-controls="dcPast">前のページ</button>
        <span id="dcPage"></span>
        <button type="button" id="dcNext" aria-controls="dcPast">次のページ</button>
      </div>
      <div id="dcPast" tabindex="0" role="region" aria-label="過去の判断と結果"></div>
    </details>
    <div id="dcQuestions" hidden></div>
    <div id="dcStrip" role="group" aria-label="直近の生活判断。時刻を選ぶとその判断を固定"></div>
    <div class="dcTools"><label><input type="checkbox" id="dcOnly"> 制約のみ</label><span id="dcTotal"></span></div>
    <div id="dcBody"></div>
  </div>
</section>`;

export const decisionStyle = `
#dcArchive{padding:8px 0;border-bottom:1px solid #594a80;margin-bottom:10px}
#dcArchive summary{cursor:pointer;color:#dfd2ff;padding:7px 3px;font-weight:650}
#dcSearch{display:flex;gap:8px;align-items:end;flex-wrap:wrap;margin:10px 0}
#dcSearch input{display:block;max-width:100%;margin-top:4px}
#dcPages:not([hidden]){display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}
#dcPages span{font-variant-numeric:tabular-nums;color:#dfd2ff}
#decisions #dcArchive button{min-height:40px}
#dcSearch label{min-width:0}
#dcReport span{display:inline-block;margin-right:10px}
#dcPast{max-height:300px;overflow:auto;scroll-padding-top:46px}
#dcPast summary{min-height:26px}
#dcPast th:first-child,#dcPast td:first-child{font-variant-numeric:tabular-nums}
#dcPast td:first-child{font-size:12px;color:#d5c9ef}

#dcPast table{width:100%;border-collapse:collapse;font-size:13px;table-layout:fixed}
#dcPast th,#dcPast td{text-align:left;white-space:normal;overflow-wrap:anywhere;vertical-align:top;padding:8px;border-bottom:1px solid #54486d}
#dcPast th:first-child{width:101px}
#dcPast th{position:sticky;top:0;background:#34295a}
#dcPast summary{padding:0}
#dcPast small,#dcReport{color:#cdc3e1;font-size:12px}
#dcPast b{color:#84e9ce}
#dcReport{margin:6px 0}
#decisions .content{padding:0 16px 16px;line-height:1.55;font-size:13px;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;scrollbar-gutter:stable}
.dcToolbar,.dcMeta,.dcRow,.dcNeed{display:flex;align-items:center;gap:8px}
.dcToolbar{justify-content:space-between;padding-block:10px;color:#ddd2ff;flex-wrap:wrap;position:sticky;top:0;background:#252040;z-index:1}
#decisions button{font-size:12px;min-height:32px}
#dcFollow[aria-pressed=true]{background:#2e2451;color:#d9c3ff;border-color:#9273cc}
#dcQuestions{margin:8px 0 12px;border-left:3px solid #ffc573;padding:6px 10px;background:#342944;color:#ffdfac}
#dcStrip{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:4px}
#dcStrip button{padding:5px 1px;background:#18152c;border:1px solid #433868;box-shadow:none;display:grid;gap:3px;justify-items:center;position:relative;color:#d6cfea}
#dcStrip button:before{content:"";height:1px;background:#54496e;position:absolute;top:14px;left:0;right:0}
#dcStrip button:hover,#dcStrip button[aria-pressed=true]{background:#413364;color:white;border-color:#bf9dff}
#dcStrip button[aria-pressed=true]{box-shadow:inset 0 -2px #cbaaff}
#dcStrip b{position:relative;background:inherit;padding-inline:4px;color:#ffcb87}
#dcStrip .picked b{color:#67f6cd}
#decisions :focus-visible,#decisions:focus-visible{outline:2px solid #ffda9c;outline-offset:-2px}
.dcTools{display:flex;gap:10px;justify-content:space-between;align-items:center;flex-wrap:wrap;margin:8px 0;color:#d1c8ee}
.dcTools label{min-height:30px;display:flex;align-items:center;cursor:pointer;gap:6px}
.dcTools input{width:16px;height:16px;accent-color:#be9dff}
#dcTotal{font-size:12px}
#decisions .dcHeadline strong{color:#fbf9ff}
#decisionLink{order:2;text-align:left;flex:none;padding:9px 12px}
#decisions .dcHeadline .dcSummary{color:#ffe2b4;margin-block:4px}
#decisions .content{scroll-padding:60px 8px 10px}
#dcBody{margin-top:4px}
#decisions{scroll-margin-bottom:75px}
@media(max-height:420px){.dcToolbar{position:static}}
.dcHeadline{background:linear-gradient(102deg,#382b58,#282046);border-inline-start:3px solid #ffc574;padding:10px 13px}
.dcHeadline.picked{border-color:#68f6ce}
.dcHeadline strong{display:block;font-size:clamp(15px,3.5cqw,20px);margin:4px 0;letter-spacing:.015em}
.dcHeadline small,.dcNote,#decisions .dcNote{color:#c3badf;font-size:12px}
.dcMeta{flex-wrap:wrap;justify-content:space-between;color:#ffcd89;font-weight:650}
.dcHeadline.picked .dcMeta{color:#67f6cd}
.dcMetrics{display:grid;grid-template-columns:repeat(4,1fr);padding:12px 0;gap:12px}
.dcMetrics b{display:block;color:#f8f5ff;font-size:15px}
.dcMetrics span{color:#c3b9e2;font-size:12px}
.dcMetrics i{display:block;height:4px;border-radius:2px;background:#51466f;overflow:hidden;margin-top:4px}
.dcMetrics i:after{content:"";display:block;width:var(--fraction);height:100%;background:var(--tint)}
.dcColumns{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(152px,1fr);gap:20px;border-top:1px solid #51456e;padding-top:12px}
.dcColumns h3{font-size:14px;color:#eee7ff;margin:0 0 8px}
.dcRow{position:relative;align-items:start;border-left:1px solid #655784;padding:0 0 11px 13px;margin-left:5px}
.dcRow:before{content:"";position:absolute;width:7px;height:7px;top:6px;left:-5px;border-radius:50%;background:#201c37;border:1px solid #b39bdc}
.dcRow.denied:before{border-color:#ffc574;background:#ffc574;transform:rotate(45deg);border-radius:1px}
.dcRow:last-child{border-color:transparent}
.dcRow b{font-size:12px;color:#cbb7ff}
.dcRow.denied b{color:#ffd295}
.dcRow small{display:block;font-size:12px;color:#d4c6f5}
.dcRow em{font-style:normal;color:#dac5ff;margin-left:auto;white-space:nowrap}
.dcNeed{justify-content:space-between;padding:5px 0;border-bottom:1px solid #41375a}
.dcNeed b{color:#ffce92;font-size:12px}
#decisions .dcNote{margin:8px 0 0}
@container(max-width:540px){.dcColumns{grid-template-columns:1fr;gap:8px}#dcStrip{grid-template-columns:repeat(3,1fr)}.dcMetrics{grid-template-columns:repeat(2,1fr)}}
@container(max-width:265px){#dcStrip{grid-template-columns:repeat(2,1fr)}}
`;

export const decisionModel = String.raw`
function questionSummary(r){
  const q=r?.sample?.status?.questionHealth;
  if(!q || r.gap || !(q.stale || q.repeated || q.broken))return "";
  const notes=[];
  if(q.stale) notes.push("15分以上の回答待ち "+q.stale+"件");
  if(q.repeated) notes.push("直近1時間の再質問 "+q.repeated+"件");
  if(q.broken) notes.push("作業と質問の不一致 "+q.broken+"件");
  return "ミッション\u3000"+notes.join(" ・ ");
}
function decisionTime(at){
  return clockLabel(at)+"."+String(at%1000).padStart(3,"0");
}
function decisionFrame(r, pin) {
  const s=r?.sample?.status;
  if (!s || r.gap) return null;
  const dim=r.sample.view?.dimension;
  const rows=(s.decisions||[]).filter(d=>d.at<=r.at && (!dim || dim===d.dimension)).slice(0,6);
  const fixed=pin && rows.length && pin.at<=r.at && pin.dimension===rows[0].dimension ? pin : null;
  const row=fixed||rows[0];
  if(!row)return null;
  const mode=s.stopped||!s.running||s.mode==="pause"?"停止中":
    s.mode && s.mode!=="auto"?"手動運転":
    s.interrupting?"中断処理中":
    s.currentOperation?"操作中":
    s.thinking?"判断中":"自動運転";
  return {rows,row,mode,fixed};
}
`;

export const decisionScript = String.raw`
${decisionModel}
const dcNames={food:"食料",iron_sword:"鉄の剣",iron_pickaxe:"鉄のツルハシ",shield:"盾",iron_chestplate:"鉄の胸当て",iron_leggings:"鉄の脚甲",iron_helmet:"鉄のヘルメット",iron_boots:"鉄のブーツ",iron_axe:"鉄の斧",iron_hoe:"鉄のクワ",iron_shovel:"鉄のシャベル",torch:"松明"};
let dcPin=null,dcLast=null,dcKey="",dcTimes="";
const dateField=byId("dcFrom")
const localDate=new Date(Date.now()-240000)
dateField.value=new Date(localDate.getTime()-localDate.getTimezoneOffset()*60000).toISOString().slice(0,16)
let historyRequest=0
const dcPages=byId("dcPages"),dcPrev=byId("dcPrev"),dcNext=byId("dcNext")
byId("dcSearch").onsubmit=event=>{
 event.preventDefault()
 void readDecisionPage(new Date(dateField.value).getTime(),[])
}
async function readDecisionPage(from,pages,paging=false){
 const request=++historyRequest
 const after=pages.at(-1)
 const past=clear("dcPast")
 past.scrollTop=0
 dcPrev.disabled=dcNext.disabled=true
 dcPages.hidden=!paging
 setText("dcReport","照合中…")
 try{
 const data=await api("/api/life?from="+from+(after?"&after="+after:""))
 if(request!==historyRequest)return
 const rows=data.entries
 let selections=0,operations=0,unconfirmed=0
 const table=elt("table"),header=elt("tr"),body=elt("tbody")
 for(const label of ["時刻","判断と理由","実行結果"]){
 const th=elt("th",label);th.scope="col";header.append(th)
 }
 const thead=elt("thead");thead.append(header);table.append(thead,body)
 let last=data.previous
 for(const d of rows){
 if(d.stage==="selection")selections++
 operations+=d.operations?.length||0
 if(d.stage==="selection"&&d.op&&!d.result)unconfirmed++
 const tr=elt("tr"),time=elt("td",decisionTime(d.at)),detail=elt("td"),result=elt("td")
 time.append(elt("div",d.stage==="preview"?"事前点検":"再判定"))
 if(d.missed)time.append(elt("div","欠測 "+d.missed))
 if(last&&last.boot!==d.boot)time.append(elt("div","再起動"))
 if(last&&d.at-last.at>60000)time.append(elt("div","観測間隔 60秒超"))
 const info=elt("details")
 info.append(elt("summary",d.reason))
 const rev=d.review
 if(rev?.alarm)detail.append(elt("div","停滞 ・ "+rev.alarm))
 if(rev?.side)detail.append(elt("div",rev.side.reason+" ・ 別作業"))
 if(d.transition)detail.append(elt("b",d.transition))
 if(d.route?.length)info.append(elt("div",d.route.join(" → ")))
 if(rev)info.append(elt("div",rev.method+" ・ 直前 "+rev.previous))
 for(const check of d.checks||[])info.append(elt("div",check.area+(check.blocked?" ・ 制約 ・ ":" ・ ")+check.detail+(check.count>1?" ×"+check.count:"")+(check.until?" 〜 "+clockLabel(check.until):"")))
 if(d.omitted)info.append(elt("div","ほか "+d.omitted+" 件を省略"))
 detail.append(info)
 const back=d.checks?.find(v=>v.area==="復帰")
 if(back)detail.append(elt("b",back.detail))
 result.append(elt("b",d.result||(d.stage==="preview"?"点検のみ":d.op?"結果未確認":"保留")))
 if(d.after){
 for(const [k,label] of [["raw","原料"],["ingots","鉄"],["worn","鉄防具"],["torches","松明"],["bread","パン"]])
 if(d.before[k]!==d.after[k])result.append(elt("div",label+" "+(d.before[k]??"—")+" → "+(d.after[k]??"—")))
 }
 for(const op of d.operations||[])result.append(elt("div",(operationLabels[op.kind]||op.kind)+" ・ "+({successful:"成功",failed:"失敗",interrupted:"中断"}[op.status]||"未確認")))
 if(d.retry)result.append(elt("div",clockLabel(d.retry)+" 以降"))
 tr.append(time,detail,result);body.append(tr);last=d
 }
 const period=new Date(from).toLocaleDateString("ja-JP")+" "+clockLabel(from)+" 〜 "+clockLabel(from+300000)
 const first=pages.length*250+1
 const report=clear("dcReport")
 report.append(elt("div",period+(rows.length?"":" ・ 記録なし（原因不明）")))
 if(rows.length){
 const counts=["事前点検 "+(rows.length-selections)+"件","再判定 "+selections+"件","対応する操作 "+operations+"件"]
 if(data.truncated||after)counts.unshift("このページ")
 if(unconfirmed)counts.push("結果未確認 "+unconfirmed+"件")
 for(const label of counts)report.append(elt("span",label))
 }
 if(data.lost)report.append(elt("div","現在の未保存 "+data.lost+"件"))
 if(rows.length)past.append(table)
 dcPages.hidden=!after&&!data.truncated
 setText("dcPage",first+"〜"+(first+rows.length-1)+"件目")
 dcPrev.disabled=!after
 dcNext.disabled=!data.next
 dcPrev.onclick=()=>readDecisionPage(from,pages.slice(0,-1),true)
 dcNext.onclick=()=>readDecisionPage(from,[...pages,data.next],true)
 if(paging && rows.length && (document.activeElement===document.body||dcPages.contains(document.activeElement)))past.focus()
 }catch{
 if(request!==historyRequest)return
 dcPages.hidden=true
 setText("dcReport","履歴を取得できません。開始時刻と接続を確認して再検索してください。")
 }
}
function showQuestions(r){
  const line=byId("dcQuestions"),text=questionSummary(r);
  if(line.textContent!==text)line.textContent=text;
  line.hidden=!text;
}
function resetDecisions(reason){
  showQuestions(null);
  dcPin=dcLast=null;dcKey=dcTimes="";
  setText("dcMode",reason);
  clear("dcStrip");clear("dcBody");setText("dcTotal","");
  byId("dcFollow").setAttribute("aria-pressed","true");
}
function dcDetail(d){
  const body=clear("dcBody");
  const head=elt("div",undefined,"dcHeadline"+(d.op?" picked":""));
  const meta=elt("div",undefined,"dcMeta");
  meta.append(elt("span",d.op?"● 選択 ・ "+(operationLabels[d.op]||d.op):"◇ 見送り"),elt("span",decisionTime(d.at)+" 時点"));
  head.append(meta,elt("strong",d.reason));
  const blocked=d.checks.filter(c=>c.blocked);
  const areas=[...new Set(blocked.map(c=>c.area))];
  setText("dcTotal","判定 "+d.checks.length+" 項目 ・ 制約 "+blocked.length+" 項目");
  if(!d.op&&areas.length)head.append(elt("div","制約のある項目 ・ "+areas.join(" / "),"dcSummary"));
  if(d.route?.length)head.append(elt("div",d.route.join(" → ")));
  head.append(elt("small",d.op?"候補を選んだ時点の記録です。実行結果は「判断と実行の照合」で確認できます。":
    d.retry?"生活判断の再開条件 ・ "+clockLabel(d.retry)+" 以降":"次の観測で条件を再評価"));
  const metrics=elt("div",undefined,"dcMetrics");
  function metric(label,value,n,color){
    const box=elt("div");
    box.append(elt("span",label),elt("b",value));
    if(n!=null){
      const bar=elt("i");
      bar.style.setProperty("--fraction",Math.min(100,Math.max(0,n*5))+"%");
      bar.style.setProperty("--tint",color);
      box.append(bar);
    }
    metrics.append(box);
  }
  metric("体力",Math.round(d.health*10)/10+" / 20",d.health,"#69edcb");
  metric("満腹度",d.food+" / 20",d.food,"#ffc476");
  metric("最寄りの敵"+(d.partial?"（一部）":""),d.nearest===undefined?"観測なし":d.nearest===null?"検出なし":d.nearest.toFixed(1)+" m");
  metric("修繕候補",d.repairs+" 地点");
  const grid=elt("div",undefined,"dcColumns"),path=elt("div"),needs=elt("div");
  grid.append(path,needs);
  path.append(elt("h3","判定の内訳"));
  const shown=byId("dcOnly").checked?blocked:d.checks;
  if(!shown.length)path.append(elt("div","該当する判定記録なし"));
  for(const c of shown){
    const item=elt("div",undefined,"dcRow"+(c.blocked?" denied":"")),label=elt("div");
    label.append(elt("b",c.area+(c.blocked?" ・ 制約":" ・ 確認")),elt("div",c.detail.replace(/^[a-z_]+(?= ・ )/,k=>operationLabels[k]||k)));
    if(c.until)label.append(elt("small",clockLabel(c.until)+" 以降"));
    item.append(label);
    if(c.count>1)item.append(elt("em","×"+c.count));
    path.append(item);
  }
  if(d.omitted)path.append(elt("div","ほか "+d.omitted+" 件を省略","dcNote"));
  path.append(elt("p","同じ判定は回数で集計。記載がない条件の可否は不明です。","dcNote"));
  needs.append(elt("h3","不足品 ・ "+d.needs.length+" 種"));
  for(const n of d.needs){
    const item=elt("div",undefined,"dcNeed");
    item.append(elt("span",dcNames[n.name]||n.name),elt("b","不足 "+n.count));
    needs.append(item);
  }
  if(!d.needs.length)needs.append(elt("div","必需品の不足なし"));
  const minutes=Math.floor(((d.tick+6000)%24000)*0.06);
  const time=String(Math.floor(minutes/60)).padStart(2,"0")+":"+String(minutes%60).padStart(2,"0");
  needs.append(elt("p","所持品・装備から算出。道具と防具は鉄以上が対象です。","dcNote"),
    elt("p","ゲーム内 "+time+"（"+d.tick+" tick） ・ "+(d.rain?"降水あり":"降水なし"),"dcNote"));
  body.append(head,metrics,grid);
}
function showDecisions(r){
  if(popup)return;
  const f=decisionFrame(r,dcPin);
  if(!f)resetDecisions(r?.gap?"観測の空白":"生活判断の記録なし");
  showQuestions(r);
  if(!f)return;
  dcLast={at:r.at,sample:{status:r.sample.status,view:{dimension:r.sample.view?.dimension}}};dcPin=f.fixed;
  const d=f.row;
  setText("dcMode",(historyAt?"再現 ・ ":"")+f.mode+" ／ "+(dcPin?"固定中":"直近の生活判断")+" ・ "+actDuration(r.at-d.at)+"前");
  byId("dcFollow").setAttribute("aria-pressed",String(!dcPin));
  const rows=f.rows.slice().reverse();
  const times=rows.map(v=>v.at).join(",");
  if(dcTimes!==times){
    dcTimes=times;
    const strip=byId("dcStrip");
    while(strip.children.length>rows.length)strip.lastChild.remove();
    rows.forEach((v,i)=>{
      const b=strip.children[i]||elt("button");
      b.type="button";
      b.className=v.op?"picked":"";
      b.replaceChildren(elt("b",v.op?"● 選択":"◇ 保留"),elt("span",clockLabel(v.at)));
      b.title=decisionTime(v.at)+" ・ "+v.reason;
      b.setAttribute("aria-label",b.title);
      b.onclick=()=>{dcPin=v;showDecisions(dcLast)};
      if(!b.parentNode)strip.append(b);
    });
  }
  rows.forEach((v,i)=>byId("dcStrip").children[i].setAttribute("aria-pressed",String(d.at===v.at)));
  if(dcKey!==d.at){dcKey=d.at;dcDetail(d);}
}
byId("dcOnly").onchange=()=>{dcKey="";if(dcLast)showDecisions(dcLast)};
byId("dcFollow").onclick=()=>{dcPin=null;if(dcLast)showDecisions(dcLast)};
`;
