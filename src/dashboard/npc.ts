// Keys are the protocol species names also used by the entity renderer.
export const npcNames: Readonly<Record<string, string>> = {
  allay: "アレイ",
  armadillo: "アルマジロ",
  armor_stand: "防具立て",
  axolotl: "ウーパールーパー",
  bat: "コウモリ",
  bee: "ミツバチ",
  blaze: "ブレイズ",
  bogged: "ボグド",
  breeze: "ブリーズ",
  camel: "ラクダ",
  camel_husk: "ラクダハスク",
  cat: "ネコ",
  cave_spider: "洞窟グモ",
  chicken: "ニワトリ",
  cod: "タラ",
  copper_golem: "銅ゴーレム",
  cow: "ウシ",
  creaking: "クリーキング",
  creeper: "クリーパー",
  dolphin: "イルカ",
  donkey: "ロバ",
  drowned: "ドラウンド",
  elder_guardian: "エルダーガーディアン",
  ender_dragon: "エンダードラゴン",
  enderman: "エンダーマン",
  endermite: "エンダーマイト",
  evoker: "エヴォーカー",
  fox: "キツネ",
  frog: "カエル",
  ghast: "ガスト",
  giant: "ジャイアント",
  glow_squid: "ヒカリイカ",
  goat: "ヤギ",
  guardian: "ガーディアン",
  happy_ghast: "ハッピーガスト",
  hoglin: "ホグリン",
  horse: "ウマ",
  husk: "ハスク",
  illusioner: "イリュージョナー",
  iron_golem: "アイアンゴーレム",
  item: "アイテム",
  llama: "ラマ",
  magma_cube: "マグマキューブ",
  mannequin: "マネキン",
  mooshroom: "ムーシュルーム",
  mule: "ラバ",
  nautilus: "オウムガイ",
  ocelot: "ヤマネコ",
  panda: "パンダ",
  parched: "パーチド",
  parrot: "オウム",
  phantom: "ファントム",
  pig: "ブタ",
  piglin: "ピグリン",
  piglin_brute: "ピグリンブルート",
  pillager: "ピリジャー",
  player: "プレイヤー",
  polar_bear: "シロクマ",
  pufferfish: "フグ",
  rabbit: "ウサギ",
  ravager: "ラヴェジャー",
  salmon: "サケ",
  sheep: "ヒツジ",
  shulker: "シュルカー",
  silverfish: "シルバーフィッシュ",
  skeleton: "スケルトン",
  skeleton_horse: "スケルトンホース",
  slime: "スライム",
  sniffer: "スニッファー",
  snow_golem: "スノウゴーレム",
  spider: "クモ",
  squid: "イカ",
  stray: "ストレイ",
  strider: "ストライダー",
  tadpole: "オタマジャクシ",
  trader_llama: "商人のラマ",
  tropical_fish: "熱帯魚",
  turtle: "カメ",
  vex: "ヴェックス",
  villager: "村人",
  vindicator: "ヴィンディケーター",
  wandering_trader: "行商人",
  warden: "ウォーデン",
  witch: "ウィッチ",
  wither: "ウィザー",
  wither_skeleton: "ウィザースケルトン",
  wolf: "オオカミ",
  zoglin: "ゾグリン",
  zombie: "ゾンビ",
  zombie_horse: "ゾンビホース",
  zombie_nautilus: "ゾンビオウムガイ",
  zombie_villager: "村人ゾンビ",
  zombified_piglin: "ゾンビピグリン",
};

