import { workToolCopy } from "./work-tool.js";
import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import { Vec3 } from "vec3";
import {
  animalInfo,
  fleece,
  conserve,
} from "../decision/animal-conservation.js";
import type { PlayerOperation } from "./player-body-schema.js";
import type { PlayerBodyObservation } from "./player-body-observation.js";
import {
  type PacketClient,
  abortError,
  type ActionHooks,
  type ActiveOperation,
  requireReachableEntity,
  waitForAction,
  entityBodyAimPoint,
  waitForPhysicsTick,
  throwIfAborted,
  waitTicks,
  requireReachableBlock,
  blockKey,
  activateBlockCancellable,
  requireVisibleEntity,
  interactRange,
  heldItemOrNull,
  activateEntityCancellable,
  type ServerBlockUpdate,
  countNamedItem,
  blockPosition,
} from "./body-action.js";

const attackRange = 3.2;

// A grounded sword hit can also hurt an adjacent golem, even though
// the target passed the individual conservation check. Include the width
// of both bodies and a small allowance for movement on the aiming tick.
function golemInSweep(bot: Bot, target: Entity) {
  if (!bot.heldItem?.name.endsWith("_sword")) return false;
  const p = target.position;
  return Object.values(bot.entities).some(
    (other) =>
      other !== target &&
      other.name === "iron_golem" &&
      other.health !== 0 &&
      Math.abs(other.position.x - p.x) <= 2.25 &&
      Math.abs(other.position.z - p.z) <= 2.25 &&
      other.position.y < p.y + target.height + 0.25 &&
      other.position.y + other.height + 0.25 > p.y &&
      other.position.distanceTo(bot.entity.position) <= 4,
  );
}

function protectLineOfFire(bot: Bot) {
  const first = (bot as Partial<Bot>).entityAtCursor?.(48);
  if (first && animalInfo(bot, first))
    throw new Error("動物の保全 ・ 射線上の個体を保護");
}

function fishWithCancellation(
  bot: Bot,
  signal: AbortSignal,
  onCollected: (item: Entity) => void,
): Promise<void> {
  const client = bot._client as unknown as PacketClient;
  return new Promise<void>((resolve, reject) => {
    let bobberId: number | undefined;
    let bobberPosition: Vec3 | undefined;
    let hooked = false;
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      client.removeListener("spawn_entity", onSpawn);
      client.removeListener("world_particles", onParticles);
      client.removeListener("entity_destroy", onDestroy);
      bot.removeListener("playerCollect", onCollect);
      signal.removeEventListener("abort", onAbort);
      if (error === undefined) resolve();
      else reject(error);
    };
    const onSpawn = (raw: unknown): void => {
      if (typeof raw !== "object" || raw === null) return;
      const packet = raw as {
        readonly entityId?: unknown;
        readonly type?: unknown;
        readonly x?: unknown;
        readonly y?: unknown;
        readonly z?: unknown;
      };
      const fishingBobberId = bot.registry.entitiesByName.fishing_bobber?.id;
      const matches =
        fishingBobberId === undefined
          ? packet.type === 90
          : packet.type === fishingBobberId;
      if (!matches || typeof packet.entityId !== "number") return;
      bobberId = packet.entityId;
      const entity = bot.entities[bobberId];
      if (entity !== undefined) bobberPosition = entity.position.clone();
      else if (
        typeof packet.x === "number" &&
        typeof packet.y === "number" &&
        typeof packet.z === "number"
      )
        bobberPosition = new Vec3(packet.x, packet.y, packet.z);
    };
    const onParticles = (raw: unknown): void => {
      if (
        bobberId === undefined ||
        hooked ||
        typeof raw !== "object" ||
        raw === null
      )
        return;
      const packet = raw as {
        readonly particle?: { readonly type?: unknown };
        readonly particleId?: unknown;
        readonly amount?: unknown;
        readonly particles?: unknown;
        readonly x?: unknown;
        readonly z?: unknown;
      };
      const kind = packet.particle?.type;
      const expectedIds = [
        bot.registry.particlesByName.fishing?.id,
        bot.registry.particlesByName.bubble?.id,
      ].filter((id): id is number => typeof id === "number");
      const isFishingParticle =
        kind === "fishing" ||
        kind === "bubble" ||
        (typeof packet.particleId === "number" &&
          expectedIds.includes(packet.particleId));
      const amount = packet.amount ?? packet.particles;
      const position = bot.entities[bobberId]?.position ?? bobberPosition;
      if (
        !isFishingParticle ||
        amount !== 6 ||
        position === undefined ||
        typeof packet.x !== "number" ||
        typeof packet.z !== "number" ||
        position.distanceTo(new Vec3(packet.x, position.y, packet.z)) > 1.23
      )
        return;
      hooked = true;
      bobberPosition = position.clone();
      bot.activateItem();
    };
    const onDestroy = (raw: unknown): void => {
      if (bobberId === undefined || typeof raw !== "object" || raw === null)
        return;
      const packet = raw as { readonly entityIds?: readonly unknown[] };
      if (packet.entityIds?.includes(bobberId) && !hooked)
        finish(
          new Error("Fishing bobber disappeared before a bite was observed"),
        );
    };
    const onCollect = (collector: Entity, collected: Entity): void => {
      if (
        hooked &&
        collector.id === bot.entity.id &&
        collected.name === "item" &&
        bobberPosition !== undefined &&
        collected.position.distanceTo(bobberPosition) <= 6
      ) {
        onCollected(collected);
        finish();
      }
    };
    const onAbort = (): void => {
      try {
        bot.deactivateItem();
        if (bobberId !== undefined) bot.activateItem();
      } catch {
        // The server may already have removed the bobber or connection.
      }
      finish(abortError(signal));
    };

    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    client.on("spawn_entity", onSpawn);
    client.on("world_particles", onParticles);
    client.on("entity_destroy", onDestroy);
    bot.on("playerCollect", onCollect);
    signal.addEventListener("abort", onAbort, { once: true });
    bot.activateItem();
  });
}

