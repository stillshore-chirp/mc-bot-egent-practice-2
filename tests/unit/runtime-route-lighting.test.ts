import type { CompanionAgent } from "../../src/player/agent.js";
import { expect, it, vi } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import type { Job } from "../../src/control/model.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { startWork } from "../../src/player/fieldwork.js";
import { CompanionRuntime } from "../../src/player/runtime.js";
import {
  FakeAgent,
  FakeBody,
  freshStore,
  gearItem,
  hostileEntity,
  makeNearbyHostiles,
  makeObservation,
  runtimes,
} from "./runtime-fixture.js";

const position = { x: 20, y: 64, z: 0 };
const move = { kind: "move_to", position, range: 1 } as const;

function setup() {
  vi.useFakeTimers();
  const { store } = freshStore();
  const body = Object.assign(new FakeBody(store), {
    worksite: () => ({ cell: () => null, targets: () => [] }),
  });
  const execute = vi.spyOn(body as PlayerBody, "execute");
  const room = new ControlRoom(
    store,
    {
      block: () => "air",
      recipe: () => undefined,
      context: () => ({
        dimension: "overworld",
        position: body.observation.self.position,
        stock: {},
        day: 1,
        tick: 1000,
        away: true,
        health: 20,
        food: 20,
        rain: false,
      }),
    },
    {
      consult: vi.fn(),
      status: () => ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
    },
  );
  const runtime = new CompanionRuntime({
    ownerUsername: "Builder",
    store,
    room,
    body,
    agent: new FakeAgent([]),
    say: async () => undefined,
  });
  runtimes.push(runtime);
  const travel = async () => {
    await runtime.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(execute.mock.calls[0]?.[0].kind).toBe("move_to");
    return execute.mock.calls[0]?.[3];
  };
  return { room, body, store, travel, runtime, execute };
}

it.each([
  ["patrol", false, "auto", true],
  ["move", false, "auto", true],
  ["patrol", true, "auto", false],
  ["move", false, "manual", false],
] as const)(
  "checks route lighting for %s urgent=%s mode=%s",
  async (kind, urgent, mode, enabled) => {
    const { room, travel } = setup();
    vi.spyOn(room, "mode", "get").mockReturnValue(mode);
    vi.spyOn(room, "ready").mockReturnValue({
      id: 1,
      urgent,
      intent: { kind },
    } as Job);
    vi.spyOn(room, "run").mockImplementation(async (_, _view, dispatch) => {
      await dispatch(move, "route");
    });
    const checks = await travel();
    expect(!!checks?.routeLighting).toBe(enabled);
    if (kind === "patrol") expect(checks?.stopOnStall).toBe(true);
  },
);

it.each([
  ["routine", {}, true],
  ["retreat", { retreat: true }, false],
  ["escape", { exitGuard: () => true }, false],
  ["swim", { swim: position }, false],
  ["water", {}, false],
  ["contact", {}, false],
] as const)(
  "checks supply route lighting during %s",
  async (name, extra, enabled) => {
    const { room, travel, body } = setup();
    if (name === "contact") {
      const mob = hostileEntity(4, 15);
      body.observation = makeObservation({
        entities: [mob],
        nearbyHostiles: makeNearbyHostiles([mob]),
      });
    }
    if (name === "water")
      body.observation = {
        ...body.observation,
        self: { ...body.observation.self, inWater: true },
      };
    vi.spyOn(room, "provisionDue", "get").mockReturnValue(true);
    vi.spyOn(room, "provision").mockReturnValue({
      op: move,
      phase: "route",
      ...extra,
    });
    vi.spyOn(room, "supply").mockImplementation(async (_, dispatch) => {
      await dispatch(move, "route");
    });
    const checks = await travel();
    expect(!!checks?.routeLighting).toBe(enabled);
    expect(checks?.stopOnStall).toBe(true);
    if (name === "swim") expect(checks?.surfaceSwim).toBeTypeOf("function");
  },
);

it.each([true, false])(
  "limits walk-only travel to the selected operation (same=%s)",
  async (same) => {
    const { room, travel } = setup();
    vi.spyOn(room, "provisionDue", "get").mockReturnValue(true);
    vi.spyOn(room, "provision").mockReturnValue({
      op: move,
      phase: "return",
      walkOnly: true,
    });
    vi.spyOn(room, "supply").mockImplementation(async (_, dispatch) => {
      await dispatch(same ? move : { ...move }, "return");
    });
    const checks = await travel();
    expect(!!checks?.routeLighting).toBe(!same);
    expect(!!checks?.terrain).toBe(!same);
    expect(checks?.stopOnStall).toBe(true);
    expect(checks?.securePassage).toBeTypeOf("function");
  },
);

it("rechecks the selected pick and remaining durability just before cutting the return step", async () => {
  const { room, body, runtime, execute } = setup();
  const op = { kind: "dig", position: { x: 1, y: 65, z: 0 } } as const;
  const exitPick = "iron_pickaxe";
  vi.spyOn(room, "provisionDue", "get").mockReturnValue(true);
  vi.spyOn(room, "provision").mockReturnValue({
    op,
    phase: "return",
    expectedBlock: "stone",
    exitPick,
  });
  vi.spyOn(room, "matches").mockReturnValue(true);
  vi.spyOn(room, "active", "get").mockReturnValue(true);
  vi.spyOn(room, "supply").mockImplementation(async (_, dispatch) => {
    await dispatch(op, "return", "stone");
  });
  await runtime.start();
  await vi.advanceTimersByTimeAsync(1);
  const confirm = execute.mock.calls.find(
    ([action]) => action.kind === "dig",
  )?.[3]?.confirmDig;
  const accepts = (name: string, durability: number) =>
    confirm?.(
      makeObservation({
        equipment: {
          ...body.observation.self.equipment,
          hand: gearItem(name, 0, durability),
        },
      }),
      body.worksite(),
    );
  expect(accepts(exitPick, 1)).toBe(true);
  expect(accepts(exitPick, 0)).toBe(false);
  expect(accepts("stone_pickaxe", 100)).toBe(false);
});

it("retains door access on ordinary fieldwork travel", async () => {
  const { room, travel, store, body } = setup();
  vi.spyOn(room, "provisionDue", "get").mockReturnValue(false);
  store.saveWork(startWork("timber", body.observation, true));
  expect(await travel()).toMatchObject({
    routeLighting: true,
    allowDoorControls: true,
  });
});

it("lights the return leg of an exploration without losing door access", async () => {
  const { room, travel, store, body } = setup();
  vi.spyOn(room, "provisionDue", "get").mockReturnValue(false);
  const work = startWork("explore", body.observation, true);
  store.saveWork({ ...work, origin: position, returning: true });
  expect(await travel()).toMatchObject({
    routeLighting: true,
    allowDoorControls: true,
  });
  expect(body.executed[0]).toMatchObject({
    position: { x: 20.5, y: 64, z: 0.5 },
  });
});
