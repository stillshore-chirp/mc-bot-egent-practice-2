// Shared by live, map and replay. Coordinates are in sixteenths of a cell.
export const plantModels = String.raw`
function cropBoxes(name, form) {
  if (name === "cave_vines" || name === "cave_vines_plant") {
    const vine = [
      [6, 0, 6, 9, 16, 9, 0x467644, 0],
      [8, 6, 7, 13, 11, 11, 0x75a947, 0],
    ];
    if (form?.berries === true) vine.push([5, 3, 8, 9, 8, 12, 0xffb13e, 0, true]);
    return vine;
  }
  const berry = name === "sweet_berry_bush",
    beet = name === "beetroots",
    wart = name === "nether_wart",
    wheat = name === "wheat",
    carrot = name === "carrots",
    potato = name === "potatoes";
  if (!(berry || beet || wart || wheat || carrot || potato)) return;
  const max = berry || beet || wart ? 3 : 7;
  // Old recordings have no age. A small, muted bud never claims a harvest.
  const age = form?.age;
  if (!Number.isInteger(age) || age < 0 || age > max)
    return [[6, 0, 6, 10, 3, 10, 0x74917b, 0]];
  const t = age / max,
    ripe = age === max;
  if (wheat) {
    const h = 3 + age * 1.5;
    const blades = [
      [6, 0, 6, 8.5, h, 8.5, ripe ? 0xd59832 : 0x69a33d, 0],
      [8.5, 0, 8, 10.5 + t, 2 + age, 10 + t, ripe ? 0xe8b140 : 0xa6ce42, 0],
    ];
    if (age >= 3) blades.push([4, 0, 8, 6, age + 1, 10, ripe ? 0xc9912f : 0x468341, 0]);
    if (ripe)
      blades.push(
        [5, h - 3, 5, 9.5, 16, 9.5, 0xffdf76, 0],
        [8.5, 9, 8, 12, 13, 12, 0xf8c34f, 0],
      );
    return blades;
  }
  if (berry || wart) {
    const h = 4 + age * (berry ? 3 : 2),
      r = 2 + age;
    const bush = [
      [6, 0, 6, 10, h, 10, wart ? 0x912134 : 0x37653e, 0],
      [8 - r, h - 4, 9 - r, 8 + r, h - 1, 8 + r, wart ? 0xc33845 : 0x609645, 0],
    ];
    if (berry && age === 2) bush.push([5, h - 2, 10, 7, h, 12, 0xe97e61, 0]);
    if (ripe)
      bush.push(
        [4, h - 2, 9, 7, h + 1, 12, 0xee4249, 0],
        [9, h - 4, 11, 12, h - 1, 14, 0xc62142, 0],
      );
    return bush;
  }
  const h = 3 + t * (carrot ? 9 : beet ? 6 : 7),
    r = 2 + 4 * t;
  const leaves = [
    [6.5, 0, 6.5, 9.5, h, 9.5, beet ? 0x97394d : 0x397e42, 0],
    [8 - r, h * 0.45, 6, 8, h * 0.88, 10, beet ? 0x638346 : 0x78b542, 0],
    [8, h * 0.65, 7, 8 + r, h, carrot ? 9 : 11, 0xa2ca50, 0],
  ];
  if (ripe) {
    if (potato)
      leaves.push([9, h, 7, 13, h + 3, 11, 0xfff2cf, 0], [4, 0, 8, 8, 3, 12, 0xdcb776, 0]);
    else leaves.push([4, 0, 5, 12, beet ? 4 : 3, 12, beet ? 0xd4305c : 0xff8c28, 0]);
  }
  return leaves;
}

// A blade narrows and leans linearly. Split at the cell boundary, never at
// the camera cut. Both halves use the same world-space variant and seam.
function grassTufts(half) {
  return Array.from({ length: 8 }, (_, i) => {
    const x = 6 + (i % 4),
      z = 6 + ((i * 3) % 5),
      angle = i * 2.4;
    const blades = [];
    for (let j = 0; j < 3; j++) {
      const height = (half ? 23 + i : 7 + i * 0.57) * [1, 0.81, 0.53][j];
      const base = half === "upper" ? 16 : 0;
      if (height <= base) continue;
      const dx = Math.cos(angle + 2.1 * j),
        dz = Math.sin(angle + 2.1 * j);
      function section(y) {
        const t = y / height,
          r = 1.32 * (1 - t),
          spread = 1.15 + t * (j === 0 ? 2 : 4);
        const X = x + dx * spread,
          Z = z + dz * spread;
        return [X - r, Z - r, X + r, Z + r];
      }
      const top = Math.min(16, height - base);
      const bottom = section(base),
        tip = section(base + top);
      const blade = [bottom[0], 0, bottom[1], bottom[2], top, bottom[3]];
      // Slopes for both sides of each horizontal interval. Picking and
      // sight rays use these same planes, not the enclosing cell.
      blade.slope = [0, 1, 2, 3].map((k) => (tip[k] - bottom[k]) / top);
      blade.color = [0x649d37, 0xa3cb47, 0x43833e][j];
      blades.push(blade);
    }
    return blades;
  });
}
const shortTufts = grassTufts(),
  lowerTufts = grassTufts("lower"),
  upperTufts = grassTufts("upper");
function tuftBoxes(model, x, z) {
  const hash = Math.imul(x, 73856093) ^ Math.imul(z, 19349663);
  return model.tufts[(hash ^ (hash >>> 16)) & 7];
}
function grassFaces(out, boxes, x, y, z, opacity, light) {
  const alpha = Math.round((1 - opacity) * 100) + 0.0625;
  for (const b of boxes) {
    const color = b.color;
    // Four double-sided faces per blade; the top pair meets at the tip.
    for (const [u, v, U, V, shade] of [
      [0, 0, 2, 0, 0.9],
      [2, 0, 2, 2, 0.82],
      [2, 2, 0, 2, 0.74],
      [0, 2, 0, 0, 0.68],
    ]) {
      for (const [a, c, h] of [
        [u, v, 0],
        [U, V, 0],
        [U, V, b[4]],
        [u, v, b[4]],
      ]) {
        const l = (shade + (0.18 * h) / b[4]) / 255;
        out.push(
          x + (b[a ? 3 : 0] + h * b.slope[a]) / 16,
          y + h / 16,
          z + (b[c ? 5 : 2] + h * b.slope[c + 1]) / 16,
          (color >> 16) * l,
          ((color >> 8) & 255) * l,
          (color & 255) * l,
          alpha,
          light + 0.125,
        );
      }
    }
  }
}

function grassVariants(name, form) {
  if (name === "short_grass" || name === "grass") return shortTufts;
  if (name === "tall_grass") return form?.half === "upper" ? upperTufts : lowerTufts;
}
function bladeIntersects(box, point, pos, d, near, far) {
  // Clip this segment against the four sloping faces and its tip.
  for (const [axis, index, side, slope] of [
    [0, 0, 1, 0],
    [0, 3, -1, 2],
    [2, 2, 1, 1],
    [2, 5, -1, 3],
    [1, 4, -1, 4],
  ]) {
    const k = box.slope[slope] || 0;
    const gap = side * (point[axis] - pos[axis] - box[index] / 16 - k * (point[1] - pos[1]));
    const speed = side * (d[axis] - k * d[1]);
    if (speed > 0) near = Math.max(near, -gap / speed);
    else if (speed < 0) far = Math.min(far, -gap / speed);
    else if (gap < 0) far = -1;
  }

  return near < far;
}
`;