// Mineflayer registers its once handler synchronously before activating
// the bed. Its timeout rejects without unregistering that handler.
export async function sleepOnce(bot: Bot, bed: Parameters<Bot["sleep"]>[0]) {
  const before = new Set(bot.rawListeners("sleep"));
  const attempt = bot.sleep(bed);
  const added = bot
    .rawListeners("sleep")
    .filter((fn) => !before.has(fn) && "listener" in fn);
  try {
    await attempt;
  } finally {
    if (added.length === 1 && added[0])
      bot.removeListener("sleep", added[0] as () => void);
  }
}

type ContactHooks = Pick<
  ActionHooks,
  | "boundBot"
  | "boundBotEnded"
  | "checkAnimal"
  | "getBot"
  | "hasRepeatedDamageFrom"
  | "isCurrentAction"
  | "lifeGeneration"
  | "safeObserve"
>;

export async function dispatchContact(
  hooks: ContactHooks,
  bot: Bot,
  operation: Extract<
    PlayerOperation,
    { kind: "use" | "attack" | "fish" | "sleep" | "wake" }
  >,
  signal: AbortSignal,
  active: ActiveOperation,
): Promise<void> {
  switch (operation.kind) {
    case "use": {
      if (operation.target.kind === "item") {
        const distant = active.checks?.rangedContact;
        if (distant !== undefined) {
          if (operation.target.offHand) throw new Error("Unexpected hand");
          await useAtContact(hooks, bot, distant, active, signal);
          return;
        }
        const target = active.checks?.guardAgainst;
        if (target !== undefined) {
          const enemy = requireReachableEntity(bot, target, 18);
          await waitForAction(
            bot.lookAt(entityBodyAimPoint(enemy), true),
            signal,
          );
          await waitForPhysicsTick(bot, signal);
          throwIfAborted(signal);
          if (
            !active.checks?.sameContact?.() ||
            hooks.getBot() !== bot ||
            active.startedLifeGeneration !== hooks.lifeGeneration() ||
            !hooks
              .safeObserve(bot, true)
              ?.perception.nearbyHostiles?.entities.some(
                (e) =>
                  e.id === target &&
                  !e.isPlayer &&
                  e.health !== 0 &&
                  e.distance <= 18,
              )
          )
            throw new Error("Guard contact changed");
        }
        const hand = operation.target.offHand ? "off-hand" : "hand";
        const slot = bot.getEquipmentDestSlot(hand);
        const item = bot.inventory.slots[slot];
        if (target !== undefined && item?.name !== "shield")
          throw new Error("Guard item changed");
        if (item !== null && item !== undefined)
          active.effectItemName = item.name;
        if (item && ["bow", "crossbow", "trident", "spear"].includes(item.name))
          protectLineOfFire(bot);
        const client = bot._client as unknown as PacketClient;
        const onStatus = (packet: unknown) => {
          const status = packet as {
            entityId?: number;
            entityStatus?: number;
          } | null;
          if (
            status?.entityId === bot.entity.id &&
            status.entityStatus === 29 &&
            hooks.boundBot() === bot &&
            active.startedLifeGeneration === hooks.lifeGeneration()
          )
            active.shieldBlocked = true;
        };
        if (item?.name === "shield") client.on("entity_status", onStatus);
        try {
          bot.activateItem(operation.target.offHand);
          await waitTicks(operation.target.holdTicks, signal);
        } finally {
          if (item?.name === "shield")
            client.removeListener("entity_status", onStatus);
        }
        return;
      }
      if (operation.target.kind === "block") {
        const door = active.checks?.closeDoor;
        const block = requireReachableBlock(
          bot,
          operation.target.position,
          !door,
        );
        if (door) {
          // The entrance may now be behind us. Turn towards the observed
          // block, then revalidate line of sight and state before toggling.
          if (
            blockKey(door.position) !== blockKey(block.position) ||
            !door.canClose(bot)
          )
            throw Error("Entrance is no longer safe to close");
          await activateBlockCancellable(bot, block, signal, undefined, 1, () =>
            door.canClose(bot),
          );
        } else if (active.checks?.confirmTilling) {
          // On a bridged server, using the hoe while standing can leave
          // the soil unchanged with a shield equipped. Keep both hands
          // intact and release only the posture this action requested.
          const crouch =
            bot.inventory.slots[bot.getEquipmentDestSlot("off-hand")]?.name ===
              "shield" && !bot.getControlState("sneak");
          try {
            if (crouch) {
              bot.setControlState("sneak", true);
              await waitTicks(2, signal);
            }
            await activateBlockCancellable(
              bot,
              block,
              signal,
              undefined,
              1,
              () =>
                active.checks?.confirmTilling?.() === true &&
                bot.heldItem?.name.endsWith("_hoe") === true &&
                bot.blockAt(block.position)?.name === block.name &&
                bot.blockAt(block.position.offset(0, 1, 0))?.name === "air",
            );
          } finally {
            if (crouch) bot.setControlState("sneak", false);
          }
        } else await activateBlockCancellable(bot, block, signal);
        return;
      }
      const entity = requireVisibleEntity(
        bot,
        operation.target.entityId,
        interactRange,
      );
      const heldItem = heldItemOrNull(bot);
      if (heldItem !== null) active.effectItemName = heldItem.name;
      if (active.checks?.confirmFeed) {
        const info = animalInfo(bot, entity);
        if (
          info?.age !== "adult" ||
          info.kept ||
          !heldItem ||
          !active.checks.confirmFeed(heldItem.name)
        )
          throw Error("Herd changed");
        if (heldItem.name === "shears") {
          const wool = fleece(bot, entity);
          if (!wool || wool.sheared || !entity.uuid)
            throw Error("Sheep changed");
          active.shearing = { uuid: entity.uuid, item: wool.item };
        }
        // Bridges can handle the relative hit alone. Native 1.21.11
        // separates INTERACT_AT from the ordinary main-hand interaction.
        const hit = entity.position.offset(0, entity.height * 0.55, 0);
        await waitForAction(bot.activateEntityAt(entity, hit), signal);
        await waitTicks(5, signal);
        if (active.shearing && bot.version === "1.21.11") {
          const wool = fleece(bot, entity);
          const current = animalInfo(bot, entity);
          if (
            wool?.item === active.shearing.item &&
            !wool.sheared &&
            current?.age === "adult" &&
            !current.kept &&
            entity.isValid &&
            entity.uuid === active.shearing.uuid &&
            bot.entities[entity.id] === entity &&
            heldItemOrNull(bot)?.name === "shears" &&
            active.checks.confirmFeed("shears")
          ) {
            requireVisibleEntity(bot, entity.id, interactRange);
            throwIfAborted(signal);
            const client = bot._client as unknown as PacketClient;
            client.write("use_entity", {
              target: entity.id,
              mouse: 0,
              sneaking: false,
              hand: 0,
            });
            await waitTicks(5, signal);
          }
        }
        return;
      }
      await activateEntityCancellable(bot, entity, signal);
      return;
    }
    case "attack": {
      const entity = requireReachableEntity(
        bot,
        operation.entityId,
        attackRange,
      );
      const attemptLifeGeneration = hooks.lifeGeneration();
      const attemptBotEntity = bot.entity;
      if (
        bot.entity.onGround &&
        golemInSweep(bot, entity) &&
        !bot.getControlState("jump")
      ) {
        throwIfAborted(signal);
        bot.setControlState("jump", true);
        try {
          await waitForPhysicsTick(bot, signal);
        } finally {
          bot.setControlState("jump", false);
        }
        if (
          !hooks.isCurrentAction(bot, signal, active) ||
          hooks.lifeGeneration() !== attemptLifeGeneration ||
          bot.entities[entity.id] !== entity
        )
          throw abortError(signal);
      }
      await waitForAction(bot.lookAt(entityBodyAimPoint(entity), true), signal);
      await waitForPhysicsTick(bot, signal);
      throwIfAborted(signal);
      if (
        hooks.getBot() !== bot ||
        hooks.boundBot() !== bot ||
        hooks.boundBotEnded() ||
        hooks.lifeGeneration() !== attemptLifeGeneration ||
        bot.entity !== attemptBotEntity ||
        !Number.isFinite(bot.health) ||
        bot.health <= 0
      )
        throw new Error("Minecraft bot or life changed while aiming to attack");
      if (bot.entities[entity.id] !== entity)
        throw new Error("Attack target changed while aiming");
      if (active.checks?.sameContact && !active.checks.sameContact())
        throw new Error("Contact ended before dispatch");
      // Re-evaluate the same individual after turning, on the dispatch tick.
      const target = requireVisibleEntity(
        bot,
        operation.entityId,
        attackRange,
        (view, candidate) => {
          if (!candidate.animal || hooks.hasRepeatedDamageFrom(candidate.id))
            return;
          const reason = conserve(
            view,
            candidate,
            hooks.checkAnimal()?.(entity.position, view.dimension),
          );
          if (reason) throw new Error("動物の保全 ・ " + reason);
        },
      );
      if (bot.entity.onGround && golemInSweep(bot, target))
        throw new Error("Golem inside sword sweep");
      bot.attack(target);
      await waitTicks(6, signal);
      return;
    }
    case "fish":
      {
        const rod = bot.inventory
          .items()
          .find((item) => item.name === "fishing_rod");
        if (rod === undefined)
          throw new Error("A fishing_rod is required to fish");
        if (bot.heldItem?.name !== rod.name) {
          await bot.equip(workToolCopy(rod, bot.inventory.items()), "hand");
          if (signal.aborted) throw abortError(signal);
        }
      }
      await fishWithCancellation(bot, signal, (item) => {
        const caught = item.getDroppedItem();
        if (caught !== null)
          active.fishingCollectedItem = {
            name: caught.name,
            count: caught.count,
          };
      });
      await waitTicks(4, signal);
      return;
    case "sleep": {
      if (!["overworld", "minecraft:overworld"].includes(bot.game.dimension))
        throw new Error("Sleeping is restricted to the overworld");
      const bed = requireReachableBlock(bot, operation.position);
      if (!bot.isABed(bed)) throw new Error(`${bed.name} is not a bed`);
      await sleepOnce(bot, bed);
      return;
    }
    case "wake":
      await bot.wake();
      return;
  }
  operation satisfies never;
}

