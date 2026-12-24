export const inventory = String.raw`
// The same geometry drives the in-world objects, hand silhouettes and slot art.
const sprites = new Map();
// Project the same hand-made material atlas as the world onto each large face.
// Small details remain flat. Only build tiles on a sprite cache miss.
function slotTexture(kind, color, light, name) {
  const tex = document.createElement("canvas");
  tex.width = tex.height = 16;
  const ctx = tex.getContext("2d"),
    image = ctx.createImageData(16, 16),
    pixels = materialPixels();
  for (let i = 0; i < 256; i++) {
    const x = i % 16,
      y = i >> 4;
    const src = 4 * ((16 * (kind >> 3) + y) * 128 + 16 * (kind % 8) + x);
    let c = color;
    if (kind === grain.ore && (x < 4 || x > 11 || y < 3 || y > 12))
      c = name.startsWith("deepslate") ? 0x393645 : 0x949598;
    if (name.startsWith("waxed_") && (x < 2 || y < 2)) c = 0xf1b762;
    if (
      name.startsWith("cracked_") &&
      Math.abs(7 + Math.round(2 * Math.sin(y * 0.7)) - x) < 1
    )
      c = 0x302939;
    for (let k = 0; k < 3; k++)
      image.data[4 * i + k] =
        (((c >> (16 - k * 8)) & 255) * light * pixels[src + k]) / 128;
    image.data[4 * i + 3] = pixels[src + 3] * 2;
  }
  ctx.putImageData(image, 0, 0);
  return tex;
}
function itemSprite(name, icons) {
  const key = name + ":" + !!icons?.[name];
  if (sprites.has(key)) return sprites.get(key);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 144;
  const g = canvas.getContext("2d");
  // Orthographic view from above the front right corner.
  const faces = [],
    tiles = new Map();
  for (const [x, y, z, w, h, d, c, tile] of itemParts(name, icons?.[name])) {
    const corners = Array.from({ length: 8 }, (_, i) => {
      const X = x + (i & 1 ? w : -w) / 2,
        Y = y + (i & 2 ? h : -h) / 2,
        Z = z + (i & 4 ? d : -d) / 2;
      return [
        0.87 * X + 0.5 * Z,
        0.31 * X - 0.78 * Y - 0.55 * Z,
        0.39 * X + 0.63 * Y - 0.68 * Z,
      ];
    });
    for (const [idx, light] of [
      [[0, 1, 3, 2], 1],
      [[1, 5, 7, 3], 0.68],
      [[2, 3, 7, 6], 1.21],
    ]) {
      const points = idx.map((i) => corners[i]);
      const kind =
        light > 1 && tile === grain.bark && name.endsWith("_log") ? grain.rings : tile;
      const textureKey = [kind, c, light].join("/");
      if (kind && Math.max(w, h, d) > 0.16 && !tiles.has(textureKey))
        tiles.set(textureKey, slotTexture(kind, c, light, name));
      faces.push({
        points,
        texture: tiles.get(textureKey),
        depth: points.reduce((s, p) => s + p[2], 0),
        color:
          "rgb(" +
          [16, 8, 0]
            .map((k) => Math.min(255, Math.round(((c >> k) & 255) * light)))
            .join(",") +
          ")",
      });
    }
  }
  const points = faces.flatMap((f) => f.points);
  const bounds = (i) => {
    const a = points.map((p) => p[i]);
    return [Math.min(...a), Math.max(...a)];
  };
  const [l, r] = bounds(0),
    [t, b] = bounds(1),
    scale = 130 / Math.max(0.01, r - l, b - t);
  g.translate(72, 72);
  for (const face of faces.sort((a, b) => a.depth - b.depth)) {
    g.beginPath();
    for (const [x, y] of face.points)
      g.lineTo((x - (l + r) / 2) * scale, (y - (t + b) / 2) * scale);
    g.closePath();
    g.fillStyle = face.color;
    if (face.texture) {
      const [a, edge, , d] = face.points;
      g.save();
      g.transform(
        (edge[0] - a[0]) * scale,
        (edge[1] - a[1]) * scale,
        (d[0] - a[0]) * scale,
        (d[1] - a[1]) * scale,
        (a[0] - (l + r) / 2) * scale,
        (a[1] - (t + b) / 2) * scale,
      );
      g.imageSmoothingEnabled = false;
      g.drawImage(face.texture, 0, 0, 1, 1);
      g.restore();
    } else g.fill();
    g.strokeStyle = "#06161c55";
    g.lineWidth = 1.1;
    g.stroke();
  }
  if (sprites.size >= 128) sprites.delete(sprites.keys().next().value);
  sprites.set(key, canvas);
  return canvas;
}
function slotArt(g, v, i, x, y, s) {
  const item = v.slots[i];
  if (!item) return;
  g.drawImage(
    itemSprite(item.name, v.icons),
    x + s * 0.055,
    y + s * 0.055,
    s * 0.89,
    s * 0.89,
  );
  if (item.max) {
    g.fillStyle = "#07141e";
    g.fillRect(x + s * 0.1, y + s * 0.86, s * 0.8, s * 0.09);
    const ratio = item.left / item.max;
    g.fillStyle = ratio < 0.25 ? "#ff705f" : "#6af4ab";
    g.fillRect(x + s * 0.1, y + s * 0.86, s * 0.8 * ratio, s * 0.07);
  }
  if (item.count > 1) {
    g.textAlign = "right";
    g.lineWidth = s * 0.085;
    g.strokeStyle = "#06121b";
    g.font = "bold " + Math.round(s * 0.39) + "px system-ui";
    g.fillStyle = "#fff";
    g.strokeText(item.count, x + s * 0.96, y + s * 0.92);
    g.fillText(item.count, x + s * 0.96, y + s * 0.92);
  }
}
const bagDialog = byId("bag");
let bagKey = "",
  bagFocus = 36;
const bagSearch = byId("bagSearch");
function findSlots() {
  const needle = bagSearch.value.trim().toLowerCase().replaceAll(" ", "_");
  let matches = 0;
  for (const button of bagDialog.querySelectorAll("button[data-slot]")) {
    const found = needle && button.dataset.terms.includes(needle);
    if (found) matches++;
    button.classList.toggle("match", !!found);
    button.classList.toggle("dim", !!needle && !found);
  }
  setText("bagCount", needle ? matches + " 枠" : "");
}
bagSearch.oninput = findSlots;
function refreshBag(v) {
  if (!bagDialog.open) return;
  if (
    waitingForFrame ||
    (historyAt && (currentRecord?.gap || historyFailed)) ||
    (!historyAt && !freshPosition())
  )
    v = null;
  const slots = v?.slots;
  byId("bagTime").textContent = slots
    ? (historyAt ? "再現 " : "LIVE ") + clockLabel(v.at)
    : "未観測";
  const key = JSON.stringify([slots, v?.selected]);
  if (key === bagKey) return;
  bagKey = key;
  const info = byId("slotInfo");
  const describe = (i) => {
    bagFocus = i;
    const item = slots?.[i];
    info.textContent = !slots
      ? "所持品の観測待ち"
      : bagLabel(i) +
        " " +
        (item
          ? itemLabel(item.name) +
            " × " +
            item.count +
            (item.max ? " 耐久 " + item.left + " / " + item.max : "")
          : "空き");
  };
  function bagLabel(i) {
    return i === 45
      ? "副手"
      : i < 9
        ? ["頭", "胴", "脚", "足"][i - 5]
        : i < 36
          ? "バッグ " + (i - 8)
          : "ホットバー " + (i - 35);
  }
  const focus = document.activeElement?.dataset.slot;
  for (const [target, indices] of [
    ["armorSlots", [5, 6, 7, 8, 45]],
    ["bagSlots", Array.from({ length: 27 }, (_, i) => i + 9)],
    ["barSlots", Array.from({ length: 9 }, (_, i) => i + 36)],
  ]) {
    const root = clear(target);
    if (!slots) continue;
    for (const i of indices) {
      const button = elt("button"),
        canvas = elt("canvas");
      canvas.width = canvas.height = 96;
      const item = slots[i];
      button.dataset.slot = i;
      const label = itemLabel(item?.name) || "";
      button.dataset.terms = item ? item.name + " " + label : "";

      button.title =
        bagLabel(i) + " · " + (item ? label + " × " + item.count : "空き");
      if (item && label !== item.name) button.title += " ・ " + item.name;
      button.setAttribute("aria-label", button.title);
      if (i === 36 + v.selected) {
        button.className = "current";
        button.setAttribute("aria-current", "true");
      }
      button.onclick = button.onfocus = button.onmouseenter = () => describe(i);
      slotArt(canvas.getContext("2d"), v, i, 0, 0, 96);
      button.append(canvas);
      if (target === "armorSlots") {
        const label = elt("label", bagLabel(i));
        label.append(button);
        root.append(label);
      } else root.append(button);
      if (String(i) === focus) button.focus({ preventScroll: true });
    }
  }
  findSlots();
  describe(bagFocus);
}
byId("bagToggle").onclick = () => {
  const v = historyAt ? currentRecord?.sample?.view : live;
  bagFocus = 36 + (v?.selected || 0);
  bagKey = "";
  bagDialog.showModal();
  refreshBag(v);
};
byId("closeBag").onclick = () => bagDialog.close();

function drawInventory(g, v, w, h, first) {
  if (!v.slots) return;
  g.save();
  // Size against the real viewport before scaling all HUD elements together.
  const unit = Math.min(45, Math.floor(w / 11.6), Math.floor(h / 6));
  const reach = Math.min(w * 0.205, h * 0.35, 210);
  g.scale(0.5, 0.5);
  w *= 2;
  h *= 2;
  const s = unit,
    left = Math.round((w - 9 * s) / 2),
    y = h - s - 7;
  if (first) {
    const size = reach;
    for (const sign of [-1, 1]) {
      const name = v.equipment[sign === 1 ? 0 : 1];
      if (!name && sign === -1) continue;
      g.save();
      g.translate(w / 2 + sign * w * 0.37, h - size * 0.57);
      g.rotate(-sign * 0.47);
      g.fillStyle = "#81472d";
      g.fillRect(-size * 0.17, 0, size * 0.37, size);
      g.fillStyle = "#e68c46";
      g.fillRect(-size * 0.17, 0, size * 0.28, size);
      g.fillStyle = "#243f49";
      g.fillRect(-size * 0.18, 0, size * 0.39, size * 0.12);
      g.fillStyle = "#f7c795";
      g.fillRect(-size * 0.16, -size * 0.2, size * 0.34, size * 0.24);
      if (name) {
        g.shadowBlur = 6;
        g.shadowColor = "#0a1019bb";
        g.drawImage(itemSprite(name, v.icons), -size * 0.5, -size * 1.02, size, size);
      }
      g.restore();
    }
  }
  function rect(x, y, w, h, c) {
    g.fillStyle = c;
    g.fillRect(x, y, w, h);
  }
  for (let n = -1; n < 9; n++) {
    if (n === -1 && !v.slots[45]) continue;
    const x = left + n * s - (n < 0 ? 4 : 0);
    rect(x, y, s, s, "#091822df");
    g.strokeStyle = n === v.selected ? "#ffda86" : "#9baeb677";
    g.lineWidth = n === v.selected ? 2.5 : 1;
    g.strokeRect(x + 1, y + 1, s - 2, s - 2);
    slotArt(g, v, n === -1 ? 45 : 36 + n, x, y, s);
  }
  const meter = (start, value, color, flip) => {
    for (let n = 0; n < 10; n++) {
      g.save();
      g.translate(left + s * (start + (flip ? 9 - n : n) * 0.39), y - s * 0.52);
      g.scale(s * 0.34, s * 0.28);
      g.beginPath();
      if (flip) {
        g.moveTo(0.03, 0.84);
        g.lineTo(0.31, 0.56);
        g.bezierCurveTo(0.12, 0.01, 0.86, -0.22, 0.98, 0.26);
        g.bezierCurveTo(1.1, 0.65, 0.67, 0.88, 0.43, 0.72);
        g.lineTo(0.19, 1);
      } else {
        g.moveTo(0.5, 1);
        g.bezierCurveTo(-0.6, 0.23, 0.31, -0.28, 0.5, 0.2);
        g.bezierCurveTo(0.69, -0.28, 1.6, 0.23, 0.5, 1);
      }
      g.closePath();
      g.strokeStyle = "#07131c";
      g.lineWidth = 0.19;
      g.stroke();
      g.fillStyle = "#3a3136";
      g.fill();
      g.clip();
      rect(0, 0, Math.max(0, Math.min(1, (value - 2 * n) / 2)), 1, color);
      rect(0.19, 0.15, 0.33, 0.13, "#ffffff77");
      g.restore();
    }
  };
  meter(0, v.health, "#ff6a71", false);
  meter(5.13, v.food, "#ffb757", true);
  rect(left, y - s * 0.21, 9 * s, s * 0.15, "#07131c");
  rect(left, y - s * 0.19, 9 * s * (v.experienceProgress || 0), s * 0.09, "#9cf578");
  function label(text, x, base, width, color) {
    g.textAlign = "center";
    g.font = "bold " + Math.max(10, Math.round(s * 0.34)) + "px system-ui";
    g.lineWidth = 3;
    g.strokeStyle = "#06131d";
    g.fillStyle = color;
    g.strokeText(text, x, base, width);
    g.fillText(text, x, base, width);
  }
  label(v.experience ?? 0, w / 2, y - s * 0.25, s, "#bcff8d");
  const main = itemLabel(v.equipment[0]) || "空手",
    other = itemLabel(v.equipment[1]);
  const air = v.oxygen != null && v.oxygen < 20 ? " 酸素 " + v.oxygen : "";
  const armor = v.equipment.slice(2).filter(Boolean).length;
  const text =
    (other ? "副 " + other + " ｜ " : "") +
    "主 " +
    main +
    (armor ? " 防具 " + armor + "/4" : "") +
    air;
  rect(left, y - s * 0.99, 9 * s, 0.46 * s, "#07131cc9");
  label(text, w / 2, y - s * 0.64, 8.8 * s, "#fff4d8");
  g.restore();
}
`;
