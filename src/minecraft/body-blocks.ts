import {
  category,
  chestDisplay,
  displayNames,
  frameAt,
  frameItem,
  isFrame,
  isSign,
  wallSign,
} from "./chest-display.js";
import { placedName, isSeed } from "./planting.js";
import { observeWorksite } from "./worksite.js";
import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import { Vec3 } from "vec3";
import type { PlayerOperation } from "./player-body-schema.js";
import {
  entityEyeHeight,
  observedBurial,
  visibleOreFace,
  visibleRepairFace,
  observePlayerBody,
  type PlayerBodyObservation,
} from "./player-body-observation.js";
import {
  blockKey,
  visibleSupportFace,
  blockPosition,
  findInventoryItem,
  throwIfAborted,
  waitTicks,
  waitForAction,
  placeBlockCancellable,
  type PacketClient,
  type ActionHooks,
  type ActiveOperation,
  requireReachableBlock,
  abortError,
  type ServerBlockUpdate,
  countNamedItem,
} from "./body-action.js";

function blockAtObservation(
  observation: PlayerBodyObservation | null,
  position: { readonly x: number; readonly y: number; readonly z: number },
) {
  const key = blockKey(position);
  return observation?.perception.blocks.find(
    (block) => blockKey(block.position) === key,
  );
}

function visibleShaftFace(bot: Bot, block: Block, face: Vec3) {
  // Require the eye to be in front of the chosen side, not above the
  // support or behind it. The first ray hit must still be the support.
  const fromCenter = bot.entity.position.minus(
    block.position.offset(0.5, 0.5, 0.5),
  );
  return fromCenter.dot(face) > 0.5 && visibleSupportFace(bot, block, face);
}

async function attachDisplay(
  bot: Bot,
  op: Extract<PlayerOperation, { chestSample: string }>,
  signal: AbortSignal,
  confirm?: () => boolean,
) {
  const pos = blockPosition(op.position),
    normal = faceVector(op.face);
  const support = pos.minus(normal);
  const chest = bot.blockAt(support);
  const group = category(op.chestSample);
  const frame = isFrame(op.item);
  const clear = () => {
    const site = chestDisplay(bot, support);
    return (
      site?.face === op.face &&
      site.emptyFrame?.id === op.emptyFrameId &&
      (!site.emptyFrame || site.emptyFrame.item === op.item) &&
      support.equals(blockPosition(site.support)) &&
      (!confirm || confirm())
    );
  };
  if (!group || !(frame || isSign(op.item)) || !chest || !clear())
    throw Error("Chest display unavailable");
  if (frame) findInventoryItem(bot, op.chestSample);
  const until = async (test: () => boolean) => {
    for (let i = 0; i < 35; i++) {
      throwIfAborted(signal);
      if (test()) return;
      await waitTicks(1, signal);
    }
    throw Error("Chest display not confirmed");
  };
  if (op.emptyFrameId === undefined) {
    await waitForAction(
      bot.equip(findInventoryItem(bot, op.item), "hand"),
      signal,
    );
    const sneaking = bot.getControlState("sneak");
    let editor = false;
    const onOpen = (sign: Block | null) => {
      if (sign?.position.equals(pos)) editor = true;
    };
    if (!frame) bot.on("signOpen", onOpen);
    try {
      bot.setControlState("sneak", true);
      await waitTicks(2, signal);
      await placeBlockCancellable(
        bot,
        chest,
        normal,
        signal,
        () => bot.heldItem?.name === op.item && clear(),
      );
      if (!frame) {
        await until(
          () => editor && bot.blockAt(pos)?.name === wallSign(op.item),
        );
        const sign = bot.blockAt(pos);
        if (
          !sign ||
          sign.getSignText()[0].trim() ||
          sign.getProperties().facing !== op.face
        )
          throw Error("Sign changed");
        bot.updateSign(sign, "\n" + displayNames[group], false);
        await until(
          () =>
            bot.blockAt(pos)?.getSignText()[0].trim() === displayNames[group],
        );
        return;
      }
    } finally {
      if (!frame) bot.off("signOpen", onOpen);
      bot.setControlState("sneak", sneaking);
    }
    await until(() => frameAt(bot, pos)?.name === op.item);
  } else if (!frame) throw Error("Unexpected frame target");
  const entity = frameAt(bot, pos);
  if (
    !entity ||
    (op.emptyFrameId !== undefined && entity.id !== op.emptyFrameId)
  )
    throw Error("Frame missing");
  await waitForAction(
    bot.equip(findInventoryItem(bot, op.chestSample), "hand"),
    signal,
  );
  await waitForAction(bot.lookAt(entity.position, true), signal);
  throwIfAborted(signal);
  const ready = () =>
    frameAt(bot, pos) === entity &&
    frameItem(bot, pos) === null &&
    bot.heldItem?.name === op.chestSample &&
    bot.blockAt(support)?.name === "chest" &&
    (!confirm || confirm());
  if (!ready()) throw Error("Frame changed");
  const count = bot.heldItem?.count;
  // The compatibility bridge maps interact-at to the modern packet and
  // can drop a plain interaction. Native older servers accept the latter.
  const client = bot._client as unknown as PacketClient;
  client.write("use_entity", {
    target: entity.id,
    mouse: 2,
    x: 0,
    y: 0,
    z: 0,
    hand: 0,
    location: new Vec3(0, 0, 0),
    sneaking: false,
  });
  for (let i = 0; i < 6 && !frameItem(bot, pos); i++)
    await waitTicks(1, signal);
  throwIfAborted(signal);
  if (frameItem(bot, pos) === op.chestSample) return;
  if (ready() && count === bot.heldItem?.count)
    client.write("use_entity", {
      target: entity.id,
      mouse: 0,
      hand: 0,
      location: new Vec3(0, 0, 0),
      sneaking: false,
    });
  await until(() => frameItem(bot, pos) === op.chestSample);
}

