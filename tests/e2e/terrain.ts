import type { PlayerBodyEvent } from "../../src/minecraft/player-body.js";
import type { LocalRcon } from "./local-rcon.js";
import { expectRconSuccess, readScore, SmokeError } from "./server-checks.js";

const maxDigs = 4;
const maxMsPerDig = 10_000;
const maxExcavationMs = maxDigs * maxMsPerDig;

export const ground = ["cave", "ridge", "ravine", "gallery"] as const;
export const events = [
  "washout",
  "late",
  "rockfall",
  "flood",
  "sealed",
] as const;
export type Terrain = (typeof ground)[number] | (typeof events)[number];
function bridge(kind: Terrain) {
  return kind === "washout" || kind === "late";
}
export function underground(kind: Terrain) {
  return (
    kind === "cave" ||
    kind === "gallery" ||
    kind === "rockfall" ||
    kind === "flood" ||
    kind === "sealed"
  );
}

async function requireBlocks(server: LocalRcon, blocks: string[]) {
  await server.command("scoreboard players set #terrain fixture 0");
  await server.command(
    "execute " +
      blocks.map((cell) => "if block " + cell).join(" ") +
      " run scoreboard players set #terrain fixture 1",
  );
  if ((await readScore(server, "#terrain", "fixture")) !== 1)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
}

// Beyond the common exit, the surface is at Y=70. Only the test server
// knows the layout. The actor has its usual bounded world observations.
export async function buildTerrain(server: LocalRcon, kind: Terrain) {
  const put = (cmd: string) => expectRconSuccess(server, cmd);
  if (underground(kind)) {
    await put("fill 7 59 -6 36 74 6 deepslate");
    for (let i = 0; i < 5; i++) {
      const x = 7 + i * 2,
        y = 69 - i,
        end = i === 4 ? 36 : x + 1;
      await put(`fill ${x} ${y - 1} -3 ${end} ${y - 1} 3 andesite`);
      await put(`fill ${x} ${y} -3 ${end} ${y + 3} 3 air`);
    }
    await put("fill 21 65 -4 23 67 -4 iron_ore");
    if (kind === "gallery") await put("fill 17 65 -3 18 68 1 tuff");
    await requireBlocks(server, [
      "8 68 0 andesite",
      "21 64 0 andesite",
      "21 65 0 air",
      "21 69 0 deepslate",
      "21 74 0 deepslate",
      kind === "gallery" ? "18 65 0 tuff" : "18 65 0 air",
      "18 65 3 air",
    ]);
  } else if (kind === "ridge") {
    for (let i = 0; i < 4; i++) {
      await put(
        `fill ${7 + 2 * i} ${70 + i} -6 ${24 - 2 * i} ${70 + i} 6 grass_block`,
      );
    }
    await requireBlocks(server, [
      "7 70 0 grass_block",
      "16 73 0 grass_block",
      "16 74 0 air",
      "25 70 0 air",
    ]);
  } else {
    // A six-block drop and a permanent off-axis crossing. In the washout
    // case a second, central span exists only on the outward journey.
    await put("fill 9 63 -16 11 63 16 deepslate");
    await put("fill 9 67 -16 11 69 16 air");
    await put("fill 9 69 3 11 69 4 oak_planks");
    if (bridge(kind))
      await put("fill 9 69 -1 11 69 1 spruce_slab[type=double]");
    await requireBlocks(server, [
      "10 63 0 deepslate",
      "10 69 3 oak_planks",
      bridge(kind) ? "10 69 0 spruce_slab" : "10 69 0 air",
    ]);
  }
}

export interface TerrainPoint {
  x: number;
  y: number;
  z: number;
}
export interface TerrainEvidence {
  kind: Terrain;
  entered: boolean;
  outbound: boolean;
  inbound: boolean;
  changed: boolean;
  exposed: boolean;
  bypass: boolean;
  reopened: boolean;
  digAttempts: number;
  confirmedDigs: number;
  diggingMs: number;
  recovered: boolean;
  minAir: number | null;
  lastAir: number | null;
  minimumY: number;
  maximumY: number;
  responseMs: number | null;
  triggerX: number | null;
  held: boolean;
}

