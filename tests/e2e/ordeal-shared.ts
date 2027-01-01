import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import nbt from "prismarine-nbt";
import { key, type Point } from "../../src/minecraft/survey.js";
import { ControlRoom } from "../../src/control/room.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type {
  PlayerBody,
  PlayerOperation,
} from "../../src/minecraft/player-body.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
import type { CompanionStore } from "../../src/player/store.js";
import { SmokeError } from "./server-checks.js";

export interface OrdealResult {
  kilnRepair: boolean;
  lowerRepair: boolean;
  rockSurvey: boolean;
  rainyRepair: boolean;
  repairEscape: boolean;
  stumpPickup: boolean;
  dryTimber: boolean;
  escapeTurn: boolean;
  stored: number;
  fixed: number;
  structure: boolean;
  intact: boolean;
  found: number;
  acquired: number;
  crafted: boolean;
  departureBeforeRest: number;
  worn: number;
  emptyVisits: number;
  beforeRestVisits: number;
  torchLight: number;
  failures: number;
  rested: boolean;
  woke: boolean;
  dusk: boolean;
  coveredThreats: number;
  steps: number;
  peakDistance: number;
  recent: string[];
  pending: number;
}

// Independent evidence from the disposable Paper fixture only. This fixture
// uses the default zlib region format. Do not infer brightness from block IDs.
export async function savedLight(serverDirectory: string, p: Point) {
  const x = p.x >> 4;
  const z = p.z >> 4;
  // Direct 1.21.11 and dimension-scoped Paper store the same overworld
  // under different roots. Select by directory, never by which file passes.
  const world = join(serverDirectory, "companion-fixture");
  const regions = [];
  for (const path of [
    join(world, "region"),
    join(world, "dimensions", "minecraft", "overworld", "region"),
  ]) {
    const info = await lstat(path).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return undefined;
      throw error;
    });
    if (!info) continue;
    if (!info.isDirectory()) throw new SmokeError("WORLD_FIXTURE_FAILED");
    regions.push(path);
  }
  if (regions.length !== 1 || !regions[0])
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const data = await readFile(join(regions[0], `r.${x >> 5}.${z >> 5}.mca`));
  const start = data.readUIntBE(((x & 31) + (z & 31) * 32) * 4, 3) * 4096;
  if (!start || data[start + 4] !== 2)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  const raw = data.subarray(start + 5, start + 4 + data.readUInt32BE(start));
  const chunk = nbt.simplify(nbt.parseUncompressed(inflateSync(raw))) as {
    xPos: number;
    zPos: number;
    sections: { Y: number; BlockLight?: number[] }[];
  };
  if (chunk.xPos !== x || chunk.zPos !== z)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  const section = chunk.sections.find((t) => t.Y === p.y >> 4);
  const i = ((p.y & 15) << 8) | ((p.z & 15) << 4) | (p.x & 15);
  const b = section?.BlockLight?.[i >> 1];
  return b == null ? 0 : (b >> ((i & 1) * 4)) & 15;
}

// A move can place a torch without producing a separate place outcome.
// Observe only the callback made after the client sees the placement.
// The callback alone is never evidence of the saved light level.
export function observeRouteTorches(room: ControlRoom, dimension: string) {
  const positions: Point[] = [];
  const navigation = room.navigation.bind(room);
  room.navigation = (d) => {
    const access = navigation(d);
    if (!access || d !== dimension) return access;
    return {
      ...access,
      async lit(p, current) {
        await access.lit(p, current);
        if (current()) positions.push({ x: p.x, y: p.y, z: p.z });
      },
    };
  };
  return positions;
}

export function directTorches(
  history: readonly { operation: PlayerOperation; status: string }[],
) {
  return history.flatMap(({ operation, status }) =>
    operation.kind === "place" &&
    operation.item === "torch" &&
    status === "successful"
      ? [operation.position]
      : [],
  );
}

export async function confirmDarkTorch(
  dark: ReadonlySet<string>,
  candidates: readonly Point[],
  present: (p: Point) => Promise<boolean>,
  readLight: (p: Point) => Promise<number>,
) {
  for (const p of candidates) {
    if (!dark.has(key(p)) || !(await present(p))) continue;
    const level = await readLight(p);
    if (level !== 14) throw new SmokeError("SERVER_READBACK_MISMATCH");
    return level;
  }
  return 0;
}

export function makeRoom(
  client: MineflayerClient,
  store: CompanionStore,
  world = client.survey,
) {
  return new ControlRoom(store, world, {
    consult: () => {
      throw Error("Unexpected consultation");
    },
    status: () => ({
      requests: 0,
      usageResponses: 0,
      missingUsageRequests: 0,
      errors: 0,
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      lastErrorCode: null,
    }),
  });
}

export type Create = (
  body: PlayerBody,
  owner: string,
  store: CompanionStore,
  room?: ControlRoom,
) => CompanionRuntime;

export async function executeRepairStep(
  room: ControlRoom,
  body: PlayerBody,
  dimension: string,
  step: Parameters<ControlRoom["supply"]>[0],
  scenario: string,
  opened?: (p: Point) => void,
) {
  await room.supply(
    step,
    async (op, _phase, expected, guard) => {
      // Match the production supply dispatcher: turn toward the
      // support before checking visibility and the placement guard.
      const p =
        op.kind === "place"
          ? op.position
          : op.kind === "open_window" && op.target.kind === "block"
            ? op.target.position
            : undefined;
      if (p) {
        const looked = await body.execute({
          kind: "look",
          target: {
            x: p.x + 0.5,
            y: p.y + (op.kind === "place" ? 0 : 0.5),
            z: p.z + 0.5,
          },
        });
        if (looked.status !== "successful") return null;
      }
      const result = await body.execute(
        op,
        undefined,
        false,
        op.kind === "dig" && guard
          ? { confirmDig: guard }
          : op.kind === "place" && expected === "air"
            ? {
                repairPlacement: step.op === op && "repair" in step,
                confirmPlacement: () =>
                  room.permits(op, dimension) &&
                  room.matches(op.position, "air", dimension),
              }
            : undefined,
      );
      if (result.detail?.includes("No visible supporting"))
        checkpoint(scenario + "-hidden");
      if (
        scenario === "paving" &&
        op.kind === "collect_item" &&
        result.status !== "successful"
      ) {
        const self = result.after?.self.position;
        const drop = result.after?.perception.nearbyDroppedItems?.entities.find(
          (d) => d.id === op.entityId,
        );
        checkpoint(
          "paving-drop-" + (result.itemCollectionOutcome ?? "unknown"),
        );
        if (self && drop)
          checkpoint(
            [
              "paving-gap-cm",
              Math.round(
                Math.hypot(self.x - drop.position.x, self.z - drop.position.z) *
                  100,
              ),
              Math.round(Math.abs(self.y - drop.position.y) * 100),
            ].join("-"),
          );
      }
      checkpoint(scenario + "-" + result.status);
      if (result.status !== "successful") return null;
      const after = await body.observe();
      if (
        p &&
        op.kind === "open_window" &&
        after.window?.inventoryStart === 3 &&
        !after.window.slots.slice(0, 3).some(Boolean)
      )
        opened?.(p);
      return after;
    },
    () => true,
  );
}

// Only fixed checkpoint names reach the verification output, never RCON
// replies. Keep the last one even if the aggregate has not been created.
export function checkpoint(stage: string) {
  process.stdout.write("ordeal-stage " + stage + "\n");
}