function faceVector(
  face: NonNullable<Extract<PlayerOperation, { kind: "place" }>["face"]>,
): Vec3 {
  switch (face) {
    case "up":
      return new Vec3(0, 1, 0);
    case "down":
      return new Vec3(0, -1, 0);
    case "north":
      return new Vec3(0, 0, -1);
    case "south":
      return new Vec3(0, 0, 1);
    case "east":
      return new Vec3(1, 0, 0);
    case "west":
      return new Vec3(-1, 0, 0);
  }
}

type BlocksHooks = Pick<ActionHooks, "getBot" | "safeObserve" | "watchContact">;

export async function dispatchBlocks(
  hooks: BlocksHooks,
  bot: Bot,
  operation: Extract<
    PlayerOperation,
    { kind: "dig" | "place" | "update_sign" }
  >,
  signal: AbortSignal,
  active: ActiveOperation,
): Promise<void> {
  switch (operation.kind) {
    case "dig": {
      // A block intersecting the eye can occlude its own face. Recheck
      // actual contact after aiming, before relaxing only the view test.
      const burial = active.checks?.clearBurial;
      if (burial) {
        const obstruction = observedBurial(bot);
        if (
          !active.checks?.confirmDig ||
          !obstruction ||
          blockKey(obstruction) !== blockKey(operation.position)
        )
          throw new Error("Burial changed before digging");
      }
      const block = requireReachableBlock(
        bot,
        operation.position,
        burial ? false : "dig",
      );
      if (hooks.getBot() !== bot)
        throw new Error("Minecraft bot changed before digging");
      if (active.checks?.confirmDig) {
        const fresh = hooks.safeObserve(bot, true);
        if (!fresh || !active.checks.confirmDig(fresh, observeWorksite(bot)))
          throw new Error("Return passage changed before digging");
      }
      throwIfAborted(signal);
      const face = visibleOreFace(bot, block);
      await hooks.watchContact(
        bot,
        signal,
        active,
        active.checks?.watchDig,
        () => {
          return face ? bot.dig(block, true, face) : bot.dig(block);
        },
      );
      return;
    }
    case "place": {
      if ("chestSample" in operation) {
        await attachDisplay(
          bot,
          operation,
          signal,
          active.checks?.confirmPlacement,
        );
        return;
      }
      const item = findInventoryItem(bot, operation.item);
      const destination = blockPosition(operation.position);
      const current = bot.blockAt(destination);
      if (current === null)
        throw new Error("Target block is outside loaded world data");
      if (
        current.boundingBox !== "empty" &&
        !["water", "lava"].includes(current.name)
      )
        throw new Error(`Target position is occupied by ${current.name}`);
      await bot.equip(item, "hand");
      if (signal.aborted) throw abortError(signal);
      const repair =
        active.checks?.repairPlacement &&
        active.checks.confirmPlacement &&
        !operation.face;
      const visibleBlockKeys = repair
        ? undefined
        : new Set(
            observePlayerBody(bot, undefined, {
              closeRange: true,
            }).perception.blocks.map((candidate) =>
              blockKey(candidate.position),
            ),
          );
      const faceNormal =
        operation.face === undefined ? undefined : faceVector(operation.face);
      const choices =
        faceNormal === undefined
          ? [
              faceVector("up"),
              faceVector("north"),
              faceVector("south"),
              faceVector("east"),
              faceVector("west"),
              faceVector("down"),
            ]
          : [faceNormal];
      // The centre of the opposite wall of a shaft can be outside reach
      // while its exposed face is inside it. Require a direct ray to that
      // specific face both now and after looking, even if the block is listed.
      const shaft =
        faceNormal?.y === 0 &&
        active.checks?.confirmPlacement !== undefined &&
        [2, 3].includes(Math.floor(bot.entity.position.y) - destination.y);
      const checkFace = (block: Block, face: Vec3) =>
        repair
          ? visibleRepairFace(
              bot,
              bot.entity.position.offset(0, entityEyeHeight(bot.entity), 0),
              block.position,
              face,
            )
          : visibleShaftFace(bot, block, face);
      let reference: Block | null = null;
      let selectedFace: Vec3 | undefined;
      for (const face of choices) {
        const candidate = bot.blockAt(destination.minus(face));
        if (
          candidate !== null &&
          candidate.boundingBox === "block" &&
          (shaft || repair
            ? checkFace(candidate, face)
            : (visibleBlockKeys?.has(blockKey(candidate.position)) ||
                (isSeed(operation.item) &&
                  candidate.name === "farmland" &&
                  face.y === 1)) &&
              (bot.canSeeBlock(candidate) ||
                visibleSupportFace(bot, candidate, face)))
        ) {
          reference = candidate;
          selectedFace = face;
          break;
        }
      }
      if (reference === null || selectedFace === undefined)
        throw new Error(
          "No visible supporting block face exists next to the target",
        );
      await placeBlockCancellable(
        bot,
        reference,
        selectedFace,
        signal,
        active.checks?.confirmPlacement
          ? () =>
              active.checks?.confirmPlacement?.() === true &&
              bot.heldItem?.name === operation.item &&
              bot.blockAt(destination)?.name ===
                (active.checks.replaceLava
                  ? "lava"
                  : current.name === "cave_air"
                    ? "cave_air"
                    : "air") &&
              bot.blockAt(reference.position)?.stateId === reference.stateId &&
              (!(shaft || repair) || checkFace(reference, selectedFace))
          : undefined,
      );
      return;
    }
    case "update_sign": {
      const sign = requireReachableBlock(bot, operation.position);
      if (!sign.name.endsWith("sign"))
        throw new Error(`${sign.name} is not a sign block`);
      bot.updateSign(sign, operation.text.join("\n"), operation.back);
      await waitTicks(2, signal);
      return;
    }
  }
  operation satisfies never;
}

