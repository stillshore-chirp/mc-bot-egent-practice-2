import { randomUUID } from "node:crypto";
import { afterEach, vi } from "vitest";
import { CompanionStore } from "../../src/player/store.js";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import type { CompanionAgent } from "../../src/player/agent.js";
import { roomSchema } from "../../src/control/model.js";

export const origin = { x: 0, y: 70, z: 0 },
  target = { ...origin, x: 2 };

export const view = {
  dimension: "overworld",
  perception: { blocks: [], entities: [], placementCandidates: [] },
  self: { equipment: {}, inventory: [] },
} as unknown as PlayerBodyObservation;

const stores: CompanionStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

export function setup(path = ":memory:") {
  const store = CompanionStore.open(path);
  stores.push(store);
  const blocks = new Map<string, string>();
  const world = {
    block: (p: Point) => blocks.get(key(p)) ?? "air",
    recipe: () => undefined,
    context: () => ({
      dimension: "overworld" as const,
      position: origin,
      stock: { dirt: 1 },
      day: 1,
      tick: 100,
      away: true,
      health: 20,
      food: 20,
      rain: false,
    }),
  };
  const agent = {
    consult: vi.fn<CompanionAgent["consult"]>(),
    status: vi.fn<CompanionAgent["status"]>(),
  };
  const room = new ControlRoom(store, world, agent);
  const operator = {
    interrupted: vi.fn(),
    stop: async () => store.stop().stopped,
    resume: async () => false,
    stopped: () => store.snapshot().stopped,
  };
  const send = (command: unknown, request = randomUUID()) =>
    room.command(
      { command, request, dimension: world.context().dimension },
      operator,
    );
  const add = (
    intent: unknown,
    schedule: unknown = { when: "now" },
    priority = 50,
  ) =>
    send({
      op: "add",
      plan: {
        intent,
        schedule,
        priority,
        goal: "",
        title: "test",
        deadline: null,
      },
      urgent: false,
    });
  const state = () => roomSchema.parse(store.readRoom());
  const run = (ok = true) => {
    const j = room.ready();
    if (!j) throw Error();
    return room.run(
      j,
      view,
      async () => (ok ? view : null),
      () => true,
    );
  };
  return { room, world, agent, store, send, add, state, run, blocks, operator };
}

export const postRequest = (
  text: string,
  thread: number | null = null,
  consult = true,
) => ({
  op: "post",
  text,
  consult,
  thread,
  topic: "general",
  version: null,
  important: false,
});

export const fieldRequest = {
  kind: "farm",
  crop: "wheat",
  count: 1,
  finish: "mature",
  target: null,
  store: false,
} as const;

export const answer = {
  text: "場所を任せますか",
  question: true,
  proposal: fieldRequest,
  design: null,
};

export const direction = {
  id: null,
  other: null,
  schedule: null,
  title: null,
  priority: null,
  action: "start" as const,
};