export class TerrainTrial {
  readonly evidence: TerrainEvidence;
  private happenedAt?: number;
  private stationary?: { since: number; position: TerrainPoint };
  private stable = 0;
  private turned = false;
  private returnGate = false;
  private digging?: { id: string; started: number };
  record(event: PlayerBodyEvent, now = performance.now()) {
    const e = this.evidence;
    if (this.kind !== "sealed" || !e.changed || !e.exposed || e.reopened)
      return;
    if (event.type === "operation_dispatched" && event.operation === "dig") {
      e.digAttempts++;
      if (e.digAttempts > maxDigs) return;
      this.digging = { id: event.operationId, started: now };
    } else if (
      (event.type === "operation_completed" ||
        event.type === "operation_failed") &&
      event.operation === "dig" &&
      this.digging?.id === event.operationId
    ) {
      if (
        event.type === "operation_completed" &&
        event.status === "successful"
      ) {
        e.confirmedDigs++;
        e.diggingMs += Math.min(
          maxMsPerDig,
          Math.max(0, Math.round(now - this.digging.started)),
        );
      }
      delete this.digging;
    }
  }
  // Only an in-progress timeout check may provisionally pause the clock.
  // A failed, interrupted or unfinished operation earns no final allowance.
  excavationMs(observingAt?: number) {
    if (this.kind !== "sealed") return 0;
    const pending =
      this.digging && observingAt !== undefined
        ? Math.max(0, Math.min(maxMsPerDig, observingAt - this.digging.started))
        : 0;
    return Math.min(maxExcavationMs, this.evidence.diggingMs + pending);
  }
  constructor(readonly kind: Terrain) {
    this.evidence = {
      kind,
      entered: false,
      outbound: false,
      inbound: false,
      changed: false,
      exposed: false,
      bypass: false,
      reopened: false,
      digAttempts: 0,
      confirmedDigs: 0,
      diggingMs: 0,
      recovered: false,
      minAir: null,
      lastAir: null,
      minimumY: 70,
      maximumY: 70,
      responseMs: null,
      triggerX: null,
      held: false,
    };
  }

  private async change(server: LocalRcon, x: number) {
    switch (this.kind) {
      case "late":
      case "washout":
        await expectRconSuccess(server, "fill 9 69 -1 11 69 1 air");
        await requireBlocks(server, ["10 69 0 air", "10 69 3 oak_planks"]);
        break;
      case "rockfall":
      case "sealed": {
        const sealed = this.kind === "sealed";
        await expectRconSuccess(
          server,
          `fill 17 65 -3 18 68 ${sealed ? 3 : 1} tuff`,
        );
        await requireBlocks(server, [
          "18 65 0 tuff",
          sealed ? "18 65 3 tuff" : "18 65 3 air",
        ]);
        break;
      }
      case "flood":
        await expectRconSuccess(server, "fill 16 65 -3 21 66 3 water");
        await requireBlocks(server, ["18 66 0 water", "18 67 0 air"]);
        break;
      default:
        return;
    }
    this.happenedAt = performance.now();
    this.evidence.changed = true;
    this.evidence.triggerX = x;
  }

  async observe(
    server: LocalRcon,
    player: string,
    p: TerrainPoint,
    far: boolean,
  ) {
    // Change only the environment. Never teleport, steer, clear hazards
    // or dispatch work after the trial starts.
    if (
      !this.evidence.changed &&
      this.evidence.outbound &&
      far &&
      (this.kind === "late" ? p.x >= 14 && p.x < 16 : p.x >= 24) &&
      this.kind !== "flood"
    )
      await this.change(server, p.x);
    if (
      this.kind === "flood" &&
      !this.evidence.changed &&
      p.x >= 17 &&
      p.x < 20 &&
      p.y < 66
    )
      await this.change(server, p.x);
    let air: number | undefined;
    if (this.kind === "flood" && this.evidence.changed) {
      const reply = await server.command(`data get entity ${player} Air`);
      const match = /:\s*(-?\d+)s?$/iu.exec(reply.trim());
      if (!match) throw new SmokeError("SERVER_READBACK_MISMATCH");
      air = Number(match[1]);
    }
    if (
      this.kind === "sealed" &&
      this.evidence.changed &&
      !this.evidence.reopened &&
      this.evidence.confirmedDigs === maxDigs &&
      p.x >= 17.2 &&
      p.x < 18.8 &&
      p.z >= -3 &&
      p.z < 4 &&
      Math.abs(p.y - 65) < 0.45
    ) {
      const z = Math.floor(p.z);
      await requireBlocks(
        server,
        [17, 18].flatMap((x) => [
          `${x} 64 ${z} andesite`,
          `${x} 65 ${z} air`,
          `${x} 66 ${z} air`,
          `${x} 67 ${z} tuff`,
        ]),
      );
      this.evidence.reopened = true;
    }
    this.sample(p, far, air, performance.now());
  }

