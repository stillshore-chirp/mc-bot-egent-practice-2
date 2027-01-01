import { fieldCrossingTrial } from "./ordeal-crossing.js";
import { bedsideTrial, nightReturnTrial } from "./ordeal-night-return.js";
import { fieldTridentTrial } from "./ordeal-trident.js";
import { runProbe } from "./probe-cases.js";
import { withFixedGround } from "./fixture-ground.js";
import { timberTrial, edgeTrial, treePostsTrial } from "./timber-trial.js";
import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import { expectRconSuccess, readScore, SmokeError } from "./server-checks.js";
import { diamondSupplyTrial } from "./ordeal-diamond.js";
import {
  bedExitTrial,
  doorwayTrial,
  offsetEntranceTrial,
  raisedTrial,
  resumeOutsideTrial,
  surveyDoorTrial,
  twinDoorsTrial,
  yardGateTrial,
} from "./ordeal-doors.js";
import {
  chaseTrial,
  counterPursuitTrial,
  cornerContactTrial,
  armoredOreTrial,
  digContactTrial,
  lavaTrial,
  sealedTrial,
  travelBlastTrial,
  wetLossTrial,
} from "./ordeal-escape.js";
import {
  fieldExitTrial,
  firstFieldTrial,
  sowLedgeTrial,
  stockedFieldTrial,
  tillBankTrial,
} from "./ordeal-fields.js";
import {
  bankTrial,
  faceStallTrial,
  galleryTrial,
  galleryRetraceTrial,
  galleryRepeatTrial,
  galleryTransferTrial,
  lowFaceTrial,
  outcropTurnTrial,
  relayExitTrial,
  treadTurnTrial,
  wallDirectionTrial,
} from "./ordeal-gallery.js";
import {
  golemSweepTrial,
  shooterReturnTrial,
  stairContactTrial,
  blastAlleyTrial,
  blastCoverTrial,
  blastPocketTrial,
  blastBendTrial,
  blastPickupTrial,
  blastStepTrial,
  burialTrial,
  stackedBurialTrial,
} from "./ordeal-hazards.js";
import {
  gearTrial,
  nearbySalvageTrial,
  packedTrial,
  salvageTrial,
  sparePickTrial,
  readyPickTrial,
  stowGearTrial,
  homeUnloadTrial,
} from "./ordeal-inventory.js";
import {
  automaticIronTrial,
  firstIronTrial,
  surfaceFurnaceTrial,
  workshopPickTrial,
  ironArrivalTrial,
  remoteRepairOreTrial,
  ironDetourTrial,
  ironStackTrial,
  mineralStackTrial,
  oreClimbTrial,
  oreApproachTrial,
} from "./ordeal-iron.js";
import {
  capacityTrial,
  distributionTrial,
  localCharcoalTrial,
  plankBankTrial,
  relayBankTrial,
  masonryTrial,
  pavingWhileSmeltingTrial,
  quarryEdgeTrial,
  reservedKilnTrial,
  kilnTrial,
  sandTripTrial,
  stackedKilnTrial,
} from "./ordeal-kiln.js";
import {
  firstBedTrial,
  firstShearsTrial,
  herdTrial,
  woolTrial,
} from "./ordeal-livestock.js";
import {
  highWindowTrial,
  ironSupportTrial,
  lowerTrial,
  lowerWindowTrial,
  repairOakTrial,
  repairSupplyTrial,
  soilTripTrial,
  yardTrial,
} from "./ordeal-lower.js";
import {
  blindMealTrial,
  interruptedMealTrial,
  witchCornerTrial,
  mealContactTrial,
  mealReturnTrial,
  gardenRecoveryTrial,
  fieldMealTrial,
  fieldReserveTrial,
  fieldDropTrial,
  fieldBlastTrial,
  fieldClimbTrial,
  fieldViewTrial,
  recoveryCropTrial,
  woundedTrial,
} from "./ordeal-meals.js";
import {
  cornerRise,
  grassBankTrial,
  ledgeBankTrial,
  shoreContactTrial,
  riverTrial,
  stalledReturnTrial,
  trafficTrial,
} from "./ordeal-navigation.js";
import {
  openWallTrial,
  endermanTrial,
  pinnedMiner,
  pursuitReturnTrial,
  woundedPickupTrial,
} from "./ordeal-pursuit.js";
import {
  ceilingRepair,
  contestedRepairTrial,
  hollowTrial,
  interruptedRepair,
  rainyTrial,
  repairOrderTrial,
  submergedRepair,
  galleryAirTrial,
} from "./ordeal-repairs.js";
import { coverTrial, rockTrial } from "./ordeal-rock.js";
import {
  vanishedChestTrial,
  goalHandoffTrial,
  reconnectLossTrial,
  deathEvidenceTrial,
  visitTrial,
} from "./ordeal-runtime.js";
import {
  type Create,
  type OrdealResult,
  checkpoint,
  makeRoom,
  savedLight,
  observeRouteTorches,
  confirmDarkTorch,
  directTorches,
} from "./ordeal-shared.js";
import {
  continuedStairTrial,
  longStairTrial,
  rejoinStairTrial,
  litReturnTrial,
  reserveFaceTrial,
  restedDescent,
  prepareReturnStair,
  returnProgressTrial,
  routeLightingTrial,
} from "./ordeal-stairs.js";
import {
  interruptedChestTrial,
  labelTrial,
  litApproachTrial,
  pickaxeSpaceTrial,
  relayMealsTrial,
  relayRekitTrial,
  craftCornerTrial,
  recoveryTrial,
  restockedChestTrial,
  stockFloorTrial,
  storageTrial,
  wadingStoreTrial,
} from "./ordeal-storage.js";
import {
  forestTrial,
  hungryTimberTrial,
  relayFuelTrial,
  localTimberTrial,
  replantTreeTrial,
  spruceScreenTrial,
  timberBlastTrial,
  timberReturnTrial,
} from "./ordeal-timber.js";
import {
  firstWorkshopTrial,
  forestHutTrial,
  mineHutTrial,
  tableTrial,
  workbenchTrial,
  landingTrial,
  workshopTrial,
} from "./ordeal-workshop.js";

export type { OrdealResult };