export const npcLabels = String.raw`
const npcNames = ${JSON.stringify(npcNames)};
const npcPreference = "companion.npcLanguage.v1";
const languagePicker = byId("npcLanguage");
function automaticJapanese() {
  return /^ja(?:-|$)/i.test(navigator.languages?.[0] || navigator.language || "");
}
function npcName(name) {
  const ja =
    languagePicker.value === "ja" ||
    (languagePicker.value === "auto" && automaticJapanese());
  return ja && Object.hasOwn(npcNames, name) ? npcNames[name] : name;
}
function npcLabel(e) {
  return npcName(e.name) + (Number.isInteger(e.number) ? " #" + e.number : "");
}
function loadLanguage() {
  languagePicker.options[0].textContent = automaticJapanese()
    ? "自動・日本語"
    : "自動・原名";
  let savedLanguage;
  try {
    savedLanguage = localStorage.getItem(npcPreference);
  } catch {}
  languagePicker.value = ["ja", "raw"].includes(savedLanguage) ? savedLanguage : "auto";
}
loadLanguage();
languagePicker.onchange = () => {
  try {
    localStorage.setItem(npcPreference, languagePicker.value);
  } catch {}
  refreshLabels();
};
window.addEventListener("storage", (event) => {
  if (event.key !== npcPreference) return;
  loadLanguage();
  refreshLabels();
});
window.addEventListener("languagechange", () => {
  loadLanguage();
  refreshLabels();
});
function refreshLabels() {
  for (const c of cameras) c.dirty = true;
  if (live) showNearby(live);
  if (currentRecord && !popup && !waitingForFrame) {
    diagnostics(currentRecord);
    if (historyAt) showActivity(currentRecord);
  }
}
function showNearby(v) {
  const p = v.position;
  setText(
    "nearby",
    v.entities
      .filter((e) => e.name !== "item")
      .map(
        (e) =>
          npcLabel(e) +
          " " +
          Math.round(Math.hypot(e.x - p.x, e.y - p.y, e.z - p.z)) +
          "m",
      )
      .join(" / ") || "周囲に対象なし",
  );
}

// BOT, landmarks and creatures use the same dot, outlined lettering and
// placement rules. Keep the original offset whenever the label fits.
function navigationMarks(marks,v,project,w,h) {
  const loc=v.landmarks||{},p=v.position;
  const targets=[
    [loc.home,"拠点","#ffcf75"],
    [loc.bed,"リスポーン候補・就寝","#eda8ff"],
    [loc.respawn,"前回の復帰位置","#a6e4ff"],
    [!loc.bed&&!loc.respawn&&loc.spawn,"初期スポーン","#b8caff"]
  ];
  for(const [q,name,color] of targets){
    if(!q)continue;
    const dy=Math.floor(q.y)-Math.floor(p.y);
    const flat=v.underground||Math.abs(dy)>10;
    const a=project({x:q.x+.5,y:flat?p.y:q.y+1,z:q.z+.5});
    if(!a)continue;
    const x=a[0]-w/2,y=a[1]-h/2;
    const k=Math.max(1,Math.abs(x)/Math.max(1,w/2-16),Math.abs(y)/Math.max(1,h/2-45));
    const distance=Math.round(Math.hypot(q.x+.5-p.x,q.z+.5-p.z));
    marks.mark([w/2+x/k,h/2+y/k],name+(k>1?" "+distance+"m":"")+(flat&&dy?" "+(dy>0?"↑":"↓")+Math.abs(dy):""),color,5);
  }
}
function markerLayer(g, w, h, map = false) {
  const labels = [],
    blocked = [];
  const mark = (pos, label, color, size = 4) => {
    if (!pos) return;
    const [x, y] = pos;
    if (x < 0 || x > w || y < 0 || y > h) return;
    g.beginPath();
    g.fillStyle = color;
    g.arc(x, y, size, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = map ? "#0a131b" : "#092533";
    g.lineWidth = map ? 2 : 1.5;
    g.stroke();
    if (label) labels.push({ x, y, label, color });
  };
  function reserve(left, top, right, bottom) {
    const rect = [left, top, right, bottom];
    for (let i = Math.floor(top / 16); i <= Math.floor(bottom / 16); i++)
      (blocked[i] ??= []).push(rect);
  }
  function draw() {
    g.save();
    g.font = "bold 11px system-ui";
    g.lineWidth = 3;
    g.strokeStyle = map ? "#0a131b" : "#0a1924";
    // Nearest available space on either side, starting at the dot's height.
    // If a panel fills up, keep every dot and list all names in the roster.
    for (const { x, y, label, color } of labels) {
      const width = Math.ceil(g.measureText(label).width) + 4;
      const desired = x + (map ? 10 : 7) - 2;
      const first = Math.max(36, Math.min(h - 54, y + (map ? -6 : 3) - 12));
      let best,
        cost = Infinity;
      for (let n = 0; n <= Math.ceil(h / 17) * 2; n++) {
        const dy = (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 17;
        if (dy * dy >= cost) break;
        const top = first + dy;
        if (top < 36 || top + 16 > h - 38) continue;
        let spans = [[1, w - 1]];
        const band = Math.floor(top / 16);
        for (const [l, t, r, b] of [
          ...(blocked[band] || []),
          ...(blocked[band + 1] || []),
        ]) {
          if (top >= b || top + 16 <= t) continue;
          const next = [];
          for (const [a, z] of spans) {
            if (z <= l || a >= r) next.push([a, z]);
            else {
              if (l - a >= width) next.push([a, l]);
              if (z - r >= width) next.push([r, z]);
            }
          }
          spans = next;
          if (!spans.length) break;
        }
        for (const [l, r] of spans) {
          if (r - l < width) continue;
          const left = Math.max(l, Math.min(r - width, desired));
          const dx = Math.min(
            Math.abs(left - desired),
            Math.abs(left + width - (x - 5)) + 4,
          );
          const score = dx * dx + dy * dy;
          if (score < cost) {
            best = [left, top];
            cost = score;
          }
        }
      }
      if (!best) continue;
      const [left, top] = best;
      reserve(left - 1, top, left + width + 1, top + 16);
      g.fillStyle = color;
      g.strokeText(label, left + 2, top + 12);
      g.fillText(label, left + 2, top + 12);
    }
    g.restore();
  }
  function creatures(entities, projectNpc) {
    for (const e of entities) {
      if (e.name === "item") continue;
      const color = e.hostile
        ? map
          ? "#ff736b"
          : "#ff9688"
        : e.name === "player"
          ? "#b19afa"
          : "#d8ecf4";
      mark(projectNpc(e), npcName(e.name), color);
    }
  }
  return { mark, creatures, reserve, draw };
}
`;
