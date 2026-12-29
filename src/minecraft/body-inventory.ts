import { workTool, workToolCopy } from "./work-tool.js";
import { consumeHeld, edible, routineFood } from "./food.js";
import type { Bot } from "mineflayer";
import type { Item } from "prismarine-item";
import type { Window } from "prismarine-windows";
import type { PlayerOperation } from "./player-body-schema.js";
import type {
  BodyItemStack,
  PlayerBodyObservation,
} from "./player-body-observation.js";
import {
  countNamedItem,
  closeWindowWithoutWaiting,
  abortError,
  throwIfAborted,
  type ActionHooks,
  type ActiveOperation,
  waitTicks,
  findInventoryItem,
  requireReachableBlock,
  activateBlockCancellable,
  requireVisibleEntity,
  interactRange,
  activateEntityCancellable,
  waitForAction,
  stackAt,
} from "./body-action.js";
import type { FieldActionChecks } from "./player-body.js";

function activeWindow(bot: Bot): Window {
  return bot.currentWindow ?? bot.inventory;
}

function selectedItem(window: Window): Item | null {
  return window.selectedItem;
}

function countWindowItem(
  observation: PlayerBodyObservation | null,
  itemName: string,
): number {
  const window = observation?.window;
  if (window === null || window === undefined) return 0;
  return window.slots
    .slice(0, window.inventoryStart)
    .filter((item): item is BodyItemStack => item?.name === itemName)
    .reduce((total, item) => total + item.count, 0);
}

function countWindowItemInPlayerInventory(
  observation: PlayerBodyObservation | null,
  itemName: string,
): number {
  const window = observation?.window;
  if (window === null || window === undefined)
    return countNamedItem(observation, itemName);
  return window.slots
    .slice(window.inventoryStart, window.inventoryEnd)
    .filter((item) => item?.name === itemName)
    .reduce((total, item) => total + (item?.count ?? 0), 0);
}

function chooseFood(bot: Bot, requested?: string): Item {
  const candidates = bot.inventory
    .items()
    .filter(
      (item) =>
        edible(item.name) &&
        bot.registry.foodsByName[item.name] !== undefined &&
        (requested === undefined
          ? routineFood(item.name)
          : item.name === requested),
    );
  const food = candidates.sort(
    (left, right) =>
      (bot.registry.foodsByName[right.name]?.effectiveQuality ?? 0) -
      (bot.registry.foodsByName[left.name]?.effectiveQuality ?? 0),
  )[0];
  if (food === undefined)
    throw new Error(
      requested === undefined
        ? "No edible item is present in inventory"
        : `No edible ${requested} is present in inventory`,
    );
  return food;
}

function requireOpenWindow(
  bot: Bot,
  expected?: FieldActionChecks["upkeepWindow"],
): Window {
  if (bot.currentWindow === null)
    throw new Error("No block or entity window is open");
  const window = bot.currentWindow;
  if (
    expected &&
    (window.id !== expected.id ||
      window.type !== expected.type ||
      window.inventoryStart !== expected.inventoryStart ||
      window.inventoryEnd !== expected.inventoryEnd ||
      window.selectedItem != null)
  )
    throw new Error("Upkeep window changed before dispatch");
  return window;
}

function openWindowCancellable(
  bot: Bot,
  activate: (markPacketSent: () => void) => Promise<void>,
  signal: AbortSignal,
): Promise<Window> {
  return new Promise<Window>((resolve, reject) => {
    let finished = false;
    let packetSent = false;
    let abortedAfterPacket = false;
    const finish = (error?: unknown, window?: Window): void => {
      if (finished) return;
      finished = true;
      bot.removeListener("windowOpen", onOpen);
      bot.removeListener("end", onEnd);
      signal.removeEventListener("abort", onAbort);
      if (error !== undefined)
        reject(
          error instanceof Error
            ? error
            : new Error("Mineflayer window activation failed"),
        );
      else if (window !== undefined) resolve(window);
      else reject(new Error("Window opened without a Mineflayer window"));
    };
    const onOpen = (window: Window): void => {
      if (abortedAfterPacket) {
        if (bot.currentWindow === window) {
          if (!closeWindowWithoutWaiting(bot, window)) return;
        }
        finish(abortError(signal));
        return;
      }
      finish(undefined, window);
    };
    const onEnd = (): void =>
      finish(new Error("Minecraft disconnected while opening a window"));
    const onAbort = (): void => {
      if (packetSent) {
        abortedAfterPacket = true;
        return;
      }
      finish(abortError(signal));
    };
    const markPacketSent = (): void => {
      packetSent = true;
    };
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    bot.on("windowOpen", onOpen);
    bot.once("end", onEnd);
    signal.addEventListener("abort", onAbort, { once: true });
    void activate(markPacketSent).catch((error: unknown) => {
      if (!packetSent) finish(error);
    });
  });
}