// Synthetic reconstruction of failure conditions, never a copy of a player's world.
// Keep normal generation, time, difficulty and spawning. Rebuild only the local site.
export async function prepareOrdeal(r: LocalRcon) {
  await r.command("forceload add -32 -32 56 32", 30000);
  await delay(3500);
  for (let x = -25; x <= 48; x += 12) {
    await r.command(`fill ${x} 70 -24 ${x + 11} 101 24 air`, 30000);
    await r.command(`fill ${x} 64 -24 ${x + 11} 67 24 stone`);
    await r.command(`fill ${x} 68 -24 ${x + 11} 68 24 dirt`);
    await r.command(`fill ${x} 69 -24 ${x + 11} 69 24 grass_block`);
  }
  for (const cmd of [
    "fill -25 70 12 -11 72 23 dirt",
    "fill -25 73 12 -11 73 23 grass_block",
    "fill 11 70 -9 15 70 7 grass_block",
    "fill 14 71 -7 16 71 -2 dirt",
    "fill 14 70 -8 18 70 1 grass_block",
    "fill 7 69 8 22 69 11 water",
    "fill -3 69 9 2 69 10 farmland[moisture=7]",
    "fill -3 70 9 2 70 10 wheat[age=3]",
    "fill -4 69 11 4 69 11 water",
    "fill -4 70 -5 -4 72 5 oak_planks",
    "setblock -2 70 -4 torch",
    "setblock 3 70 -4 torch",
    "setblock -3 70 4 torch",
    "setblock 3 70 2 torch",
    "fill -4 70 -5 2 72 -5 oak_planks",
    "fill -4 70 5 2 72 5 oak_planks",
    "fill -4 73 -5 2 73 5 oak_planks",
    "setblock -2 70 3 chest",
    "setblock 0 70 3 crafting_table",
    "setblock 2 70 3 furnace",
    "setblock 1 70 -4 torch",
    "fill 4 69 1 6 69 3 air",
    "setblock 5 68 2 air",
    "fill 2 70 4 9 70 4 cobblestone_wall",
    "setblock 5 70 4 air",
    "setblock 7 69 -3 air",
    "setblock 8 69 -3 air",
    "fill -10 66 -2 -7 69 2 stone_bricks",
    "fill -9 67 -1 -8 68 1 air",
    "fill 41 70 -9 49 74 9 stone",
    "fill 40 70 -6 40 72 6 iron_ore",
    "fill 31 70 2 33 71 8 stone",
    "fill 23 69 -12 25 69 -3 water",
    "fill 12 69 14 17 69 18 stone",
    "fill 12 70 14 17 70 18 stone",
    "fill 12 71 14 17 71 18 grass_block",
    "scoreboard objectives add fixture dummy",
  ])
    await r.command(cmd);
  for (const x of [0, 1, 2, -1]) {
    await r.command(`setblock ${x} 70 -2 red_bed[facing=north,part=foot]`);
    await r.command(`setblock ${x} 70 -3 red_bed[facing=north,part=head]`);
  }
  for (const [x, z] of [
    [8, -7],
    [18, 6],
    [26, 4],
    [34, -5],
  ]) {
    await r.command(
      `fill ${Number(x) - 2} 74 ${Number(z) - 2} ${Number(x) + 2} 76 ${Number(z) + 2} oak_leaves[persistent=true]`,
    );
    await r.command(`fill ${x} 70 ${z} ${x} 74 ${z} oak_log`);
  }
  for (const cmd of [
    "fill -32 169 -18 0 169 -18 stone",
    "fill -32 169 -18 -32 169 -4 stone",
    "fill -32 169 -4 -6 169 -4 stone",
    "fill -6 117 -5 60 172 -3 stone",
    "fill 47 118 -4 59 120 -4 air",
    "setblock 54 116 -4 iron_ore",
  ])
    await r.command(cmd);
  for (let d = 0; d <= 52; d++) {
    const x = d - 6,
      y = 170 - d;
    await r.command(`fill ${x} ${y} -4 ${x} ${y + 2} -4 air`);
    if ([4, 10, 20, 30, 40, 46, 52].includes(d))
      await r.command(`setblock ${x} ${y} -4 torch`);
  }
  await r.command("setblock 58 118 -4 torch");
  // Existing lighting must be present in the initial chunk transfer.
  if (process.env.COMPANION_ORDEAL_SCENE === "probe/return-progress")
    await prepareReturnStair(r);
  await r.command("fill -1 82 -19 38 101 -17 stone");
  for (let x = 0; x <= 17; x++) {
    const y = 99 - Math.max(0, x - 1);
    await r.command(`fill ${x} ${y} -18 ${x} ${y + 2} -18 air`);
  }
  for (const cmd of [
    "fill 18 83 -18 37 85 -18 air",
    "setblock 34 81 -18 iron_ore",
    ...[5, 11, 17, 26, 36].map(
      (x) => `setblock ${x} ${x <= 17 ? 100 - x : 83} -18 torch`,
    ),
  ])
    await r.command(cmd);
  for (const z of [-0.5, 0.5])
    await expectRconSuccess(
      r,
      `summon pillager -8.5 67 ${z} {PersistenceRequired:1b}`,
    );
}

export function homesteadVein(p: Point) {
  return p.x === 40 && p.y >= 70 && p.y <= 72 && Math.abs(p.z) <= 6;
}

export function homesteadOreProblem(stock: number, visible: readonly Point[]) {
  if (stock !== 0) return "homestead-carried-iron";
  if (visible.some((p) => !homesteadVein(p))) return "homestead-stray-ore";
}

// Journal windows are chronological and non-overlapping. The next morning
// must include tangible work after sleep in this life, not a pre-dusk action.
export function observeRest(
  stats: Pick<OrdealResult, "rested" | "woke">,
  history: readonly {
    operation: { kind: string };
    status: string;
    bodyEvidence: {
      sameLife: boolean | null;
      after: { sleeping: boolean | null };
    };
  }[],
  morning: boolean,
  uninterrupted: boolean,
) {
  if (!uninterrupted) {
    stats.woke = false;
    return;
  }
  for (const a of history) {
    if (a.status !== "successful" || !a.bodyEvidence.sameLife) continue;
    const sleeping = a.bodyEvidence.after.sleeping;
    if (a.operation.kind === "sleep" && sleeping) stats.rested = true;
    if (
      stats.rested &&
      morning &&
      sleeping === false &&
      ["dig", "place", "collect_item", "craft"].includes(a.operation.kind)
    )
      stats.woke = true;
  }
}

