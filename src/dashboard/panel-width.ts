// Each screen keeps the original 4/3/2/1 column presets. Subdivide their
// common grid so a shared edge can move without cumulative pixel rounding.
export const widthTracks = 480;
export const panelWidths = String.raw`
const tracks = ${widthTracks};
const gutter = parseFloat(
  getComputedStyle(panels).getPropertyValue("--gutter"),
);
const minPanel = 240;
function minimumSpan(step) {
  return Math.min(tracks, Math.ceil((minPanel + gutter) / step));
}
let widthDrag = null;
function customSpan(w) {
  return Number(w.style.getPropertyValue("--panel-span")) || undefined;
}
function setSpan(w, span) {
  if (Number.isInteger(span) && span > 0 && span <= tracks)
    w.style.setProperty("--panel-span", String(span));
  else w.style.removeProperty("--panel-span");
}
function widthPlan(w) {
  const grid = panels.getBoundingClientRect();
  const rect = w.getBoundingClientRect();
  const step = grid.width / tracks;
  const row = initial
    .map((panel) => ({ panel, box: panel.getBoundingClientRect() }))
    .filter(({ box }) => box.width && Math.abs(box.top - rect.top) < 1)
    .sort((a, b) => a.box.left - b.box.left)
    .map(({ panel, box }) => ({
      panel,
      span: Math.round((box.width + gutter) / step),
      original: customSpan(panel),
    }));
  const items = row.slice(row.findIndex((item) => item.panel === w));
  const limit =
    tracks - Math.round((rect.left - grid.left - gutter / 2) / step);
  return { row, items, step, limit, minimum: minimumSpan(step) };
}
function adjustWidth(plan, delta) {
  const { items, minimum, limit } = plan;
  const [first, ...neighbors] = items;
  const span = Math.max(minimum, Math.min(limit, first.span + delta));
  // Keep as many neighbors alongside as can still meet the minimum.
  // Restore wrapped panels to their original spans, even after reversing a drag.
  const count = Math.floor((limit - span) / minimum);
  const sameRow = neighbors.slice(0, count);
  const used = sameRow.reduce((n, item) => n + item.span, span);
  // Take up any trailing space before shrinking a neighbor.
  let extra = span < first.span ? span - first.span : used - limit;
  if (count >= neighbors.length && span >= first.span)
    extra = Math.max(0, extra);
  setSpan(first.panel, span === first.span ? first.original : span);
  for (const [index, item] of neighbors.entries()) {
    const change = index < count ? Math.min(extra, item.span - minimum) : 0;
    setSpan(item.panel, change ? item.span - change : item.original);
    extra -= change;
  }
}
function finishWidth(commit) {
  if (!widthDrag) return;
  const { grip, id, plan, frame } = widthDrag;
  widthDrag = null;
  cancelAnimationFrame(frame);
  if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
  grip.classList.remove("moving");
  panels.classList.remove("sizing");
  if (commit) saveLayout({ widthChange: true });
  else for (const item of plan.items) setSpan(item.panel, item.original);
}
window.addEventListener("keydown", (e) => {
  if (widthDrag && e.key === "Escape") {
    e.preventDefault();
    finishWidth(false);
  }
});
window.addEventListener("blur", () => finishWidth(false));
const widthObserver = new ResizeObserver((entries) => {
  for (const { target: w, contentRect } of entries) {
    if (!contentRect.width) continue;
    if (w === panels) {
      const step = contentRect.width / tracks;
      if (widthDrag && widthDrag.plan.step !== step) finishWidth(false);
      panels.style.setProperty("--min-span", String(minimumSpan(step)));
    } else {
      const grip = w.querySelector(".widthGrip");
      const box = w.getBoundingClientRect();
      const px = Math.round(box.width);
      grip.dataset.width = px + " px";
      grip.setAttribute("aria-valuenow", String(px));
      grip.setAttribute("aria-valuetext", px + " ピクセル");
      grip.setAttribute(
        "aria-valuemax",
        String(
          Math.round(
            panels.getBoundingClientRect().right - box.left - gutter / 2,
          ),
        ),
      );
    }
  }
});
// Make the gap between panels part of the same drag target, without
// covering the controls or the native height grip in the next panel.
function gripAtGap(e) {
  if (popup || e.target !== panels || matchMedia("(max-width:590px)").matches)
    return;
  const left = initial.find((w) => {
    const b = w.getBoundingClientRect();
    return (
      b.width &&
      e.clientX >= b.right &&
      e.clientX < b.right + gutter &&
      e.clientY >= b.top &&
      e.clientY < b.bottom - 16
    );
  });
  return left?.querySelector(".widthGrip");
}
function beginWidth(e, grip) {
  if (!grip || widthDrag || !e.isPrimary || e.button !== 0) return;
  grip.setPointerCapture(e.pointerId);
  widthDrag = {
    grip,
    id: e.pointerId,
    plan: widthPlan(grip.parentElement),
    start: e.clientX,
    frame: 0,
  };
  panels.classList.add("sizing");
  grip.classList.add("moving");
}
if (!popup) {
  widthObserver.observe(panels);
  panels.onpointerdown = (e) => beginWidth(e, gripAtGap(e));
  panels.ondblclick = (e) => gripAtGap(e)?.ondblclick();
  panels.onpointermove = (e) => {
    if (!widthDrag && e.target === panels)
      panels.classList.toggle("atGrip", !!gripAtGap(e));
  };
}
function installWidthGrip(w) {
  if (popup) return;
  const grip = elt("div", undefined, "widthGrip");
  grip.tabIndex = 0;
  grip.title = "ドラッグ・左右キーで横幅を調整 ／ ダブルクリックで行の幅を戻す";
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-label", w.dataset.label + "の横幅");
  grip.setAttribute("aria-orientation", "vertical");
  grip.setAttribute("aria-controls", w.id);
  grip.setAttribute("aria-valuemin", String(minPanel));
  w.append(grip);
  widthObserver.observe(w);
  grip.onpointerdown = (e) => beginWidth(e, grip);
  const matches = (e) =>
    widthDrag?.grip === grip && widthDrag.id === e.pointerId;
  grip.onpointermove = (e) => {
    if (!matches(e)) return;
    const drag = widthDrag;
    drag.delta = Math.round((e.clientX - drag.start) / drag.plan.step);
    if (!drag.frame)
      drag.frame = requestAnimationFrame(() => {
        drag.frame = 0;
        adjustWidth(drag.plan, drag.delta);
      });
  };
  grip.onpointerup = (e) => {
    if (!matches(e)) return;
    const { plan, start } = widthDrag;
    adjustWidth(plan, Math.round((e.clientX - start) / plan.step));
    finishWidth(true);
  };
  grip.onlostpointercapture = grip.onpointercancel = (e) => {
    if (matches(e)) finishWidth(false);
  };
  function resetRow() {
    for (const { panel } of widthPlan(w).row) setSpan(panel);
    saveLayout({ widthChange: true });
  }
  grip.ondblclick = resetRow;
  grip.onkeydown = (e) => {
    if (
      widthDrag ||
      !["ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(e.key)
    )
      return;
    e.preventDefault();
    if (e.key === "Enter") return resetRow();
    const plan = widthPlan(w);
    const step = e.shiftKey ? 1 : Math.round(24 / plan.step);
    adjustWidth(
      plan,
      { ArrowLeft: -step, ArrowRight: step, Home: -tracks, End: tracks }[e.key],
    );
    saveLayout({ widthChange: true });
  };
}
`;
