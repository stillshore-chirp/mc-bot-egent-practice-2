import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import type { world } from "prismarine-world";
import { Vec3 } from "vec3";

const require = createRequire(import.meta.url);
const registryFor = require("prismarine-registry") as (
  version: string,
) => Bot["registry"];
const worldFor = require("prismarine-world") as (
  registry: Bot["registry"],
) => typeof world.World;
const chunkFor = require("prismarine-chunk") as (
  registry: Bot["registry"],
) => new () => world.Chunk;
const injectBlocks = require("mineflayer/lib/plugins/blocks.js") as (
  bot: Bot,
  options: { version: string },
) => void;

export function addEmptyColumn(bot: Bot, p: Vec3) {
  const x = p.x >> 4,
    z = p.z >> 4;
  // The runtime returns undefined for an unloaded column despite the declaration.
  const existing = bot.world.getColumn(x, z) as world.Chunk | undefined;
  if (existing) return;
  const Chunk = chunkFor(bot.registry);
  bot.world.setColumn(x, z, new Chunk(), false);
}

/** In-memory Java chunks and Mineflayer's own search and visibility logic. */
export function loadedWorld(radius = 1, version = "1.21.11"): Bot {
  const registry = registryFor(version);
  const { grass_block: grass, dirt, oak_log: log } = registry.blocksByName;
  if (!grass || !dirt || !log)
    throw new Error("Required fixture blocks are missing");
  const World = worldFor(registry);
  const Chunk = chunkFor(registry);
  const world = new World().sync;
  const bot = Object.assign(new EventEmitter(), {
    _client: new EventEmitter(),
    world,
    registry,
    version,
    entity: {
      id: 1,
      position: new Vec3(7.5, 64, 7.5),
      velocity: new Vec3(0, 0, 0),
      yaw: 0,
      pitch: -0.3,
      height: 1.8,
      eyeHeight: 1.62,
    },
    game: {
      dimension: "overworld",
      gameMode: "survival",
      minY: -64,
      height: 384,
    },
    time: { day: 1, timeOfDay: 5000, isDay: true },
    entities: {},
    players: {},
    username: "fixture",
    health: 20,
    food: 20,
    foodSaturation: 5,
    isSleeping: false,
    isRaining: false,
    experience: { level: 0, points: 0, progress: 0 },
    inventory: { slots: Array<null>(46).fill(null) },
    currentWindow: null,
    getEquipmentDestSlot: () => 0,
  }) as unknown as Bot;
  injectBlocks(bot, { version });
  for (let x = -radius; x <= radius; x++) {
    for (let z = -radius; z <= radius; z++) {
      world.setColumn(x, z, new Chunk(), false);
      for (let i = 0; i < 16; i++) {
        for (let j = 0; j < 16; j++) {
          const p = new Vec3(x * 16 + i, 63, z * 16 + j);
          world.setBlockStateId(p, grass.defaultState);
          world.setBlockStateId(p.offset(0, -1, 0), dirt.defaultState);
          if (i === 5 && j === 3) {
            world.setBlockStateId(p.offset(0, 2, 0), log.defaultState);
            world.setBlockStateId(p.offset(0, 1, 0), log.defaultState);
          }
        }
      }
    }
  }
  return bot;
}