async function clickWindowCancellable(
  bot: Bot,
  slot: number,
  button: number,
  mode: number,
  signal: AbortSignal,
): Promise<void> {
  await bot.clickWindow(slot, button, mode);
  if (signal.aborted) throw abortError(signal);
}

async function transferByClicks(
  bot: Bot,
  window: Window,
  itemType: number,
  metadata: number,
  count: number,
  sourceStart: number,
  sourceEnd: number,
  destinationStart: number,
  destinationEnd: number,
  signal: AbortSignal,
): Promise<void> {
  if (selectedItem(window) !== null)
    throw new Error(
      "Close or empty the carried cursor item before transferring",
    );
  const available = window.slots
    .slice(sourceStart, sourceEnd)
    .reduce(
      (sum, stack) =>
        sum +
        (stack?.type === itemType && stack.metadata === metadata
          ? stack.count
          : 0),
      0,
    );
  if (available < count)
    throw new Error("Insufficient items in the transfer source");
  const click = async (slot: number, button: number) => {
    throwIfAborted(signal);
    if (bot.currentWindow !== window)
      throw new Error("Transfer window changed");
    await clickWindowCancellable(bot, slot, button, 0, signal);
    if (bot.currentWindow !== window)
      throw new Error("Transfer window changed");
  };
  let remaining = count;
  let lastSourceSlot: number | undefined;
  while (remaining > 0) {
    if (signal.aborted) throw abortError(signal);
    let held = selectedItem(window);
    if (held?.type !== itemType || held.metadata !== metadata) {
      let source = window.findItemRange(
        sourceStart,
        sourceEnd,
        itemType,
        metadata,
        false,
        null,
      );
      if (source === null)
        throw new Error(
          "The requested item count is not available in the transfer source",
        );
      // A partial stone deposit should empty a stack when possible. With
      // 64 + 5, taking 37 from the first stack alone still uses two slots.
      if (
        sourceStart === window.inventoryStart &&
        source.name === "cobblestone" &&
        source.count > remaining
      ) {
        const small = window.slots
          .slice(sourceStart, sourceEnd)
          .find(
            (item) =>
              item?.type === itemType &&
              item.metadata === metadata &&
              item.count <= remaining,
          );
        if (small) source = small;
      }
      lastSourceSlot = source.slot;
      await click(source.slot, 0);
      held = selectedItem(window);
    }
    if (held?.type !== itemType || held.metadata !== metadata)
      throw new Error("The server did not select the requested transfer item");
    const destination = window.findItemRange(
      destinationStart,
      destinationEnd,
      itemType,
      metadata,
      true,
      null,
    );
    const destinationSlot =
      destination?.slot ??
      window.firstEmptySlotRange(destinationStart, destinationEnd);
    if (destinationSlot === null)
      throw new Error("Transfer destination is full");
    const destinationCount = destination?.count ?? 0;
    const capacity = held.stackSize - destinationCount;
    const amount = Math.min(capacity, held.count);
    if (amount <= 0)
      throw new Error("Transfer destination has no capacity for this item");
    if (amount <= remaining) {
      await click(destinationSlot, 0);
      remaining -= amount;
    } else {
      await click(destinationSlot, 1);
      remaining -= 1;
    }
  }
  if (selectedItem(window) !== null && lastSourceSlot !== undefined)
    await click(lastSourceSlot, 0);
}

