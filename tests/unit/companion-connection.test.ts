import { CompanionRuntime } from "../../src/player/runtime.js";
import { CompanionStore } from "../../src/player/store.js";
import { ControlRoom } from "../../src/control/room.js";
import { roomSchema } from "../../src/control/model.js";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import mineflayer, { type Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type {
  Move,
  Movements,
  PartiallyComputedPath,
} from "mineflayer-pathfinder";
import { describe, expect, it, vi } from "vitest";
import { Vec3 } from "vec3";
import { AppError } from "../../src/domain/errors.js";
import {
  ConnectionManager,
  type MinecraftConnectionLifecycle,
} from "../../src/minecraft/connection-manager.js";
import {
  MineflayerClient,
  oxygenFromEntityMetadata,
} from "../../src/minecraft/mineflayer-client.js";
import { NavigationMovements } from "../../src/minecraft/navigation-movements.js";

const require = createRequire(import.meta.url);
const createRegistry = require("prismarine-registry") as (
  version: string,
) => Record<string, unknown>;
const testRegistry = createRegistry("1.21.11");
const createBlock = require("prismarine-block") as (
  registry: Record<string, unknown>,
) => {
  fromProperties: (
    type: string,
    properties: Record<string, string | boolean>,
    biomeId: number,
  ) => Block;
};

function createFakeBot(
  options: {
    readonly username?: string;
    readonly version?: string;
    readonly playerLoaded?: boolean;
    readonly tickEnd?: boolean;
    readonly namedMetadata?: boolean;
    readonly lessCharsInChat?: boolean;
    readonly waitForChunks?: () => Promise<void>;
  } = {},
) {
  const client = Object.assign(new EventEmitter(), {
    state: "play",
    write: vi.fn(),
  });
  const bot = Object.assign(new EventEmitter(), {
    _client: client,
    username: options.username ?? "Companion",
    version: options.version ?? "26.3",
    entity: { id: 1, name: "player", width: 0.6, height: 1.8 },
    registry: { ...testRegistry, entitiesByName: {} },
    pathfinder: {
      goal: null as object | null,
      setMovements: vi.fn<(movements: Movements) => void>(),
    },
    inventory: new EventEmitter(),
    health: 20,
    loadPlugin: vi.fn(),
    supportFeature: vi.fn((feature: string) => {
      switch (feature) {
        case "sendsPlayerLoadedPacket":
          return options.playerLoaded ?? false;
        case "sendsClientTickEndPacket":
          return options.tickEnd ?? false;
        case "mcDataHasEntityMetadata":
          return options.namedMetadata ?? false;
        case "lessCharsInChat":
          return options.lessCharsInChat ?? false;
        default:
          return false;
      }
    }),
    waitForChunksToLoad:
      options.waitForChunks ?? vi.fn().mockResolvedValue(undefined),
    chat: vi.fn<(message: string) => void>(),
    end: vi.fn(function (this: EventEmitter, reason: string) {
      this.emit("end", reason);
    }),
  });
  return { bot, client };
}

function syntheticPathNode(point: Vec3): Move {
  return {
    x: point.x,
    y: point.y,
    z: point.z,
    remainingBlocks: 0,
    cost: 0,
    toBreak: [],
    toPlace: [],
    parkour: false,
    hash: "synthetic",
  };
}

function pathfinderDoorTop(block: Block): Vec3 {
  const point = new Vec3(0.5, 0, 0.5);
  let count = 1;
  for (const shape of block.shapes) {
    const height = shape[4];
    if (height === point.y) {
      point.x += (shape[0] + shape[3]) / 2;
      point.z += (shape[2] + shape[5]) / 2;
      count += 1;
    } else if (height > point.y) {
      count = 2;
      point.x = 0.5 + (shape[0] + shape[3]) / 2;
      point.y = height;
      point.z = 0.5 + (shape[2] + shape[5]) / 2;
    }
  }
  point.x /= count;
  point.z /= count;
  return block.position.plus(point);
}

function makeOpenDoorPathFixture(
  fakeBot: ReturnType<typeof createFakeBot>["bot"],
): { readonly result: PartiallyComputedPath; readonly node: Move } {
  const blockFactory = createBlock(testRegistry);
  const lower = blockFactory.fromProperties(
    "oak_door",
    {
      half: "lower",
      open: true,
      facing: "north",
      hinge: "left",
      powered: false,
    },
    0,
  );
  const upper = blockFactory.fromProperties(
    "oak_door",
    {
      half: "upper",
      open: true,
      facing: "north",
      hinge: "left",
      powered: false,
    },
    0,
  );
  lower.position = new Vec3(4, 64, 7);
  upper.position = lower.position.offset(0, 1, 0);
  const key = (position: Vec3): string =>
    `${Math.floor(position.x)},${Math.floor(position.y)},${Math.floor(position.z)}`;
  const blocks = new Map([
    [key(lower.position), lower],
    [key(upper.position), upper],
  ]);
  (fakeBot as unknown as Bot).blockAt = vi.fn(
    (position: Vec3) => blocks.get(key(position)) ?? null,
  );
  const node = syntheticPathNode(pathfinderDoorTop(lower));
  return {
    node,
    result: {
      status: "success",
      cost: 1,
      time: 1,
      visitedNodes: 1,
      generatedNodes: 1,
      path: [node],
    },
  };
}

function clientFor(
  username = "Companion",
  ownerUsername = "Owner",
  chatLengthLimit?: number,
) {
  return new MineflayerClient({
    bot: {
      username,
      version: "26.3",
      ...(chatLengthLimit === undefined ? {} : { chatLengthLimit }),
    },
    ownerUsername,
  });
}

function mockCreateBots(...bots: ReturnType<typeof createFakeBot>["bot"][]) {
  return vi
    .spyOn(mineflayer, "createBot")
    .mockImplementation(
      () => bots.shift() as unknown as ReturnType<typeof mineflayer.createBot>,
    );
}

function hasUnpairedSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const codeUnit = text.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (index + 1 >= text.length || next < 0xdc00 || next > 0xdfff)
        return true;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

describe("Minecraft companion connection", () => {
  it.each([true, false])(
    "records a loss before the first terrain wait resolves, never on a surviving login (dies=%s)",
    async (dies) => {
      let loaded!: () => void;
      const chunks = new Promise<void>((resolve) => {
        loaded = resolve;
      });
      const { bot, client } = createFakeBot({
        playerLoaded: true,
        waitForChunks: () => chunks,
      });
      const position = new Vec3(-4.1, 69.9, 22.7);
      Object.assign(bot.entity, { position });
      const slots = Array<null | { name: string }>(46).fill(null);
      slots[5] = { name: "iron_helmet" };
      slots[36] = { name: "raw_iron" };
      slots[37] = { name: "raw_iron" };
      slots[45] = { name: "shield" };
      Object.assign(bot.inventory, { slots });
      Object.assign(bot, {
        game: { dimension: "overworld" },
        world: Object.assign(new EventEmitter(), { getColumnAt: () => ({}) }),
      });
      const createBot = mockCreateBots(bot);
      const minecraft = clientFor();
      const store = CompanionStore.open(":memory:", { ownerUsername: "Owner" });
      const room = new ControlRoom(store, minecraft.survey, {
        consult: vi.fn(),
        status: vi.fn(),
      });
      const decide = vi.fn();
      const runtime = new CompanionRuntime({
        room,
        ownerUsername: "Owner",
        body: minecraft.createPlayerBody(),
        store,
        agent: { decide },
        say: vi.fn(),
      });
      const losses = () => roomSchema.parse(store.readRoom()).losses;
      try {
        const connecting = minecraft.connect();
        await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
        bot.emit("spawn");
        expect(minecraft.isConnected).toBe(false);
        if (dies) {
          // Paper clears the inventory before the lethal health packet.
          slots.fill(null);
          bot.health = 0;
          bot.emit("health");
          bot.emit("death");
          bot.emit("death");
          expect(losses()).toHaveLength(1);
          expect(store.latestObservedLifeMemory()).not.toBeNull();
          loaded();
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(minecraft.isConnected).toBe(false);
          client.emit("respawn");
          position.set(0.5, 70, 0.5);
          bot.health = 20;
          bot.emit("spawn");
        } else loaded();
        await connecting;
        expect(losses()).toMatchObject(
          dies
            ? [
                {
                  dimension: "overworld",
                  site: { x: -5, y: 69, z: 22 },
                  carried: ["iron_helmet", "raw_iron", "shield"],
                  failed: false,
                },
              ]
            : [],
        );
        if (dies) {
          // An immediate second death must not inherit the first loadout.
          bot.health = 0;
          bot.emit("death");
          expect(losses()).toHaveLength(2);
          expect(losses()[0]).toMatchObject({
            site: { x: 0, y: 70, z: 0 },
            carried: [],
          });
        }
        expect(runtime.status().running).toBe(false);
        expect(decide).not.toHaveBeenCalled();
      } finally {
        loaded();
        await runtime.shutdown();
        await minecraft.disconnect();
        store.close();
        createBot.mockRestore();
      }
    },
  );
  it("waits for chunk readiness, attaches the body, filters its own chat, and sends chat", async () => {
    let resolveChunks!: () => void;
    const chunks = new Promise<void>((resolve) => {
      resolveChunks = resolve;
    });
    const { bot, client: protocolClient } = createFakeBot({
      username: "CompanionLive",
      playerLoaded: true,
      waitForChunks: () => chunks,
    });
    const createBot = mockCreateBots(bot);
    const minecraft = clientFor();
    const body = minecraft.createPlayerBody() as unknown as {
      attach: (attachedBot: unknown) => void;
    };
    const attach = vi.spyOn(body, "attach");
    const chats: [string, string][] = [];
    minecraft.onChat((username, message) => chats.push([username, message]));
    const disconnected: string[] = [];
    minecraft.onDisconnected((reason) => disconnected.push(reason));

    try {
      const connecting = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
      bot.emit("spawn");
      await Promise.resolve();

      expect(minecraft.isConnected).toBe(false);
      expect(protocolClient.write).not.toHaveBeenCalledWith(
        "player_loaded",
        {},
      );

      resolveChunks();
      await connecting;

      expect(minecraft.isConnected).toBe(true);
      expect(protocolClient.write).toHaveBeenCalledWith("player_loaded", {});
      expect(attach).toHaveBeenCalledWith(bot);
      bot.emit("chat", "COMPANIONLIVE", "own echo");
      bot.emit("chat", "COMPANION", "configured identity echo");
      bot.emit("chat", "visitor", "hello");
      expect(chats).toEqual([["visitor", "hello"]]);

      await minecraft.say("こんにちは");
      expect(bot.chat).toHaveBeenCalledWith("こんにちは");

      bot.emit("end", "connection lost");
      expect(minecraft.isConnected).toBe(false);
      expect(disconnected).toEqual(["connection lost"]);
    } finally {
      createBot.mockRestore();
    }
  });

  it("sends up to 2000 characters in ordered packet-sized chunks", async () => {
    const { bot } = createFakeBot();
    const createBot = mockCreateBots(bot);
    const minecraft = clientFor();

    try {
      const connecting = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
      bot.emit("spawn");
      await connecting;

      const commandAtBoundary = `${"a".repeat(256)}/cmd${"b".repeat(1_740)}`;
      await minecraft.say(commandAtBoundary);
      let packets = bot.chat.mock.calls.map(([packet]) => packet);

      expect(packets.length).toBeGreaterThan(1);
      expect(packets.every((packet) => packet.length <= 256)).toBe(true);
      expect(packets.every((packet) => !packet.startsWith("/"))).toBe(true);
      expect(
        packets.map((packet) => packet.replaceAll("\u200B", "")).join(""),
      ).toBe(commandAtBoundary);
      expect(packets[0]).toBe("a".repeat(256));
      expect(packets[1]?.startsWith("\u200B/cmd")).toBe(true);

      bot.chat.mockClear();
      const unicodeAtBoundary = `${"a".repeat(255)}🙂${"b".repeat(1_743)}`;
      await minecraft.say(unicodeAtBoundary);
      packets = bot.chat.mock.calls.map(([packet]) => packet);

      expect(
        packets.map((packet) => packet.replaceAll("\u200B", "")).join(""),
      ).toBe(unicodeAtBoundary);
      expect(packets.every((packet) => !hasUnpairedSurrogate(packet))).toBe(
        true,
      );
      expect(packets.every((packet) => packet.length <= 256)).toBe(true);
      await expect(minecraft.say("x".repeat(2_001))).rejects.toMatchObject({
        detail: { code: "INVALID_CHAT_MESSAGE" },
      });
    } finally {
      createBot.mockRestore();
    }
  });

  it("honors smaller configured chunks and caps larger ones at the feature limit", async () => {
    const scenarios: {
      configuredLimit?: number;
      lessCharsInChat?: boolean;
      expectedLimit: number;
    }[] = [
      { configuredLimit: 100, expectedLimit: 100 },
      { configuredLimit: 512, expectedLimit: 256 },
      { lessCharsInChat: true, expectedLimit: 100 },
    ];
    for (const scenario of scenarios) {
      const { bot } = createFakeBot(
        scenario.lessCharsInChat === undefined
          ? {}
          : { lessCharsInChat: scenario.lessCharsInChat },
      );
      const createBot = mockCreateBots(bot);
      const minecraft = clientFor(
        "Companion",
        "Owner",
        scenario.configuredLimit,
      );

      try {
        const connecting = minecraft.connect();
        await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
        bot.emit("spawn");
        await connecting;

        await minecraft.say("x".repeat(300));
        const packets = bot.chat.mock.calls.map(([packet]) => packet);
        expect(
          packets.every((packet) => packet.length <= scenario.expectedLimit),
        ).toBe(true);
        expect(packets.join("")).toBe("x".repeat(300));
      } finally {
        createBot.mockRestore();
      }
    }
  });

  it("rejects an invalid configured chat chunk limit before sending", async () => {
    const { bot } = createFakeBot();
    const createBot = mockCreateBots(bot);
    const minecraft = clientFor("Companion", "Owner", 1);

    try {
      const connecting = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
      bot.emit("spawn");
      await connecting;

      await expect(minecraft.say("/command")).rejects.toMatchObject({
        detail: { code: "INVALID_CHAT_LENGTH_LIMIT" },
      });
      expect(bot.chat).not.toHaveBeenCalled();
    } finally {
      createBot.mockRestore();
    }
  });

  it("reattaches the same PlayerBody after a disconnect and respawn", async () => {
    const first = createFakeBot();
    const second = createFakeBot();
    const createBot = mockCreateBots(first.bot, second.bot);
    const minecraft = clientFor();
    const body = minecraft.createPlayerBody() as unknown as {
      attach: (attachedBot: unknown) => void;
    };
    const attach = vi.spyOn(body, "attach");
    const chats: [string, string][] = [];
    minecraft.onChat((username, message) => chats.push([username, message]));

    try {
      const firstConnection = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledTimes(1));
      first.bot.emit("spawn");
      await firstConnection;
      expect(first.bot.pathfinder.setMovements).toHaveBeenCalledOnce();
      first.bot.emit("end", "temporary disconnect");
      first.bot.emit("chat", "visitor", "late after end");

      const secondConnection = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledTimes(2));
      second.client.emit("respawn");
      expect(minecraft.isConnected).toBe(false);
      second.bot.emit("spawn");
      await secondConnection;
      expect(second.bot.pathfinder.setMovements).toHaveBeenCalledOnce();
      second.bot.emit("chat", "visitor", "current connection");
      first.bot.emit("chat", "visitor", "late from old connection");

      expect(minecraft.isConnected).toBe(true);
      expect(attach.mock.calls.map(([attachedBot]) => attachedBot)).toEqual([
        first.bot,
        second.bot,
      ]);
      expect(chats).toEqual([["visitor", "current connection"]]);
    } finally {
      createBot.mockRestore();
    }
  });

  it.each([
    [0.3, Math.fround(0.3)],
    [0.35, 0.35],
  ])(
    "respects the player collision half-width on 1.21.11 (%d)",
    async (width, expected) => {
      const { bot } = createFakeBot();
      const physics = { playerHalfWidth: width };
      Object.assign(bot, { version: "1.21.11", physics });
      const createBot = mockCreateBots(bot);
      const minecraft = clientFor();
      try {
        const connecting = minecraft.connect();
        await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
        bot.emit("spawn");
        await connecting;
        expect(physics.playerHalfWidth).toBe(expected);
      } finally {
        createBot.mockRestore();
      }
    },
  );

  it("admits a new life once its escape terrain arrives, but keeps the full wait on login and world changes", async () => {
    let loginDone!: () => void;
    let corner = true;
    const waitForChunks = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            loginDone = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const { bot, client } = createFakeBot({
      playerLoaded: true,
      waitForChunks,
    });
    const world = Object.assign(new EventEmitter(), {
      getColumnAt: (p: Vec3) => (p.x < 0 && p.z < 0 && !corner ? null : {}),
    });
    Object.assign(bot.entity, { position: new Vec3(0.5, 70, 1.5) });
    Object.assign(bot, { world, game: { dimension: "overworld" } });
    const createBot = mockCreateBots(bot);
    const minecraft = clientFor();
    try {
      const connecting = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
      bot.emit("spawn");
      expect(minecraft.isConnected).toBe(false);
      loginDone();
      await connecting;
      bot.emit("death");
      client.emit("respawn");
      corner = false;
      bot.emit("spawn");
      await Promise.resolve();
      expect(minecraft.isConnected).toBe(false);
      expect(waitForChunks).toHaveBeenCalledOnce();
      corner = true;
      world.emit("chunkColumnLoad", new Vec3(-16, 0, -16));
      await vi.waitFor(() => expect(minecraft.isConnected).toBe(true));
      expect(bot.pathfinder.setMovements).toHaveBeenCalledTimes(2);
      expect(world.listenerCount("chunkColumnLoad")).toBe(0);
      // A second death while waiting must invalidate the first life.
      bot.emit("death");
      client.emit("respawn");
      corner = false;
      bot.emit("spawn");
      expect(world.listenerCount("chunkColumnLoad")).toBe(1);
      bot.emit("death");
      expect(world.listenerCount("chunkColumnLoad")).toBe(0);
      corner = true;
      world.emit("chunkColumnLoad", new Vec3(-16, 0, -16));
      await Promise.resolve();
      expect(minecraft.isConnected).toBe(false);
      client.emit("respawn");
      bot.emit("spawn");
      await vi.waitFor(() => expect(minecraft.isConnected).toBe(true));
      expect(waitForChunks).toHaveBeenCalledOnce();
      client.emit("respawn");
      bot.emit("spawn");
      await vi.waitFor(() => expect(minecraft.isConnected).toBe(true));
      expect(waitForChunks).toHaveBeenCalledTimes(2);
    } finally {
      createBot.mockRestore();
    }
  });

  it("applies walk-only door-aware movements before each spawn is admitted", async () => {
    const { bot, client: protocolClient } = createFakeBot();
    const createBot = mockCreateBots(bot);
    const minecraft = clientFor();

    try {
      const connecting = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
      expect(bot.pathfinder.setMovements).not.toHaveBeenCalled();

      bot.emit("spawn");
      await connecting;

      const firstMovements = bot.pathfinder.setMovements.mock.calls[0]?.[0];
      expect(firstMovements).toBeInstanceOf(NavigationMovements);

      protocolClient.emit("respawn");
      expect(minecraft.isConnected).toBe(false);
      bot.emit("spawn");
      await vi.waitFor(() =>
        expect(bot.pathfinder.setMovements).toHaveBeenCalledTimes(2),
      );
      expect(bot.pathfinder.setMovements.mock.calls[1]?.[0]).toBeInstanceOf(
        NavigationMovements,
      );
      expect(bot.pathfinder.setMovements.mock.calls[1]?.[0]).not.toBe(
        firstMovements,
      );
    } finally {
      createBot.mockRestore();
    }
  });

  it("corrects an open-door path before observers with one listener per Bot", async () => {
    const first = createFakeBot();
    const second = createFakeBot();
    const createBot = mockCreateBots(first.bot, second.bot);
    const minecraft = clientFor();
    const firstPath = makeOpenDoorPathFixture(first.bot);
    const secondPath = makeOpenDoorPathFixture(second.bot);
    const firstObservedY: number[] = [];
    const secondObservedY: number[] = [];
    const observeFirst = (result: PartiallyComputedPath): void => {
      const node = result.path[0];
      if (node !== undefined) firstObservedY.push(node.y);
    };
    const observeSecond = (result: PartiallyComputedPath): void => {
      const node = result.path[0];
      if (node !== undefined) secondObservedY.push(node.y);
    };
    first.bot.on("path_update", observeFirst);
    second.bot.on("path_update", observeSecond);
    const originalY = firstPath.node.y;
    const feetY = originalY - 1;

    try {
      const firstConnection = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledTimes(1));
      expect(first.bot.listenerCount("path_update")).toBe(2);
      expect(first.bot.listeners("path_update")[0]).not.toBe(observeFirst);
      first.bot.emit("spawn");
      await firstConnection;

      // No active pathfinder goal is the owner-stop/no-dispatch boundary.
      first.bot.emit("path_update", firstPath.result);
      expect(firstObservedY).toEqual([originalY]);
      expect((first.bot as unknown as Bot).blockAt).not.toHaveBeenCalled();

      first.bot.pathfinder.goal = {};
      first.bot.emit("path_update", firstPath.result);
      expect(firstObservedY).toEqual([originalY, feetY]);
      expect((first.bot as unknown as Bot).blockAt).toHaveBeenCalledTimes(3);

      first.client.emit("respawn");
      first.bot.emit("spawn");
      await vi.waitFor(() =>
        expect(first.bot.pathfinder.setMovements).toHaveBeenCalledTimes(2),
      );
      expect(first.bot.listenerCount("path_update")).toBe(2);

      const afterRespawn = makeOpenDoorPathFixture(first.bot);
      first.bot.pathfinder.goal = {};
      first.bot.emit("path_update", afterRespawn.result);
      expect(firstObservedY.at(-1)).toBe(feetY);
      expect((first.bot as unknown as Bot).blockAt).toHaveBeenCalledTimes(3);

      first.bot.emit("end", "temporary disconnect");
      expect(first.bot.listenerCount("path_update")).toBe(1);

      const secondConnection = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledTimes(2));
      expect(second.bot.listenerCount("path_update")).toBe(2);
      second.bot.emit("spawn");
      await secondConnection;
      second.bot.pathfinder.goal = {};
      const secondFeetY = secondPath.node.y - 1;
      second.bot.emit("path_update", secondPath.result);
      expect(secondObservedY).toEqual([secondFeetY]);
      expect(second.bot.listenerCount("path_update")).toBe(2);

      second.bot.emit("end", "shutdown");
      expect(second.bot.listenerCount("path_update")).toBe(1);
    } finally {
      createBot.mockRestore();
    }
  });

  it("ignores entity metadata before Mineflayer creates the bot entity", async () => {
    const { bot, client: protocolClient } = createFakeBot();
    const createBot = mockCreateBots(bot);
    const minecraft = clientFor();

    try {
      const connecting = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
      const entity = bot.entity;
      (bot as unknown as { entity: unknown }).entity = undefined;

      expect(() =>
        protocolClient.emit("entity_metadata", {
          entityId: 1,
          metadata: [{ key: 1, value: 300 }],
        }),
      ).not.toThrow();

      (bot as unknown as { entity: unknown }).entity = entity;
      bot.emit("spawn");
      await connecting;
    } finally {
      createBot.mockRestore();
    }
  });

  it("rejects owner identity conflicts before starting Mineflayer", async () => {
    const createBot = vi.spyOn(mineflayer, "createBot");
    const minecraft = clientFor("OWNER", "owner");

    try {
      await expect(minecraft.connect()).rejects.toMatchObject({
        detail: { code: "MINECRAFT_IDENTITY_CONFLICT" },
      });
      expect(createBot).not.toHaveBeenCalled();
    } finally {
      createBot.mockRestore();
    }
  });

  it("rejects an owner identity conflict learned during login", async () => {
    const { bot } = createFakeBot({ username: "Owner" });
    const createBot = mockCreateBots(bot);
    const minecraft = clientFor("Companion", "owner");

    try {
      const connecting = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
      bot.emit("login");

      await expect(connecting).rejects.toMatchObject({
        detail: { code: "MINECRAFT_IDENTITY_CONFLICT" },
      });
      expect(bot.end).toHaveBeenCalledWith("identity conflict");
    } finally {
      createBot.mockRestore();
    }
  });

  it("keeps crafting and inventory revisions independent until close or respawn", async () => {
    const { bot, client } = createFakeBot();
    bot.supportFeature.mockImplementation((name) => name === "stateIdUsed");
    const createBot = mockCreateBots(bot);
    const minecraft = clientFor();
    try {
      const connecting = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
      bot.emit("spawn");
      await connecting;
      const click = (windowId: number, stateId: number, expected: number) => {
        const packet = Object.freeze({
          windowId,
          stateId,
          slot: 1,
          mouseButton: 1,
          mode: 0,
        });
        client.write("window_click", packet);
        expect(client.write).toHaveBeenLastCalledWith("window_click", {
          ...packet,
          stateId: expected,
        });
      };
      client.emit("window_items", { windowId: 7, stateId: 1 });
      client.emit("set_slot", { windowId: 0, stateId: 42 });
      click(7, 42, 1);
      client.emit("set_slot", { windowId: 7, stateId: 2 });
      client.emit("set_slot", { windowId: -1, stateId: 0 });
      click(7, 0, 2);
      click(7, -1, -1);
      click(0, 2, 42);
      client.write("close_window", { windowId: 7 });
      client.emit("set_slot", { windowId: 7, stateId: 3 });
      click(7, 4, 4);
      client.emit("window_items", { windowId: 7, stateId: 5 });
      click(7, 42, 5);
      client.emit("close_window", { windowId: 7 });
      click(7, 1, 1);
      client.emit("window_items", { windowId: 7, stateId: 6 });
      client.emit("respawn", {});
      click(7, 1, 1);
      click(0, 1, 1);
      await minecraft.disconnect();
    } finally {
      createBot.mockRestore();
    }
  });

  it("guards tick-end readiness and non-finite movement packets", async () => {
    const { bot, client: protocolClient } = createFakeBot({ tickEnd: true });
    const createBot = mockCreateBots(bot);
    const minecraft = clientFor();

    try {
      const connecting = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
      bot._client.state = "configuration";
      bot.emit("physicsTick");
      expect(protocolClient.write).not.toHaveBeenCalled();

      bot._client.state = "play";
      bot.emit("spawn");
      await connecting;
      protocolClient.write.mockClear();

      bot.emit("physicsTick");
      protocolClient.write("position", { x: Number.NaN, y: 2, z: 3 });
      protocolClient.write("position", { x: 1, y: 2, z: 3 });

      expect(protocolClient.write.mock.calls).toEqual([
        ["tick_end", {}],
        ["position", { x: 1, y: 2, z: 3 }],
      ]);
      await minecraft.disconnect();
      expect(bot.listenerCount("physicsTick")).toBe(0);
    } finally {
      createBot.mockRestore();
    }
  });

  it.each(["26.1", "1.21.11"])(
    "sets immediate post-respawn correction for %s",
    async (version) => {
      const { bot } = createFakeBot({ version });
      const createBot = mockCreateBots(bot);
      const minecraft = new MineflayerClient({
        bot: { username: "Companion", version },
        ownerUsername: "Owner",
      });

      try {
        const connecting = minecraft.connect();
        await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
        expect(createBot.mock.calls[0]?.[0]).toMatchObject({
          respawnPositionDelayMs: 0,
        });
        bot.emit("spawn");
        await connecting;
      } finally {
        createBot.mockRestore();
      }
    },
  );

  it("accepts oxygen metadata only from the bot's own entity", () => {
    const packet = {
      entityId: 7,
      metadata: [{ key: 4, value: 285 }],
    };
    const metadataKeys = ["", "", "", "", "air_supply"];
    expect(oxygenFromEntityMetadata(packet, 7, metadataKeys)).toBe(19);
    expect(oxygenFromEntityMetadata(packet, 8, metadataKeys)).toBeUndefined();
    expect(
      oxygenFromEntityMetadata(
        { entityId: 7, metadata: [{ key: 4, value: 400 }] },
        7,
        metadataKeys,
      ),
    ).toBeNull();
  });

  it("normalizes bounded drowning air to zero oxygen and rejects invalid bounds", () => {
    const metadataKeys = ["", "", "", "", "air_supply"];
    for (const airSupply of [-20, -19, -16, -15, -1, 0]) {
      expect(
        oxygenFromEntityMetadata(
          { entityId: 7, metadata: [{ key: 4, value: airSupply }] },
          7,
          metadataKeys,
        ),
      ).toBe(0);
    }

    expect(
      oxygenFromEntityMetadata(
        { entityId: 7, metadata: [{ key: 4, value: 300 }] },
        7,
        metadataKeys,
      ),
    ).toBe(20);
    expect(
      oxygenFromEntityMetadata(
        { entityId: 7, metadata: [{ key: 4, value: 285 }] },
        7,
        metadataKeys,
      ),
    ).toBe(19);
    for (const airSupply of [-21, 301, 400, Number.NaN, "-16"]) {
      expect(
        oxygenFromEntityMetadata(
          { entityId: 7, metadata: [{ key: 4, value: airSupply }] },
          7,
          metadataKeys,
        ),
      ).toBeNull();
    }
    expect(
      oxygenFromEntityMetadata(
        { entityId: 8, metadata: [{ key: 4, value: -16 }] },
        7,
        metadataKeys,
      ),
    ).toBeUndefined();
  });

  it("stores zero oxygen from the bot's negative air-supply packet", async () => {
    const { bot, client: protocolClient } = createFakeBot({
      namedMetadata: true,
    });
    Object.assign(bot.registry.entitiesByName, {
      player: { metadataKeys: ["", "", "", "", "air_supply"] },
    });
    const createBot = mockCreateBots(bot);
    const minecraft = clientFor();
    const clientCache = minecraft as unknown as {
      authoritativeOxygen: number | null | undefined;
    };

    try {
      const connecting = minecraft.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
      protocolClient.emit("entity_metadata", {
        entityId: 1,
        metadata: [{ key: 4, value: -16 }],
      });
      expect(clientCache.authoritativeOxygen).toBe(0);
      bot.emit("spawn");
      await connecting;
    } finally {
      createBot.mockRestore();
    }
  });

  it("retries retryable connects and reconnects after a disconnect", async () => {
    let disconnectListener: ((reason: string) => void) | undefined;
    const connect = vi
      .fn<MinecraftConnectionLifecycle["connect"]>()
      .mockRejectedValueOnce(
        new AppError({
          category: "connection",
          code: "TEMPORARY",
          message: "Temporary connection failure",
          retryable: true,
        }),
      )
      .mockResolvedValue(undefined);
    const disconnect = vi
      .fn<MinecraftConnectionLifecycle["disconnect"]>()
      .mockResolvedValue(undefined);
    const onDisconnected = vi.fn<
      MinecraftConnectionLifecycle["onDisconnected"]
    >((listener) => {
      disconnectListener = listener;
      return () => {
        disconnectListener = undefined;
      };
    });
    const lifecycle: MinecraftConnectionLifecycle = {
      connect,
      disconnect,
      onDisconnected,
    };
    const manager = new ConnectionManager(
      lifecycle,
      {
        maxAttempts: 2,
        initialDelayMs: 0,
        maxDelayMs: 0,
        multiplier: 1,
      },
      1_000,
    );

    await manager.connect();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(manager.state).toBe("connected");

    disconnectListener?.("unexpected end");
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(3));
    expect(manager.state).toBe("connected");

    await manager.shutdown();
    expect(manager.state).toBe("stopped");
    expect(disconnect).toHaveBeenCalledWith("shutdown");
  });

  it("reports disabled reconnect without starting another connection", async () => {
    let disconnectListener: ((reason: string) => void) | undefined;
    const connect = vi
      .fn<MinecraftConnectionLifecycle["connect"]>()
      .mockResolvedValue(undefined);
    const disconnect = vi
      .fn<MinecraftConnectionLifecycle["disconnect"]>()
      .mockResolvedValue(undefined);
    const onDisconnected = vi.fn<
      MinecraftConnectionLifecycle["onDisconnected"]
    >((listener) => {
      disconnectListener = listener;
      return () => {
        disconnectListener = undefined;
      };
    });
    const lifecycle: MinecraftConnectionLifecycle = {
      connect,
      disconnect,
      onDisconnected,
    };
    const manager = new ConnectionManager(
      lifecycle,
      {
        maxAttempts: 1,
        initialDelayMs: 0,
        maxDelayMs: 0,
        multiplier: 1,
      },
      1_000,
      false,
    );

    await manager.connect();
    disconnectListener?.("unexpected end");

    expect(manager.state).toBe("failed");
    expect(manager.lastReconnectFailure).toMatchObject({
      detail: { code: "RECONNECT_DISABLED" },
    });
    expect(connect).toHaveBeenCalledOnce();
    await manager.shutdown();
  });
});