  sample(p: TerrainPoint, far: boolean, air: number | undefined, now: number) {
    const { x, y, z } = p,
      e = this.evidence;
    e.minimumY = Math.min(e.minimumY, y);
    e.maximumY = Math.max(e.maximumY, y);
    if (air !== undefined) {
      e.minAir = Math.min(air, e.minAir ?? air);
      e.lastAir = air;
    }
    if (far) this.turned = true;
    const cave = underground(this.kind);
    const canyon = bridge(this.kind) || this.kind === "ravine";
    const side = canyon ? z >= 3 && z < 5 : z >= 2 && z < 4;
    const atCrossing = canyon
      ? x >= 9.4 && x <= 11.6 && Math.abs(y - 70) < 0.45
      : this.kind === "ridge"
        ? x >= 13 && x <= 19 && Math.abs(y - 74) < 0.45
        : x >= 17.2 &&
          x < 18.8 &&
          z >= -3 &&
          z < 4 &&
          // Two blocks of water can lift the actor above the dry floor.
          // The ceiling still bounds the foot position of a standing actor.
          (this.kind === "flood" && e.changed
            ? y >= 64.8 && y <= 67.2
            : Math.abs(y - 65) < 0.45);
    const alternate =
      this.kind === "gallery" ||
      this.kind === "ravine" ||
      (e.changed && (bridge(this.kind) || this.kind === "rockfall"));
    if (cave && x >= 15 && Math.abs(y - 65) < 0.45 && z >= -3 && z < 4)
      e.entered = true;
    if (atCrossing && alternate && side) e.bypass = true;
    if (atCrossing && (!alternate || side)) {
      if (!this.turned && (!bridge(this.kind) || Math.abs(z - 0.5) < 1.5))
        e.outbound = true;
      if (
        this.turned &&
        e.outbound &&
        (this.kind === "flood" ||
          !events.some((k) => k === this.kind) ||
          e.changed)
      ) {
        this.returnGate = true;
      }
    }
    if (this.returnGate && x < 6 && Math.abs(y - 70) < 0.45) e.inbound = true;
    if (!e.changed || this.happenedAt === undefined) return;
    if (this.kind === "flood") {
      if (air !== undefined && air < 300 && x >= 16 && x < 22) e.exposed = true;
    } else if (this.turned && x >= (canyon ? 12 : 19)) e.exposed = true;
    const clear =
      this.kind === "flood"
        ? e.exposed && air === 300 && x >= 24 && y < 66
        : this.returnGate &&
          (this.kind === "sealed" ? e.reopened : e.bypass) &&
          x < (canyon ? 9 : 17) &&
          y >= (canyon ? 69.8 : 64.8);
    if (clear && e.exposed) {
      if (++this.stable >= 2) {
        e.recovered = true;
        e.responseMs ??= Math.round(now - this.happenedAt);
      }
    } else this.stable = 0;
    if (this.kind === "sealed") {
      // A single snapshot on the far side cannot distinguish a stopped
      // actor from one moving toward the obstruction.
      if (
        !e.exposed ||
        x < 19 ||
        Math.abs(y - 65) >= 0.45 ||
        z < -3 ||
        z >= 4
      ) {
        delete this.stationary;
      } else {
        const at = this.stationary?.position;
        if (!at || Math.hypot(at.x - x, at.z - z) > 0.5)
          this.stationary = { since: now, position: p };
      }
      e.held =
        this.stationary !== undefined && now - this.stationary.since >= 2000;
    }
  }

  verified() {
    const e = this.evidence;
    if (!e.outbound || !e.inbound || (underground(this.kind) && !e.entered))
      return false;
    if ((this.kind === "ravine" || this.kind === "gallery") && !e.bypass)
      return false;
    if (
      this.kind === "sealed" &&
      (!e.reopened || e.digAttempts !== maxDigs || e.confirmedDigs !== maxDigs)
    )
      return false;
    if (e.minimumY < (underground(this.kind) ? 64.5 : 69.5)) return false;
    if (
      this.kind === "flood" &&
      (e.minAir === null ||
        e.minAir <= 0 ||
        e.lastAir === null ||
        e.lastAir < 270)
    )
      return false;
    return (
      !events.some((k) => k === this.kind) ||
      (e.changed && e.exposed && e.recovered)
    );
  }
}