async function moveSlotWithClicks(
  bot: Bot,
  sourceSlot: number,
  destinationSlot: number,
  signal: AbortSignal,
): Promise<void> {
  if (sourceSlot === destinationSlot)
    throw new Error("Source and destination slots must differ");
  const window = activeWindow(bot);
  if (
    sourceSlot >= window.slots.length ||
    destinationSlot >= window.slots.length
  )
    throw new Error("A requested slot is outside the current window");
  if (selectedItem(window) !== null)
    throw new Error(
      "Close or empty the carried cursor item before transferring",
    );
  if (window.slots[sourceSlot] === null)
    throw new Error("The requested source slot is empty");
  try {
    await clickWindowCancellable(bot, sourceSlot, 0, 0, signal);
    throwIfAborted(signal);
    await clickWindowCancellable(bot, destinationSlot, 0, 0, signal);
    throwIfAborted(signal);
    if (selectedItem(window) !== null)
      await clickWindowCancellable(bot, sourceSlot, 0, 0, signal);
  } catch (error) {
    if (selectedItem(window) !== null) {
      try {
        await bot.clickWindow(sourceSlot, 0, 0);
      } catch {
        // The window close cleanup is the fallback for an unresponsive inventory transaction.
      }
    }
    throw error;
  }
}

type InventoryHooks = Pick<
  ActionHooks,
  | "botLifeDead"
  | "boundBot"
  | "boundBotEnded"
  | "captureConsumeStatus"
  | "disconnectedSinceBind"
  | "getBot"
  | "lifeGeneration"
  | "watchContact"
>;

