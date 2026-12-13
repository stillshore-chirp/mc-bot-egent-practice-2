import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import mineflayer from "mineflayer";
import { states } from "minecraft-protocol";
import { Vec3 } from "vec3";
import type { LocalRcon } from "./local-rcon.js";
import { SmokeError } from "./server-checks.js";
import {
  gatesFor,
  prepareRoute,
  readGate,
  routeNames,
  routes,
  type Gate,
} from "./routes.js";

// Dedicated fixture-only session. No companion, Runtime or scored recording
// exists here. A second client tests real use packets and automatic release.
export async function verifyControls(
  server: LocalRcon,
  port: number,
  progress: (stage: string) => void,
) {
  const username = "Test" + randomBytes(5).toString("hex");
  const actor = mineflayer.createBot({
    host: "127.0.0.1",
    port,
    username,
    auth: "offline",
    version: "1.21.11",
    hideErrors: true,
  });
  const connection = { ended: false, ready: false, failed: false };
  const disconnected = () => connection.failed;
  actor.once("spawn", () => {
    connection.ready = true;
  });
  actor.on("error", () => {
    connection.failed = true;
  });
  const end = new Promise<void>((resolve) =>
    actor.once("end", () => {
      connection.failed = true;
      connection.ended = true;
      resolve();
    }),
  );
  const tick = () => {
    if (actor._client.state === states.PLAY)
      actor._client.write("tick_end", {});
  };
  if (actor.supportFeature("sendsClientTickEndPacket"))
    actor.on("physicsTick", tick);
  async function move(x: number, z: number) {
    await server.command(`tp ${username} ${x} 70 ${z}`);
    await delay(300);
  }
  async function expect(g: Gate, open: boolean) {
    for (let n = 0; n < 16 && !connection.failed; n++) {
      if ((await readGate(server, g)) === (open ? "open" : "closed")) return;
      await delay(80);
    }
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  }
  async function click(pos: Vec3, face: Vec3) {
    const block = actor.blockAt(pos);
    if (!block || block.name === "air")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await actor.activateBlock(block, face);
  }
  try {
    for (let n = 0; n < 300 && !connection.ready && !connection.failed; n++)
      await delay(50);
    if (!connection.ready || connection.failed)
      throw new SmokeError("BOT_CONNECT_FAILED");
    for (const key of routeNames) {
      await move(-7.5, 0.5);
      await server.command("fill -5 70 -6 14 78 6 air");
      await server.command("fill -16 67 -16 16 69 16 stone");
      await server.command("time set noon");
      await prepareRoute(server, routes[key], (stage) =>
        progress(key + " " + stage),
      );
      // Every mechanism once, plus both doors in series. Rebuilds still
      // exercise placement, orientation and initial state in all layouts.
      if (
        ![
          "route-wood",
          "route-lever",
          "route-button",
          "route-plate",
          "route-wire",
          "route-airlock",
        ].includes(key)
      )
        continue;
      for (const g of gatesFor(routes[key])) {
        const { x, z, kind } = g;
        const momentary = kind === "button" || kind === "plate";
        progress(key + " " + kind + "-use");
        await move(kind === "plate" ? x - 0.5 : x - 1.5, z + 0.5);
        const use = async () => {
          if (kind === "wood")
            await click(new Vec3(x, 70, z), new Vec3(-1, 0, 0));
          else if (kind === "wire")
            await click(new Vec3(0, 70, -2), new Vec3(0, 1, 0));
          else if (kind !== "plate")
            await click(new Vec3(x - 1, 71, z + 1), new Vec3(-1, 0, 0));
        };
        await use();
        await expect(g, true);
        progress(key + " " + kind + "-release");
        if (kind === "plate") await move(x - 1.5, z + 0.5);
        if (!momentary) await use();
        await expect(g, false);
      }
    }
    if (disconnected()) throw new SmokeError("BOT_CONNECT_FAILED");
    progress("controls-verified");
  } finally {
    actor.off("physicsTick", tick);
    actor.end();
    await Promise.race([end, delay(3000, undefined, { ref: false })]);
  }
  if (!connection.ended) throw new SmokeError("CLEANUP_FAILED");
}
