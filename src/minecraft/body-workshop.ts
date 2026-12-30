import { craftingTableInReach } from "./crafting-table.js";
import type { Bot } from "mineflayer";
import type { PlayerOperation } from "./player-body-schema.js";
import type { PlayerBodyObservation } from "./player-body-observation.js";
import {
  type ActiveOperation,
  PlayerOperationFailure,
  requireVisibleEntity,
  interactRange,
  abortError,
  requireReachableBlock,
  findInventoryItem,
  throwIfAborted,
  countNamedItem,
  stackAt,
} from "./body-action.js";

function countNamedItemInPlayerStorage(
  observation: PlayerBodyObservation | null,
  itemName: string,
  inventoryStart: number,
  inventoryEnd: number,
): number {
  return (
    observation?.self.inventory
      .filter(
        (item) =>
          item.slot >= inventoryStart &&
          item.slot < inventoryEnd &&
          item.name === itemName,
      )
      .reduce((total, item) => total + item.count, 0) ?? 0
  );
}

function newEnchantmentObserved(
  before: PlayerBodyObservation | null,
  after: PlayerBodyObservation | null,
  itemName: string,
): boolean {
  const oldEnchantments = new Set(
    before?.self.inventory
      .filter((item) => item.name === itemName)
      .flatMap((item) =>
        item.enchantments.map((entry) => `${entry.name}:${entry.level}`),
      ) ?? [],
  );
  return (
    after?.self.inventory.some(
      (item) =>
        item.name === itemName &&
        item.enchantments.some(
          (entry) => !oldEnchantments.has(`${entry.name}:${entry.level}`),
        ),
    ) ?? false
  );
}

export async function dispatchWorkshop(
  bot: Bot,
  operation: Extract<
    PlayerOperation,
    { kind: "craft" | "trade" | "enchant" | "anvil" | "write_book" }
  >,
  signal: AbortSignal,
  active: ActiveOperation,
): Promise<void> {
  switch (operation.kind) {
    case "craft": {
      const item = bot.registry.itemsByName[operation.item];
      if (item === undefined)
        throw new PlayerOperationFailure(
          { code: "unknown_registry_item", itemName: operation.item },
          `Unknown registry item: ${operation.item}`,
        );
      const tableId = bot.registry.blocksByName.crafting_table?.id;
      const craftingTable =
        tableId === undefined ? null : craftingTableInReach(bot, tableId);
      const recipes = bot.recipesFor(
        item.id,
        null,
        operation.count,
        craftingTable ?? false,
      );
      const recipe = recipes[0];
      if (recipe === undefined)
        throw new PlayerOperationFailure(
          {
            code: "no_recipe_for_current_inventory_and_surface",
            itemName: operation.item,
          },
          `No recipe for ${operation.item} can be made from current inventory and available crafting surface`,
        );
      const repetitions = Math.ceil(operation.count / recipe.result.count);
      const craftingSurface = recipe.requiresTable ? craftingTable : undefined;
      if (craftingSurface === null)
        throw new Error("This recipe requires a reachable crafting table");
      await bot.craft(recipe, repetitions, craftingSurface);
      return;
    }
    case "trade": {
      if (bot.currentWindow !== null)
        throw new Error(
          "Close the current window before opening a villager trade",
        );
      const entity = requireVisibleEntity(
        bot,
        operation.entityId,
        interactRange,
      );
      const villager = await bot.openVillager(entity);
      if (signal.aborted) throw abortError(signal);
      const index =
        typeof operation.tradeIndex === "number"
          ? operation.tradeIndex
          : Number.parseInt(operation.tradeIndex, 10);
      const offer = villager.trades[index];
      if (Number.isInteger(index) && offer !== undefined) {
        active.expectedTrade = {
          input1Name: offer.inputItem1.name,
          input1Count:
            (offer.realPrice ?? offer.inputItem1.count) * operation.times,
          input2Name:
            offer.hasItem2 && offer.inputItem2 !== null
              ? offer.inputItem2.name
              : null,
          input2Count:
            offer.hasItem2 && offer.inputItem2 !== null
              ? offer.inputItem2.count * operation.times
              : 0,
          outputName: offer.outputItem.name,
          outputCount: offer.outputItem.count * operation.times,
        };
      }
      await bot.trade(villager, operation.tradeIndex, operation.times);
      return;
    }
    case "enchant": {
      if (bot.currentWindow !== null)
        throw new Error(
          "Close the current window before opening an enchanting table",
        );
      const block = requireReachableBlock(bot, operation.position);
      const table = await bot.openEnchantmentTable(block);
      if (signal.aborted) throw abortError(signal);
      const item = findInventoryItem(bot, operation.item);
      const lapis = findInventoryItem(bot, operation.lapisItem);
      await table.putTargetItem(item);
      throwIfAborted(signal);
      await table.putLapis(lapis);
      throwIfAborted(signal);
      await table.enchant(operation.choice);
      return;
    }
    case "anvil": {
      if (bot.currentWindow !== null)
        throw new Error("Close the current window before opening an anvil");
      const block = requireReachableBlock(bot, operation.position);
      const anvil = await bot.openAnvil(block);
      if (signal.aborted) throw abortError(signal);
      const item = findInventoryItem(bot, operation.firstItem);
      if (operation.operation === "rename")
        await anvil.rename(item, operation.name);
      else {
        const secondItem = operation.secondItem;
        if (secondItem === undefined)
          throw new Error("Combining items requires a second inventory item");
        const second = findInventoryItem(bot, secondItem);
        await anvil.combine(item, second, operation.name);
      }
      return;
    }
    case "write_book":
      await bot.writeBook(operation.slot, [...operation.pages]);
      return;
  }
  operation satisfies never;
}