export async function dispatchInventory(
  hooks: InventoryHooks,
  bot: Bot,
  operation: Extract<
    PlayerOperation,
    {
      kind:
        | "equip"
        | "open_window"
        | "window_click"
        | "window_transfer"
        | "window_close"
        | "consume"
        | "toss"
        | "transfer";
    }
  >,
  signal: AbortSignal,
  active: ActiveOperation,
): Promise<void> {
  switch (operation.kind) {
    case "equip": {
      const window = bot.currentWindow;
      if (window !== null) {
        await bot.closeWindow(window);
        await waitTicks(2, signal);
        if (
          hooks.getBot() !== bot ||
          hooks.boundBot() !== bot ||
          hooks.boundBotEnded() ||
          hooks.disconnectedSinceBind() ||
          hooks.botLifeDead() ||
          !Number.isFinite(bot.health) ||
          bot.health <= 0 ||
          hooks.lifeGeneration() !== active.startedLifeGeneration
        )
          throw new Error(
            "Minecraft bot life changed while closing a window before equip",
          );
      }
      const minimum = active.checks?.minimumDurability;
      const item = findInventoryItem(bot, operation.item, minimum);
      const source =
        operation.destination === "hand" && workTool(item.name)
          ? workToolCopy(
              item,
              bot.inventory.items(),
              minimum,
              bot.heldItem?.slot,
            )
          : item;
      if (
        operation.destination === "hand" &&
        workTool(source.name) &&
        source.maxDurability &&
        Number.isFinite(source.durabilityUsed)
      )
        active.equippedToolDurability =
          source.maxDurability - source.durabilityUsed;
      await bot.equip(source, operation.destination);
      return;
    }
    case "open_window": {
      if (bot.currentWindow !== null)
        throw new Error("Close the current window before opening another one");
      if (operation.target.kind === "block") {
        const block = requireReachableBlock(bot, operation.target.position);
        await openWindowCancellable(
          bot,
          (markPacketSent) =>
            activateBlockCancellable(bot, block, signal, markPacketSent),
          signal,
        );
        return;
      }
      const entity = requireVisibleEntity(
        bot,
        operation.target.entityId,
        interactRange,
      );
      await openWindowCancellable(
        bot,
        (markPacketSent) =>
          activateEntityCancellable(bot, entity, signal, markPacketSent),
        signal,
      );
      return;
    }
    case "window_click": {
      const window = requireOpenWindow(bot);
      if (operation.slot >= window.slots.length)
        throw new Error(`Slot ${operation.slot} is outside the open window`);
      await bot.clickWindow(operation.slot, operation.button, operation.mode);
      return;
    }
    case "window_transfer": {
      const window = requireOpenWindow(bot, active.checks?.upkeepWindow);
      active.transferWindow = window;
      const registryItem = bot.registry.itemsByName[operation.item];
      if (registryItem === undefined)
        throw new Error(`Unknown registry item: ${operation.item}`);
      const sourceStart =
        operation.direction === "inventory_to_window"
          ? window.inventoryStart
          : 0;
      const sourceEnd =
        operation.direction === "inventory_to_window"
          ? window.inventoryEnd
          : window.inventoryStart;
      const sourceItem = window.slots
        .slice(sourceStart, sourceEnd)
        .find((item) => item?.type === registryItem.id);
      if (sourceItem == null)
        throw new Error(
          `${operation.item} is absent from the selected transfer source`,
        );
      // Modern clicks predict the new slots locally. The pinned Mineflayer
      // version provides the same full window refresh used for crafting.
      const client = bot as Bot & {
        _syncWindow?: (target: Window) => Promise<void>;
      };
      const refresh = bot.supportFeature("stateIdUsed");
      if (refresh && typeof client._syncWindow !== "function")
        throw new Error("Server inventory refresh is unavailable");
      if (!refresh && !bot.supportFeature("transactionPacketExists"))
        throw new Error("This protocol cannot confirm inventory transfers");
      // Furnaces do not accept fuel in the first free slot. Never click
      // their output when depositing, even if both input slots are full.
      const intoFurnace =
        operation.direction === "inventory_to_window" &&
        window.inventoryStart === 3 &&
        /^(minecraft:)?(blast_)?furnace$/u.test(String(window.type));
      const furnaceSlot = /^(?:coal|charcoal|[a-z_]+_planks)$/u.test(
        operation.item,
      )
        ? 1
        : 0;
      await transferByClicks(
        bot,
        window,
        registryItem.id,
        sourceItem.metadata,
        operation.count,
        sourceStart,
        sourceEnd,
        intoFurnace
          ? furnaceSlot
          : operation.direction === "inventory_to_window"
            ? 0
            : window.inventoryStart,
        intoFurnace
          ? furnaceSlot + 1
          : operation.direction === "inventory_to_window"
            ? window.inventoryStart
            : window.inventoryEnd,
        signal,
      );
      if (bot.currentWindow !== window) return;
      if (refresh && client._syncWindow) {
        // The first full update can belong to an intermediate click (e.g.
        // the entire source is on the cursor). Drain it, then request the
        // settled state of the same window. Never repeat the transfer.
        await waitForAction(client._syncWindow(window), signal);
        await waitTicks(2, signal);
        if (bot.currentWindow !== window) return;
        await waitForAction(client._syncWindow(window), signal);
      }
      if (bot.currentWindow === window && !signal.aborted)
        active.confirmedTransferWindow = window;
      return;
    }
    case "window_close": {
      const window = requireOpenWindow(bot, active.checks?.upkeepWindow);
      const expected = active.checks?.closeInspection;
      if (
        expected &&
        (window.id !== expected.id ||
          window.type !== expected.type ||
          window.selectedItem != null)
      )
        throw new Error("Inspected window changed before close");
      await bot.closeWindow(window);
      await waitTicks(2, signal);
      return;
    }
    case "consume": {
      const food = chooseFood(bot, operation.item);
      active.effectItemName = food.name;
      await bot.equip(food, "hand");
      if (signal.aborted) throw abortError(signal);
      active.consumeStatusCleanup = hooks.captureConsumeStatus(bot, active);
      // Mineflayer activates the item synchronously, then only waits for
      // acknowledgement. cleanupAction releases use, but that packet does
      // not settle consume(). Keep equip serialized above and detach only
      // the passive wait so a retreat can start immediately on damage.
      await hooks.watchContact(
        bot,
        signal,
        active,
        active.checks?.watchMeal,
        () => waitForAction(consumeHeld(bot, food.name), signal),
      );
      return;
    }
    case "toss": {
      const item = findInventoryItem(bot, operation.item);
      await bot.toss(item.type, item.metadata, operation.count);
      return;
    }
    case "transfer":
      await moveSlotWithClicks(
        bot,
        operation.sourceSlot,
        operation.destinationSlot,
        signal,
      );
      return;
  }
  operation satisfies never;
}

