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
`;