export async function verifyOrdeal(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  serverDirectory: string,
  create: Create,
  publish: (s: OrdealResult) => void,
) {
  const scenes = {
    kiln: async () => ({
      // Sand covers the grass until collection. Keep the original floor
      // assertion independent of random grass decay during the firings.
      kilnRepair: await withFixedGround(r, () =>
        kilnTrial(client, body, r, bot, owner),
      ),
    }),
    lower: async () => ({
      lowerRepair: await withFixedGround(r, () =>
        lowerTrial(client, body, r, bot, owner),
      ),
    }),
    rock: async () => ({ rockSurvey: await rockTrial(client, body, r, bot) }),
    timber: async () => {
      await localTimberTrial(client, body, r, bot, "early");
      await localTimberTrial(client, body, r, bot, "standard");
      await localTimberTrial(client, body, r, bot, "pending");
      const dryTimber = await timberTrial(client.survey, body, r, bot);
      checkpoint("stumpPickup");
      const stumpPickup = await edgeTrial(client.survey, body, r, bot);
      return { dryTimber, stumpPickup };
    },
    repairs: async () => {
      const repairEscape = await withFixedGround(r, () =>
        hollowTrial(client, body, r, bot, owner),
      );
      checkpoint("rainyRepair");
      const rainyRepair = await withFixedGround(r, () =>
        rainyTrial(client, body, r, bot, owner),
      );
      for (let i = 0; i < 60 && client.survey.context().rain; i++)
        await delay(200);
      if (
        client.survey.context().rain ||
        (await body.observe()).time.raining !== false
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      return { repairEscape, rainyRepair };
    },
    storage: async () => ({
      stored: await storageTrial(client, body, r, bot, owner, create),
    }),
    escape: async () => ({
      escapeTurn:
        (await digContactTrial("creeper", client, body, r, bot, owner)) &&
        (await digContactTrial("husk", client, body, r, bot, owner)) &&
        (await travelBlastTrial(client, body, r, bot, owner)) &&
        (await cornerContactTrial(client, body, r, bot, owner, create)) &&
        (await chaseTrial(client, body, r, bot, owner, create)) &&
        (await chaseTrial(client, body, r, bot, owner, create, true)) &&
        (await chaseTrial(client, body, r, bot, owner, create, "shield")) &&
        (await chaseTrial(
          client,
          body,
          r,
          bot,
          owner,
          create,
          true,
          "creeper",
        )) &&
        (await chaseTrial(
          client,
          body,
          r,
          bot,
          owner,
          create,
          true,
          "husk",
          true,
        )) &&
        (await lavaTrial(client, body, r, bot, owner, create)) &&
        (await sealedTrial(client, body, r, bot, owner, create, 88)) &&
        (await sealedTrial(client, body, r, bot, owner, create, 89)) &&
        (await chaseTrial(
          client,
          body,
          r,
          bot,
          owner,
          create,
          true,
          "husk",
          true,
          true,
        )),
    }),
  };
  const selected = process.env.COMPANION_ORDEAL_SCENE;
  // Diagnostic selectors cannot be represented by the acceptance scene enum.
  if (selected?.startsWith("probe/")) {
    const actions = {
      "potion-wall": () =>
        openWallTrial(client, body, r, bot, owner, create, false),
      "potion-turn": () =>
        openWallTrial(client, body, r, bot, owner, create, true),
      "mine-hut": () => mineHutTrial(client, body, r, bot),
      "forest-hut": () => forestHutTrial(client, body, r, bot, owner, create),
      "table-grid": () => tableTrial(client, body, r, bot),
      diamond: () => diamondSupplyTrial(client, body, r, bot),
      refill: () => diamondSupplyTrial(client, body, r, bot, "refill"),
      "marker-open": () => labelTrial(client, body, r, bot, true),
      labels: () => labelTrial(client, body, r, bot),
      waypoint: () => diamondSupplyTrial(client, body, r, bot, "waypoint"),
      entrance: () => diamondSupplyTrial(client, body, r, bot, "entrance"),
      shallow: () => diamondSupplyTrial(client, body, r, bot, "shallow"),
      junction: () => diamondSupplyTrial(client, body, r, bot, "junction"),
      traffic: () => trafficTrial(client, body, r, bot),
      "relay-exit": () => relayExitTrial(client, body, r, bot),
      masonry: () => masonryTrial(client, body, r, bot, owner),
      "masonry-rear": () => masonryTrial(client, body, r, bot, owner, "rear"),
      "masonry-recessed": () => masonryTrial(client, body, r, bot, owner, true),
      "quarry-edge": () => quarryEdgeTrial(client, body, r, bot),
      "paving-hidden": () =>
        pavingWhileSmeltingTrial(client, body, r, bot, owner, "hidden"),
      "paving-corner": () =>
        pavingWhileSmeltingTrial(client, body, r, bot, owner, "corner"),
      "paving-road": () =>
        pavingWhileSmeltingTrial(client, body, r, bot, owner, "road"),
      "paving-row": () =>
        pavingWhileSmeltingTrial(client, body, r, bot, owner, "row"),
      "paving-diagonal": () =>
        pavingWhileSmeltingTrial(client, body, r, bot, owner, "diagonal"),
      "paving-while-smelting": () =>
        pavingWhileSmeltingTrial(client, body, r, bot, owner),
      "stacked-kiln": () => stackedKilnTrial(client, body, r, bot, owner),
      "surface-spur": async () => {
        await restedDescent(client, body, r, bot, "surface");
        return true;
      },
      "second-descent": async () => {
        await restedDescent(client, body, r, bot, true);
        return true;
      },
      gallery: () => galleryTrial(client, body, r, bot),
      "relay-waypoint": () => galleryTransferTrial(client, body, r, bot, "via"),
      "gallery-repeat": () => galleryRepeatTrial(client, body, r, bot),
      "gallery-transfer": () => galleryTransferTrial(client, body, r, bot),
      "gallery-reentry": () => galleryTransferTrial(client, body, r, bot, true),
      "gallery-interrupted": () =>
        galleryTransferTrial(client, body, r, bot, "interrupted"),
      "gallery-empty-relay": () =>
        galleryTransferTrial(client, body, r, bot, "empty"),
      "gallery-retrace": () => galleryRetraceTrial(client, body, r, bot),
      "gallery-dead-end": () => galleryRetraceTrial(client, body, r, bot, true),
      "relay-ledge": () => lowFaceTrial(client, body, r, bot, "ledge"),
      "low-face": () => lowFaceTrial(client, body, r, bot),
      "reserve-scan": () => lowFaceTrial(client, body, r, bot, true),
      "granite-bank": async () => {
        await bankTrial(client, body, r, bot, "granite");
        return true;
      },
      "bank-inspection": async () => {
        await bankTrial(client, body, r, bot, "inspection");
        return true;
      },
      "outcrop-turn": () => outcropTurnTrial(client, body, r, bot),
      "tread-turn": () => treadTurnTrial(client, body, r, bot),
      "wall-direction": () => wallDirectionTrial(client, body, r, bot),
      "face-stall": () => faceStallTrial(client, body, r, bot),
      "early-face": () => galleryTrial(client, body, r, bot, "early"),
      "corner-rise": () => cornerRise(body, r, bot),
      "stair-memory": () => galleryTrial(client, body, r, bot, "revisit"),
      cover: () => coverTrial(client, body, r, bot),
      "vanished-chest": () => vanishedChestTrial(body, r, bot, owner, create),
      "ready-pick": () => readyPickTrial(client, body, r, bot),
      "torch-materials": () => readyPickTrial(client, body, r, bot, "torches"),
      "spare-pick": () => sparePickTrial(client, body, r, bot),
      "pickaxe-space": () => pickaxeSpaceTrial(client, body, r, bot),
      "relay-meals": () => relayMealsTrial(client, body, r, bot),
      "relay-rekit": () => relayRekitTrial(client, body, r, bot),
      "craft-corner": () => craftCornerTrial(client, body, r, bot),
      "relay-step": () => relayRekitTrial(client, body, r, bot, true),
      "packed-bench": () => pickaxeSpaceTrial(client, body, r, bot, true),
      "iron-depth": () => reserveFaceTrial(client, body, r, bot, true),
      "return-progress": () => returnProgressTrial(client, body, r, bot),
      "reserve-face": () => reserveFaceTrial(client, body, r, bot),
      "continue-stairs": () => continuedStairTrial(client, body, r, bot),
      stairs: () => longStairTrial(client, body, r, bot),
      timber: () => timberTrial(client.survey, body, r, bot),
      stump: () => edgeTrial(client.survey, body, r, bot),
      hollow: () =>
        withFixedGround(r, () => hollowTrial(client, body, r, bot, owner)),
      rain: () =>
        withFixedGround(r, () => rainyTrial(client, body, r, bot, owner)),
      "ration-edge": () =>
        diamondSupplyTrial(client, body, r, bot, "ration-edge"),
      ration: () => diamondSupplyTrial(client, body, r, bot, "ration"),
      "ration-walk": () =>
        diamondSupplyTrial(client, body, r, bot, "ration-walk"),
      doorway: () => doorwayTrial(client, body, r, bot),
      bench: () => workbenchTrial(client, body, r, bot),
      "last-slot": () => diamondSupplyTrial(client, body, r, bot, "last-slot"),
      "packed-mine": () =>
        diamondSupplyTrial(client, body, r, bot, "packed-mine"),
      "soil-trip": () => soilTripTrial(client, body, r, bot),
      yard: () => yardTrial(client, body, r, bot),
      raised: () => raisedTrial(client, body, r, bot),
      "raised-yard": () => raisedTrial(client, body, r, bot, true, true),
      "mine-exit": () => resumeOutsideTrial(client, body, r, bot, "mine"),
      "signed-exit": () => resumeOutsideTrial(client, body, r, bot, "signed"),
      "interrupted-exit": () =>
        resumeOutsideTrial(client, body, r, bot, "interrupted"),
      "reserve-exit": () => resumeOutsideTrial(client, body, r, bot, "reserve"),
      "fuel-exit": () => resumeOutsideTrial(client, body, r, bot, "fuel"),
      "night-relay-return": () =>
        nightReturnTrial(client, body, r, bot, owner, create, true),
      bedside: () => bedsideTrial(client, body, r, bot, owner, create),
      "night-return": () =>
        nightReturnTrial(client, body, r, bot, owner, create),
      "night-timber": () =>
        resumeOutsideTrial(client, body, r, bot, "night-timber"),
      "timber-exit": () => resumeOutsideTrial(client, body, r, bot, "timber"),
      "relay-departure": () =>
        resumeOutsideTrial(client, body, r, bot, "relay"),
      "resume-outside": () => resumeOutsideTrial(client, body, r, bot),
      "survey-door": () => surveyDoorTrial(client, body, r, bot),
      "raised-button": () => raisedTrial(client, body, r, bot, false, true),
      "lower-window": () => lowerWindowTrial(client, body, r, bot),
      underfloor: () => lowerWindowTrial(client, body, r, bot, "underfloor"),
      "sand-door": () => sandTripTrial(client, body, r, bot, "door"),
      "sand-slope": () => sandTripTrial(client, body, r, bot, "slope"),
      "sand-far": () => sandTripTrial(client, body, r, bot, "far"),
      "raised-return": () => raisedTrial(client, body, r, bot, true),
      wool: () => woolTrial(client, body, r, bot),
      "wool-bed": () => woolTrial(client, body, r, bot, true),
      "stalled-far": () => stalledReturnTrial(client, body, r, bot, true),
      "stalled-return": () => stalledReturnTrial(client, body, r, bot),
      "side-stair": () => rejoinStairTrial(client, body, r, bot),
      "lit-return": () => litReturnTrial(client, body, r, bot),
      "offset-entry": () => offsetEntranceTrial(client, body, r, bot),
      "yard-gate": () => yardGateTrial(client, body, r, bot),
      "route-lighting": () =>
        routeLightingTrial(client, body, r, bot, serverDirectory),
      "grass-contact": () => firstIronTrial(client, body, r, bot, "contact"),
      "grass-pickup": () => firstIronTrial(client, body, r, bot, "pickup"),
      "grass-tufts": () => firstIronTrial(client, body, r, bot, "tufts"),
      "grass-descent": () => firstIronTrial(client, body, r, bot, true),
      "grass-ore": () => firstIronTrial(client, body, r, bot, "ore"),
      "first-iron": () => firstIronTrial(client, body, r, bot),
      "stocked-field": () => stockedFieldTrial(client, body, r, bot),
      "rebuild-ridge": () =>
        firstFieldTrial(client, body, r, bot, false, "ridge"),
      "rebuild-bank": () =>
        firstFieldTrial(client, body, r, bot, false, "bank"),
      "rebuild-converted": () =>
        withFixedGround(r, () =>
          firstFieldTrial(client, body, r, bot, false, true, { owner, create }),
        ),
      "rebuild-field": () => firstFieldTrial(client, body, r, bot, false, true),
      "first-field": () => firstFieldTrial(client, body, r, bot),
      "till-bank": () => tillBankTrial(client, body, r, bot),
      "recover-field": () => firstFieldTrial(client, body, r, bot, true),
      "spruce-screen": () =>
        withFixedGround(r, () => spruceScreenTrial(client, body, r, bot)),
      "replant-tree": () =>
        withFixedGround(r, () => replantTreeTrial(client, body, r, bot)),
      forest: () => forestTrial(client, body, r, bot),
      "far-sheep": () => firstShearsTrial(client, body, r, bot, true),
      "first-shears": () => firstShearsTrial(client, body, r, bot),
      "work-bed": () => firstBedTrial(client, body, r, bot, "work-bed"),
      "bed-wood": () => firstBedTrial(client, body, r, bot, "wood"),
      "bed-yard": () => firstBedTrial(client, body, r, bot, "yard"),
      "first-bed": () => firstBedTrial(client, body, r, bot),
      "first-bed-no-table": () =>
        firstBedTrial(client, body, r, bot, "no-table"),
      "first-bed-near": () => firstBedTrial(client, body, r, bot, true),
      "first-workshop": () => firstWorkshopTrial(client, body, r, bot),
      "high-window": () => highWindowTrial(client, body, r, bot),
      "repair-oak": () => repairOakTrial(client, body, r, bot),
      "iron-support": () => ironSupportTrial(client, body, r, bot),
      "repair-ceiling": () =>
        ceilingRepair(client, body, r, bot, owner, create),
      "repair-air": () => submergedRepair(client, body, r, bot, owner, create),
      "gallery-air": () => galleryAirTrial(client, body, r, bot),
      "gallery-air-low": () => galleryAirTrial(client, body, r, bot, true),
      "repair-retry": () => interruptedRepair(client, body, r, bot, true),
      "repair-resume": () => interruptedRepair(client, body, r, bot),
      upslope: () => repairSupplyTrial(client, body, r, bot, "upslope"),
      workshop: () => repairSupplyTrial(client, body, r, bot, "workshop"),
      "workshop-pick": () => workshopPickTrial(client, body, r, bot),
      "iron-transfer": () =>
        surfaceFurnaceTrial(client, body, r, bot, false, true),
      "surface-furnace": () => surfaceFurnaceTrial(client, body, r, bot),
      "return-batch": () => surfaceFurnaceTrial(client, body, r, bot, true),
      "iron-arrival": () => ironArrivalTrial(client, body, r, bot),
      "ore-approach": () => remoteRepairOreTrial(client, body, r, bot),
      "ore-screen": () => ironArrivalTrial(client, body, r, bot, true),
      "ore-corner": () => ironArrivalTrial(client, body, r, bot, "corner"),
      "iron-approach": () =>
        oreApproachTrial(client, body, r, bot, owner, create),
      climb: () => oreClimbTrial(client, body, r, bot),
      detour: () => ironDetourTrial(client, body, r, bot),
      "open-stacks": () =>
        ironStackTrial(client, body, r, bot, owner, create, true),
      "mineral-stacks": () =>
        mineralStackTrial(client, body, r, bot, owner, create),
      stacks: () => ironStackTrial(client, body, r, bot, owner, create),
      "stow-tools": () => stowGearTrial(client, body, r, bot, "tools"),
      "stow-drops": () => stowGearTrial(client, body, r, bot, "drops"),
      "spare-saplings": () => stowGearTrial(client, body, r, bot, "saplings"),
      "stow-copper": () => stowGearTrial(client, body, r, bot, "copper"),
      "stow-dirt": () => stowGearTrial(client, body, r, bot, "dirt"),
      "home-unload": () => homeUnloadTrial(client, body, r, bot),
      "relay-cargo": () => homeUnloadTrial(client, body, r, bot, true),
      "relay-sort": () => homeUnloadTrial(client, body, r, bot, "sort"),
      "relay-expand": () => homeUnloadTrial(client, body, r, bot, "expand"),
      stow: () => stowGearTrial(client, body, r, bot),
      "expand-line": () =>
        distributionTrial(client, body, r, bot, owner, true, true),
      "single-line": () =>
        distributionTrial(client, body, r, bot, owner, false, true),
      herd: () => herdTrial(client, body, r, bot, owner),
      river: () => riverTrial(client, body, r, bot, owner),
      "rock-kiln": () =>
        localCharcoalTrial(client, body, r, bot, owner, "rock"),
      "armed-receipt": () =>
        localCharcoalTrial(client, body, r, bot, owner, "armed"),
      "remote-receipt": () =>
        localCharcoalTrial(client, body, r, bot, owner, "receipt"),
      "relay-charcoal": () =>
        localCharcoalTrial(client, body, r, bot, owner, "remote"),
      "local-charcoal": () => localCharcoalTrial(client, body, r, bot, owner),
      "relay-bank-wet": () => relayBankTrial(client, body, r, bot, owner, true),
      "relay-bank": () => relayBankTrial(client, body, r, bot, owner),
      "plank-bank": () => plankBankTrial(client, body, r, bot, owner),
      "surface-bank": () => plankBankTrial(client, body, r, bot, owner, true),
      "late-kiln": () => reservedKilnTrial(client, body, r, bot, owner, true),
      "reserved-kiln": () => reservedKilnTrial(client, body, r, bot, owner),
      parallel: () => distributionTrial(client, body, r, bot, owner, true),
      serial: () => distributionTrial(client, body, r, bot, owner, false),
      capacity: () => capacityTrial(client, body, r, bot, owner),
      gear: () => gearTrial(client, body, r, bot, owner, create),
      "gear-pair": () => gearTrial(client, body, r, bot, owner, create, true),
      "goal-handoff": () =>
        goalHandoffTrial(client, body, r, bot, owner, create),
      "death-evidence": () =>
        deathEvidenceTrial(client, body, r, bot, owner, create),
      "reconnect-loss": () =>
        reconnectLossTrial(client, body, r, bot, owner, create),
      "recover-wild": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "berries"),
      "screened-chest": () => restockedChestTrial(client, body, r, bot, true),
      "restocked-chest": () => restockedChestTrial(client, body, r, bot),
      "injured-harvest": () =>
        recoveryCropTrial(client, body, r, bot, owner, create, "harvest"),
      "distant-crop": () =>
        recoveryCropTrial(client, body, r, bot, owner, create, true),
      "garden-remote": () =>
        withFixedGround(r, () =>
          gardenRecoveryTrial(client, body, r, bot, owner, create, false, true),
        ),
      "garden-sparse": () =>
        withFixedGround(r, () =>
          gardenRecoveryTrial(client, body, r, bot, owner, create, false),
        ),
      "garden-recovery": () =>
        withFixedGround(r, () =>
          gardenRecoveryTrial(client, body, r, bot, owner, create, true),
        ),
      "field-view": () =>
        withFixedGround(r, () =>
          fieldViewTrial(client, body, r, bot, owner, create),
        ),
      "field-crossing": () =>
        withFixedGround(r, () =>
          fieldCrossingTrial(client, body, r, bot, owner, create),
        ),
      "field-narrow": () =>
        withFixedGround(r, () =>
          fieldCrossingTrial(client, body, r, bot, owner, create, true),
        ),
      "field-clear": () =>
        withFixedGround(r, () =>
          fieldTridentTrial(client, body, r, bot, owner, create, "clear"),
        ),
      "field-trident": () =>
        withFixedGround(r, () =>
          fieldTridentTrial(client, body, r, bot, owner, create, "trident"),
        ),
      "field-bare": () =>
        withFixedGround(r, () =>
          fieldTridentTrial(client, body, r, bot, owner, create, "bare"),
        ),
      "field-blast": () =>
        withFixedGround(r, () =>
          fieldBlastTrial(client, body, r, bot, owner, create),
        ),
      "field-margin": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "margin"),
        ),
      "field-unripe-reserve": () =>
        withFixedGround(r, () =>
          fieldReserveTrial(client, body, r, bot, owner, create, false),
        ),
      "field-empty-reserve": () =>
        withFixedGround(r, () =>
          fieldReserveTrial(client, body, r, bot, owner, create, true),
        ),
      "field-alarm": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "alarm"),
        ),
      "field-stairs-alarm": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "stairs-alarm"),
        ),
      "field-unripe": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "unripe"),
        ),
      "field-trampled": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "trampled"),
        ),
      "field-deficit": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "deficit"),
        ),
      "field-starving": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "starving"),
        ),
      "field-flooded": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "flooded"),
        ),
      "field-restock": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "restock"),
        ),
      "field-supplied": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "supplied"),
        ),
      "field-lost": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "lost"),
        ),
      "field-replacement": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "replacement"),
        ),
      "field-screened": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "screened"),
        ),
      "field-washout": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "washout"),
        ),
      "field-drop": () =>
        withFixedGround(r, () =>
          fieldDropTrial(client, body, r, bot, owner, create),
        ),
      "field-edge": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "edge"),
        ),
      "field-climb-contact": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create, "contact"),
        ),
      "field-climb": () =>
        withFixedGround(r, () =>
          fieldClimbTrial(client, body, r, bot, owner, create),
        ),
      "field-injured": () =>
        withFixedGround(r, () =>
          fieldMealTrial(client, body, r, bot, owner, create, "injured"),
        ),
      "field-depleted": () =>
        withFixedGround(r, () =>
          fieldMealTrial(client, body, r, bot, owner, create, "depleted"),
        ),
      "field-distant": () =>
        withFixedGround(r, () =>
          fieldMealTrial(client, body, r, bot, owner, create, "distant"),
        ),
      "field-reserve": () =>
        withFixedGround(r, () =>
          fieldMealTrial(client, body, r, bot, owner, create, "starving"),
        ),
      "field-detour": () =>
        withFixedGround(r, () =>
          fieldMealTrial(client, body, r, bot, owner, create, "detour"),
        ),
      "field-contact": () =>
        withFixedGround(r, () =>
          fieldMealTrial(client, body, r, bot, owner, create, "contact"),
        ),
      "field-hurt": () =>
        withFixedGround(r, () =>
          fieldMealTrial(client, body, r, bot, owner, create, "hurt"),
        ),
      "field-meal": () =>
        withFixedGround(r, () =>
          fieldMealTrial(client, body, r, bot, owner, create),
        ),
      "recover-bone-meal": () =>
        withFixedGround(r, () =>
          recoveryCropTrial(client, body, r, bot, owner, create, "bone-meal"),
        ),
      "recover-crop": () =>
        recoveryCropTrial(client, body, r, bot, owner, create),
      "recover-work": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "work"),
      "recover-second": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "second"),
      "recover-choice": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "choice"),
      "recover-between": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "recovering"),
      "recover-furnace": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "furnace"),
      "recover-pantry": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "pantry"),
      "recover-sighting": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "sighting"),
      "recover-reserve": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "reserve"),
      recover: () => mealReturnTrial(client, body, r, bot, owner, create),
      packed: () => packedTrial(client, body, r, bot, owner, create),
      "salvage-near": () => nearbySalvageTrial(client, body, r, bot),
      salvage: () => salvageTrial(client, body, r, bot),
      burial: () => burialTrial(client, body, r, bot, owner, create),
      "burial-stack": () =>
        stackedBurialTrial(client, body, r, bot, owner, create, false),
      "burial-sealed": () =>
        stackedBurialTrial(client, body, r, bot, owner, create, true),
      lava: () => lavaTrial(client, body, r, bot, owner, create),
      "blast-bridge": () =>
        blastCoverTrial(client, body, r, bot, owner, create, true),
      "blast-cover": () => blastCoverTrial(client, body, r, bot, owner, create),
      "lava-resume": () =>
        sealedTrial(client, body, r, bot, owner, create, 89, true),
      "lava-step": () => lavaTrial(client, body, r, bot, owner, create, true),
      "timber-blast": () => timberBlastTrial(client, body, r, bot, owner),
      "timber-return": () =>
        timberReturnTrial(client, body, r, bot, owner, create),
      "wounded-return": () =>
        pursuitReturnTrial(client, body, r, bot, owner, create, "wounded"),
      "distant-return": () =>
        pursuitReturnTrial(client, body, r, bot, owner, create, "distant"),
      "golem-sweep": () => golemSweepTrial(body, r, bot, owner),
      "blast-elbow": () =>
        blastAlleyTrial(client, body, r, bot, owner, "elbow"),
      "blast-crossing": () =>
        blastAlleyTrial(client, body, r, bot, owner, true),
      "stair-contact": () => stairContactTrial(client, body, r, bot, owner),
      crossfire: () => shooterReturnTrial(client, body, r, bot, owner, true),
      "witch-return": () =>
        shooterReturnTrial(client, body, r, bot, owner, "witch"),
      "shooter-return": () => shooterReturnTrial(client, body, r, bot, owner),
      "blast-lower": () =>
        blastAlleyTrial(client, body, r, bot, owner, "lower"),
      "blast-alley": () => blastAlleyTrial(client, body, r, bot, owner),
      "blast-far": () =>
        blastBendTrial(client, body, r, bot, owner, create, true),
      "blast-step": () => blastStepTrial(body, r, bot, owner),
      "blast-pickup": () =>
        blastPickupTrial(client, body, r, bot, owner, create),
      "blast-bend": () => blastBendTrial(client, body, r, bot, owner, create),
      "blast-switch": () => blastPocketTrial(body, r, bot, owner, true),
      "blast-pocket": () => blastPocketTrial(body, r, bot, owner),
      "armored-fixed": () =>
        pursuitReturnTrial(client, body, r, bot, owner, create, "circuit"),
      "armored-return": () =>
        pursuitReturnTrial(client, body, r, bot, owner, create),
      "repair-retreat": () => contestedRepairTrial(client, body, r, bot),
      "repair-order": () => repairOrderTrial(client, body, r, bot),
      "recover-expired": () =>
        woundedPickupTrial(client, body, r, bot, "expired"),
      "recover-gear": () =>
        woundedPickupTrial(client, body, r, bot, "unrelated"),
      "recover-pickup": () => woundedPickupTrial(client, body, r, bot),
      "wet-loss": () => wetLossTrial(client, body, r, bot),
      "recover-timber": () => hungryTimberTrial(client, body, r, bot),
      "split-floor": () => localTimberTrial(client, body, r, bot, "split"),
      "timber-contact": () => localTimberTrial(client, body, r, bot, "contact"),
      "timber-reselect": () => localTimberTrial(client, body, r, bot, "miss"),
      "timber-yard": () => localTimberTrial(client, body, r, bot, "yard"),
      "timber-ring": () => localTimberTrial(client, body, r, bot, "ring"),
      "timber-circuit": () => localTimberTrial(client, body, r, bot, "circuit"),
      "relay-fuel": () => relayFuelTrial(client, body, r, bot),
      "timber-relay": () => localTimberTrial(client, body, r, bot, "relay"),
      "timber-break": () => localTimberTrial(client, body, r, bot, "early"),
      "lit-approach": () => litApproachTrial(client, body, r, bot),
      "intercept-chest": () => interruptedChestTrial(client, body, r, bot),
      "stock-floor": () => stockFloorTrial(client, body, r, bot),
      "stock-bob": () => stockFloorTrial(client, body, r, bot, true),
      "wading-store": () => wadingStoreTrial(client, body, r, bot),
      "auto-iron": () =>
        automaticIronTrial(client, body, r, bot, owner, create),
      "dry-landing": () => landingTrial(client, body, r, bot, owner),
      "relay-drop": () => workshopTrial(client, body, r, bot, owner, true),
      "shore-contact": () =>
        shoreContactTrial(client, body, r, bot, owner, create),
      "ledge-bank": async () => {
        // Full precision at the collision boundary, a rounded position,
        // and the position just after the drop was collected.
        for (const edge of [
          undefined,
          "11.774 207.062 -16.3",
          "11.5811 207.15904 -16.4189",
        ]) {
          if (
            !(await ledgeBankTrial(
              client,
              body,
              r,
              bot,
              owner,
              create,
              false,
              edge,
            ))
          )
            return false;
        }
        return true;
      },
      "ledge-shut": () =>
        ledgeBankTrial(client, body, r, bot, owner, create, true),
      "grass-bank": () => grassBankTrial(client, body, r, bot, owner, create),
      "field-exit": () => fieldExitTrial(client, body, r, bot),
      "sow-ledge": () => sowLedgeTrial(client, body, r, bot),
      "bed-exit": () => bedExitTrial(client, body, r, bot),
      "tree-posts": () => treePostsTrial(body, r, bot, checkpoint),
      "twin-doors": () => twinDoorsTrial(client, body, r, bot),
      "patrol-visit": () => visitTrial(client, body, r, bot),
      enderman: () => endermanTrial(client, body, r, bot, owner, create),
      "light-meal-push": () =>
        counterPursuitTrial(client, body, r, bot, owner, create, true),
      "counter-pursuit": () =>
        counterPursuitTrial(client, body, r, bot, owner, create),
      "counter-repeat": () =>
        chaseTrial(
          client,
          body,
          r,
          bot,
          owner,
          create,
          true,
          "husk",
          true,
          "repeat",
        ),
      "counter-distant": () =>
        chaseTrial(
          client,
          body,
          r,
          bot,
          owner,
          create,
          true,
          "husk",
          true,
          "distant",
        ),
      "pinned-miner": () => pinnedMiner(client, body, r, bot, owner, create),
      "witch-corner": () =>
        witchCornerTrial(client, body, r, bot, owner, create),
      "meal-stairs": () =>
        interruptedMealTrial(client, body, r, bot, owner, create, true),
      "meal-hit": () =>
        interruptedMealTrial(client, body, r, bot, owner, create),
      "meal-pursuit": () =>
        mealContactTrial(client, body, r, bot, owner, create, "pursuit"),
      "armored-meal": () =>
        mealContactTrial(client, body, r, bot, owner, create, true),
      "meal-contact": () =>
        mealContactTrial(client, body, r, bot, owner, create),
      "blind-resupply": () =>
        blindMealTrial(client, body, r, bot, owner, create, true),
      "blind-meal": () => blindMealTrial(client, body, r, bot, owner, create),
      wounded: () => woundedTrial(client, body, r, bot, owner, create),
      "blast-resume": async () => {
        // Include a prior harvest and a torch below the shared yard,
        // within pickup range but outside the old surface-only cleanup.
        for (const [at, item] of [
          ["-1.5 70 7.5", "wheat_seeds"],
          ["-2.5 70 10.5", "wheat"],
          ["-8.5 67 0.5", "torch"],
        ] as const)
          await expectRconSuccess(
            r,
            "summon item " +
              at +
              ' {Item:{id:"minecraft:' +
              item +
              '",count:1},Motion:[0.0d,0.0d,0.0d]}',
          );
        return chaseTrial(client, body, r, bot, owner, create, true, "creeper");
      },
      "moving-husk": async () => {
        for (let j = 0; j < 5; j++)
          await chaseTrial(
            client,
            body,
            r,
            bot,
            owner,
            create,
            true,
            "husk",
            true,
          );
        return true;
      },
      chase: () => chaseTrial(client, body, r, bot, owner, create),
      creeper: () => digContactTrial("creeper", client, body, r, bot, owner),
      "armored-ore": () => armoredOreTrial(client, body, r, bot, owner),
      husk: () => digContactTrial("husk", client, body, r, bot, owner),
    } satisfies Parameters<typeof runProbe>[1];
    return runProbe(selected, actions, async () => {
      // Only the diamond trial rebuilds its world and opens a fresh store per run.
      for (const cmd of [
        "time set 3000",
        "weather clear",
        "effect clear " + bot,
        "effect give " + bot + " instant_health 1 4 true",
        "effect give " + bot + " saturation 1 4 true",
        "experience set " + bot + " 0 levels",
        "experience set " + bot + " 0 points",
        "kill @e[type=experience_orb,x=2,y=77,z=-30,dx=8,dy=5,dz=7]",
        "kill @e[type=item,x=2,y=77,z=-30,dx=8,dy=5,dz=7]",
        "fill 2 77 -30 9 80 -24 air",
        "scoreboard players reset #diamond fixture",
      ])
        await r.command(cmd);
    });
  }
  if (selected !== undefined) {
    if (!Object.hasOwn(scenes, selected))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint(selected);
    const observed = await scenes[selected as keyof typeof scenes]();
    if (
      !Object.entries(observed).every(([k, v]) =>
        k === "stored" ? v === 16 : v === true,
      )
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    if (selected === "storage") await recoveryTrial(client, body, r, bot);
    return { selected, observed };
  }
  checkpoint("kilnRepair");
  const { kilnRepair } = await scenes.kiln();
  checkpoint("lowerRepair");
  const { lowerRepair } = await scenes.lower();
  checkpoint("rockSurvey");
  const { rockSurvey } = await scenes.rock();
  checkpoint("dryTimber");
  const { dryTimber, stumpPickup } = await scenes.timber();
  checkpoint("repairEscape");
  const { repairEscape, rainyRepair } = await scenes.repairs();
  checkpoint("stored");
  const { stored } = await scenes.storage();
  checkpoint("escapeTurn");
  const { escapeTurn } = await scenes.escape();
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  // Restore an old parent and a later material subtask while survival,
  // storage, iron and deadline-sensitive sleep compete. Use copper here:
  // reserving the iron needed by the armour test would change its contract.
  const waiting = (id: number, item: string) => ({
    id,
    title: item,
    dimension: "overworld",
    goal: "",
    priority: 50,
    intent: { kind: "supply", item, count: 12 },
    schedule: { when: "now" },
    deadline: null,
    status: "waiting",
    next: 0,
    cursor: 0,
    tries: 0,
    approved: [],
    cycles: 0,
    matched: 0,
    start: 0,
    urgent: false,
    triggered: true,
    skipped: [],
    phase:
      item +
      " が不足。保管庫・採取範囲を指定するか、代替材を使った版を保存してください",
  });
  const parent = waiting(2, "copper_ingot"),
    child = waiting(4, "raw_copper");
  const state = roomSchema.parse({
    seq: 5,
    jobs: [{ ...child, parent: parent.id }, parent],
    messages: [child, parent].map((j) => ({
      id: j.id + 1,
      job: j.id,
      at: Date.now() - 1200000,
      from: "system",
      thread: null,
      topic: "question",
      text: j.title + " ・ " + j.phase,
      important: true,
      read: false,
      resolved: false,
      approval: null,
      proposal: null,
      version: null,
    })),
    landmarks: { home: { x: -2, y: 70, z: 3 } },
    zones: [
      {
        kind: "protect",
        id: 1,
        dimension: "overworld",
        a: { x: 7, y: 67, z: -3 },
        b: { x: 8, y: 71, z: -3 },
      },
    ],
  });
  store.writeRoom(state);
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  checkpoint("homestead");
  const stats: OrdealResult = {
    kilnRepair,
    lowerRepair,
    rockSurvey,
    rainyRepair,
    stumpPickup,
    repairEscape,
    dryTimber,
    escapeTurn,
    stored,
    fixed: 0,
    structure: false,
    intact: false,
    found: 0,
    acquired: 0,
    crafted: false,
    departureBeforeRest: 0,
    worn: 0,
    emptyVisits: 0,
    beforeRestVisits: 0,
    torchLight: 0,
    failures: 0,
    rested: false,
    woke: false,
    dusk: false,
    coveredThreats: 0,
    steps: 0,
    peakDistance: 0,
    recent: [],
    pending: 0,
  };
  publish(stats);
  const life = { uninterrupted: true };
  const off = body.onEvent((event) => {
    if (
      event.type === "bot_death" ||
      event.type === "bot_respawn" ||
      event.type === "disconnected"
    )
      life.uninterrupted = false;
  });
  const score = async (condition: string) => {
    await r.command("scoreboard players set #ok fixture 0");
    await r.command(
      "execute " + condition + " run scoreboard players set #ok fixture 1",
    );
    return (await readScore(r, "#ok", "fixture")) === 1;
  };
  try {
    // Two gaps in one road. Each has at least two intact bricks at each
    // end. Build it only after the other scenes so their resource and
    // movement choices cannot be influenced by these repairs.
    const paving = [-4, -3, -2, -1, 0, 3, 4, 5, 6];
    const ends = [-6, -5, 1, 2, 7, 8]
      .map((x) => `if block ${x} 69 -10 stone_bricks`)
      .join(" ");
    const crater = Array.from({ length: 9 }, (_, i) => ({
      x: 4 + (i % 3),
      y: 69,
      z: 1 + Math.floor(i / 3),
    }));
    crater.push({ x: 5, y: 68, z: 2 });
    const untouched = crater
      .map(({ x, y, z }) => `if block ${x} ${y} ${z} air`)
      .join(" ");
    await r.command("fill -6 69 -10 8 69 -10 stone_bricks");
    await r.command("fill -4 69 -10 0 69 -10 air");
    await r.command("fill 3 69 -10 6 69 -10 air");
    const gaps = paving.map((x) => `if block ${x} 69 -10 air`).join(" ");
    checkpoint("homestead-road");
    if (!(await score(`${ends} ${gaps} ${untouched}`)))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Match surviving tools/food. No armour, ores, fuel, repair stock or resistance.
    for (const item of [
      "iron_pickaxe",
      "iron_sword",
      "stone_axe",
      "bread 4",
      "torch 8",
    ])
      await expectRconSuccess(r, "give " + bot + " " + item);
    await r.command("time set 11800");
    for (let i = 0; i < 50 && client.survey.context().tick < 11800; i++)
      await delay(100);
    await delay(800);
    let start = Date.now();
    const s = client.survey;
    stats.coveredThreats = s
      .live()
      .entities.filter((e) => e.name === "pillager").length;
    checkpoint("homestead-shelter");
    if (
      s.context().tick < 11800 ||
      s.context().tick >= 12541 ||
      s.beds().filter((b) => b.indoor && !b.unsafe).length < 2 ||
      stats.coveredThreats < 2 ||
      s.blockLight({ x: -2, y: 70, z: -4 }) !== 14 ||
      s.blockLight({ x: 3, y: 70, z: 2 }) !== 14 ||
      !(await score(
        "if block 5 68 2 air if block 5 70 4 air if block -2 70 3 chest",
      ))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // The far vein can be visible from home. Only actual mining there
    // counts below. Hidden ore is tested separately in rockTrial.
    const problem = homesteadOreProblem(
      s.context().stock.raw_iron ?? 0,
      s.ironSites().filter((p) => s.block(p) === "iron_ore"),
    );
    if (problem) {
      checkpoint(problem);
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    checkpoint("homestead-dark-ground");
    // Mark originally dark walking surfaces independently of the planner.
    const dark = new Set<string>();
    for (let x = -30; x <= 26; x++)
      for (let z = -25; z <= 31; z++)
        for (let y = 66; y <= 74; y++) {
          const p = { x, y, z };
          if (
            s.block(p) === "air" &&
            s.blockLight(p) === 0 &&
            /^(grass_block|dirt)$/u.test(s.block({ x, y: y - 1, z }) ?? "")
          )
            dark.add(key(p));
        }
    if (!dark.size) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const placed = observeRouteTorches(room, s.context().dimension);
    const evening = s.context().day;
    let exceeded = false;
    checkpoint("homestead-start");
    // No further changes from the test runner. Scoreboard reads are independent
    // of the bot's journal and of the stored repair list.
    await runtime.start();
    // Allow a full daylight cycle including the walk home, fuel gathering
    // and smelting for both armour and paving. Deadlocks still fail below.
    for (let k = 0; k < 720; k++) {
      await delay(1000);
      const c = s.context();
      const health = room.questionHealth;
      if (
        room.ready() ||
        room.progress()?.id !== child.id ||
        health.waiting !== 1 ||
        health.broken ||
        health.repeated ||
        health.stale !== 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      stats.dusk ||= c.tick >= 12541;
      stats.peakDistance = Math.max(
        stats.peakDistance,
        Math.floor(Math.hypot(c.position.x, c.position.z)),
      );
      if (!stats.rested)
        stats.departureBeforeRest = Math.max(
          stats.departureBeforeRest,
          stats.peakDistance,
        );
      // Retain the original failure, but distinguish it from missed sleep.
      // Observe the first night even if a dusk trip has already gone too far.
      if (!exceeded && stats.departureBeforeRest > 6) {
        exceeded = true;
        checkpoint("homestead-departure-limit");
      }
      stats.acquired = Math.max(stats.acquired, c.stock.raw_iron ?? 0);
      const pending = roomSchema.parse(store.readRoom()).repairs;
      stats.pending = pending.length;
      if (pending.some((q) => crater.some((p) => key(p) === key(q.position))))
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const end = Date.now();
      if (end <= start) continue;
      const history = store.readOutcomeHistory({
        from: new Date(start).toISOString(),
        to: new Date(end).toISOString(),
        limit: 200,
      }).records;
      if (history.length >= 200)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      start = end;
      stats.steps += history.length;
      stats.recent = stats.recent
        .concat(
          history.map(
            (a) =>
              a.operation.kind +
              "/" +
              a.status +
              "/" +
              (a.bodyEvidence.reasonCode ?? ""),
          ),
        )
        .slice(-8);
      stats.emptyVisits += history.filter(
        (a) =>
          a.operation.kind === "open_window" &&
          a.operation.target.kind === "block" &&
          a.operation.target.position.x === -2,
      ).length;
      if (!stats.rested) stats.beforeRestVisits = stats.emptyVisits;
      if (!stats.torchLight) {
        placed.push(...directTorches(history));
        // Drain before awaiting RCON so new placements survive for the next pass.
        if (placed.length)
          stats.torchLight = await confirmDarkTorch(
            dark,
            placed.splice(0),
            ({ x, y, z }) => score(`if block ${x} ${y} ${z} torch`),
            async (p) => {
              await delay(250);
              await r.command("save-all flush", 30000);
              return savedLight(serverDirectory, p);
            },
          );
      }
      stats.failures += history.filter(
        (a) => a.operation.kind === "sleep" && a.status !== "successful",
      ).length;
      observeRest(
        stats,
        history,
        c.day === evening + 1 && c.tick < 12541,
        life.uninterrupted,
      );
      stats.crafted ||= history.some(
        (a) =>
          a.operation.kind === "craft" &&
          /^iron_(boots|helmet|chestplate|leggings)$/u.test(a.operation.item) &&
          a.status === "successful",
      );
      stats.found += history.filter(
        (a) =>
          a.operation.kind === "dig" &&
          homesteadVein(a.operation.position) &&
          a.status === "successful",
      ).length;
      if (
        k % 5 === 0 ||
        s
          .live()
          .equipment.some((n) =>
            /^iron_(?:boots|helmet|chestplate|leggings)$/u.test(n ?? ""),
          )
      ) {
        await r.command("scoreboard players set #paving fixture 0");
        for (const x of paving)
          await r.command(
            `execute if block ${x} 69 -10 stone_bricks run scoreboard players add #paving fixture 1`,
          );
        stats.fixed = await readScore(r, "#paving", "fixture");
        stats.structure = await score(
          `if block 5 70 4 cobblestone_wall ${ends}`,
        );
        stats.intact = await score(
          `${untouched} if block 7 69 -3 air if block 8 69 -3 air if block 0 70 9 wheat if block 7 69 8 water`,
        );
        stats.worn = 0;
        for (const [slot, item] of [
          ["feet", "boots"],
          ["head", "helmet"],
          ["chest", "chestplate"],
          ["legs", "leggings"],
        ])
          if (
            await score(
              `if items entity ${bot} armor.${slot} minecraft:iron_${item}`,
            )
          )
            stats.worn++;
        if (
          stats.worn &&
          stats.found >= 4 &&
          stats.acquired >= 4 &&
          stats.crafted &&
          stats.departureBeforeRest <= 6 &&
          stats.fixed === 9 &&
          stats.structure &&
          stats.intact &&
          stats.dusk &&
          stats.rested &&
          stats.woke &&
          life.uninterrupted &&
          stats.emptyVisits <= 3 &&
          stats.beforeRestVisits <= 1 &&
          stats.torchLight === 14 &&
          stats.failures <= 4 &&
          stats.peakDistance >= 30
        )
          return;
        if (process.env.COMPANION_SMOKE_PROGRESS === "1")
          process.stdout.write(
            "ordeal " +
              JSON.stringify({
                ...stats,
                tick: c.tick,
                beds: s
                  .beds()
                  .filter((b) => b.indoor && !b.unsafe && !b.occupied).length,
                water:
                  s.block({
                    x: Math.floor(c.position.x),
                    y: Math.floor(c.position.y),
                    z: Math.floor(c.position.z),
                  }) === "water",
                health: c.health,
                food: c.food,
                loc: c.position,
                stock: c.stock,
                sites: s.exposedStone().length,
                destination: history
                  .filter((h) => h.operation.kind === "move_to")
                  .map((h) =>
                    h.operation.kind === "move_to"
                      ? h.operation.position
                      : null,
                  )
                  .at(-1),
                work: roomSchema
                  .parse(store.readRoom())
                  .repairs.slice(0, 4)
                  .map((b) => [
                    b.item,
                    b.position,
                    s.safeApproach(b.position, "supply"),
                  ]),
              }) +
              "\n",
          );
      }
      if (exceeded && stats.woke) {
        checkpoint("homestead-resumed-after-departure");
        break;
      }
      if (
        !life.uninterrupted ||
        !stats.intact ||
        stats.failures > 4 ||
        stats.emptyVisits > 3 ||
        stats.beforeRestVisits > 1 ||
        (k > 110 && !stats.rested) ||
        (k > 90 && stats.peakDistance < 5 && !stats.fixed)
      )
        break;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    off();
    await runtime.shutdown();
    store.close();
  }
}
