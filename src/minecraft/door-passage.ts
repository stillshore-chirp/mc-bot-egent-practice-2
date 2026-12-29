import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import pathfinder from "mineflayer-pathfinder";
import type { Block } from "prismarine-block";
import { Vec3 } from "vec3";

type Point = Pick<Vec3, "x" | "y" | "z">;
type Read = (position: Vec3) => Block | null;

export function doorState(read: Read, door: Vec3, open: boolean) {
  const lower = read(door),
    upper = read(door.offset(0, 1, 0));
  if (lower?.name !== "iron_door" || upper?.name !== "iron_door") return false;
  const a = lower.getProperties(),
    b = upper.getProperties();
  return (
    a.half === "lower" &&
    b.half === "upper" &&
    a.facing === b.facing &&
    a.hinge === b.hinge &&
    [a, b].every((p) => p.open === open && p.powered === open)
  );
}

function floor(read: Read, point: Vec3) {
  const below = read(point.offset(0, -1, 0));
  return (
    below?.boundingBox === "block" &&
    !["magma_block", "campfire", "soul_campfire", "cactus"].includes(below.name)
  );
}

function controls(read: Read, door: Vec3, dx: number, dz: number) {
  const near = door.offset(-dx, 0, -dz);
  const plate = read(near);
  if (!floor(read, near) || !floor(read, door)) return [];
  const found: Block[] = [];
  if (
    plate?.name.endsWith("_pressure_plate") &&
    plate.getProperties().powered === false
  )
    found.push(plate);
  const facing =
    dx === 1 ? "west" : dx === -1 ? "east" : dz === 1 ? "north" : "south";
  for (const sign of [-1, 1]) {
    const side = near.offset(-dz * sign, 0, dx * sign);
    for (const h of [0, 1]) {
      const button = read(side.offset(0, h, 0));
      if (
        !button ||
        !(button.name === "lever" || button.name.endsWith("_button"))
      )
        continue;
      const props = button.getProperties();
      if (
        props.face === "wall" &&
        props.facing === facing &&
        props.powered === false &&
        read(side.offset(dx, h, dz))?.boundingBox === "block"
      )
        found.push(button);
    }
    // Trace only a short, unbranched, unpowered line into the door jamb.
    if (read(side.offset(dx, 0, dz))?.boundingBox !== "block") continue;
    for (let n = 0; n <= 3; n++) {
      const p = side.offset(-n * dx, 0, -n * dz);
      const part = read(p);
      if (!part || !floor(read, p)) break;
      const state = part.getProperties();
      if (
        n > 0 &&
        part.name === "lever" &&
        state.face === "floor" &&
        state.powered === false
      ) {
        found.push(part);
        break;
      }
      if (part.name !== "redstone_wire" || Number(state.power) !== 0) break;
      if (
        (dx ? [state.north, state.south] : [state.east, state.west]).some(
          (v) => v !== "none",
        )
      )
        break;
    }
  }
  return found;
}

// The route search already knows the exact threshold and approach side.
// Only a single adjacent button on that side can authorize a proposed step.
export function buttonPassage(
  read: Read,
  from: Vec3,
  door: Vec3,
  permit: (p: Vec3) => boolean,
) {
  const { x: dx, z: dz } = door.minus(from);
  if (
    from.y !== door.y ||
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    !doorState(read, door, false)
  )
    return;
  const facing = read(door)?.getProperties().facing;
  if (
    dx
      ? facing !== "east" && facing !== "west"
      : facing !== "north" && facing !== "south"
  )
    return;
  const devices = controls(read, door, dx, dz);
  const device = devices[0];
  if (
    devices.length !== 1 ||
    !device?.name.endsWith("_button") ||
    !permit(door) ||
    !permit(door.offset(0, 1, 0)) ||
    !permit(device.position)
  )
    return;
  return { door, near: from, device, dx, dz };
}

// Only consider a gate separating the actor from the requested destination.
// No search for switches elsewhere in the room, and no ambiguous inputs.
export function passage(read: Read, from: Vec3, target: Point) {
  const origin = from.floored();
  const matches = [];
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const distance = (target.x - origin.x) * dx + (target.z - origin.z) * dz;
    for (let ahead = 1; ahead <= Math.min(7, distance); ahead++) {
      for (let side = -2; side <= 2; side++) {
        const door = origin.offset(
          ahead * dx - side * dz,
          0,
          ahead * dz + side * dx,
        );
        if (!doorState(read, door, false)) continue;
        const facing = read(door)?.getProperties().facing;
        if (
          dx
            ? facing !== "east" && facing !== "west"
            : facing !== "south" && facing !== "north"
        )
          continue;
        const devices = controls(read, door, dx, dz);
        const device = devices[0];
        if (devices.length === 1 && device)
          matches.push({
            door,
            device,
            near: door.offset(-dx, 0, -dz),
            dx,
            dz,
          });
      }
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
}

export async function openPassage(
  bot: Bot,
  target: Point,
  signal: AbortSignal,
  activate: (
    control: Block,
    face: number,
    check: () => boolean,
  ) => Promise<void>,
  workshop?: { door: Point; permit: (p: Point) => boolean },
) {
  const read: Read = (p) => bot.blockAt(p, false);
  signal.throwIfAborted();
  const gate = workshop
    ? buttonPassage(
        read,
        bot.entity.position.floored(),
        new Vec3(workshop.door.x, workshop.door.y, workshop.door.z),
        workshop.permit,
      )
    : passage(read, bot.entity.position, target);
  if (!gate) return false;
  const { door, near, device, dx, dz } = gate;
  const permitted = () =>
    !workshop ||
    (bot.entity.position.floored().equals(near) &&
      door.x === workshop.door.x &&
      door.y === workshop.door.y &&
      door.z === workshop.door.z &&
      device.name.endsWith("_button") &&
      workshop.permit(door) &&
      workshop.permit(door.offset(0, 1, 0)) &&
      workshop.permit(device.position));
  if (!permitted()) return false;
  if (!workshop)
    await bot.pathfinder.goto(
      new pathfinder.goals.GoalBlock(near.x, near.y, near.z),
    );
  signal.throwIfAborted();
  if (!bot.entity.position.floored().equals(near)) return false;
  if (
    !device.name.endsWith("_pressure_plate") &&
    !doorState(read, door, true)
  ) {
    const center = device.position.offset(0.5, 0.5, 0.5);
    const check = () => {
      const fresh = controls(read, door, dx, dz);
      const current = fresh[0];
      if (
        !permitted() ||
        !doorState(read, door, false) ||
        !bot.entity.position.floored().equals(near) ||
        fresh.length !== 1 ||
        current?.stateId !== device.stateId ||
        !current.position.equals(device.position) ||
        bot.entity.position.distanceTo(center) > 4 ||
        !bot.canSeeBlock(current) ||
        bot.getControlState("sneak")
      )
        return false;
      return true;
    };
    const face =
      device.getProperties().face === "wall"
        ? dx === 1
          ? 4
          : dx === -1
            ? 5
            : dz === 1
              ? 2
              : 3
        : 1;
    await activate(device, face, check);
  }
  for (let tick = 0; tick < 12; tick++) {
    signal.throwIfAborted();
    if (doorState(read, door, true)) return true;
    await delay(40, undefined, { signal });
  }
  return false;
}