export function confirmContact(
  operation: Extract<
    PlayerOperation,
    { kind: "use" | "fish" | "sleep" | "wake" }
  >,
  before: PlayerBodyObservation,
  after: PlayerBodyObservation,
  bot: Bot,
  serverBlockUpdates: ReadonlyMap<string, ServerBlockUpdate>,
  active: ActiveOperation,
): boolean {
  switch (operation.kind) {
    case "fish":
      return (
        active.fishingCollectedItem !== undefined &&
        countNamedItem(after, active.fishingCollectedItem.name) -
          countNamedItem(before, active.fishingCollectedItem.name) >=
          active.fishingCollectedItem.count
      );
    case "sleep":
      return after.self.sleeping;
    case "wake":
      return !after.self.sleeping;
    case "use":
      if (operation.target.kind === "block") {
        const key = blockKey(operation.target.position);
        const update = serverBlockUpdates.get(key);
        const oldStateId = active.targetBlockStateIdBefore;
        const observed = bot.blockAt(blockPosition(operation.target.position));
        const blockChanged =
          update !== undefined &&
          oldStateId !== undefined &&
          update.stateId !== oldStateId &&
          observed?.stateId === update.stateId;
        const openedWindow =
          after.window !== null && before.window?.id !== after.window.id;
        if (active.checks?.closeDoor)
          return blockChanged && active.checks.closeDoor.closed(bot);
        return blockChanged || openedWindow;
      }
      if (operation.target.kind === "item") {
        const itemName = active.effectItemName;
        if (itemName === "shield") {
          const slot = operation.target.offHand ? "off-hand" : "hand";
          const old = before.self.equipment[slot],
            current = after.self.equipment[slot];
          return (
            !active.botDisconnected &&
            (active.shieldBlocked === true ||
              (old?.name === "shield" &&
                current?.name === "shield" &&
                old.durability !== null &&
                current.durability !== null &&
                current.durability < old.durability))
          );
        }
        return (
          itemName !== undefined &&
          countNamedItem(after, itemName) < countNamedItem(before, itemName)
        );
      }
      if (active.shearing) {
        const sheep = bot.entities[operation.target.entityId];
        const wool = sheep && fleece(bot, sheep);
        return (
          !!sheep?.isValid &&
          sheep.uuid === active.shearing.uuid &&
          wool?.item === active.shearing.item &&
          wool.sheared
        );
      }
      return (
        JSON.stringify(before.window) !== JSON.stringify(after.window) ||
        (active.effectItemName !== undefined &&
          countNamedItem(after, active.effectItemName) <
            countNamedItem(before, active.effectItemName))
      );
  }
}