export function confirmBlocks(
  operation: Extract<
    PlayerOperation,
    { kind: "dig" | "place" | "update_sign" }
  >,
  before: PlayerBodyObservation,
  after: PlayerBodyObservation,
  bot: Bot,
  serverBlockUpdates: ReadonlyMap<string, ServerBlockUpdate>,
): boolean {
  switch (operation.kind) {
    case "dig": {
      const update = serverBlockUpdates.get(blockKey(operation.position));
      const observed = bot.blockAt(blockPosition(operation.position));
      return (
        update !== undefined &&
        observed?.stateId === update.stateId &&
        ["air", "cave_air", "void_air"].includes(update.name)
      );
    }
    case "place": {
      if ("chestSample" in operation) {
        const sample = operation.chestSample;
        const p = blockPosition(operation.position);
        if (
          countNamedItem(before, operation.item) -
            countNamedItem(after, operation.item) !==
          (operation.emptyFrameId === undefined ? 1 : 0)
        )
          return false;
        if (isFrame(operation.item))
          return (
            frameAt(bot, p)?.name === operation.item &&
            frameItem(bot, p) === sample &&
            countNamedItem(before, sample) - countNamedItem(after, sample) === 1
          );
        const group = category(sample);
        const sign = bot.blockAt(p);
        return (
          !!group &&
          serverBlockUpdates.get(blockKey(p))?.name ===
            wallSign(operation.item) &&
          sign?.name === wallSign(operation.item) &&
          sign.getSignText()[0].trim() === displayNames[group]
        );
      }
      const update = serverBlockUpdates.get(blockKey(operation.position));
      const observed = bot.blockAt(blockPosition(operation.position));
      const bucketBlock = placedName(operation.item);
      const expectedBlock = bot.registry.blocksByName[bucketBlock];
      return (
        update !== undefined &&
        observed?.stateId === update.stateId &&
        !["air", "cave_air", "void_air"].includes(update.name) &&
        update.name !== "unknown" &&
        expectedBlock?.name === update.name
      );
    }
    case "update_sign": {
      const block = blockAtObservation(after, operation.position);
      const oldBlock = blockAtObservation(before, operation.position);
      const actualText = block?.signText?.[operation.back ? 1 : 0];
      return (
        typeof actualText === "string" &&
        actualText === operation.text.join("\n") &&
        oldBlock?.signText?.[operation.back ? 1 : 0] !== actualText
      );
    }
  }
}
