export const creatures = String.raw`
// Original miniature silhouettes. Units are sixteenths of a block; the
// forward axis is -Z. The far model retains the outline and major markings.
const herd = {
  cow: [0x543c33, 0xf2e7d3, 0x412b28],
  mooshroom: [0xb73a2c, 0xffedce, 0x61312a],
  sheep: [0xf5efe3, 0xb19377, 0x62504a],
  pig: [0xf29498, 0xf7a3a3, 0xbe666c],
  goat: [0xe2d7c4, 0xd0b692, 0x59463a],
  panda: [0xf5eee1, 0xfaf5ee, 0x292534],
  polar_bear: [0xe2edee, 0xf9f6ed, 0xd4e4ef],
  hoglin: [0x955645, 0xad7058, 0x502d32],
  zoglin: [0xaf796e, 0x91a46a, 0x422f33],
  ravager: [0x6b6671, 0x716875, 0x35303e],
  sniffer: [0x708a37, 0xa63925, 0x4c3032],
  armadillo: [0xa26340, 0xe9aa83, 0x563932],
};
const pets = {
  wolf: [0xbac0c0, 0xf3ecd8],
  cat: [0x535b6d, 0xf3e4c9],
  ocelot: [0xe6a34d, 0x673824],
  fox: [0xe57d2e, 0xfff4d1],
  rabbit: [0xcca777, 0xf4dbbe],
};
const mounts = {
  horse: [0x935436, 0x302429],
  donkey: [0x887b70, 0x493f39],
  mule: [0x684035, 0x352729],
  camel: [0xd79d56, 0x976136],
  camel_husk: [0xa5835a, 0x5f4833],
  llama: [0xf4e8d4, 0xad8866],
  trader_llama: [0xe2c9a1, 0x405ec8],
  skeleton_horse: [0xe5e3d7, 0x77757d],
  zombie_horse: [0x6f9555, 0x395f42],
};
const people = {
  player: [0xf0b688, 0x9774e0, 0x354270],
  mannequin: [0xdba476, 0x529bb8, 0x385c73],
  villager: [0xc18456, 0x236e74, 0xdb983e],
  wandering_trader: [0xad7951, 0x3554ae, 0xe3b237],
  witch: [0x93a17a, 0x733f8f, 0x291b3e],
  pillager: [0x8c948f, 0x723344, 0x432f31],
  vindicator: [0x96a09e, 0x414a50, 0x254449],
  evoker: [0x919a94, 0x333143, 0xf2b544],
  illusioner: [0x9997a5, 0x415192, 0x947844],
  zombie_villager: [0x6a9b54, 0x814832, 0x553e38],
  zombie: [0x93af79, 0x883f43, 0x443741],
  husk: [0xa08c61, 0x826e4a, 0x44382c],
  drowned: [0x488883, 0x28616b, 0x1d404a],
  giant: [0x608241, 0x379b8a, 0x413a73],
  skeleton: [0xd9d8cc, 0xe3dfd6, 0xa49f97],
  stray: [0xb3c3c6, 0x818f99, 0x484863],
  wither_skeleton: [0x3c3b48, 0x242431, 0x534a5d],
  bogged: [0xa2ab80, 0x637049, 0x543e32],
  parched: [0xcfb478, 0xb58e50, 0x776245],
  piglin: [0xd28872, 0x844934, 0x41282a],
  piglin_brute: [0xbc725a, 0x393144, 0xf4b733],
  zombified_piglin: [0xbc8077, 0x87a269, 0x512d33],
  armor_stand: [0xb78856, 0x996538, 0x805232],
  copper_golem: [0xda7949, 0xb8613a, 0x67342c],
  iron_golem: [0xe2dacc, 0xc3c4b4, 0x778955],
  snow_golem: [0xe88021, 0xf6fcff, 0x784938],
  creaking: [0xa49b87, 0x6c6052, 0xffb436],
  warden: [0x173b4b, 0x204857, 0x4de1cc],
};
const swimmers = {
  cod: 0xc59a69,
  salmon: 0xd06557,
  tropical_fish: 0xff9a30,
  dolphin: 0x6098b0,
  tadpole: 0x664138,
  pufferfish: 0xedb53f,
  axolotl: 0xf997a6,
  nautilus: 0xf5aa77,
  zombie_nautilus: 0x79a278,
};
function makeCreature(name, detail) {
  const boxes = [],
    ink = 0x261f2d,
    ivory = 0xffefd4,
    dark = 0x473438,
    rose = 0xe58c8c;
  let unit = 1;
  const add = (x, y, z, w, h, d, c) => boxes.push([x, y, z, w, h, d, c]);
  const fine = (...p) => {
    if (detail) add(...p);
  };
  const pair = (x, ...rest) => {
    add(-x, ...rest);
    add(x, ...rest);
  };
  const eyes = (x, y, z, c = ink, size = 1.3) => {
    if (detail) pair(x, y, z, size, size, 0.65, c);
  };
  const legs = (x, z, height, w, c, offset = 0) => {
    for (const end of [-1, 1])
      if (detail) pair(x, height / 2, offset + end * z, w, height, w, c);
      else add(0, height / 2, offset + end * z, 2 * x + w, height, w, c);
  };
  if (herd[name]) {
    const [coat, head, feet] = herd[name],
      wool = name === "sheep",
      boar = /oglin|ravager/.test(name),
      cow = /cow|mooshroom/.test(name),
      bear = /bear|panda/.test(name);
    unit =
      {
        pig: 0.84,
        armadillo: 0.53,
        ravager: 1.55,
        hoglin: 1.18,
        zoglin: 1.18,
        sniffer: 1.4,
        polar_bear: 1.25,
      }[name] || 1;
    const h = cow ? 9 : 6,
      top = h + (wool ? 12 : 10),
      faceY = h + 6;
    add(0, h + (wool ? 6 : 5), 1, wool ? 15 : 13, wool ? 12 : 10, 18, coat);
    legs(4.3, 6.3, h + 1, 3.35, feet, 1);
    add(0, faceY, -9, boar ? 12 : 9, boar ? 10 : 8, 8, cow ? coat : head);
    eyes(2.9, faceY + 1, -13);
    if (cow) {
      for (const side of [-1, 1]) {
        add(side * 5.4, faceY + 4, -9, 2, 4, 2, ivory);
        fine(side * 6.5, h + 4, 3 * side, 0.3, 5, 6, head);
        fine(side * 3, h + 10, 3 * side, 4, 0.4, 6, head);
      }
      add(0, faceY - 2, -13.3, 7, 3, 2, 0xd2a292);
      fine(0, h - 1, 4, 6, 2, 5, rose);
      if (name === "mooshroom")
        for (const z of [-4, 5]) {
          add(0, top + 1, z, 2, 3, 2, ivory);
          add(0, top + 3, z, 6, 2, 6, 0xd73123);
        }
    } else if (name === "pig") {
      add(0, faceY - 1, -13.8, 5.5, 3.5, 2, 0xf06c83);
      eyes(1.4, faceY - 1, -14.8, 0x873344, 1);
      fine(0, h + 5, 10.6, 3, 2, 1.4, feet);
      if (detail) pair(4, faceY + 3, -9, 2.5, 3, 3, feet);
    } else if (wool) {
      add(0, faceY + 3.6, -9, 10, 3, 9, coat);
      fine(0, faceY - 2, -13, 4, 2, 1, rose);
      pair(5, faceY + 1, -9, 2, 2.5, 3, head);
    } else if (bear) {
      pair(3.4, faceY + 4, -9, 2.8, 3, 2.8, feet);
      add(0, faceY - 1, -13, 5, 3, 3, head);
      fine(0, faceY, -14.5, 2, 1.6, 1, ink);
      if (name === "panda") {
        add(0, h + 5, -4, 13.4, 10.4, 5, ink);
        eyes(2.6, faceY + 1, -13.1, ink, 2.6);
      }
    } else if (name === "goat") {
      pair(3, faceY + 6, -8, 2, 6, 3, dark);
      add(0, faceY - 5, -12, 3, 4, 2, ivory);
    } else if (boar) {
      pair(5.7, faceY - 1, -13, 2, 6, 2, ivory);
      add(0, top, 0, 3, 3, 16, feet);
      fine(0, faceY - 1, -14, 7, 4, 3, feet);
    } else if (name === "sniffer") {
      add(0, faceY, -14, 10, 6, 5, 0xe4b74b);
      pair(4, h / 2, 1, 4, h, 3, feet);
    } else {
      for (const z of [-4, 1, 6]) add(0, top, z, 13, 2, 3, 0x683a26);
      pair(3, faceY + 5, -9, 2, 4, 2, feet);
    }
  } else if (pets[name]) {
    const [coat, accent] = pets[name],
      bunny = name === "rabbit",
      fox = name === "fox",
      wolf = name === "wolf";
    unit = bunny ? 0.57 : wolf ? 1 : 0.78;
    add(0, 7.5, 1, 7, 6, 13, coat);
    legs(2.1, 4.6, 5, 2.15, coat, 1);
    add(0, 10, -6, 7.6, 6.5, 6, coat);
    pair(2.5, bunny ? 16 : 14, -5, 2, bunny ? 7 : 3, 2, coat);
    add(0, 8.8, -9.5, 4, 2.5, 2, accent);
    eyes(2.1, 10.7, -9);
    fine(0, 9.4, -10.5, 1.5, 1, 0.7, bunny ? rose : ink);
    if (bunny) {
      pair(2.8, 3, 4, 3, 6, 5, coat);
      add(0, 8, 8, 3, 3, 3, accent);
    } else {
      add(0, 9.5, 10, fox ? 4 : 2, fox ? 4 : 2, 6, coat);
      add(0, fox ? 10 : 12, 13, fox ? 4 : 2, fox ? 4 : 6, fox ? 4 : 2, accent);
      if (wolf) fine(0, 9, -3, 8, 6.5, 1.8, 0x79594d);
      if (name === "ocelot")
        for (const z of [-3, 2, 6]) fine(0, 8, z, 7.4, 5.8, 1.6, accent);
    }
  } else if (mounts[name]) {
    const [coat, mane] = mounts[name],
      camel = name.includes("camel"),
      llama = name.includes("llama");
    const h = camel ? 14 : 11;
    unit = llama ? 0.9 : /donkey|mule/.test(name) ? 0.84 : 1;
    legs(4.1, 7, h + 1, 3, coat);
    add(0, h + 5, 0, 12, 10, 21, coat);
    add(0, h + 12, -8, 6, camel || llama ? 14 : 11, 6, coat);
    add(0, h + 17, -11, 7, 6, llama ? 7 : 10, coat);
    eyes(2.6, h + 18, llama ? -14.5 : -16);
    if (detail)
      pair(2.3, h + 21, -9, 1.6, /donkey|mule/.test(name) ? 6 : 3, 2.1, mane);
    add(0, h + 4, 11, 3, 11, 3, mane);
    if (camel) add(0, h + 11, 1, 9, 5, 9, mane);
    else if (llama) {
      add(0, h + 4, 0, 12.4, 9, 14, mane);
      fine(0, h + 6, 0, 12.8, 4, 15, name === "trader_llama" ? 0xffbe45 : coat);
    } else add(0, h + 13, -5, 2.6, 12, 2, mane);
    fine(0, h + 15, -15, 6, 3, 5, mane);
  } else if (people[name]) {
    const [skin, coat, trim] = people[name],
      village = /villager|trader|witch/.test(name),
      ill = /vindicator|evoker|illusioner|pillager/.test(name),
      skeleton = /skeleton|stray|bogged|parched/.test(name),
      pig = name.includes("piglin"),
      golem = /iron_golem|copper_golem|warden/.test(name),
      zombie = /zombie|husk|drowned/.test(name);
    unit =
      name === "giant"
        ? 4
        : name === "copper_golem"
          ? 0.63
          : name === "iron_golem"
            ? 1.38
            : name === "warden"
              ? 1.46
              : name === "wither_skeleton"
                ? 1.2
                : 1;
    if (name === "armor_stand") {
      add(0, 1, 0, 13, 2, 13, 0x90949c);
      pair(2.5, 7, 0, 2, 12, 2, skin);
      add(0, 14, 0, 10, 2, 3, coat);
      pair(3.5, 18, 0, 2, 8, 2, skin);
      add(0, 22, 0, 18, 2, 3, coat);
      add(0, 25, 0, 2, 6, 2, skin);
    } else if (name === "snow_golem") {
      add(0, 6, 0, 13, 12, 13, coat);
      add(0, 16, 0, 10, 9, 10, coat);
      add(0, 24, 0, 9, 9, 9, skin);
      eyes(2, 25, -4.6);
      pair(8, 17, 0, 8, 1.5, 2, trim);
      for (const y of [8, 13, 17])
        fine(0, y, y === 8 ? -6.2 : -5.2, 1.4, 1.4, 1, ink);
    } else {
      const w = golem ? 15 : skeleton ? 7 : 9,
        l = skeleton ? 2 : golem ? 5 : 3.7;
      if (detail) pair(golem ? 3.8 : 2.2, 5.5, 0, l, 11, l, trim);
      else add(0, 5.5, 0, w - 1, 11, 4, trim);
      add(0, 16, 0, w, 11, golem ? 9 : 5, coat);
      if (village || ill) {
        add(0, 10, 0, 10, 9, 7, coat);
        fine(0, 14, 0, 10, 1.7, 7, trim);
        // A field satchel and a side clasp instead of folded arms.
        add(2, 15, -4, 7, 6, 3, trim);
        fine(2, 16, -5.7, 2, 2, 1, ivory);
        if (detail) pair(5, 18, -2, 3.5, 7, 5, coat);
      } else if (zombie) pair(6, 19, -5, 3, 3.5, 13, skin);
      else
        pair(
          w / 2 + l / 2,
          golem ? 14 : 16,
          0,
          l,
          golem ? 17 : 11,
          l,
          pig ? skin : skeleton ? skin : coat,
        );
      add(0, 25, golem ? -2 : 0, 9, village ? 10 : 8, 8, skin);
      const z = golem ? -6 : -4;
      eyes(
        2.45,
        25.5,
        z,
        skeleton ? 0x242734 : name === "warden" ? trim : ink,
        skeleton ? 2 : 1.5,
      );
      if (village || ill || golem) {
        if (name === "villager") {
          add(0, 29, 0, 13, 1.5, 11, trim);
          add(-1, 31, 0, 7, 3, 7, coat);
        }
        if (name !== "warden") fine(0, 22, z, 7, 2, 2, trim);
      }
      if (skeleton) {
        for (const y of [13, 16, 19]) fine(0, y, -2.65, 7.2, 1, 1, trim);
        fine(0, 23, -4, 5, 1, 0.8, ink);
        if (name === "bogged") add(0, 29, 0, 11, 3, 9, coat);
      }
      if (pig) {
        pair(5, 25, 0, 3, 5, 2, skin);
        add(0, 24, -4.6, 5, 3, 2, rose);
        fine(0, 12, 0, 10, 2, 6, 0xe8ae41);
      }
      if (name === "witch") {
        add(0, 30, 0, 14, 1.5, 13, trim);
        add(0, 33, 0, 7, 6, 7, trim);
        add(1, 37, 0, 4, 3, 4, trim);
        fine(0, 31, -4, 3, 2, 2, 0x67c9a2);
      }
      if (/trader|illusioner|husk|stray|parched/.test(name)) {
        add(0, 29, 0, 10, 4, 9, coat);
        fine(0, 28, -4.6, 10, 1, 1, trim);
      }
      if (name === "pillager") {
        add(4, 17, -9, 2, 2, 12, dark);
        add(4, 17, -12, 14, 1.5, 2, 0xb4773e);
      }
      if (name === "vindicator") {
        add(8, 19, -7, 1, 12, 1, dark);
        add(9, 24, -7, 5, 5, 2, 0xb8cad5);
      }
      if (name === "evoker") fine(0, 18, -3, 3, 8, 1, trim);
      if (name === "iron_golem") {
        pair(10, 22, 0, 7, 4, 8, 0x547c80);
        fine(0, 17, -4.5, 5, 5, 1, 0xdc8e45);
      }
      if (zombie) fine(-3, 18, -3, 3, 5, 1, ivory);
      if (name === "copper_golem") {
        add(0, 31, 0, 2, 5, 2, trim);
        add(0, 34, 0, 4, 2, 4, skin);
      }
      if (name === "warden") {
        pair(9, 24, 0, 7, 5, 9, 0x506b89);
        add(0, 30, 0, 2, 6, 6, trim);
        fine(0, 17, -5, 7, 7, 2, 0x54768a);
        fine(0, 17, -6, 3, 5, 1, trim);
      }
      if (name === "creaking") {
        add(3, 30, 0, 3, 9, 4, coat);
        add(-6, 23, 0, 2, 8, 3, coat);
        eyes(1, 26, -4.3, trim);
      }
      if (/player|mannequin/.test(name)) add(0, 28, 0, 9.5, 3.2, 8.5, ink);
    }
  } else if (swimmers[name]) {
    const c = swimmers[name];
    if (name.includes("nautilus")) {
      add(0, 7, 0, 11, 12, 10, ivory);
      add(0, 6, -6, 8, 6, 5, c);
      pair(5.6, 7, 0, 1, 7, 7, c);
      eyes(2.5, 7, -8.5);
      if (detail) for (const x of [-3, 0, 3]) add(x, 4, -9, 1, 1, 5, c);
    } else if (name === "pufferfish") {
      add(0, 4, 0, 8, 8, 8, c);
      pair(4.5, 4, 0, 2, 1.5, 4, ivory);
      eyes(2, 5, -4);
      if (detail)
        for (const x of [-3, 0, 3]) add(x, 8, 0, 1.3, 3, 1.3, 0xbe7828);
    } else {
      unit =
        { dolphin: 1.9, tadpole: 0.42, tropical_fish: 0.8, salmon: 1.22 }[
          name
        ] || 1;
      add(0, 3.3, 0, 5, 5, 11, c);
      add(0, 3.5, 7, 1.4, 6, 4, name === "salmon" ? 0x4f7468 : c);
      eyes(1.65, 4, -5.5, ink, 1);
      fine(0, 1, -1, 5, 0.6, 9, ivory);
      if (name === "tropical_fish") add(0, 3.4, 0, 5.4, 5.3, 2, ivory);
      if (name === "axolotl") {
        pair(3.5, 4, -3, 2, 6, 2, 0xb13f81);
        legs(2, 3, 2, 1, c);
      } else {
        add(0, 6, 1, 1.4, 2.4, 4, c);
        if (detail) pair(3.2, 3, 0, 2, 1, 3, c);
      }
      if (name === "dolphin") add(0, 2, -6, 2.4, 2, 4, c);
    }
  } else if (
    /^(chicken|parrot|bee|bat|phantom|ender_dragon|vex|allay)$/.test(name)
  ) {
    if (name === "chicken" || name === "parrot") {
      const c = name === "chicken" ? 0xfffaf0 : 0xcf3426;
      if (name === "parrot") unit = 0.83;
      pair(2, 2, 0, 1, 4, 1.5, 0xde982b);
      add(0, 6.5, 0, 7, 7, 9, c);
      add(0, 12, -4, 6, 6, 6, c);
      add(0, 11, -8, 4, 2, 2.5, 0xffb732);
      eyes(1.8, 13, -7, ink, 1);
      pair(4, 7, 0, 1.8, 5, 7, name === "chicken" ? 0xe6e4dd : 0x296cbd);
      add(0, 15.8, -4, 1.8, 2.5, 5, 0xe23631);
      if (name === "chicken") fine(0, 9, -7, 2.1, 2.5, 1.8, 0xbf2d2c);
      else add(0, 5, 6, 4, 2, 7, 0x236b94);
    } else if (name === "bee") {
      add(0, 5, 0, 9, 8, 11, 0xf7b833);
      add(0, 5, 1, 9.4, 8.4, 2.5, ink);
      fine(0, 5, 4.6, 9.4, 8.4, 2, ink);
      pair(5, 10, 0, 7, 1, 6, 0xc8fbff);
      eyes(2.5, 5, -5.5, ink, 2);
      if (detail) pair(2.6, 9, -4.5, 1, 3, 1, ink);
    } else if (name === "allay" || name === "vex") {
      const c = name === "allay" ? 0x43ddee : 0x9eabce;
      add(0, 7, 0, 6, 6, 6, c);
      add(0, 2.5, 0, 4, 5, 3, c);
      pair(4, 5, 2, 4, 5, 1, 0xd8f7ff);
      eyes(1.6, 7, -3, ivory);
    } else {
      const dragon = name === "ender_dragon",
        bat = name === "bat",
        c = bat ? 0x634239 : dragon ? 0x34253e : 0x37468c;
      unit = dragon ? 5 : bat ? 0.65 : 1.3;
      add(0, 5, 0, 5, 5, 13, c);
      add(0, 6, -7, 6, 6, 6, c);
      pair(8, 6, 0, 12, 1.5, 9, c);
      pair(16, 5, 0, 6, 1, 6, c);
      eyes(1.7, 6, -10, bat ? ivory : 0x96f4ae);
      if (bat) pair(2.4, 10, -7, 2, 4, 2, c);
      else {
        add(0, 5, 10, 3, 3, 9, c);
        fine(0, 5, 17, 1, 1, 6, c);
      }
    }
  } else if (/^(cave_spider|spider|silverfish|endermite)$/.test(name)) {
    const small = name === "endermite" || name === "silverfish",
      c =
        { endermite: 0x693c87, silverfish: 0x858b98, cave_spider: 0x264745 }[
          name
        ] || 0x352b34;
    unit = small ? 0.45 : name === "cave_spider" ? 0.75 : 1;
    add(0, 6, 4, 11, 9, 11, c);
    add(0, 5, -5, 8, 7, 7, c);
    eyes(2.5, 6, -8.5, 0xff4e42);
    if (small) add(0, 4, 11, 5, 5, 5, c);
    else
      for (const z of detail ? [-7, -2, 3, 8] : [-5, 6]) {
        pair(7, 4, z, 9, 1.8, 2, c);
        if (detail) pair(11, 2, z, 1.7, 5, 1.7, c);
      }
  } else if (/^(ghast|happy_ghast|squid|glow_squid)$/.test(name)) {
    if (name.includes("ghast")) {
      // Buoyant bell with a brass rim, pilot light and trailing ribbons.
      const rim = name === "ghast" ? 0xb95642 : 0x368e99;
      unit = 3;
      add(0, 12, 0, 17, 7, 14, ivory);
      add(0, 17, 0, 11, 4, 10, 0xadcdd7);
      add(0, 9, 0, 19, 2, 16, rim);
      add(0, 13, -7, 9, 4, 1, ink);
      fine(0, 13, -8, 3, 3, 1, 0xffc25a);
      pair(6, 5, 1, 2, 7, 3, 0x91becf);
      fine(0, 4, 3, 3, 8, 2, rim);
    } else {
      const c=name === "glow_squid" ? 0x38ddca : 0x385478;
      add(0, 12, 0, 11, 13, 11, c);
      eyes(2.7, 12, -5.5, ink, 2);
      for (const x of [-4, 0, 4])
        for (const z of detail ? [-4, 4] : [0])
          add(x, 4, z, 2.1, x === 0 ? 8 : 6, 2.1, c);
    }
  } else if (name === "guardian" || name === "elder_guardian") {
    const c = name === "guardian" ? 0x489184 : 0xaaa49b;
    unit = name === "guardian" ? 1 : 2.1;
    add(0, 7, 0, 13, 12, 13, c);
    add(0, 7, -7, 6, 5, 2, ivory);
    fine(0, 7, -8, 3, 3, 1, 0xb0392d);
    pair(8, 8, 0, 5, 2, 2, 0xe57535);
    add(0, 14, 0, 2, 5, 2, 0xe57535);
    add(0, 7, 9, 4, 4, 7, c);
  } else if (name === "turtle" || name === "frog") {
    const turtle = name === "turtle",
      c = turtle ? 0x549452 : 0xcb773a;
    unit = turtle ? 1.1 : 0.62;
    add(0, 4, 0, 14, 6, 14, c);
    add(0, 4, -8, 8, 5, 6, c);
    if (turtle) {
      add(0, 7, 0, 12, 3, 12, 0x356347);
      for (const z of [-5, 5]) pair(8, 1.5, z, 6, 2, 4, c);
      eyes(2.6, 5, -11);
    } else {
      pair(5, 8, -5, 4, 4, 4, c);
      eyes(5, 8, -7);
      pair(7, 2, 3, 4, 4, 8, c);
      fine(0, 2, -4, 10, 3, 9, ivory);
    }
  } else if (name === "slime" || name === "magma_cube" || name === "shulker") {
    const c = { slime: 0x72c753, magma_cube: 0x542138, shulker: 0x9d69a8 }[
      name
    ];
    add(0, 4, 0, 15, 8, 15, c);
    const shell = name === "shulker";
    add(0, shell ? 14 : 11, 0, shell ? 17 : 11, 6, shell ? 17 : 11, c);
    if (shell) add(0, 9, 0, 8, 5, 9, ivory);
    if (name === "magma_cube") add(0, 4, 0, 16, 1, 16, 0xff8434);
    fine(
      0,
      8,
      0,
      14,
      2,
      14,
      name === "magma_cube" ? 0xff7722 : name === "slime" ? 0x5eac42 : 0xf2cb8a,
    );
    eyes(2.5, shell ? 9 : 11, shell ? -4.5 : -5.5, name === "magma_cube" ? 0xffce35 : ink, 2.4);
  } else if (name === "blaze" || name === "breeze" || name === "wither") {
    const c =
      name === "blaze" ? 0xf9b133 : name === "breeze" ? 0x7397d8 : 0x35303e;
    add(0, 19, 0, 10, 10, 10, c);
    eyes(2.6, 19, -5, ivory);
    if (name === "wither") {
      pair(10, 13, 0, 7, 8, 7, 0x655779);
      pair(10, 13, -4, 4, 2, 1, 0xf8a167);
      add(0, 11, 0, 16, 5, 6, c);
      add(0, 6, 0, 4, 9, 4, 0x937bab);
    } else if (name === "breeze") {
      for (let j = 0; j < 3; j++)
        add(0, 3 + 4 * j, 0, 6 + j * 4, 3, 6 + j * 4, 0xc4ddf5);
    } else {
      add(0, 11, 0, 5, 10, 5, 0xb84625);
      for (let j = 0; j < (detail ? 6 : 4); j++)
        add(
          8 * Math.cos(j * 2.4),
          7 + j * 1.7,
          8 * Math.sin(j * 2.4),
          4,
          4,
          4,
          j % 2 ? ivory : c,
        );
    }
  } else if (name === "strider") {
    pair(4, 6, 0, 3, 12, 3, 0x594659);
    add(0, 17, 0, 14, 12, 14, 0xbb4c43);
    eyes(4, 18, -7);
    pair(8, 17, 0, 3, 2, 9, ivory);
  } else if (name === "enderman" || name === "creeper") {
    if (name === "enderman") {
      // A split mantle, single luminous slit and offset scarf.
      pair(3, 11, 0, 2, 22, 3, 0x303057);
      add(0, 26, 0, 10, 17, 6, 0x483969);
      pair(6, 23, 1, 3, 23, 4, 0x302849);
      add(0, 39, 0, 7, 11, 7, 0x262440);
      add(0, 34, 0, 15, 4, 8, 0x96619c);
      fine(4, 28, -4, 3, 11, 1, 0xcf7682);
      add(0, 40, -3.6, 1.7, 6, 1, 0xffcb78);
    } else {
      // Low four-footed seed pod. The bright cap points up even at map scale.
      legs(4, 4, 6, 3.5, 0x305554);
      add(0, 10, 0, 11, 11, 10, 0x388369);
      add(0, 17, 0, 13, 4, 12, 0x89b84c);
      add(0, 21, 0, 7, 5, 7, 0xb8dc70);
      add(0, 25, 0, 2, 4, 2, 0xe68833);
      add(0, 14, -5.5, 7, 4, 2, ink);
      fine(0, 14, -6.5, 3, 3, 1, 0xffcd55);
    }
  } else {
    // Unknown future species remain visible with a neutral, compact marker.
    return null;
  }
  return boxes.map(([x, y, z, w, h, d, c]) => [
    (x * unit) / 16,
    (y * unit) / 16,
    (z * unit) / 16,
    (w * unit) / 16,
    (h * unit) / 16,
    (d * unit) / 16,
    c,
  ]);
}
`;
