export const analytics = String.raw`
const clockFormat = new Intl.DateTimeFormat("ja-JP", {
  hour12: false,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const clockLabel = (t) => clockFormat.format(t);
const signed = (n) => (n > 0 ? "+" + n : String(n));
let traceSelection = null,
  traceEpoch = 0,
  tracePinned = false,
  eventKey = "",
  renderMs = 0;
function chartUnit(metric, p) {
  return {
    1: "HP",
    2: "点",
    3: "点",
    4: "m/s",
    7: "体",
    8: "ms",
    9: "回",
    10: "個",
    11: p[13] === 1 ? "設計一致数" : p[13] === 2 ? "進展回数" : "記録なし",
  }[metric];
}
function sparkline(points, results = []) {
  const chart = byId("trendChart"),
    w = Math.max(200, chart.clientWidth),
    h = Math.max(88, chart.clientHeight || 138),
    density = Math.min(2, window.devicePixelRatio || 1);
  chart.width = Math.round(w * density);
  chart.height = Math.round(h * density);
  chart.onclick = null;
  chart.onkeydown = null;
  const ctx = chart.getContext("2d"),
    left = 12,
    right = w - 10,
    top = 20,
    bottom = h - 23;
  const metric = Number(val("metric"));
  if (metric === 11) points = points.filter((p) => p[12] === points.at(-1)[12]);
  const latest = points.at(-1);
  if (!latest) return;
  const unit = chartUnit(metric, latest),
    duration = Math.round((latest[0] - points[0][0]) / 1000);
  setText(
    "interval",
    duration + " 秒  " + (latest[metric] >= 0 ? latest[metric] + " " + unit : "未観測"),
  );
  const series = points.map((p) => p[metric]);
  const values = series.filter((v) => Number.isFinite(v) && v >= 0);
  ctx.scale(chart.width / w, chart.height / h);
  ctx.font = "11px ui-monospace,monospace";
  ctx.fillStyle = "#cbc5e0";
  if (!values.length) {
    ctx.fillText("記録なし", left, 52);
    return;
  }
  const min = Math.min(...values),
    max = Math.max(min + 1, ...values, metric < 4 ? 20 : 0);
  const low = metric < 4 ? 0 : min,
    first = points[0][0],
    last = points.at(-1)[0];
  const px = (t) => left + ((right - left) * (t - first)) / Math.max(1, last - first);
  const py = (n) => bottom - ((bottom - top) * (n - low)) / (max - low);
  for (let n = 0; n < 4; n++) {
    ctx.strokeStyle = "#42395e";
    ctx.beginPath();
    const y = top + ((bottom - top) * n) / 3;
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }
  // Close each observed segment independently. Missing samples must stay blank.
  const wash = ctx.createLinearGradient(0, top, 0, bottom);
  wash.addColorStop(0, "#a270ff80");
  wash.addColorStop(1, "#7c3aed08");
  ctx.fillStyle = wash;
  const line = new Path2D();
  ctx.beginPath();
  let end = null;
  function finish() {
    if (!end) return;
    ctx.lineTo(end.x, bottom);
    ctx.closePath();
    end = null;
  }
  for (const p of points) {
    if (!Number.isFinite(p[metric]) || p[metric] < 0) {
      finish();
      continue;
    }
    const x = px(p[0]),
      y = py(p[metric]);
    if (!end) {
      ctx.moveTo(x, bottom);
      line.moveTo(x, y);
    }
    ctx.lineTo(x, y);
    line.lineTo(x, y);
    end = { x, y };
  }
  finish();
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.strokeStyle = "#c3a5ff";
  ctx.stroke(line);
  ctx.fillStyle = "#cbc5e0";
  ctx.fillText(clockLabel(first), left, h - 5);
  ctx.textAlign = "right";
  ctx.fillText(clockLabel(last), right, h - 5);
  ctx.fillStyle = "#dac8ff";
  ctx.fillText("最小 " + min + "   最大 " + Math.max(...values), right, 12);
  for (const event of results) {
    if (
      !["failed", "interrupted", "unverified"].includes(event.status) ||
      event.at < first ||
      event.at > last
    )
      continue;
    const x = px(event.at);
    ctx.lineWidth = 1;
    ctx.strokeStyle = event.status === "failed" ? "#ff87ab" : "#ffcb77";
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x - 4, top - 7);
    ctx.lineTo(x + 4, top + 1);
    if (event.status === "failed") {
      ctx.moveTo(x + 4, top - 7);
      ctx.lineTo(x - 4, top + 1);
    }
    ctx.stroke();
  }
  let cursor = Number(chart.dataset?.cursor ?? last);
  chart.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(e.key)) return;
    e.preventDefault();
    const idx = points.findIndex((p) => p[0] >= cursor);
    const current = idx < 0 ? points.length - 1 : idx;
    const offset =
      {
        ArrowLeft: current - 1,
        ArrowRight: current + 1,
        Home: 0,
        End: points.length - 1,
      }[e.key] ?? current;
    const p = points[Math.max(0, Math.min(points.length - 1, offset))];
    cursor = p[0];
    chart.dataset.cursor = String(cursor);
    setText(
      "chartValue",
      clockLabel(cursor) +
        "  " +
        (p[metric] >= 0 ? p[metric] + " " + unit : "未観測") +
        " ・ Enterで再現",
    );
    if (e.key === "Enter") seek(cursor);
  };
  chart.onblur = () => {
    delete chart.dataset.cursor;
    byId("chartValue").textContent = "";
  };

  chart.onclick = (e) =>
    seek(
      Math.round(
        first +
          (last - first) *
            Math.min(1, Math.max(0, (e.offsetX - left) / (right - left))),
      ),
    );
}
function diagnostics(record) {
  const { status: s, view: v, speed, captureMs } = record.sample,
    pts = record.points,
    ev = record.events;
  if (byId("watchStats").hidden) return;
  sparkline(pts, record.results);
  const metric = Number(val("metric"));
  const table = byId("readings");
  if (table.open) {
    const block = byId("values");
    block.textContent = pts
      .filter((p) => metric !== 11 || p[12] === pts.at(-1)[12])
      .map(
        (p) =>
          clockLabel(p[0]) +
          "  " +
          (p[metric] >= 0 ? p[metric] + " " + chartUnit(metric, p) : "未観測"),
      )
      .join("\n");
  }
  const list = document.createDocumentFragment(),
    pre = record.previousStock || {},
    activity = activityAt(s, record.at, speed, record.results || [], v.position),
    mission = activity.context.mission,
    field = activity.context.field;
  const count = (names) => names.filter(Boolean).join(" · ") || "なし";

  const changes = Object.keys({ ...pre, ...v.stock })
    .map((k) => [k, (v.stock[k] || 0) - (pre[k] || 0)])
    .filter(([, n]) => n);
  const failures = ev.filter(
    (e) => e.source === "結果" && /failed|interrupted|unverified/.test(e.label),
  );
  const calls = ev.filter((e) => e.source === "LLM" && e.label.endsWith("入力"));
  const moved = pts
    .slice(1)
    .reduce((n, p, i) => n + Math.hypot(p[5] - pts[i][5], p[6] - pts[i][6]), 0);
  const net = Math.hypot(pts[0][5] - pts.at(-1)[5], pts[0][6] - pts.at(-1)[6]);
  const progress = pts.at(-1)[11],
    idleSince = Math.max(
      pts.at(-1)[12] ?? 0,
      pts.findLast((p) => p[11] !== progress)?.[0] ?? pts[0][0],
    );
  const idle = Math.floor((pts.at(-1)[0] - idleSince) / 1000);
  const warnings = [];
  if (moved > 12 && net < moved * 0.18)
    warnings.push(
      "往復の可能性 · 総移動 " +
        Math.round(moved) +
        " m / 変位 " +
        net.toFixed(1) +
        " m",
    );
  if (
    failures.length >= 3 &&
    new Set(failures.slice(-3).map((e) => e.label.split(" ")[0])).size === 1
  )
    warnings.push("同じ操作で失敗が反復");
  if (
    calls.filter((e) => e.at >= idleSince).length >= 3 &&
    idle >= 10 &&
    !ev.some((e) => e.at >= idleSince && e.label.endsWith("successful"))
  )
    warnings.push("呼び出しが続き、操作成功の記録なし");
  setText("issues", warnings.join("  ") || " ");
  pair(list, "観測時刻", clockLabel(v.at) + " · " + v.dimension);
  pair(
    list,
    "位置 / 速度",
    [v.position.x, v.position.y, v.position.z].map((n) => n.toFixed(1)).join(" / ") +
      " · " +
      speed.toFixed(1) +
      " m/s",
  );
  pair(
    list,
    "体力・満腹・酸素",
    [v.health, v.food, v.oxygen].map((n) => n ?? "不明").join(" / ") +
      "  Lv." +
      (v.experience ?? "—"),
  );
  pair(
    list,
    "環境",
    "Day " + v.day + " · " + v.tick + " tick · " + (v.rain ? "雨" : "晴"),
  );
  pair(
    list,
    "周囲（敵対 " + v.entities.filter((e) => e.hostile).length + "）",
    count(v.entities.filter((e) => e.name !== "item").map(npcLabel)),
  );
  pair(list, activity.goalLabel, activity.goal);
  pair(list, "現在の操作", record.gap ? "観測の空白" : activity.verb);
  pair(list, "計画", s.plan?.purpose || s.wakeReason || "—");
  pair(
    list,
    "進捗 / 変化なし",
    progress < 0
      ? "対象外"
      : progress + " " + chartUnit(11, pts.at(-1)) + " / " + idle + " 秒以上",
  );
  pair(list, "失敗等 / 直近の記録", failures.length + " / " + ev.length + " 件");
  pair(
    list,
    "作業",
    mission
      ? [mission.title, mission.status, mission.phase].join(" · ")
      : activity.context.daily?.title || field?.status || "—",
  );
  pair(
    list,
    "試行 / 失敗",
    field && !mission
      ? [field.attempts, field.failedAttempts].join(" / ")
      : mission
        ? "再試行 " + mission.tries
        : "—",
  );
  pair(list, "直近の結果", s.lastOutcome?.summary || "未確認");
  pair(list, "装備", count(v.equipment.map(itemLabel)));
  pair(
    list,
    "耐久",
    count((v.durability || []).map((i) => itemLabel(i.name) + " " + i.left + "/" + i.max)),
  );
  pair(list, "所持品", count(Object.entries(v.stock).map(([k, n]) => itemLabel(k) + " ×" + n)));
  pair(
    list,
    "前回との差",
    record.previousStock
      ? count(changes.map(([k, n]) => itemLabel(k) + " " + signed(n)))
      : "比較不可",
  );
  pair(
    list,
    "LLM",
    [s.usage?.requestedModel, s.usage?.requestedReasoningEffort]
      .filter(Boolean)
      .join(" / ") || "—",
  );
  pair(
    list,
    "呼出 / 入力 / 出力",
    [s.usage?.requests, s.usage?.inputTokens, s.usage?.outputTokens]
      .map((n) => n ?? "—")
      .join(" / "),
  );
  pair(
    list,
    "通信 / 収集 / 今の描画",
    [v.ping ?? "—", captureMs, renderMs].join(" / ") + " ms",
  );
  pair(list, "記録量（概算）", (record.bytes / 1048576).toFixed(1) + " MiB");
  pair(list, "エラー", count((s.recentErrors || []).map((e) => e.code)));
  const root = byId("observed");
  let mem = root.querySelector("details");
  if (!mem) {
    mem = elt("details");
    mem.append(
      elt("summary", "関係性・関心・活動と判断の詳細"),
      elt("p"),
      elt("p"),
      elt("pre"),
    );
    root.append(mem);
  }
  const previous = [...root.querySelectorAll(".kv")];
  const countRows = list.childElementCount;
  for (const [i, row] of [...list.children].entries()) {
    if (!previous[i]) root.insertBefore(row, mem);
    else if (row.textContent !== previous[i].textContent) previous[i].replaceWith(row);
  }
  for (const row of previous.slice(countRows)) row.remove();
  mem.children[1].textContent = s.relationshipSummary || "関係性の記録なし";
  mem.children[2].textContent = count(s.interests || []);
  if (mem.open) mem.lastChild.textContent = JSON.stringify(s, null, 2);
  mem.ontoggle = () => {
    if (mem.open) mem.lastChild.textContent = JSON.stringify(s, null, 2);
  };
}
function eventLabel(text) {
  return text
    .split(" · ")
    .map((part) => operationLabels[part] || outcomeLabels[part] || part)
    .join(" · ");
}
function clearTrace() {
  traceEpoch++;
  traceSelection = null;
  tracePinned = false;
  eventKey = "";
  clear("chain");
  clear("traceDetail");
  clear("eventList");
  setText("decisionTitle", "行動を選択");
  setText("summaryTrace", "判断を取得できた時点の情報を表示します。");
}
function showEvents(r) {
  const filter = val("eventType"),
    events = r.events.filter((e) => !filter || filter === e.source).reverse();
  const times = filter
    ? r.bySource?.[filter]
    : { previous: r.previousEvent, next: r.nextEvent };
  byId("backEvent").disabled = !times?.previous;
  byId("nextEvent").disabled = !times?.next;
  const key = filter + "-" + events[0]?.id + "-" + events.at(-1)?.id;
  if (key !== eventKey) {
    eventKey = key;
    const list = byId("eventList"),
      scroll = list.scrollTop,
      focusId = list.contains(document.activeElement)
        ? document.activeElement.dataset.event
        : null;
    list.replaceChildren();
    for (const e of events) {
      const b = button("", () => {
        tracePinned = true;
        void inspectEvent(e);
      });
      b.className = "story";
      b.dataset.source = e.source;
      b.dataset.event = e.id;
      b.append(
        elt("time", clockLabel(e.at)),
        elt("b", e.source),
        elt("span", eventLabel(e.label)),
      );
      list.append(b);
    }
    if (!events.length) list.append(elt("p", "選択範囲に記録がありません", "muted"));
    list.scrollTop = scroll;
    if (focusId)
      (
        [...list.children].find((b) => b.dataset.event === focusId) || byId("eventType")
      ).focus({ preventScroll: true });
  }
  if (
    !tracePinned &&
    events.length &&
    events[0].id !== traceSelection?.id &&
    !byId("inspector").contains(document.activeElement) &&
    !byId("chain").contains(document.activeElement)
  )
    void inspectEvent(events[0]);
  if (!events.length && !tracePinned && traceSelection) clearTrace();
}
async function inspectEvent(e) {
  if (!e) return;
  const epoch = ++traceEpoch;
  traceSelection = e;
  for (const row of byId("eventList").children)
    row.classList.toggle("selected", row.dataset.event === String(e.id));
  setText("decisionTitle", clockLabel(e.at) + "  " + eventLabel(e.label));
  const panel = clear("traceDetail"),
    flow = clear("chain");
  setText("summaryTrace", "照合中…");
  let items;
  try {
    items = await api("/api/history?event=" + e.id);
  } catch {
    if (epoch === traceEpoch) setText("summaryTrace", "記録を取得できません");
    return;
  }
  if (epoch !== traceEpoch) return;
  let first = true;
  const chain = items.chain.reverse();
  const record = chain.findLast((n) => n.data.input)?.data;
  const decision = chain.findLast((n) => n.data.output)?.data;
  const summary = [];
  function node(name, value, step = false) {
    if (value === null || value === undefined) return;

    const detail = elt("details"),
      head = elt("summary", name);
    const content = elt(
      "pre",
      typeof value === "string" ? value : JSON.stringify(value, null, 2),
    );
    detail.append(head, content);
    panel.append(detail);
    if (!step) return;
    if (!first) flow.append(elt("span", "→", "arrow"));
    first = false;
    const tag = button(name, () => {
      for (const d of panel.children) d.open = false;
      detail.open = true;
      for (const b of flow.querySelectorAll("button"))
        b.classList.toggle("selected", b === tag);
      byId("inspector").scrollTop = 0;
      panel.prepend(detail);
    });
    flow.append(tag);
  }
  if (items.missing) flow.append(elt("span", "以前の記録なし", "warn"));
  for (const { at, source, label, data } of chain) {
    if (data.input) {
      const input = data.input;
      node("観測", input.observation || input.world);
      node("参照記憶", {
        memories: input.memories,
        home: input.rememberedHomePois,
        shared: input.companion?.relationshipSummary || input.relationship,
      });
      node("依頼・直近の結果", {
        request: input.ownerMessage ?? input.request,
        recent: input.recentOutcomes,
      });
      node("指針・人格", data.instructions);
      if (data.sourceCounts) {
        const sent = {
          messages: input.recentMessages,
          memories: input.memories,
          inventory: input.observation?.self?.inventory,
          blocks: input.observation?.perception?.blocks,
          entities: input.observation?.perception?.entities,
          placementCandidates: input.observation?.perception?.placementCandidates,
          recentOutcomes: input.recentOutcomes,
        };
        node(
          "選択・省略",
          Object.fromEntries(
            Object.entries(data.sourceCounts).map(([k, n]) => [
              k,
              {
                候補: n,
                送信: sent[k]?.length ?? "不明",
                省略: sent[k] ? n - sent[k].length : "不明",
              },
            ]),
          ),
        );
      }
      node("送信コンテキスト", input, true);
    } else if (data.output) {
      node("明示された根拠", data.output.rationale || "申告なし", true);
      node("構造化出力", data.output);
      node(
        "目標と手順",
        data.output.plan ||
          data.output.activity ||
          data.output.proposal ||
          data.output.design,
      );
      node("記憶の更新案", data.output.memoryUpdates);
      summary.push(data.output.rationale || "判断根拠の申告なし");
    }
    if (data.inventoryBefore && data.inventoryAfter) {
      const totals = (items) =>
        items.reduce((acc, [k, n]) => acc.set(k, (acc.get(k) || 0) + n), new Map());
      const before = totals(data.inventoryBefore),
        after = totals(data.inventoryAfter);
      const delta = Object.fromEntries(
        [...new Set([...before.keys(), ...after.keys()])]
          .map((k) => [k, (after.get(k) || 0) - (before.get(k) || 0)])
          .filter(([, n]) => n),
      );
      node("所持品の差分", delta, true);
      if (Object.keys(delta).length)
        summary.push(
          Object.entries(delta)
            .map(([k, n]) => itemLabel(k) + " " + signed(n))
            .join(" / "),
        );
    }
    if (data.bodyEvidence) node("前後の観測", data.bodyEvidence);
    if (data.updates) node("保存済み記憶", data.updates);
    node(
      source + " · " + eventLabel(label),
      { at: clockLabel(at), ...data },
      !data.input && !data.output,
    );
  }
  if (record)
    summary.push(
      (record.model || "モデル未記録") + " / " + (record.effort || "強度未記録"),
    );
  else summary.push(items.missing ? "前段の記録なし" : "この記録にLLM入力なし");
  if (decision)
    summary.push(
      decision.elapsedMs +
        " ms  入力 " +
        (decision.usage?.input ?? "—") +
        "  出力 " +
        (decision.usage?.output ?? "—"),
    );
  const last = chain.at(-1)?.data;
  if (last?.summary) summary.unshift(last.summary);
  if (last?.expectedOutcome) summary.push("期待  " + last.expectedOutcome);
  setText(
    "summaryTrace",
    summary.join("\n") || "各項目を選択すると当時の観測値と操作を展開できます。",
  );
}
`;