export function confirmInventory(
  operation: Extract<
    PlayerOperation,
    {
      kind:
        | "equip"
        | "open_window"
        | "window_click"
        | "window_transfer"
        | "window_close"
        | "consume"
        | "toss"
        | "transfer";
    }
  >,
  before: PlayerBodyObservation,
  after: PlayerBodyObservation,
  bot: Bot,
  active: ActiveOperation,
): boolean {
  switch (operation.kind) {
    case "equip": {
      const equipped = after.self.equipment[operation.destination];
      const minimum = active.checks?.minimumDurability;
      return (
        equipped?.name === operation.item &&
        (active.equippedToolDurability === undefined ||
          equipped.durability === active.equippedToolDurability) &&
        (minimum === undefined || (equipped.durability ?? 0) >= minimum)
      );
    }
    case "open_window":
      return after.window !== null && before.window?.id !== after.window.id;
    case "window_click": {
      const beforeSlot = before.window?.slots[operation.slot] ?? null;
      const afterSlot = after.window?.slots[operation.slot] ?? null;
      return (
        JSON.stringify(beforeSlot) !== JSON.stringify(afterSlot) ||
        JSON.stringify(before.window?.selectedItem) !==
          JSON.stringify(after.window?.selectedItem)
      );
    }
    case "window_transfer": {
      if (
        !active.confirmedTransferWindow ||
        active.confirmedTransferWindow !== bot.currentWindow ||
        before.window === null ||
        before.window.id !== after.window?.id ||
        before.window.type !== after.window.type ||
        before.window.inventoryStart !== after.window.inventoryStart ||
        before.window.inventoryEnd !== after.window.inventoryEnd ||
        before.window.selectedItem !== null ||
        after.window.selectedItem !== null
      )
        return false;
      const inventoryBefore = countWindowItemInPlayerInventory(
        before,
        operation.item,
      );
      const inventoryAfter = countWindowItemInPlayerInventory(
        after,
        operation.item,
      );
      const windowBefore = countWindowItem(before, operation.item);
      const windowAfter = countWindowItem(after, operation.item);
      return operation.direction === "inventory_to_window"
        ? inventoryBefore - inventoryAfter === operation.count &&
            windowAfter - windowBefore === operation.count
        : windowBefore - windowAfter === operation.count &&
            inventoryAfter - inventoryBefore === operation.count;
    }
    case "window_close":
      return before.window !== null && after.window === null;
    case "consume":
      if (active.effectItemName === undefined) return false;
      return (
        countNamedItem(after, active.effectItemName) <
          countNamedItem(before, active.effectItemName) &&
        ((after.self.food !== null &&
          before.self.food !== null &&
          after.self.food > before.self.food) ||
          (active.consumeStatusObserved === true &&
            active.consumeStatusLifeGeneration !== undefined))
      );
    case "toss":
      return (
        countNamedItem(after, operation.item) <=
        countNamedItem(before, operation.item) - operation.count
      );
    case "transfer": {
      const sourceBefore = stackAt(before, operation.sourceSlot);
      const sourceAfter = stackAt(after, operation.sourceSlot);
      const destinationBefore = stackAt(before, operation.destinationSlot);
      const destinationAfter = stackAt(after, operation.destinationSlot);
      if (sourceBefore === null || destinationAfter === null) return false;
      const sourceReduced =
        sourceAfter === null ||
        sourceAfter.count < sourceBefore.count ||
        sourceAfter.itemId !== sourceBefore.itemId;
      const destinationReceived =
        destinationAfter.itemId === sourceBefore.itemId &&
        (destinationBefore === null ||
          destinationAfter.count > destinationBefore.count);
      const swapped =
        destinationBefore !== null &&
        sourceAfter !== null &&
        sourceAfter.itemId === destinationBefore.itemId &&
        destinationAfter.itemId === sourceBefore.itemId;
      return sourceReduced && (destinationReceived || swapped);
    }
  }
}
