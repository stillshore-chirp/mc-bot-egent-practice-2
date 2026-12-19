export const furnitureModels = String.raw`
// Display geometry in sixteenths. Front is north. Keep these local to the
// palette so a run of beds or workstations does not duplicate its parts.
function furniture(name, form, original) {
  if (!form) return original;
  const list = [],
    f = form.facing,
    dark = 0x4b3630,
    wood = 0x9a6039,
    pine = 0xd59a51,
    iron = 0x535869,
    white = 0xfff5e1,
    steel = 0x949da7;
  function add(x, y, z, X, Y, Z, color, tile = 0, glow = false) {
    const b =
      f === "south"
        ? [16 - X, y, 16 - Z, 16 - x, Y, 16 - z]
        : f === "west"
          ? [z, y, 16 - X, Z, Y, 16 - x]
          : f === "east"
            ? [16 - Z, y, x, 16 - z, Y, X]
            : [x, y, z, X, Y, Z];
    list.push([...b, color, tile, glow]);
  }
  if (name.endsWith("_bed")) {
    const head = form.part === "head",
      color = shade(name, 0, 0, 0);
    for (const x of [0, 13])
      add(x, 0, head ? 0 : 13, x + 3, 3, head ? 3 : 16, wood, grain.plank);
    add(0, 3, 0, 16, 4, 16, pine, grain.plank);
    add(0, 4, 0, 16, 6, 16, 0xe3d7c7, grain.cloth);
    if (head) {
      add(0, 6, 0, 16, 7, 9, white, grain.cloth);
      add(2, 7, 1, 14, 9, 7, 0xfffef6, grain.cloth);
      add(0, 6, 9, 16, 9, 12, white, grain.cloth);
      add(0, 6, 12, 16, 8, 16, color, grain.cloth);
    } else {
      add(0, 6, 0, 16, 8, 16, color, grain.cloth);
      add(0, 4, 15.8, 16, 8, 16.2, color, grain.cloth);
    }
  } else if (name.endsWith("chest")) {
    const end = name === "ender_chest",
      left = form.type === "left",
      right = form.type === "right",
      x = right ? 0 : 1,
      X = left ? 16 : 15;
    const copper = name.includes("copper");
    const edge = end ? 0x1b2435 : copper ? 0x6e5141 : 0x56351f,
      panel = end ? 0x195455 : copper ? shade(name, 0, 0, 0) : 0xd18a34;
    add(x, 0, 1, X, 1, 15, edge);
    add(x, 1, 1, X, 9, 15, panel, copper ? grain.tile : grain.plank);
    add(x, 9, 1, X, 10, 15, edge);
    add(
      x,
      10,
      1,
      X,
      14,
      15,
      end ? 0x224f57 : copper ? panel : 0xe9a144,
      copper ? grain.tile : grain.plank,
    );
    add(
      left ? 14 : right ? 0 : 6.5,
      7,
      0.3,
      left ? 16 : right ? 2 : 9.5,
      11.5,
      1.4,
      end ? 0x91efcc : name === "trapped_chest" ? 0xe45731 : 0xe1e0c9,
    );
  } else if (name === "barrel") {
    add(0, 0, 0, 16, 16, 16, 0xb37a43, grain.staves);
    for (const y of [2, 12]) add(-0.1, y, -0.1, 16.1, y + 2, 16.1, iron);
    if (f === "up" || f === "down")
      add(2, 15.8, 2, 14, 16.15, 14, form.open ? dark : pine, grain.plank);
    else add(2, 2, -0.12, 14, 14, 0.1, form.open ? dark : pine, grain.plank);
  } else if (/furnace$|^smoker$|^dispenser$|^dropper$|^observer$/.test(name)) {
    const smoker = name === "smoker",
      hot = form.lit,
      b = name === "blast_furnace";
    add(
      0,
      0,
      0,
      16,
      16,
      16,
      smoker ? wood : b ? iron : steel,
      smoker ? grain.staves : grain.cobble,
    );
    add(2, 2, -0.2, 14, 7, 0, hot ? 0xe94a1c : 0x272430, 0, hot);
    if (hot) {
      add(4, 2, -0.3, 12, 4, -0.2, 0xffd155, 0, true);
      add(6, 4, -0.32, 9, 6, -0.2, 0xff9522, 0, true);
    }
    add(2, 9, -0.21, 14, 13, 0, 0x2e2d33);
    if (b || smoker)
      for (const x of [4, 7, 10]) add(x, 9, -0.4, x + 1.2, 13, 0, steel);
    if (name === "observer")
      add(6, 6, 16, 10, 10, 16.2, form.powered ? 0xf53733 : 0x732421);
  } else if (
    name === "crafting_table" ||
    /^(smithing|fletching|cartography)_table$/.test(name)
  ) {
    const smith = name === "smithing_table",
      map = name === "cartography_table",
      arrow = name === "fletching_table";
    add(
      0,
      0,
      0,
      16,
      14,
      16,
      smith ? dark : arrow ? 0xe7ce9a : wood,
      grain.bench,
    );
    add(
      0,
      14,
      0,
      16,
      16,
      16,
      smith ? iron : map ? 0xe9dbba : arrow ? 0xf3debc : 0xe59655,
      smith ? grain.tile : map ? grain.chart : grain.grid,
    );
  } else if (name === "enchanting_table") {
    add(0, 0, 0, 16, 10, 16, 0x3c2e50, grain.tile);
    add(0, 10, 0, 16, 12, 16, 0xab2744);
    for (const x of [0, 13])
      for (const z of [0, 13]) add(x, 9, z, x + 3, 12, z + 3, 0x50dedb);
    add(3, 14, 4, 13, 15, 12, white);
    add(7.5, 14, 4, 8.5, 15.4, 12, 0xb18852);
  } else if (name.endsWith("bookshelf")) {
    add(
      0,
      0,
      0,
      16,
      16,
      16,
      name === "bookshelf" ? 0xf0cb90 : 0xb8895f,
      grain.shelves,
    );
  } else if (name === "loom" || name === "beehive" || name === "bee_nest") {
    add(0, 0, 0, 16, 16, 16, pine, grain.plank);
    if (name === "loom") {
      for (const x of [3, 6, 9, 12]) add(x, 2, -0.2, x + 1, 14, 0, white);
    } else add(4, 5, -0.2, 12, 7, 0, dark);
  } else if (name.endsWith("anvil")) {
    add(2, 0, 1, 14, 4, 15, iron, grain.tile);
    add(4, 4, 3, 12, 6, 13, steel);
    add(5, 6, 4, 11, 11, 12, iron);
    add(
      2,
      11,
      0,
      14,
      16,
      16,
      name === "anvil" ? 0x686579 : 0x514d5a,
      grain.tile,
    );
  } else if (name === "lectern") {
    add(0, 0, 0, 16, 2, 16, wood, grain.plank);
    add(5, 2, 5, 11, 12, 11, pine);
    for (let i = 0; i < 3; i++)
      add(0, 9 + i * 2, i * 5, 16, 12 + i * 2, i * 5 + 5, wood, grain.plank);
    add(2, 12, 0.5, 14, 12.5, 5, white);
  } else if (name === "brewing_stand") {
    add(7, 1, 7, 9, 15, 9, 0xdd922b);
    for (const [x, z] of [
      [2, 2],
      [10, 2],
      [6, 10],
    ]) {
      add(x - 1, 0, z - 1, x + 5, 2, z + 5, iron);
      add(x + 1, 2, z + 1, x + 3, 5, z + 3, steel);
    }
    add(2, 6, 3, 14, 7, 5, dark);
    add(7, 6, 4, 9, 7, 13, dark);
  } else if (name.endsWith("cauldron")) {
    add(0, 3, 0, 16, 5, 16, iron);
    for (const v of [0, 14]) {
      add(v, 5, 0, v + 2, 16, 16, iron, grain.tile);
      add(2, 5, v, 14, 16, v + 2, iron, grain.tile);
    }
    for (const x of [0, 12])
      for (const z of [0, 12]) add(x, 0, z, x + 4, 3, z + 4, iron);
    if (name !== "cauldron")
      add(
        2,
        5,
        2,
        14,
        6 + 3 * (Number(form.level) || 3),
        14,
        name.includes("lava")
          ? 0xff702b
          : name.includes("snow")
            ? white
            : 0x378ecb,
      );
  } else if (name === "hopper") {
    add(6, 0, 6, 10, 6, 10, iron);
    add(3, 6, 3, 13, 11, 13, iron);
    for (const v of [0, 14]) {
      add(v, 11, 0, v + 2, 16, 16, iron);
      add(2, 11, v, 14, 16, v + 2, iron);
    }
  } else if (name === "grindstone" || name === "stonecutter") {
    if (name === "grindstone")
      for (const x of [2, 11]) add(x, 0, 5, x + 3, 12, 11, wood);
    else add(0, 0, 0, 16, 9, 16, 0x81818b, grain.stone);
    add(5, 5, 2, 11, 14, 14, steel, grain.tile);
    add(5, 14, 4, 11, 16, 12, iron);
  } else if (name === "jukebox") {
    add(0, 0, 0, 16, 16, 16, wood, grain.bench);
    add(2, 16, 7, 14, 16.25, 9, dark);
  } else if (name === "bell") {
    add(0, 14, 7, 16, 16, 9, wood);
    add(5, 5, 5, 11, 14, 11, 0xffbf33);
    add(4, 3, 4, 12, 6, 12, 0xe89914);
  } else if (name === "lantern" || name === "soul_lantern") {
    const y = form.hanging ? 2 : 0;
    add(4, y, 4, 12, y + 2, 12, iron);
    add(
      5,
      y + 2,
      5,
      11,
      y + 8,
      11,
      name === "lantern" ? 0xffce52 : 0x4af8f5,
      grain.lamp,
      true,
    );
    add(4, y + 8, 4, 12, y + 10, 12, iron);
    add(6, y + 10, 7, 10, y + 13, 9, iron);
  } else if (name.endsWith("torch")) {
    const wall = name.includes("wall"),
      z = wall ? 11 : 7;
    if (wall) add(7, 3, 12, 9, 5, 16, wood);
    add(7, wall ? 4 : 0, z, 9, 9, z + 2, wood);
    add(
      6.6,
      9,
      z - 0.4,
      9.4,
      12,
      z + 2.4,
      name.includes("soul")
        ? 0x58f2ec
        : name.includes("redstone")
          ? 0xfd3726
          : 0xffcf55,
      0,
      form.lit !== false,
    );
  } else if (name.endsWith("campfire")) {
    for (const v of [1, 11]) {
      add(v, 0, 0, v + 4, 4, 16, wood, grain.bark);
      add(0, 3, v, 16, 7, v + 4, dark, grain.bark);
    }
    if (form.lit) {
      const soul = name.includes("soul");
      add(3, 2, 3, 13, 9, 13, soul ? 0x229ae7 : 0xf76419, grain.lava, true);
      add(6, 9, 4, 10, 14, 12, soul ? 0x89ffff : 0xffd13a, grain.lamp, true);
    }
  } else if (name === "ladder") {
    for (const x of [2, 12]) add(x, 0, 14, x + 2, 16, 16, wood);
    for (const y of [1, 5, 9, 13]) add(3, y, 13.6, 13, y + 1.5, 15, pine);
  } else if (
    name.endsWith("rail") &&
    /^(east_west|north_south)$/.test(form.shape)
  ) {
    const alongX = form.shape === "east_west";
    const rail = (x, z, X, Z, c, y) =>
      alongX ? add(z, 0, x, Z, y, X, c) : add(x, 0, z, X, y, Z, c);
    for (const z of [1, 7, 13]) rail(0, z, 16, z + 2, wood, 0.6);
    for (const x of [2, 12])
      rail(x, 0, x + 2, 16, name === "powered_rail" ? 0xfab638 : steel, 1.1);
  } else if (name === "cake") {
    add(1, 0, 1, 15, 6, 15, 0xb76439);
    add(1, 6, 1, 15, 8, 15, white);
    for (const x of [3, 10])
      for (const z of [3, 10]) add(x, 8, z, x + 2, 8.4, z + 2, 0xc83934);
  } else if (name.endsWith("candle")) {
    add(6, 0, 6, 10, 8, 10, dyes[name.slice(0, -7)] || white);
    add(7, 8, 7, 9, 11, 9, form.lit ? 0xffb93a : dark, 0, form.lit);
  } else if (name === "decorated_pot") {
    add(1, 0, 1, 15, 12, 15, 0x9d4631, grain.tile);
    add(5, 12, 5, 11, 15, 11, 0xb25537);
    add(4, 15, 4, 12, 16, 12, 0x733621);
    add(5, 15.8, 5, 11, 16.1, 11, dark);
  } else if (/_(sign|banner)$/.test(name)) {
    const banner = name.endsWith("_banner"),
      wall = name.includes("_wall_");
    if (!wall) add(7, 0, 7, 9, 10, 9, wood);
    const z = wall ? 14 : 7;
    add(
      1,
      banner ? 1 : 7,
      z,
      15,
      15,
      z + 2,
      banner
        ? dyes[name.replace(/_(wall_)?banner$/, "")] || white
        : shade(name, 0, 0, 0),
      banner ? grain.cloth : grain.plank,
    );
  } else if (name === "repeater" || name === "comparator") {
    add(0, 0, 0, 16, 2, 16, 0xbbb7bb);
    for (const z of [3, 10])
      add(
        7,
        2,
        z,
        9,
        6,
        z + 2,
        form.powered ? 0xff3423 : 0x7d3435,
        0,
        form.powered,
      );
  } else if (name.endsWith("_button") || name === "lever") {
    const button = name !== "lever",
      base = button ? shade(name, 0, 0, 0) : steel;
    if (form.face === "floor" || form.face === "ceiling") {
      const ceil = form.face === "ceiling",
        h = form.powered ? 1 : 2;
      add(5, ceil ? 16 - h : 0, 6, 11, ceil ? 16 : h, 10, base);
      if (!button)
        add(
          7,
          ceil ? 7 : 2,
          form.powered ? 8 : 5,
          9,
          ceil ? 14 : 9,
          form.powered ? 10 : 7,
          wood,
        );
    } else {
      add(5, 6, 14, 11, 10, 16, base);
      if (!button)
        add(7, form.powered ? 5 : 9, 7, 9, form.powered ? 7 : 11, 15, wood);
    }
  } else if (name.endsWith("pressure_plate")) {
    add(
      1,
      0,
      1,
      15,
      form.powered ? 0.5 : 1,
      15,
      shade(name, 0, 0, 0),
      pattern(name),
    );
  } else if (name.endsWith("mushroom") || name.endsWith("_fungus")) {
    add(7, 0, 7, 9, 5, 9, white);
    add(
      4,
      4,
      4,
      12,
      7,
      12,
      name.startsWith("red")
        ? 0xd7423b
        : name.startsWith("warped")
          ? 0x349d97
          : wood,
    );
  } else if (name.endsWith("_sapling")) {
    add(7, 0, 7, 9, 6, 9, shade(name, 0, 0, 0));
    add(
      3,
      5,
      3,
      13,
      11,
      13,
      shade(name.replace("_sapling", "_leaves"), 0, 0, 0),
      grain.leaves,
    );
  } else if (
    /_tulip|dandelion|orchid|poppy|daisy|cornflower|lily_of_the_valley|allium|eyeblossom|azure_bluet/.test(
      name,
    )
  ) {
    add(7, 0, 7, 9, 8, 9, 0x569343);
    add(4, 7, 5, 12, 10, 11, shade(name, 0, 0, 0));
    add(6, 10, 6, 10, 11, 10, 0xf3bf37);
  } else if (name === "flower_pot") {
    add(5, 0, 5, 11, 5, 11, 0x9b462e);
    add(4, 4, 4, 12, 6, 12, 0xbc5d46);
    add(5, 6, 5, 11, 6.2, 11, dark);
  } else if (name === "beacon") {
    add(1, 0, 1, 15, 3, 15, 0x201938);
    add(3, 3, 3, 13, 13, 13, 0x72f9ff, grain.lamp, true);
  } else if (name === "tnt") {
    add(0, 0, 0, 16, 16, 16, 0xdd4223, grain.staves);
    add(-0.1, 5, -0.1, 16.1, 11, 16.1, 0xece5ca, grain.cloth);
    add(6, 16, 6, 10, 16.4, 10, dark);
  } else if (name.endsWith("piston") && !original) {
    add(0, 0, 0, 16, 16, 16, steel, grain.cobble);
    if (f === "up" || f === "down") {
      add(
        0,
        f === "up" ? 12 : -0.2,
        0,
        16,
        f === "up" ? 16.2 : 4,
        16,
        pine,
        grain.plank,
      );
      if (name === "sticky_piston")
        add(
          2,
          f === "up" ? 16.2 : -0.3,
          2,
          14,
          f === "up" ? 16.4 : -0.2,
          14,
          0x82af42,
        );
    } else {
      add(0, 0, -0.2, 16, 16, 4, pine, grain.plank);
      if (name === "sticky_piston") add(2, 2, -0.35, 14, 14, 0, 0x82af42);
    }
  } else if (name.endsWith("pumpkin") || name === "jack_o_lantern") {
    add(0, 0, 0, 16, 16, 16, 0xe58024, grain.staves);
    if (name !== "pumpkin") {
      const lit = name === "jack_o_lantern";
      for (const x of [3, 10])
        add(x, 9, -0.2, x + 3, 12, 0, lit ? 0xffde68 : dark, 0, lit);
      add(3, 4, -0.2, 13, 6, 0, lit ? 0xffcf42 : dark, 0, lit);
    }
  } else if (name === "composter") {
    for (const v of [0, 14]) {
      add(v, 0, 0, v + 2, 16, 16, wood, grain.plank);
      add(2, 0, v, 14, 16, v + 2, wood, grain.plank);
    }
    add(2, 0, 2, 14, 2 + Number(form.level || 0) * 1.6, 14, dark, grain.soil);
  } else if (name === "end_rod") {
    if (f === "up" || f === "down") add(7, 0, 7, 9, 16, 9, white, 0, true);
    else add(7, 7, 0, 9, 9, 16, white, 0, true);
  } else if (name === "chain" || name.endsWith("_chain")) {
    if (form.axis === "x") add(0, 7, 7, 16, 9, 9, iron);
    else if (form.axis === "z") add(7, 7, 0, 9, 9, 16, iron);
    else add(7, 0, 7, 9, 16, 9, iron);
  } else if (name === "sea_pickle") {
    add(6, 0, 6, 10, 7, 10, 0x6e893e);
    add(7, 7, 7, 9, 8, 9, 0xb2ed76);
  } else if (name.endsWith("_head") || name.endsWith("_skull")) {
    if (!/skeleton|zombie|player|creeper|dragon|piglin/.test(name))
      return original;
    const skull = name.includes("skeleton"),
      dragon = name.includes("dragon"),
      z = name.includes("_wall_") ? 12 : 8;
    const half = dragon ? 6 : 4,
      y = name.includes("_wall_") ? 4 : 0;
    add(
      8 - half,
      y,
      z - half,
      8 + half,
      y + 8,
      z + half,
      skull
        ? white
        : dragon
          ? dark
          : name.includes("player")
            ? 0xd6a672
            : 0x6f955e,
    );
    for (const x of [5, 9])
      add(x, y + 4, z - half - 0.3, x + 2, y + 5, z - half, dark);
  } else return original;
  return list;
}
`;
