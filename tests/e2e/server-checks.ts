import type { LocalRcon } from "./local-rcon.js";

export type SmokeCode =
  | "SERVER_INPUT_REQUIRED"
  | "SERVER_JAR_INVALID"
  | "EULA_NOT_ACCEPTED"
  | "ISOLATED_SETUP_FAILED"
  | "SERVER_START_FAILED"
  | "SERVER_READINESS_FAILED"
  | "WORLD_FIXTURE_FAILED"
  | "JOURNEY_INCOMPLETE"
  | "BRIDGE_NOT_CONFIRMED"
  | "BOT_CONNECT_FAILED"
  | "MOVE_NOT_CONFIRMED"
  | "ITEM_NOT_VISIBLE"
  | "ITEM_COLLECTION_NOT_CONFIRMED"
  | "CRAFT_NOT_CONFIRMED"
  | "SERVER_READBACK_MISMATCH"
  | "CLEANUP_FAILED"
  | "UNEXPECTED_FAILURE";

export class SmokeError extends Error {
  public constructor(public readonly code: SmokeCode) {
    super(code);
    this.name = "SmokeError";
  }
}

export async function readServerPosition(
  rcon: LocalRcon,
  botName: string,
): Promise<{ readonly x: number; readonly y: number; readonly z: number }> {
  const reply = await rcon.command(`data get entity ${botName} Pos`);
  return parseServerPosition(reply);
}

// NBT doubles near an axis may use scientific notation.
const coordinate = /(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)d?/u.source;
const positionList = new RegExp(
  String.raw`\[` +
    [coordinate, coordinate, coordinate].join(String.raw`,\s*`) +
    String.raw`\]`,
  "u",
);
export function parseServerPosition(reply: string) {
  const match = positionList.exec(reply);
  if (match === null) throw new SmokeError("SERVER_READBACK_MISMATCH");
  const position = {
    x: Number(match[1]),
    y: Number(match[2]),
    z: Number(match[3]),
  };
  if (![position.x, position.y, position.z].every(Number.isFinite))
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  return position;
}

export async function readInventoryCount(
  rcon: LocalRcon,
  botName: string,
  itemName: string,
  holder: string,
  objective: string,
): Promise<number> {
  // If execute-as finds no player, it never stores a count. Do not
  // mistake that for a measured empty inventory.
  await expectRconSuccess(
    rcon,
    `scoreboard players set ${holder} ${objective} -1`,
  );
  await rcon.command(
    `execute as ${botName} store result score ${holder} ${objective} run clear @s minecraft:${itemName} 0`,
  );
  const count = await readScore(rcon, holder, objective);
  if (count < 0 || !Number.isSafeInteger(count))
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  return count;
}

export async function readScore(
  rcon: LocalRcon,
  holder: string,
  objective: string,
): Promise<number> {
  const reply = await rcon.command(
    `scoreboard players get ${holder} ${objective}`,
  );
  const escapedHolder = escapeRegExp(holder);
  const escapedObjective = escapeRegExp(objective);
  const match = new RegExp(
    `^(?:Score ${escapedHolder} is|${escapedHolder} has) (-?\\d+)(?: \\[${escapedObjective}\\])?$`,
    "iu",
  ).exec(reply.trim());
  if (match === null) throw new SmokeError("SERVER_READBACK_MISMATCH");
  return Number(match[1]);
}

export async function expectRconSuccess(
  rcon: LocalRcon,
  command: string,
): Promise<void> {
  const reply = (await rcon.command(command)).trim();

  if (
    /^(?:Unknown command|Incorrect argument|Expected |No entity was found|Nothing changed)/iu.test(
      reply,
    )
  ) {
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