export function confirmWorkshop(
  operation: Extract<
    PlayerOperation,
    { kind: "craft" | "trade" | "enchant" | "anvil" | "write_book" }
  >,
  before: PlayerBodyObservation,
  after: PlayerBodyObservation,
  bot: Bot,
  active: ActiveOperation,
): boolean {
  switch (operation.kind) {
    case "craft":
      return (
        countNamedItemInPlayerStorage(
          after,
          operation.item,
          bot.inventory.inventoryStart,
          bot.inventory.inventoryEnd,
        ) >=
        countNamedItemInPlayerStorage(
          before,
          operation.item,
          bot.inventory.inventoryStart,
          bot.inventory.inventoryEnd,
        ) +
          operation.count
      );
    case "trade": {
      const trade = active.expectedTrade;
      if (trade === undefined) return false;
      const deltas = new Map<string, number>();
      deltas.set(
        trade.outputName,
        (deltas.get(trade.outputName) ?? 0) + trade.outputCount,
      );
      deltas.set(
        trade.input1Name,
        (deltas.get(trade.input1Name) ?? 0) - trade.input1Count,
      );
      if (trade.input2Name !== null)
        deltas.set(
          trade.input2Name,
          (deltas.get(trade.input2Name) ?? 0) - trade.input2Count,
        );
      return [...deltas].every(
        ([name, expectedDelta]) =>
          countNamedItem(after, name) - countNamedItem(before, name) ===
          expectedDelta,
      );
    }
    case "enchant":
      return newEnchantmentObserved(before, after, operation.item);
    case "anvil": {
      const afterStacks = after.self.inventory.filter(
        (item) => item.name === operation.firstItem,
      );
      if (operation.operation === "rename")
        return (
          afterStacks.some((item) => item.customName === operation.name) &&
          !before.self.inventory.some(
            (item) =>
              item.name === operation.firstItem &&
              item.customName === operation.name,
          )
        );
      if (operation.name !== undefined)
        return (
          afterStacks.some((item) => item.customName === operation.name) &&
          !before.self.inventory.some(
            (item) =>
              item.name === operation.firstItem &&
              item.customName === operation.name,
          )
        );
      const oldStacks = before.self.inventory.filter(
        (item) => item.name === operation.firstItem,
      );
      return afterStacks.some(
        (item) =>
          (item.durability !== null &&
            oldStacks.some(
              (old) =>
                old.durability !== null &&
                item.durability !== null &&
                item.durability > old.durability,
            )) ||
          item.enchantments.some(
            (enchantment) =>
              !oldStacks.some((old) =>
                old.enchantments.some(
                  (oldEnchantment) =>
                    oldEnchantment.name === enchantment.name &&
                    oldEnchantment.level >= enchantment.level,
                ),
              ),
          ),
      );
    }
    case "write_book": {
      const beforePages = stackAt(before, operation.slot)?.bookPages;
      const afterPages = stackAt(after, operation.slot)?.bookPages;
      return (
        afterPages !== undefined &&
        JSON.stringify(afterPages) === JSON.stringify(operation.pages) &&
        JSON.stringify(beforePages) !== JSON.stringify(afterPages)
      );
    }
  }
}
