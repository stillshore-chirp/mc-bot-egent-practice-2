import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import mineflayer from "mineflayer";
import { states } from "minecraft-protocol";
import { Vec3 } from "vec3";

import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { Crossing } from "./traversal.js";
import type { JourneyEvidence } from "./journey.js";
import type { MobEvidence } from "./mob-trial.js";
import type { LocalRcon } from "./local-rcon.js";

export interface ChestReading {
  phase: "initial" | "autonomous" | "inspect" | "partial" | "settled";
  helmet: number;
  head: number;
  bread: number;
  carried: number;
  untouched: number;
}

interface Cell {
  x: number;
  y: number;
  z: number;
  name: string;
  open?: boolean;
  powered?: boolean;
  north?: boolean;
}

// Only registry names and numeric fixture data cross the recording boundary.
// Never serialize a Bot, an entity, a window, item metadata or a chat event.
export async function startRecording(
  port: number,
  rcon: LocalRcon,
  target: string,
  body: PlayerBody,
  scenario: string,
  bridge: boolean,
  stopped: () => boolean,
  chest: () => ChestReading | undefined,
  journey: () => JourneyEvidence | undefined,
  encounter: () => MobEvidence | undefined = () => undefined,
  hike?: { course: Crossing; stage: "out" | "back" | "done" },
  newLife?: () => "waiting" | "active" | "ended",
) {
  const route = hike?.course;
  const base = route ? route.start.y - 70 : 0;
  const pursuit = scenario === "pursuit-home" || scenario === "supply-contact";
  const extent = pursuit
    ? 48
    : scenario === "mob-skeleton" || scenario === "mob-stray"
      ? 32
      : 16;
  function inFixture({ x, y, z }: Vec3) {
    if (route)
      return (
        x >= route.start.x - 6 &&
        x <= route.end.x + 6 &&
        z >= Math.min(route.start.z, route.end.z) - 10 &&
        z <= Math.max(route.start.z, route.end.z) + 10 &&
        y >= route.start.y - 10 &&
        y <= Math.max(route.start.y, route.end.y) + 5
      );
    return (
      x >= -extent &&
      x < extent + 1 &&
      z >= -extent &&
      z < extent + 1 &&
      y >= 66 &&
      y <= 77
    );
  }
  const username = "View" + randomBytes(5).toString("hex");
  const viewer = mineflayer.createBot({
    host: "127.0.0.1",
    port,
    username,
    auth: "offline",
    version: "1.21.11",
    hideErrors: true,
  });
  // Mirror the movement tick boundary used by MineflayerClient on bridges.
  const finishTick = () => {
    if (viewer._client.state === states.PLAY)
      viewer._client.write("tick_end", {});
  };
  if (viewer.supportFeature("sendsClientTickEndPacket"))
    viewer.on("physicsTick", finishTick);
  let spawned = false;
  viewer.once("spawn", () => {
    spawned = true;
  });
  let ended = false;
  let failed = false;
  let file: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  let detach: (() => void) | undefined;
  const end = new Promise<void>((resolve) =>
    viewer.once("end", () => {
      ended = true;
      resolve();
    }),
  );
  viewer.on("error", () => {
    if (!failed) process.stderr.write("observer transport error\n");
    failed = true;
  });
  async function waitUntil(ready: () => boolean) {
    for (let i = 0; i < 240 && !failed && !ended; i++) {
      if (ready()) return;
      await delay(50);
    }
    throw new Error("Spectator unavailable");
  }
  function dispose() {
    clearInterval(timer);
    detach?.();
    viewer.off("physicsTick", finishTick);
    if (!ended) viewer.end();
    if (file !== undefined) closeSync(file);
  }
  try {
    await waitUntil(() => spawned);
    await rcon.command(`gamemode spectator ${username}`);
    await rcon.command(
      route
        ? `tp ${username} ${(route.start.x + route.end.x) / 2} ${route.start.y + 10} ${(route.start.z + route.end.z) / 2}`
        : pursuit
          ? `tp ${username} -13 74 0 145 28`
          : `tp ${username} 4 74 5 145 28`,
    );
    const ready = () =>
      viewer.game.gameMode === "spectator" &&
      viewer.players[target]?.entity &&
      (route
        ? [route.start, route.end].every((p) =>
            viewer.blockAt(new Vec3(p.x, p.y - 1, p.z), false),
          )
        : pursuit
          ? [-43, -32, -16, 0, 16].every((x) =>
              [-32, -16, 0, 16, 32].every(
                (z) =>
                  viewer.blockAt(new Vec3(x, 69, z), false)?.name === "stone",
              ),
            )
          : [-16, 16].every((x) =>
              [-16, 16].every((z) => viewer.blockAt(new Vec3(x, 69, z), false)),
            ));
    // A mode change may replace tracked entities before position sync.
    await delay(750);
    await waitUntil(() => Boolean(ready()));
    mkdirSync("test-results", { recursive: true });
    const path = join(
      mkdtempSync("test-results/observation-"),
      "session.ndjson",
    );
    const fd = openSync(path, "wx", 0o600);
    file = fd;
    process.stderr.write(`Observation: ${path}\n`);
    const terrain = scenario.startsWith("terrain-");
    const changes: Cell[] = [];
    const controls = new Set([
      "oak_door",
      "iron_door",
      "stone_pressure_plate",
      "stone_button",
      "lever",
      "redstone_wire",
    ]);
    function record(block: NonNullable<ReturnType<typeof viewer.blockAt>>) {
      const {
        position: { x, y, z },
        name,
      } = block;
      const cell: Cell = { x, y: y - base, z, name };
      if (controls.has(name)) {
        const props = block.getProperties();
        if (name.endsWith("_door")) {
          cell.open = String(props.open) === "true";
          cell.north = props.facing === "north";
        }
        cell.powered =
          name === "redstone_wire"
            ? Number(props.power) > 0
            : String(props.powered) === "true";
      }
      changes.push(cell);
    }
    if (route) {
      // Section through the observed surface. Omit dense canopies and the
      // artificial roof so the actor and both sides of the gap stay visible.
      for (let x = Math.ceil(route.start.x - 6); x <= route.end.x + 6; x++) {
        for (
          let z = Math.ceil(Math.min(route.start.z, route.end.z) - 10);
          z <= Math.max(route.start.z, route.end.z) + 10;
          z++
        ) {
          let layers = 0;
          for (
            let y = Math.max(route.start.y, route.end.y) + 5;
            y >= route.start.y - 10 && layers < 3;
            y--
          ) {
            const b = viewer.blockAt(new Vec3(x, y, z), false);
            if (
              !b ||
              b.name.endsWith("air") ||
              b.name.endsWith("_leaves") ||
              b.name.endsWith("_grass") ||
              b.name === "fern" ||
              (route.bridgeSide !== undefined &&
                y >= 288 &&
                x >= 9 &&
                x <= 19 &&
                b.name === "deepslate")
            )
              continue;
            record(b);
            layers++;
          }
        }
      }
    } else
      for (
        let x = pursuit ? -43 : -16;
        x <= (scenario === "route-return" || terrain ? 36 : 16);
        x++
      )
        for (let z = pursuit ? -32 : -16; z <= (pursuit ? 32 : 16); z++)
          for (let y = pursuit ? 69 : terrain ? 63 : 66; y <= 77; y++) {
            const block = viewer.blockAt(new Vec3(x, y, z), false);
            if (
              block &&
              block.name !== "air" &&
              !(
                pursuit &&
                block.name === "oak_planks" &&
                (y === 73 || x === -29)
              ) &&
              (!terrain ||
                !["deepslate", "stone"].includes(block.name) ||
                (block.name === "stone" && y === 69) ||
                (block.name === "deepslate" &&
                  z === -4 &&
                  ["air", "tuff"].includes(
                    viewer.blockAt(new Vec3(x, y, -3), false)?.name ?? "",
                  )) ||
                (block.name === "deepslate" &&
                  y === 63 &&
                  x >= 9 &&
                  x <= 11 &&
                  [
                    "terrain-washout",
                    "terrain-late",
                    "terrain-ravine",
                  ].includes(scenario)))
            )
              record(block);
          }
    viewer.on("blockUpdate", (before, after) => {
      if (
        (inFixture(after.position) ||
          (terrain &&
            after.position.x >= -16 &&
            after.position.x < 37 &&
            Math.abs(after.position.z) <= 16 &&
            after.position.y >= 63 &&
            after.position.y <= 77)) &&
        (before?.name !== after.name ||
          (controls.has(after.name) && before.stateId !== after.stateId))
      )
        record(after);
    });
    let swing = false;
    viewer.on("entitySwingArm", (entity) => {
      if (entity === viewer.players[target]?.entity) swing = true;
    });
    let state = await body.observe({ closeRange: true });
    let start = performance.now();
    let count = 0;
    let last = 0;
    let busy = false;
    let death = false;
    let pursuitDamage = 0;
    // Re-read after awaits because the Body listener runs independently.
    const endedOnDeath = () => death;
    // A continuous run ends on the first death. Never bridge a respawn with
    // interpolation or copy a previous health reading into a new sample.
    detach = body.onEvent((event) => {
      if (pursuit && event.type === "bot_damaged") pursuitDamage++;
      if (
        event.type === "bot_death" &&
        (journey() || encounter() || pursuit || (newLife && count > 0))
      ) {
        if (performance.now() - start - last > 1000) failed = true;
        death = true;
        clearInterval(timer);
      }
    });
    async function sample() {
      if (busy || failed || death) return;
      // Respawn trials intentionally end the setup life. The new stream
      // starts only once the new actor and terrain are observable together.
      if (newLife) {
        if (newLife() !== "active") return;
        if (count === 0) {
          if (!viewer.players[target]?.entity) return;
          start = performance.now();
          swing = false;
        }
      }
      busy = true;
      try {
        if (count % 5 === 0) state = await body.observe({ closeRange: true });
        if (endedOnDeath() || (newLife && newLife() !== "active")) return;
        const actor = viewer.players[target]?.entity;
        if (
          ended ||
          viewer.game.gameMode !== "spectator" ||
          !actor ||
          performance.now() - start - last > 1000
        )
          throw new Error("Observation lost");
        const { x, y, z } = actor.position;
        const items = Object.values(viewer.entities)
          .filter((e) => e.name === "item" && inFixture(e.position))
          .slice(0, 8)
          .map((e) => ({
            x: e.position.x,
            y: e.position.y,
            z: e.position.z,
            name: e.getDroppedItem()?.name ?? "item",
          }));
        last = Math.round(performance.now() - start);
        const { health, oxygen, equipment, inventory } = state.self;
        const pursuers = pursuit
          ? Object.values(viewer.entities)
              .filter((e) => e.name === "husk" && inFixture(e.position))
              .slice(0, 2)
              .map((e) => ({
                x: e.position.x,
                y: e.position.y,
                z: e.position.z,
              }))
          : undefined;
        const trial = journey();
        const danger = encounter();
        const second =
          danger &&
          ["mob-crowd", "mob-depleted", "mob-pair"].includes(danger.scenario)
            ? Object.values(viewer.entities).find(
                (e) => e.name === "husk" && inFixture(e.position),
              )?.position
            : undefined;
        const flags =
          viewer.registry.entitiesByName.player?.metadataKeys?.indexOf(
            "living_entity_flags",
          );
        const status =
          flags !== undefined && flags >= 0 ? actor.metadata[flags] : undefined;
        const pursuer = newLife
          ? Object.values(viewer.entities)
              .filter((e) => e.name === "zombie" && inFixture(e.position))
              .sort(
                (a, b) =>
                  a.position.distanceTo(actor.position) -
                  b.position.distanceTo(actor.position),
              )[0]?.position
          : undefined;
        const mob =
          (trial ?? danger ?? scenario === "potion-exit") &&
          Object.values(viewer.entities).find(
            (entity) =>
              entity.name ===
                (danger?.species ??
                  (scenario === "potion-exit" ? "witch" : "husk")) &&
              inFixture(entity.position),
          )?.position;
        writeFileSync(
          fd,
          JSON.stringify({
            scenario,
            bridge,
            stopped: stopped(),
            chest: chest(),
            journey: newLife
              ? {
                  stage: inventory.some((item) => item.name === "birch_log")
                    ? "harvest"
                    : pursuer && pursuer.distanceTo(actor.position) < 8
                      ? "nearby"
                      : "contact",
                  damaged: 0,
                  placements: 0,
                  mob: pursuer && { x: pursuer.x, y: pursuer.y, z: pursuer.z },
                }
              : pursuers
                ? {
                    stage: "pursuit",
                    damaged: pursuitDamage,
                    placements: 0,
                    mob: pursuers[0],
                    secondMob: pursuers[1],
                  }
                : scenario === "potion-exit"
                  ? {
                      stage: "nearby",
                      damaged: (health ?? 20) < 20 ? 1 : 0,
                      placements: 0,
                      mob: mob && { x: mob.x, y: mob.y, z: mob.z },
                    }
                  : danger
                    ? {
                        stage: danger.stage,
                        damaged: danger.damaged,
                        placements: 0,
                        blocked: danger.blocked,
                        meals: danger.meals,
                        ...(danger.encounterStarted
                          ? {
                              kills: danger.kills + danger.secondKills,
                              logs: danger.logs,
                            }
                          : {}),
                        ...(danger.stableMs
                          ? { safeSeconds: Math.floor(danger.stableMs / 1000) }
                          : {}),
                        shield: equipment["off-hand"]?.name === "shield",
                        guarding:
                          typeof status === "number" && (status & 3) === 3,
                        secondMob: second && {
                          x: second.x,
                          y: second.y,
                          z: second.z,
                        },
                        mob: mob && { x: mob.x, y: mob.y, z: mob.z },
                      }
                    : trial && {
                        stage: trial.milestones.at(-1)?.stage ?? "preparing",
                        task: trial.route?.config.task,
                        terrain: trial.route?.terrain,
                        crossed: trial.route?.passages.filter((p) => p.crossed)
                          .length,
                        failure: trial.failure,
                        damaged: trial.damaged,
                        placements: trial.placesAfterResponse,
                        mob: mob && { x: mob.x, y: mob.y, z: mob.z },
                      },
            hike:
              hike && route
                ? {
                    stage: hike.stage,
                    elevation: y,
                    natural: route.bridgeSide === undefined,
                  }
                : undefined,
            t: last,
            x,
            y: y - base,
            z,
            yaw: actor.yaw,
            pitch: actor.pitch,
            swing,
            items: hike ? [] : items,
            blocks: changes,
            hp: health,
            air: oxygen,
            head: equipment.head?.name ?? "",
            hand: equipment.hand?.name ?? "",
            window: state.window !== null,
            carried: inventory.reduce((sum, i) => sum + i.count, 0),
          }) + "\n",
        );
        swing = false;
        changes.length = 0;
        count++;
      } catch {
        if (endedOnDeath() || (newLife && newLife() !== "active")) return;
        const reason = ended
          ? "end"
          : viewer.game.gameMode !== "spectator"
            ? "mode"
            : !viewer.players[target]?.entity
              ? "actor"
              : performance.now() - start - last > 1000
                ? "gap"
                : "sample";
        process.stderr.write("observer failed " + reason + "\n");
        failed = true;
      } finally {
        busy = false;
      }
    }
    await sample();
    timer = setInterval(() => void sample(), 50);
    return async () => {
      try {
        clearInterval(timer);
        await sample();
        if (failed || ended || busy || count < 2)
          throw new Error("Incomplete recording");
        writeFileSync(
          fd,
          death ? '{"end":true,"event":"death"}\n' : '{"end":true}\n',
        );
        return count;
      } finally {
        dispose();
        await end;
      }
    };
  } catch {
    dispose();
    throw new Error("Recording failed");
  }
}
