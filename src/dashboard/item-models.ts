export const itemModels = String.raw`
// Ground items and the object held in the bot's hand share miniature models.
// Never draw item text, maps, skins or other user-controlled payloads.
function itemParts(item, icon) {
  const parts = [];
  const put = (x, y, z, w, h, d, c) =>
    parts.push([x / 16, y / 16, z / 16, w / 16, h / 16, d / 16, c]);
  const pair = (x, ...p) => {
    put(x, ...p);
    put(-x, ...p);
  };
  const wood = 0x976234,
    dark = 0x473448,
    iron = 0xcbd8e0,
    gold = 0xf6b437;
  const metal =
    {
      diamond: 0x35e4d0,
      golden: gold,
      stone: 0x868b9d,
      netherite: 0x574c5a,
      wooden: 0xc6864b,
      copper: 0xd98959,
      leather: wood,
      chainmail: 0x88919d,
      turtle: 0x498955,
    }[item.split("_")[0]] || iron;
  const dye = (suffix) => dyes[item.slice(0, -suffix.length)] ?? 0x996142;
  const gem = (c) => {
    put(0, 0, 0, 5, 4, 4, c);
    put(0, 0, 0, 3, 6, 3, c);
    put(-1, 1, -2.1, 1.5, 1, 0.45, 0xeeffff);
  };
  if (
    icon &&
    !item.endsWith("_bed") &&
    !item.endsWith("_seeds") &&
    item !== "wheat" &&
    !/torch$|flower|tulip|poppy|dandelion|grass$|sapling|fern|mushroom$/.test(item)
  ) {
    const base = furniture(item, icon.form, icon.boxes) || unitCube;
    const s = 0.39 / 16;
    return base.map(([x, y, z, X, Y, Z, c, t]) => [
      ((x + X) / 2 - 8) * s,
      ((y + Y) / 2 - 8) * s,
      ((z + Z) / 2 - 8) * s,
      (X - x) * s,
      (Y - y) * s,
      (Z - z) * s,
      item.endsWith("_glazed_terracotta")
        ? dye("_glazed_terracotta")
        : (c ?? shade(item, 0, 0, 0)),
      /_glazed_terracotta$/.test(item)
        ? grain.chart
        : /polished|_tiles|cut_copper/.test(item)
          ? grain.tile
          : /powder$/.test(item)
            ? grain.sand
            : /cobbled/.test(item)
              ? grain.cobble
              : (t ?? pattern(item)),
    ]);
  }
  if (item === "flower_pot") {
    put(0, -1, 0, 4, 4, 4, 0xa45135);
    put(0, 1, 0, 5.4, 1.5, 5.4, 0xda7948);
    put(0, 1.8, 0, 3.7, 0.2, 3.7, dark);
  } else if (item.endsWith("_sapling")) {
    const species = item.slice(0, -8);
    const leaf = shade(species + "_leaves", 0, 0, 0);
    put(0, -1, 0, 1.5, 6, 1.5, shade(species + "_log", 0, 0, 0));
    put(0, 2, 0, 3, 3, 3, leaf);
    pair(1.8, 0.6, 0, 2.4, 2, 3, species === "cherry" ? 0xffb7da : leaf);
    if (species === "spruce") put(0, 4, 0, 1.7, 2, 2, 0x1e623c);
  } else if (item.endsWith("_seeds")) {
    const seed =
      {
        wheat: 0xe3b44e,
        pumpkin: 0xffebbd,
        melon: 0x52403c,
        beetroot: 0xbf4563,
        torchflower: 0xe97c30,
      }[item.split("_")[0]] ?? gold;
    pair(1.8, -0.5, 0, 2, 2, 3, seed);
    put(0, 0.4, 1, 1.8, 2, 3, seed);
    put(-0.5, -0.4, -2, 1.7, 1.4, 2, seed);
  } else if (item === "beetroot" || item.endsWith("carrot")) {
    const beet = item === "beetroot",
      root = beet ? 0xb1255b : item === "carrot" ? 0xf58827 : gold;
    put(0, 0, 0, beet ? 5 : 3.2, 3, beet ? 4 : 3, root);
    put(0, -2, 0, beet ? 2.8 : 2, 1.4, 2, root);
    put(-0.3, -3, 0, 1, 1.2, 1, beet ? 0xffb7b4 : root);
    pair(1.1, 2.5, 0, 1.4, 2.3, 1.4, 0x559f42);
    put(0, 3, 0, 0.9, 3, 0.9, 0x81c23b);
  } else if (item.endsWith("_berries")) {
    const fruit = item === "sweet_berries" ? 0xc5294c : 0xffb332;
    pair(1.4, 0.6, 0, 2.5, 2.5, 2.5, fruit);
    put(0, -1.5, -0.4, 2.4, 2.4, 2.4, fruit);
    put(0, 2.4, 0, 4, 1, 1.8, 0x4eaa5c);
    put(-1.4, 1, -1.36, 0.9, 0.6, 0.4, 0xffefb7);
  } else if (item === "coal") {
    put(0, -0.7, 0, 6, 3, 4, 0x303143);
    put(0.6, 1, 0, 4, 2, 3, 0x494e5d);
    put(-1, -0.5, -2, 1.5, 2, 0.5, 0x202231);
  } else if (item === "charcoal") {
    pair(1.6, 0, 0, 2.6, 6, 3, 0x312a28);
    pair(1.6, 3, 0, 2.6, 0.5, 3, 0x9a7656);
    pair(1.6, 1, -1.55, 0.6, 3, 0.4, 0x6b5147);
  } else if (item === "flint") {
    for (let i = 0; i < 4; i++)
      put(i * 0.5, i * 1.5 - 2, 0, 5 - i * 1.15, 1.6, 2 - i * 0.25, 0x56657e);
    put(-1, -1, -1, 0.85, 2, 0.4, 0xadceda);
  } else if (item.endsWith("mushroom")) {
    put(0, -1, 0, 2, 4, 2, 0xd2bf95);
    put(0, 1, 0, 6, 2, 5, item === "red_mushroom" ? 0xd7453f : 0x95684a);
  } else if (item === "brick" || item === "nether_brick" || item === "resin_brick") {
    put(
      0,
      0,
      0,
      7,
      3,
      4,
      item === "brick" ? 0xbe6148 : item === "resin_brick" ? 0xfa852f : 0x5b293f,
    );
  } else if (item === "pitcher_pod") {
    gem(0x654b38);
    put(0, 3, 0, 3, 1, 3, 0x83a844);
  } else if (item === "cookie") {
    put(0, 0, 0, 6, 5, 1.5, 0xc38746);
    pair(1.5, 0.4, -0.9, 1, 1, 0.5, dark);
  } else if (item.includes("melon_slice")) {
    put(0, -1, 0, 7, 1, 2, 0x4b9e53);
    put(0, 0.6, 0, 5, 2.3, 2, item.startsWith("glistering") ? gold : 0xff6358);
  } else if (item === "dried_kelp") {
    put(0, 0, 0, 4, 6, 1, 0x284934);
  } else if (item.endsWith("_spawn_egg") || /^(egg|blue_egg|brown_egg)$/.test(item)) {
    const animal = makeCreature(item.replace("_spawn_egg", ""), true);
    const shell =
      animal?.[0]?.[6] ||
      (item === "blue_egg" ? 0xaedbe1 : item === "brown_egg" ? 0xb67644 : 0xfff3dd);
    const spots = animal?.find((p) => p[6] !== shell)?.[6] || 0x72493a;
    put(0, -0.5, 0, 5, 4.5, 4.5, shell);
    put(0, 2, 0, 3.5, 2, 3.5, shell);
    if (animal) {
      put(1, 0, -2.25, 2, 1.8, 0.35, spots);
      put(-1, 2, -1.8, 1, 1, 0.35, spots);
    }
  } else if (/_(dye|bundle|harness)$|^bundle$/.test(item)) {
    const type = item.split("_").at(-1),
      c = dye("_" + type);
    if (type === "dye") {
      put(0, -1, 0, 6, 2, 5, c);
      put(-1, 0.6, 0, 3.5, 2, 3, c);
    } else if (type === "harness") {
      pair(2, 0, 0, 1, 6, 4, c);
      put(0, 0, 0, 5, 1, 5, wood);
    } else {
      put(0, -0.5, 0, 6, 5, 5, c);
      put(0, 2, 0, 4, 1.2, 4, dark);
      put(0, 3, 0, 5, 1, 5, c);
    }
  } else if (/boat$|raft$|minecart$/.test(item)) {
    const cart = item.endsWith("minecart"),
      c = cart ? iron : shade(item, 0, 0, 0);
    put(0, -1.5, 0, 8, 1.5, 5, c);
    for (const sign of [-1, 1]) {
      put(0, 0, sign * 2.4, 8, 2, 1, c);
      put(sign * 4, 0.2, 0, 1, 2.7, 5, c);
    }
    if (cart) pair(2, -2.5, 0, 2, 1.5, 5.5, dark);
    if (item.includes("chest")) put(0, 2, 0, 4, 3, 3, 0xb7742c);
    else if (/^(tnt|furnace|hopper|command)_/.test(item))
      put(0, 2, 0, 5, 4, 4, item.startsWith("tnt") ? 0xe24a30 : 0x5c5963);
  } else if (/_armor$|^saddle$/.test(item)) {
    put(0, 1, 0, 7, 2, 5, metal);
    pair(2.7, -1, 0, 1.75, 3, 5, metal);
    put(0, 1.8, 1, 4, 1, 2, wood);
  } else if (/_(sherd|template|pattern)$/.test(item)) {
    const c = item.endsWith("pattern")
      ? 0xe2ce9a
      : item.endsWith("_sherd")
        ? 0xc06145
        : 0x786687;
    put(0, 0, 0, 5, 7, 1.4, c);
    put(0, 1, -0.8, 3, 1, 0.5, dark);
    put(0, -0.5, -0.8, 1, 3, 0.5, dark);
  } else if (/compass|clock|music_disc_|^disc_fragment|^ender_eye/.test(item)) {
    const c = item === "clock" ? gold : item === "ender_eye" ? 0x5f9347 : dark;
    put(0, 0, 0, 6, 4, 1.5, c);
    put(0, 0, 0, 4, 6, 1.5, c);
    put(
      0,
      0,
      -0.8,
      3,
      3,
      0.5,
      item.includes("compass") ? iron : item.includes("disc") ? 0x48c5a3 : 0x4383c4,
    );
    if (item.includes("compass") || item === "clock")
      put(0.4, 0.9, -1.2, 0.7, 2.8, 0.4, item === "clock" ? dark : 0xe33730);
  } else if (/stew$|soup$|bowl$|pumpkin_pie/.test(item)) {
    put(0, -1, 0, 5, 2, 5, wood);
    put(0, 0.3, 0, 7, 1.6, 7, item === "pumpkin_pie" ? 0xee8938 : wood);
    put(
      0,
      1.1,
      0,
      5,
      0.7,
      5,
      item === "bowl" ? dark : item === "beetroot_soup" ? 0xc53539 : 0xd79653,
    );
  } else if (/shears|flint_and_steel|lead|string/.test(item)) {
    pair(1.7, 1, 0, 1, 5, 1, item === "lead" ? wood : iron);
    put(0, -1, 0, 4, 1.5, 1, dark);
    if (item === "shears") pair(1.7, -2, 0, 2.4, 2, 1.6, 0x9c4527);
  } else if (
    /^(bone|feather|spyglass|brush|goat_horn|blaze_rod|breeze_rod|.*_on_a_stick|firework_rocket|trial_key|ominous_trial_key)$/.test(
      item,
    )
  ) {
    const c =
      item === "bone" || item === "feather"
        ? 0xfdf3e2
        : item === "spyglass"
          ? gold
          : item === "breeze_rod"
            ? 0x64b9ff
            : wood;
    put(0, 0, 0, 1.3, 8, 1.3, c);
    if (item === "bone") {
      for (const s of [-1, 1]) put(0, 3 * s, 0, 3, 2, 1.4, c);
    } else if (item === "spyglass") {
      put(0, 1, 0, 3, 6, 3, 0xcc7846);
      put(0, 4, 0, 3.4, 1, 3.4, 0x76cdf2);
    } else
      put(
        0.6,
        1.8,
        0,
        3,
        4,
        1.8,
        item.includes("firework") ? 0xe33f3a : item === "brush" ? 0xc65540 : c,
      );
  } else if (
    /elytra|membrane|^leather$|rabbit_hide|painting|_frame$|name_tag/.test(item)
  ) {
    if (item === "elytra") pair(2, 0, 0, 3.5, 7, 1, 0x9197b7);
    else {
      put(0, 0, 0, 6, 6, 1, wood);
      put(0, 0, -0.6, 4, 4, 0.4, item.includes("frame") ? 0xc4773d : 0xe8d192);
    }
  } else if (/^(cooked_)?(cod|salmon|tropical_fish|pufferfish)$/.test(item)) {
    const c = item.includes("cooked") ? 0xc6976d : swimmers[item];
    put(0, 0, 0, 6, 3, 2.5, c);
    put(-3.6, 0, 0, 1.6, 4.5, 2, c);
    put(1.8, 0.4, -1.3, 0.8, 0.8, 0.4, dark);
  } else if (
    /^(.*_seeds|bone_meal|sugar|gunpowder|blaze_powder|glowstone_dust|redstone|.*_sac|cocoa_beans)$/.test(
      item,
    )
  ) {
    const c = item.endsWith("_seeds")
      ? 0x669741
      : item === "redstone"
        ? 0xce2134
        : item === "bone_meal" || item === "sugar"
          ? 0xf4efe0
          : item === "glow_ink_sac"
            ? 0x23c6cd
            : item === "ink_sac" || item === "gunpowder"
              ? 0x343744
              : item === "cocoa_beans"
                ? wood
                : gold;
    for (const x of [-2, 0, 2]) put(x, x === 0 ? 1 : -0.5, 0, 2, 2.5, 3, c);
  } else if (
    /(shard|crystals|star|snowball|_tear|_charge|_cream|heart_of_the_sea|end_crystal|scute|_eye|_shell|netherite_scrap|honeycomb|_powder|wind_charge|dragon_breath|chorus_fruit)$/.test(
      item,
    )
  ) {
    gem(
      /fire|cream|honey/.test(item)
        ? 0xffa130
        : /amethyst|end_crystal|dragon|chorus/.test(item)
          ? 0xaf7ae8
          : /prismarine|sea|echo/.test(item)
            ? 0x51d4cb
            : item.includes("netherite")
              ? dark
              : 0xf6ead0,
    );
  } else if (item === "totem_of_undying") {
    put(0, 0, 0, 3, 7, 2, gold);
    pair(2, 1, 0, 1.4, 4, 1.5, 0x319f94);
    put(0, 1, -1, 2, 2, 1, 0xffedc5);
  } else if (item === "armor_stand") {
    put(0, 0, 0, 2, 6, 1.5, gold);
    put(0, 2, 0, 7, 1.5, 1.5, wood);
    put(0, 3, 0, 3, 3, 2, gold);
  } else if (/_(pickaxe|axe|shovel|hoe|sword|spear)$|^trident$|^mace$/.test(item)) {
    put(0, -0.8, 0, 1.3, 6.3, 1.4, wood);
    if (item.endsWith("sword")) {
      put(0, 2, 0, 1.9, 6.4, 0.9, metal);
      put(0, -1.1, 0, 4.5, 1.2, 1.5, gold);
      put(0, 5.5, 0, 0.85, 1, 1, metal);
    } else if (item.endsWith("pickaxe")) {
      put(0, 2.8, 0, 6.6, 1.5, 1.7, metal);
      pair(3.5, 2.1, 0, 1.4, 1.45, 1.35, metal);
      pair(4.2, 1.15, 0, 0.86, 1.4, 1, metal);
      put(0, 2.8, 0, 1.8, 2, 2.05, dark);
      put(0, 2.8, -1.1, 0.7, 0.7, 0.4, gold);
      put(0, -3.2, 0, 1.5, 2, 1.6, dark);
    } else if (item.endsWith("_axe")) {
      put(1, 2, 0, 4.4, 3, 1.7, metal);
      put(3.4, 1.8, 0, 1, 4, 1, metal);
    } else if (item.endsWith("hoe")) {
      put(1.6, 2.6, 0, 5, 1.3, 1.6, metal);
      put(3.6, 1.6, 0, 1.3, 2, 1.4, metal);
    } else if (item === "trident") {
      put(0, 2, 0, 5, 1, 1, 0x44acb6);
      for (const x of [-2, 0, 2]) put(x, 3.5, 0, 1, 4, 1, 0x54baca);
    } else if (item.endsWith("_spear")) {
      put(0, 3.6, 0, 1.9, 4, 1.4, metal);
      put(0, 5.6, 0, 0.9, 1.6, 1, metal);
    } else put(0, 2.6, 0, 3.5, 3.2, item === "mace" ? 3.5 : 1.5, metal);
  } else if (
    /^(crossbow|bow|arrow|spectral_arrow|tipped_arrow|fishing_rod|stick|debug_stick|torch|soul_torch|copper_torch|redstone_torch)$/.test(
      item,
    )
  ) {
    put(0, 0, 0, 1.3, 8, 1.3, item === "debug_stick" ? 0x8f63c9 : wood);
    if (item === "bow") {
      for (const s of [-1, 1]) put(1.6, s * 3, 0, 3, 1, 1, wood);
      put(3, 0, 0, 0.35, 6, 0.35, iron);
    } else if (item === "crossbow") put(0, 1, 0, 9, 1.4, 1.5, wood);
    else if (item !== "stick")
      put(
        0,
        3.6,
        0,
        2,
        2,
        2,
        {
          torch: 0xffdc53,
          copper_torch: 0x6df3aa,
          soul_torch: 0x60def3,
          redstone_torch: 0xf3432b,
          tipped_arrow: 0xb44eca,
          spectral_arrow: gold,
        }[item] || iron,
      );
  } else if (/bucket$|potion$|bottle$/.test(item)) {
    const bucket = item.endsWith("bucket");
    put(0, -0.6, 0, 6, 4.4, 5, bucket ? iron : 0x86cfe1);
    put(
      0,
      1.8,
      0,
      bucket ? 6.4 : 2.5,
      1.3,
      bucket ? 5.4 : 2.5,
      /lava/.test(item)
        ? 0xff7333
        : /water/.test(item)
          ? 0x3683cf
          : bucket
            ? item === "milk_bucket" || item === "powder_snow_bucket"
              ? 0xf5f5f6
              : item === "bucket"
                ? 0x546688
                : 0x307dc1
            : wood,
    );
    if (bucket) {
      pair(2.85, 2.6, 0, 0.46, 3, 0.5, dark);
      put(0, 4, 0, 6, 0.6, 0.6, dark);
    }
    if (bucket && /fish|salmon|cod|tadpole|axolotl/.test(item))
      put(0, 2.7, 0, 3, 1.5, 2, swimmers[item.slice(0, -7)] || 0xa27843);
  } else if (/_(helmet|boots|leggings|chestplate)$|^shield$/.test(item)) {
    if (item === "shield") {
      put(0, 0.5, 0, 6, 7, 1.5, wood);
      put(0, -3.45, 0, 4, 1.15, 1.4, wood);
      put(0, -4.25, 0, 2, 0.7, 1.2, wood);
      pair(2.8, 0.5, 0, 0.55, 7.2, 1.9, iron);
      put(0, 3.8, 0, 6, 0.6, 1.9, iron);
      put(0, 0.5, -0.86, 2.6, 2.6, 0.55, dark);
      put(0, 0.5, -1.2, 1.7, 1.7, 0.4, gold);
    } else if (item.endsWith("helmet")) {
      put(0, 1, 0, 7, 3, 6, metal);
      pair(2.8, -1, 0, 1.4, 2, 6, metal);
    } else if (item.endsWith("chestplate")) {
      put(0, 0, 0, 6, 6, 3, metal);
      pair(3.5, 1.6, 0, 2, 3, 4, metal);
    } else {
      pair(2, -1, 0, 3, 4, 3, metal);
      if (item.endsWith("leggings")) put(0, 2, 0, 7, 3, 3, metal);
      else pair(2, -2, -1, 3, 2, 4, metal);
    }
  } else if (
    /apple|rabbit|rotten_flesh|potato|bread|beef|chicken|mutton|porkchop|fish|cod|salmon/.test(
      item,
    )
  ) {
    if (/apple/.test(item)) {
      put(0, -0.3, 0, 5, 5, 4, /golden/.test(item) ? gold : 0xd83734);
      put(1, 2.9, 0, 2.6, 1.6, 1.2, 0x61a847);
      if (item.startsWith("enchanted")) put(0, 0, -2, 4, 1, 0.5, 0xcf79e7);
    } else {
      const c =
        {
          beef: 0xc34445,
          chicken: 0xffc6aa,
          mutton: 0xa63741,
          porkchop: 0xfca4af,
          rotten_flesh: 0x935934,
          cooked_beef: 0x833b2b,
          cooked_chicken: 0xd48235,
          cooked_porkchop: 0xc77a55,
          cooked_mutton: 0x74312a,
        }[item] ||
        (/egg/.test(item)
          ? 0xffefcb
          : /bread|potato|cookie/.test(item)
            ? 0xd89943
            : /cooked/.test(item)
              ? 0x993e25
              : 0xeb7165);
      put(0, 0, 0, 6, 4, 4, c);
      put(0, 1.6, 0, 4.5, 2, 3.7, c);
      if (/chicken|rabbit/.test(item)) put(3.5, 1, 0, 3, 1.3, 1.3, 0xfdeed5);
      if (item === "bread") pair(3.4, 0, 0, 1.9, 3, 3.5, c);
    }
  } else if (
    /^(diamond|emerald|quartz|amethyst_shard|lapis_lazuli|redstone|clay_ball|ender_pearl|slime_ball|.*_ingot|raw_.*|.*_nugget)$/.test(
      item,
    )
  ) {
    const c =
      item === "netherite_ingot"
        ? 0x504856
        : /coal|flint/.test(item)
          ? 0x34313b
          : /gold/.test(item)
            ? gold
            : /copper/.test(item)
              ? 0xe2885c
              : /emerald|slime/.test(item)
                ? 0x1fd389
                : /diamond/.test(item)
                  ? 0x47e4de
                  : /lapis/.test(item)
                    ? 0x3455ca
                    : /redstone/.test(item)
                      ? 0xd73f34
                      : /amethyst/.test(item)
                        ? 0xaf78eb
                        : /ender/.test(item)
                          ? 0x267c77
                          : iron;
    if (item.endsWith("_ingot")) {
      put(0, -1, 0, 7, 2, 4, c);
      put(0, 0.5, 0, 5.5, 1.2, 3, c);
    } else gem(c);
  } else if (/book|^paper$|^map$|^filled_map$/.test(item)) {
    put(0, 0, 0, 6, 7, 1, 0xf5e5bc);
    if (item.includes("map")) {
      pair(2.8, 0, 0, 1, 7.5, 1.8, 0xb6885a);
      put(0, 0.3, -0.6, 3.9, 3, 0.4, 0x85d7d4);
      if (item === "filled_map") {
        put(-0.65, 1, -0.9, 2.6, 1.9, 0.4, 0x65984c);
        put(0.8, -0.4, -1, 1.3, 1.3, 0.5, 0xbf3b3b);
      }
    }
    if (item.includes("book")) {
      const cover =
        {
          enchanted_book: 0x804ac4,
          written_book: 0x315ca4,
          writable_book: 0x267b88,
          knowledge_book: 0x579244,
        }[item] ?? 0x9a4835;
      put(0.3, 0, -0.6, 5.5, 7, 0.5, cover);
      if (item !== "book")
        put(
          0.6,
          1,
          -1,
          2.6,
          item === "writable_book" ? 3 : 1.2,
          0.5,
          item === "written_book" ? gold : 0xffebcd,
        );
      put(-2.5, 0, 0, 1.5, 7.5, 2.3, item.includes("enchanted") ? 0x975ec3 : wood);
    }
  } else if (
    /sapling|flower|tulip|orchid|poppy|dandelion|wheat|seed|grass|fern/.test(item)
  ) {
    put(0, 0, 0, 1.2, 6, 1.2, 0x528739);
    put(
      0,
      2,
      0,
      4,
      3,
      3,
      /poppy|tulip/.test(item)
        ? 0xdd4446
        : /wheat|dandelion/.test(item)
          ? gold
          : 0x87ba3d,
    );
  } else if (item.endsWith("_bed")) {
    put(0, 0, 0, 4, 2, 7, shade(item, 0, 0, 0));
    put(0, 1, -2, 4, 1, 2, 0xf9f6eb);
  } else if (item.includes("chest")) {
    put(0, 0, 0, 6, 5, 5, wood);
    put(0, 0.4, -2.6, 1.5, 2, 0.8, gold);
  } else if (
    /^(oak|spruce|acacia|jungle|birch|mangrove|cherry|dark_oak).*_(log|wood)$/.test(
      item,
    )
  ) {
    put(0, 0, 0, 5, 7, 5, shade(item, 0, 0, 0));
    put(0, 3.6, 0, 4, 0.5, 4, 0xe2b97f);
  } else if (item === "item") put(0, 0, 0, 4, 4, 4, 0xffdb77);
  else {
    const c = shade(item, 0, 0, 0);
    put(0, 0, 0, 5.5, item.endsWith("slab") ? 3 : 5.5, 5.5, c);
    if (item.endsWith("stairs")) put(0, 3.5, 1.5, 5.5, 2, 2.5, c);
  }
  return parts;
}
`;