async function useAtContact(
  hooks: ContactHooks,
  bot: Bot,
  id: number,
  active: ActiveOperation,
  signal: AbortSignal,
) {
  const validate = () => {
    throwIfAborted(signal);
    if (
      !active.checks?.sameContact?.() ||
      hooks.getBot() !== bot ||
      active.startedLifeGeneration !== hooks.lifeGeneration() ||
      !(bot.health > 0) ||
      bot.heldItem?.name !== "crossbow"
    )
      throw new Error("Contact changed");
    const mob = requireReachableEntity(bot, id, 16);
    if (mob.name !== "creeper") throw new Error("Contact changed");
    return mob;
  };
  const charged = () => {
    const item = bot.heldItem as {
      componentMap?: Map<
        string,
        { data?: { projectiles?: { itemId: number }[] } }
      >;
    } | null;
    const components = item?.componentMap;
    if (!components) throw new Error("Unknown item state");
    if (!components.has("charged_projectiles")) return [];
    const projectiles = components.get("charged_projectiles")?.data
      ?.projectiles;
    if (!Array.isArray(projectiles)) throw new Error("Unknown item contents");
    return projectiles;
  };
  validate();
  if (!charged().length) {
    bot.activateItem(false);
    await waitTicks(28, signal);
    bot.deactivateItem();
    for (let i = 0; i < 8 && !charged().length; i++)
      await waitForPhysicsTick(bot, signal);
  }
  const target = validate();
  await waitForAction(bot.lookAt(entityBodyAimPoint(target), true), signal);
  await waitForPhysicsTick(bot, signal);
  const shot = charged();
  const view = hooks.safeObserve(bot, true);
  if (
    validate() !== target ||
    shot.length !== 1 ||
    !Number.isSafeInteger(shot[0]?.itemId) ||
    shot[0]?.itemId !== bot.registry.itemsByName.arrow?.id ||
    !view?.perception.nearbyHostiles?.entities.some(
      (m) =>
        m.id === id &&
        m.health !== null &&
        m.health > 0 &&
        m.name === "creeper" &&
        !m.isPlayer,
    ) ||
    Object.values(bot.entities).some(
      (m) =>
        m !== bot.entity &&
        m.type === "player" &&
        m.position.distanceTo(bot.entity.position) <= 32 &&
        (!m.username || bot.players[m.username]?.gamemode !== 3),
    )
  )
    throw new Error("No clear contact");
  requireVisibleEntity(bot, id, 16);
  protectLineOfFire(bot);
  bot.activateItem(false);
  await waitTicks(9, signal);
}
