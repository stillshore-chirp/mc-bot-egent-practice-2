import { grassDescent } from "./grass-descent.js";
import {
  cell,
  lateralSample,
  nearbyTip,
  localPassageEnd,
  galleryFloor,
  ironLevel,
  lowestIronLanding,
  onIronLevel,
  crosscut,
  overlap,
  retrace,
  segment,
  preservedTread,
  type Branch,
} from "./gallery.js";
import { address, passageKey, type Experience } from "./outcomes.js";
import type { DecisionChecks } from "./decision.js";
import type { Point } from "../minecraft/survey.js";
import { move, type Context, type Step, type World } from "./planning.js";
// Only exclude an outbound target. Passing a resting site on the way
// to another target, restocking and returning must remain possible.
function deferred(
  e: Experience | undefined,
  kind: "surface" | "stairs",
  p: Point,
) {
  const key = address(kind, p);
  return (e?.sites.find((s) => s.key === key)?.retry ?? 0) > Date.now();
}
const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Probe a different part of the surface only when local supplies and recipes
// have run out. Cap attempts within a trip. Persist only confirmed arrivals.
export interface Walk extends Step {
  survey: Point;
  returning: boolean;
  via?: true;
  relayWaypointFor?: Point;
  retrace?: true;
  surveyRetreat?: boolean;
  gallery?: true;
  relayEntry?: Point;
  resumeFace?: true;
  restartFrom?: Point;
  stairStart?: true;
  stairSteps?: number;
  descentTarget?: Point;
  alternativeLanding?: boolean;
  inspectFace?: true;
}

// Keep a short search local after leaving a workshop. Later moves and
// cuts must not restart the clock or carry it into another expedition.
export function recentRelayDescent(
  walked: Point[],
  work: Point,
  e: Experience,
  now: number,
) {
  if (!e.depart) return false;
  const index = walked.findLastIndex((p) => distance(p, work) === 0);
  const landing = walked[index + 1];
  if (index < 0 || !landing || landing.y > work.y - 8) return false;
  const entry = address("gallery", landing);
  const site = e.sites.find((s) => s.key === entry);
  const latest = e.sites[0];
  return (
    !!site &&
    (site.result === "初回到達" || site.result === "再訪・目標差分なし") &&
    site.at >= e.depart &&
    site.at <= now &&
    now - site.at < 120000 &&
    (latest?.result === "初回到達" ||
      latest?.result === "再訪・目標差分なし" ||
      latest?.result === "新しい岩面" ||
      // The descent succeeded. A missed approach or cut at another
      // face puts that site on cooldown, not the entire gallery network.
      (latest &&
        latest.at > site.at &&
        latest.at <= now &&
        latest.retry > now &&
        ((latest.result === "未到達" && latest.key.startsWith("gallery/")) ||
          (latest.result === "採掘失敗" && latest.key.startsWith("probe/")))))
  );
}

// Only confirmed horizontal walks supply destinations. Choose by depth
// and travel distance, never by querying remote ore or hidden rock.
export function ironLandings(
  c: Context,
  home: Point,
  e: Experience,
  now: number,
) {
  if (e.dimension !== c.dimension) return [];
  const target = ironLevel;
  const latestCut = e.sites.find((s) => s.result === "新しい岩面")?.at ?? 0;
  // An adjacent endpoint is still the same working area. Prefer an
  // independent landing, keeping neighbours available if nothing else
  // is accessible. A cut elsewhere does not reopen the local face.
  const recent = new Map<string, number>();
  const cuts: Point[] = [];
  // Sites are newest first, so only cuts made after each arrival count.
  for (const site of e.sites) {
    if (site.result === "新しい岩面") {
      const [, x = NaN, y = NaN, z = NaN] = site.key.split("/").map(Number);
      cuts.push({ x, y, z });
      continue;
    }
    if (
      !site.key.startsWith("gallery/") ||
      !site.dry ||
      (site.result !== "初回到達" && site.result !== "再訪・目標差分なし")
    )
      continue;
    const [, x = NaN, y = NaN, z = NaN] = site.key.split("/").map(Number);
    // Match the search radius of nearbyWorkface.
    if (
      cuts.some(
        (p) =>
          Math.abs(p.y - y) <= 2 && Math.abs(p.x - x) + Math.abs(p.z - z) <= 12,
      )
    )
      continue;
    for (const p of [
      { x, y, z },
      { x: x + 1, y, z },
      { x: x - 1, y, z },
      { x, y, z: z + 1 },
      { x, y, z: z - 1 },
    ]) {
      const key = address("gallery", p);
      if (!recent.has(key)) recent.set(key, site.at);
    }
  }
  const lastVisit = (p: Point) => recent.get(address("gallery", p)) ?? 0;
  return (e.galleries ?? [])
    .flatMap((run) => {
      if (
        run.y < lowestIronLanding(home) ||
        run.y > home.y - 14 ||
        run.y >= c.position.y ||
        Math.abs(run.y - target) >= Math.abs(c.position.y - target)
      )
        return [];
      return [run.low, run.high].map((n) => ({
        x: run.alongX ? n : run.line,
        y: run.y,
        z: run.alongX ? run.line : n,
      }));
    })
    .filter(
      (p) =>
        !e.sites.some(
          (site) =>
            site.key === address("gallery", p) &&
            (site.retry > now ||
              (site.at > latestCut && site.at >= (e.depart ?? now))),
        ),
    )
    .sort(
      (a, b) =>
        Math.abs(a.y - target) - Math.abs(b.y - target) ||
        lastVisit(a) - lastVisit(b) ||
        distance(c.position, a) - distance(c.position, b),
    );
}
// Repositioning can take a level gallery a few blocks below the target.
// Keep the descent target and distant landing search unchanged, but use
// the same working depth when choosing a nearby face and after arrival.
export function canWorkAtDepth(home: Point, y: number, resumeFace: boolean) {
  return (
    home.y - y >= 14 &&
    (y >= lowestIronLanding(home) || (resumeFace && onIronLevel(home, y)))
  );
}

// With no visible face left, a known junction around a corner may be
// closer than a trip to the workshop. Rank by walking distance. Inspect
// the walls only after arrival, never use unseen ore as a destination.
export function nearbyGallery(
  w: World,
  c: Context,
  e: Experience,
  reject: (p: Point) => boolean,
  now: number,
) {
  if (!e.depart || e.dimension !== c.dimension || !e.galleries?.length) return;
  const here = cell(c.position);
  const limit = 24;
  const cut = e.sites.find((s) => s.result === "新しい岩面")?.at ?? 0;
  const visited = new Set(
    e.sites
      .filter(
        (s) =>
          s.retry > now ||
          s.at >= Math.max(cut, e.depart ?? now) ||
          now - s.at < 120000,
      )
      .map((s) => s.key),
  );
  const ends = new Set<string>();
  for (const run of e.galleries) {
    if (run.y !== here.y) continue;
    for (const n of [run.low, run.high]) {
      const p = {
        x: run.alongX ? n : run.line,
        y: run.y,
        z: run.alongX ? run.line : n,
      };
      const d = distance(here, p);
      const key = address("gallery", p);
      if (d > 1 && d <= limit && !visited.has(key)) ends.add(key);
    }
  }
  if (!ends.size) return;
  // Restrict the connected survey to the current level and passable,
  // supported cells. An endpoint in memory does not prove a route.
  const blocked = (p: Point) =>
    Math.abs(p.y - here.y) > 1 ||
    reject(p) ||
    (p.y < here.y
      ? !galleryFloor(w.block(p) ?? "")
      : !/^(air|torch)$/u.test(w.block(p) ?? ""));
  let next: Point | undefined;
  surfaceRoutes(
    w,
    here,
    blocked,
    limit,
    (p) => {
      if (!next && ends.has(address("gallery", p))) next = p;
    },
    galleryFloor,
  )();
  return next;
}

// A flooded heading or a pickup off the axis does not exhaust the level.
// Only route to connected dry footing; the next decision observes the face again.
export function nearbyWorkface(
  w: World,
  c: Context,
  e: Experience,
  reject: (p: Point) => boolean,
  now: number,
  home: Point,
  allowLedge = false,
) {
  if (c.dimension !== e.dimension) return;
  const here = cell(c.position);
  const options: { p: Point; score: number }[] = [];
  const dry = (p: Point) => /^(air|cave_air|torch)$/u.test(w.block(p) ?? "");
  const inspect = (p: Point) => {
    if (
      Math.abs(p.y - here.y) > 2 ||
      !canWorkAtDepth(home, p.y, true) ||
      !dry(p) ||
      !dry({ ...p, y: p.y + 1 }) ||
      e.sites.some(
        (s) =>
          s.key === address("gallery", p) &&
          (s.retry > now || now - s.at < 120000),
      )
    )
      return;
    for (const [dx, dz] of [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ] as const) {
      const face = { x: p.x + dx, y: p.y + 1, z: p.z + dz };
      if (
        reject(face) ||
        reject({ ...face, y: p.y }) ||
        !/^(stone|andesite|granite|diorite|tuff|deepslate)$/u.test(
          w.block(face) ?? "",
        ) ||
        !w.visibleFloor?.({ ...face, y: face.y + 1 }) ||
        e.sites.some((s) => s.key === address("probe", face) && s.retry > now)
      )
        continue;
      const cost = overlap(e, p, { origin: p, dx, dz });
      options.push({
        p,
        score: cost * 10 + distance(here, p) + Math.abs(ironLevel - p.y) * 2,
      });
    }
  };
  surfaceRoutes(w, here, reject, 12, inspect, galleryFloor)();
  // A two-block drop is not a reversible stair. Only consider a short
  // visible landing after the ordinary routes and the relay have failed.
  if (allowLedge && !options.length) {
    for (const [dx, dz] of [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ] as const) {
      const p = { x: here.x + 2 * dx, y: here.y - 2, z: here.z + 2 * dz };
      const floor = { ...p, y: p.y - 1 };
      if (!galleryFloor(w.block(floor) ?? "") || reject(floor)) continue;
      const clear = [0, 1, 2, 3].every((h) =>
        [1, 2].every((n) => {
          const q = { x: here.x + n * dx, y: p.y + h, z: here.z + n * dz };
          return !reject(q) && dry(q);
        }),
      );
      if (clear && w.visibleFloor?.(p, true)) inspect(p);
    }
  }
  return options.sort((a, b) => a.score - b.score)[0]?.p;
}

export class Prospect {
  private home: Point | undefined;
  private opening: (Branch & { pickupFrom?: Point }) | undefined;
  recordOpeningPickup(before: Context) {
    if (
      this.opening &&
      !this.opening.pickupFrom &&
      this.dimension === before.dimension
    )
      this.opening.pickupFrom = cell(before.position);
  }
  get openingStair() {
    return !!this.opening;
  }
  grassStep(w: World, c: Context, reject: (p: Point) => boolean) {
    const arrival = this.attempts.at(-1);
    if (
      !arrival ||
      arrival.stairSteps ||
      !this.home ||
      this.homebound ||
      this.wallStop ||
      this.branch ||
      this.dimension !== c.dimension ||
      this.misses
    )
      return;
    return grassDescent(w, c, this.home, arrival, reject, this.opening);
  }
  recordGrassStep(axis: Branch, c: Context, ok: boolean) {
    if (!ok || !this.home || c.dimension !== this.dimension) {
      this.opening = undefined;
      return;
    }
    this.opening = { origin: axis.origin, dx: axis.dx, dz: axis.dz };
    const here = cell(c.position);
    if (here.y <= ironLevel) {
      this.wallStop = here;
      this.branch = { ...axis, origin: here };
      this.opening = undefined;
    }
  }
  private dimension = "";
  private attempts: (Point & { stairSteps?: number })[] = [];
  private misses = 0;
  private next = 0;
  private turn = 0;
  private nextDescent = 0;
  private homebound = false;
  // Local inspections have their own evidence and never count as a leg
  // of a long trip. A preview must not consume a site or the return budget.
  private inspected(w: World, c: Context, memory?: Experience) {
    if (memory?.dimension !== c.dimension) return [];
    const now = Date.now();
    // Only compare the walking surface observed on arrival. A changed floor
    // opens the area immediately; unknown terrain never proves a match.
    return (memory.inspections ?? []).filter(
      (p) =>
        now >= p.at &&
        now - p.at < 900000 &&
        w.block({ x: p.x, y: p.y - 1, z: p.z }) === p.ground,
    );
  }
  private excluded: Point[] = [];
  private inspections = 0;
  private missedInspection: { at: Point; target: Point } | undefined;
  private reconsiderAt = Infinity;
  private retryDescent = false;

  // A full pause still applies to the spent route. Only commit a new
  // trip after the body actually reaches a distinct, dry approach.
  reconsider(
    w: World,
    c: Context,
    home: Point,
    avoid: (p: Point) => boolean,
    recent: Point[],
    eligible: (step: Step) => boolean,
    seekIron = false,
    checks?: DecisionChecks,
    renew = false,
    memory?: Experience,
    service?: Point,
  ): Walk | undefined {
    if (
      !this.localWork(Date.now(), c.dimension) ||
      Date.now() < this.reconsiderAt ||
      distance(home, c.position) > 40 ||
      Math.abs(c.position.y - home.y) > 6
    )
      return;
    const inspected = this.inspected(w, c, memory);
    // Start on the actual approach. A detour here used to exhaust one
    // of the three surface visits before we even headed for the stairs.
    if (
      seekIron &&
      (renew || recent.length >= 12) &&
      (memory?.until ?? 0) <= Date.now() &&
      Date.now() >= this.nextDescent
    ) {
      // On open terrain the bounded flood can run out of cells before
      // reaching the stair. Use a confirmed deep visit to focus the scan,
      // never as a destination or as proof that the route is still open.
      // A failed first leg may point directly toward the old deep
      // visit. Do not bias the second search toward that same corridor.
      const hint = this.retryDescent
        ? undefined
        : recent.findLast((p) => home.y - p.y >= 8 && distance(home, p) <= 110);
      const within = hint ? distance(c.position, hint) + 16 : Infinity;
      const descent = markedDescent(
        w,
        c.position,
        home,
        (p) =>
          (hint !== undefined &&
            distance(p, c.position) + distance(p, hint) > within) ||
          avoid(p),
        renew ? [] : recent,
        checks,
        memory,
        service,
        this.excluded,
      );
      const entry =
        descent ??
        (renew && !this.retryDescent && memory
          ? rememberedEntry(w, c.position, home, avoid, memory)
          : undefined);
      const waypoint = entry?.end;
      // A surveyed surface is spent as a destination, not as a leg
      // of a connected descent. A remembered entrance alone does not
      // establish an onward route. Always respect failed approaches.
      if (
        waypoint &&
        !this.excluded.some((p) => distance(p, waypoint) < 10) &&
        (descent || !inspected.some((p) => distance(p, waypoint) < 10))
      ) {
        const step = {
          ...move(
            waypoint,
            "鉄の探索・露出した岩場を調査・再開時から既設の照明をたどる",
            descent?.service
              ? 0.45
              : renew && home.y - waypoint.y >= 14
                ? 0.75
                : 1.5,
          ),
          survey: waypoint,
          stairStart: true as const,
          stairSteps: entry.steps,
          ...(descent && { descentTarget: descent.target }),
          alternativeLanding: descent?.alternative === true,
          returning: false,
          restartFrom: home,
        };
        if (eligible(step)) {
          checks?.add("再計画", "既設の照明へ直接出発・到着確認後に探索を再開");
          return step;
        }
      }
    }
    if (renew || this.retryDescent) return;
    const known = [...recent, ...inspected, ...this.excluded];
    // The return timer also runs after ordinary surface trips. Keep the
    // reachable cells for either kind of return, even when the underground
    // handoff has already been consumed.
    const spurs: Point[] = [];
    const connected = surfaceRoutes(
      w,
      c.position,
      avoid,
      52,
      (p) => spurs.push(p),
      (n) => n.endsWith("_stairs"),
    );
    const skip = (p: Point) =>
      avoid(p) ||
      deferred(memory, "surface", p) ||
      known.some((q) => distance(p, q) < 10);
    const depart = (p: Point): Walk | undefined => {
      const step: Walk = {
        ...move(p, "鉄と食料の探索を別の方面から再開", 1.5),
        returning: false,
        survey: p,
        restartFrom: home,
      };
      if (eligible(step)) return step;
    };
    // Fill gaps between the normal spokes. Don't relax the exclusion
    // radius when no alternative exists.
    for (const radius of [26, 38, 18]) {
      for (let i = 0; i < 24; i++) {
        const angle = ((this.turn * 2 + i + 0.5) * Math.PI) / 12;
        const p = landing(
          w,
          c.position,
          Math.floor(home.x + radius * Math.cos(angle)),
          Math.floor(home.z + radius * Math.sin(angle)),
          home.y,
          skip,
          avoid,
        );
        if (!p || !connected(p)) continue;
        const step = depart(p);
        if (step) return step;
      }
    }
    connected();
    // Follow the flood in walking order. Check the actual column and
    // the same direct-route exclusions as for the regular sectors.
    for (const p of spurs) {
      const d = distance(p, c.position);
      if (d < 9 || d > 37 || p.y > home.y + 6 || p.y < home.y - 8 || skip(p))
        continue;
      const spot = landing(w, c.position, p.x, p.z, home.y, skip, avoid);
      if (spot?.y !== p.y) continue;
      const step = depart(p);
      if (step) return step;
    }
  }

  localWork(now: number, dimension: string) {
    return this.dimension === dimension && !this.homebound && this.next > now;
  }

  inspect(
    w: World,
    c: Context,
    home: Point,
    avoid: (p: Point) => boolean,
    recent: Point[],
    iron: boolean,
    light: boolean,
    eligible: (step: Step) => boolean,
    memory: Experience | undefined,
  ) {
    if (
      !this.localWork(Date.now(), c.dimension) ||
      this.inspections >= 5 ||
      (!iron && !light) ||
      distance(c.position, home) > 40
    )
      return;
    const options: {
      p: Point;
      score: number;
      phase: string;
      retrySide: boolean;
    }[] = [];
    // Different outcrops can share the same obstructed approach. Prefer
    // turning away only while still near the end of the failed walk.
    const miss = this.missedInspection;
    const turn =
      miss && distance(miss.at, c.position) <= 1.5 ? miss : undefined;

    const known = [
      ...this.inspected(w, c, memory),
      ...this.excluded,
      ...recent,
    ];
    // Look at the walking surface only. Ore must still be identified
    // by the ordinary line-of-sight check after a physical arrival.
    surfaceRoutes(
      w,
      c.position,
      avoid,
      40,
      (p) => {
        const d = distance(c.position, p);
        if (
          d < 6 ||
          distance(home, p) > 32 ||
          Math.abs(p.y - home.y) > 4 ||
          known.some((q) => distance(q, p) < 8)
        )
          return;
        const ground = w.block({ ...p, y: p.y - 1 }) ?? "";
        const rock =
          iron && /^(?:stone|andesite|diorite|granite)$/u.test(ground);
        const dark =
          light &&
          distance(home, p) <= 28 &&
          w.blockLight?.(p) === 0 &&
          w.block(p) === "air";
        if (!rock && !dark) return;
        options.push({
          p,
          retrySide:
            !!turn &&
            (p.x + 0.5 - turn.at.x) * (turn.target.x + 0.5 - turn.at.x) +
              (p.z + 0.5 - turn.at.z) * (turn.target.z + 0.5 - turn.at.z) >
              0,
          score: d - (dark ? 5 : 0) - (rock ? 2 : 0),
          phase: dark
            ? "拠点の暗い足場で照明の要否を確認"
            : "未確認の露頭で鉄の露出面を調査",
        });
      },
      (n) => n.endsWith("_stairs"),
    )();
    for (const { p, phase } of options.sort(
      (a, b) => Number(a.retrySide) - Number(b.retrySide) || a.score - b.score,
    )) {
      const step = { ...move(p, phase, 1.5), inspection: p };
      if (eligible(step)) return step;
    }
  }

  recordInspection(
    p: Point,
    arrived: boolean,
    w: World,
    memory: Experience | undefined,
  ) {
    this.inspections++;
    const c = w.context();
    this.missedInspection =
      !arrived && c.dimension === this.dimension && c.health > 0
        ? { at: { ...c.position }, target: p }
        : undefined;
    if (!arrived) {
      // A missed local stop excludes its vicinity, not the independent
      // restart attempt. Keep the original rest deadline and retry guard.
      this.excluded.push(p);
      return;
    }
    if (memory?.dimension !== c.dimension || c.health <= 0) return;
    const { x, y, z } = cell(p);
    const ground = w.block({ x, y: y - 1, z });
    if (!ground) return;
    memory.inspections = [
      ...this.inspected(w, c, memory)
        .filter((q) => distance(q, p) >= 8)
        .slice(-31),
      { x, y, z, ground, at: Date.now() },
    ];
  }
  plan<T extends Step = never>(
    w: World,
    c: Context,
    store: Point | undefined,
    reject: (p: Point) => boolean,
    recent: Point[] = [],
    checks?: DecisionChecks,
    seekIron = false,
    experience?: Experience,
    service?: Point,
    available?: (step: Walk) => boolean,
    exit?: () => { outside: Point; step: T } | undefined,
  ): Walk | NoInfer<T> | undefined {
    if (!["overworld", "minecraft:overworld"].includes(c.dimension)) {
      checks?.reject("探索", "地上の経路確認が利用不可");
      return;
    }
    if (
      c.dimension !== this.dimension ||
      (this.home &&
        distance(c.position, this.home) >
          (this.home.y - c.position.y >= 8 ? 114 : 68))
    ) {
      this.wallStop = undefined;
      this.samples = 0;
      this.faceStops = 0;
      this.dimension = c.dimension;
      this.home = undefined;
      this.attempts = [];
      this.opening = undefined;
      this.misses = 0;
      this.next = 0;
      this.nextDescent = 0;
      this.excluded = [];
      this.retryDescent = false;
      this.inspections = 0;
      this.missedInspection = undefined;
      this.homebound = false;
    }
    const home = this.home ?? store;
    if (!home) {
      checks?.reject("探索", "拠点が未確定");
      return;
    }
    if (Date.now() < this.next) {
      checks?.reject("探索", "探索の再開待ち", this.next);
      return;
    }
    // A supply run can return us to the workshop without a survey
    // return. The old mine landing is no longer our current approach.
    // Require a confirmed underground leg and the actual inside of the
    // workshop, not proximity to its chest on the far side of a wall.
    const interrupted =
      seekIron &&
      !this.homebound &&
      this.attempts.at(-1)?.stairSteps &&
      this.wallStop &&
      home.y - this.wallStop.y >= 8 &&
      Math.abs(c.position.y - home.y) <= 2
        ? exit?.()
        : undefined;
    if (interrupted) {
      this.clearApproach();
      this.nextDescent = 0;
      checks?.add("探索", "別の調達から作業場に帰着・下り道を再確認");
    }
    const switchRoute =
      seekIron && !!experience?.alarm && experience.until <= Date.now();
    // Reuse the lit approach only to reach a different working face.
    const approachHistory = switchRoute ? this.attempts : recent;
    const spent = (q: Point) => deferred(experience, "surface", q);
    if (this.misses)
      checks?.add(
        "探索",
        "今回の未到達 " + String(this.misses) + " 件 ・ 陸路のある候補に限定",
      );
    let attempts = 0;
    this.home = home;
    const plan = (
      p: Point,
      returning: boolean,
      range = returning ? 2.8 : 1.5,
    ): Walk => ({
      ...move(
        p,
        returning
          ? "資材の探索を終え拠点に戻る"
          : "食料と鉄を探す・周辺の地表を確認",
        range,
      ),
      survey: p,
      returning,
    });
    const deep = home.y - c.position.y >= 8;
    const back = () => {
      const remaining = distance(c.position, home);
      if (remaining <= 5 || reject(home)) return;
      if (deep) {
        const mouth = retrace(w, c, experience, reject);
        if (mouth) {
          checks?.add(
            "帰路",
            "開通済みの明るい通路を区間ごとに戻り上り階段を再確認",
          );
          return {
            ...plan(mouth, true),
            ...move(mouth, "水平坑道から階段の踊り場へ戻る", 0.55),
            via: true as const,
            retrace: true as const,
            // Only a prospecting return, never a retreat or a supply run.
            surveyRetreat: seekIron,
          };
        }
      }
      // A failed direct walk can leave us below the stairs but inside
      // the short-return radius. Keep looking for a usable intermediate leg.
      if (
        deep &&
        (remaining > 32 || (available && !available(plan(home, true))))
      )
        return this.returnLeg(w, c, home, reject, available, checks, "survey");
      if (w.safeApproach?.(home, "supply")) return plan(home, true);
      checks?.add("探索", "拠点までの直接移動に危険あり");
      if (!deep && experience?.alarm) {
        const leg = closerLeg(w, c.position, home, reject);
        if (leg)
          return {
            ...plan(leg, true),
            ...move(leg, "安全な陸路から拠点に接近", 1),
            via: true as const,
          };
      }
      if (!reject(home)) return plan(home, true);
    };
    // On a surface trip, prefer a real meal stop when hunger builds up.
    // If home is unavailable, keep looking for supplies in the field.
    if (!deep && this.attempts.length && c.food < 14) {
      const meal = back();
      if (meal) return meal;
    }
    // Resume a failed return from this trip even after pathfinding moved
    // us away from the last landing and a restart cleared the leg count.
    const last = recent.at(-1);
    if (
      this.homebound ||
      (deep &&
        !this.attempts.length &&
        ((experience?.depart &&
          experience.dimension === c.dimension &&
          experience.sites[0]?.key === "home/return" &&
          experience.sites[0].at >= experience.depart &&
          experience.sites[0].result === "未到達") ||
          (last && distance(c.position, last) < 3) ||
          retrace(w, c, experience, reject)))
    ) {
      if (distance(c.position, home) > 5) return back();
      this.pause();
      return;
    }
    // A surface detour plus two confirmed approaches can spend the three
    // ordinary legs before arrival. The remaining legs are for descent only.
    const onApproach = switchRoute && !!this.attempts.at(-1)?.stairSteps;
    const follow = (deep || onApproach) && seekIron && !this.misses;
    // Keep the original horizontal allowance across short service stops.
    // A new lower landing is progress, not another surface excursion.
    const extra = this.attempts.length >= 5;
    const tread = this.attempts.at(-1);
    const descending =
      extra &&
      follow &&
      deep &&
      tread?.stairSteps !== undefined &&
      tread.stairSteps > 0 &&
      tread.stairSteps <= 30 &&
      last &&
      distance(last, tread) === 0 &&
      distance(c.position, tread) < 3 &&
      tread.y < (this.attempts.at(-2)?.y ?? home.y);
    const remaining = extra
      ? this.attempts.reduce((left, leg) => {
          const n = leg.stairSteps;
          return n !== undefined && Number.isInteger(n) && n > 0 && n <= 30
            ? left - n
            : -Infinity;
        }, 150)
      : 20;
    if (
      follow &&
      this.attempts.length > 0 &&
      remaining > 0 &&
      last &&
      distance(c.position, last) < 3 &&
      home.y - last.y >= 8
    ) {
      // A relay return starts a fresh approach but can otherwise erase
      // the dry stop that sent us back. Reuse the short survey history,
      // never a permanent ban on the passage or the stairs beyond it.
      const since =
        this.relayEntry && switchRoute && experience.depart
          ? Math.max(
              experience.depart,
              experience.oreCutAt ?? 0,
              experience.sites.find((s) => s.result === "新しい岩面")?.at ?? 0,
            )
          : Infinity;
      const gallery = litGallery(
        w,
        c.position,
        home,
        reject,
        switchRoute
          ? recent.filter((p) => {
              const key = address("gallery", p);
              const site = experience.sites.find((s) => s.key === key);
              return (
                site &&
                (site.retry > Date.now() ||
                  (site.at >= since &&
                    experience.loop.includes(key) &&
                    (site.result === "初回到達" ||
                      site.result === "再訪・目標差分なし")))
              );
            })
          : recent,
        Math.min(20, remaining),
      );
      if (gallery) {
        if (extra)
          checks?.add(
            "探索",
            "階段の計画歩数の残り " +
              String(remaining) +
              " 歩以内で水平区間を調査",
          );
        checks?.add("探索", "既設照明までの水平な通路を確認");
        return {
          // Stopping one cell short of the marker leaves the wall out
          // of the adjacent cut search and sends us back empty again.
          ...plan(
            gallery,
            false,
            this.relayEntry && switchRoute ? 0.45 : undefined,
          ),
          gallery: true,
          phase: "鉄の探索・露出した岩場を調査・水平な坑道を確認",
        };
      }
    }
    if (this.attempts.length < (follow ? 5 : 3) || descending) {
      // Sample the outer ring after a dry trip. Remember confirmed
      // ground positions across restarts, never the location of unseen ore.
      // Finishing a repair can already put us on the first ring.
      // Continue out from that side rather than crossing the base again.
      const outward = !this.attempts.length && distance(c.position, home) >= 14;
      const bearing = outward
        ? Math.round(
            (Math.atan2(c.position.z - home.z, c.position.x - home.x) * 6) /
              Math.PI,
          )
        : this.turn;
      const reachable = surfaceRoutes(
        w,
        c.position,
        reject,
        this.misses ? 37 : 28,
      );
      const avoided = (q: Point) =>
        reject(q) ||
        spent(q) ||
        this.attempts.some((v) => distance(q, v) < 15) ||
        recent.slice(-9).some((v) => distance(q, v) < 11);
      // On depleted circuits survey a new face of the terrain. The old
      // landing rings are still useful when the house hides the ground.
      const depleted = seekIron && (recent.length >= 6 || switchRoute);
      if (
        depleted &&
        (recent.length >= 12 || switchRoute) &&
        (experience?.until ?? 0) <= Date.now() &&
        !this.misses &&
        Date.now() >= this.nextDescent
      ) {
        const landing = markedDescent(
          w,
          c.position,
          home,
          reject,
          approachHistory,
          checks,
          experience,
          service,
        );
        // Beyond the normal survey, each step must beat the deepest
        // confirmed stop. A flat detour or a return to an old tread
        // cannot grant more visits. Keep the existing floor search bounds.
        if (
          landing &&
          (!extra ||
            (landing.end.y < c.position.y &&
              this.attempts.every((a) => landing.end.y < a.y)))
        ) {
          checks?.add(
            "探索",
            extra
              ? "到達済みの足場より深い下段へ続行"
              : "既設の照明がある下り道まで陸路を確認",
          );
          return {
            ...plan(landing.end, false),
            // Stop on the working tread. At the ordinary survey radius
            // the previous stair can count as arrival and hide the wall.
            ...(landing.service || home.y - landing.end.y >= 14
              ? move(
                  landing.end,
                  "鉄の探索・露出した岩場を調査・既設の照明をたどる",
                  landing.service ? 0.45 : 0.75,
                )
              : {}),
            stairSteps: landing.steps,
            descentTarget: landing.target,
            alternativeLanding: landing.alternative,
            phase: "鉄の探索・露出した岩場を調査・既設の照明をたどる",
          };
        }
        // An enclosed workshop is not evidence that the mine is gone.
        // Probe the far side only on departure. Return just the door step:
        // the actual position after crossing must earn its own survey leg.
        const gate =
          !this.attempts.length && !deep
            ? (interrupted ?? exit?.())
            : undefined;
        if (
          gate &&
          markedDescent(
            w,
            gate.outside,
            home,
            reject,
            approachHistory,
            checks,
            experience,
            service,
          )
        ) {
          checks?.add(
            "探索",
            "作業場の出口から既設の下り道を確認・通過後に再評価",
          );
          return gate.step;
        }
        // Don't re-flood the same area on every idle observation.
        this.nextDescent = Date.now() + 20000;
        checks?.reject(
          "探索",
          "未訪問の目印に通じる下り道なし",
          this.nextDescent,
        );
      }
      if (deep || (onApproach && this.attempts.length >= 3)) return back();
      if (depleted && w.visibleFloor) {
        const bench = rockBench(w, c.position, home, avoided, reachable);
        if (bench) {
          checks?.add("探索", "視認した岩場まで陸路を確認", false);
          return {
            ...plan(bench, false),
            phase: "鉄の探索・露出した岩場を調査",
          };
        }
      }
      let recentSkipped = 0,
        unsafeLegs = 0,
        blockedGround = 0;
      const visited = (q: Point) => {
        if (
          reject(q) ||
          spent(q) ||
          this.attempts.some((v) => distance(q, v) < 15)
        )
          return true;
        if (!recent.slice(-9).some((v) => distance(q, v) < 11)) return false;
        recentSkipped++;
        return true;
      };
      let alternate: Point | undefined;

      for (const radius of outward
        ? [32, 44, 20]
        : this.attempts.length === 1
          ? recent.length > 3
            ? [48, 32]
            : [32, 44]
          : [20, 30]) {
        for (let i = 0; i < 12; i++) {
          // Shift the bearing between the old spokes on a new circuit.
          const angle = ((bearing + i + (depleted ? 0.5 : 0)) * Math.PI) / 6;

          const x = Math.floor(home.x + Math.cos(angle) * radius),
            z = Math.floor(home.z + Math.sin(angle) * radius);
          attempts++;
          const p = landing(w, c.position, x, z, home.y, visited, reject);
          if (!p) continue;
          if (this.misses && !reachable(p)) {
            blockedGround++;
            continue;
          }
          if (w.safeApproach?.(p, "travel") === false) {
            unsafeLegs++;
            alternate ??= p;
            continue;
          }
          return plan(p, false);
        }
      }

      checks?.add(
        "探索",
        "候補 " +
          String(attempts) +
          " / 再訪 " +
          String(recentSkipped) +
          " / 接近に危険 " +
          String(unsafeLegs) +
          " / 陸路なし " +
          String(blockedGround),
        true,
      );
      // Revisit an approach only if every new sector was eliminated,
      // including at least one for travel safety. Keep the current trip's
      // exclusion radius and the travel (not work-site) line-of-fire test.
      if (
        unsafeLegs &&
        recentSkipped &&
        !this.attempts.length &&
        distance(c.position, home) < 12
      ) {
        const connected = surfaceRoutes(
          w,
          c.position,
          reject,
          36,
          undefined,
          (n) => n.endsWith("_stairs"),
        );
        const avoidRepeat = (q: Point) =>
          reject(q) ||
          spent(q) ||
          recent.slice(-3).some((v) => distance(q, v) < 8);
        for (let i = 0; i < 24; i++) {
          const a = ((bearing * 2 + i) * Math.PI) / 12;
          const q = landing(
            w,
            c.position,
            Math.floor(c.position.x + 18 * Math.cos(a)),
            Math.floor(c.position.z + 18 * Math.sin(a)),
            home.y,
            avoidRepeat,
            reject,
          );
          if (q && connected(q)) {
            if (w.safeApproach?.(q, "travel") === false) {
              alternate ??= q;
              continue;
            }
            checks?.add("探索", "陸路を確認・以前通った方面も再検討");
            return plan(q, false);
          }
        }
        if (!alternate) checks?.reject("探索", "再訪範囲を広げても陸路なし");
      }
      if (alternate) return plan(alternate, false);
    }
    checks?.reject(
      "探索",
      attempts ? String(attempts) + " 方向候補で着地点なし" : "今回の訪問上限",
    );
    if (!this.attempts.length) return;
    if (distance(c.position, home) > 5) return back();
    this.pause();
  }
  returnLeg(
    w: World,
    c: Context,
    home: Point,
    reject: (p: Point) => boolean,
    available?: (step: Walk) => boolean,
    checks?: DecisionChecks,
    purpose: "survey" | "smelt" | "relay" = "smelt",
  ): Walk | undefined {
    if (reject(home)) return;
    const from = c.position;
    const via = climbBack(w, from, home, reject);
    const leg = (target: Point, phase: string, range: number): Walk => ({
      ...move(target, phase, range),
      survey: target,
      returning: true,
      ...(target !== home ? { via: true as const } : {}),
    });
    const primary = via
      ? leg(
          via,
          purpose !== "smelt"
            ? "資材探索の帰路・階段を上る"
            : "製錬の帰路・照明をたどって階段を上る",
          1.5,
        )
      : leg(
          home,
          purpose !== "smelt"
            ? "資材の探索を終え拠点に戻る"
            : "製錬の帰路・拠点への経路を探索",
          2.8,
        );
    if (!available || available(primary)) {
      checks?.add(
        "探索",
        via
          ? "上りの足場を確認・地上へ戻る"
          : "上りの中継地点は未確定・拠点への経路を直接探索",
      );
      return primary;
    }
    // The stair may only come into view after crossing a level gallery.
    // A waypoint must make net progress even with the arrival tolerance.
    // At a relay the last cell can expose a workface behind a corner.
    // Spend the smaller arrival tolerance on shorter connected legs.
    const relay = purpose === "relay";
    const left = distance(from, home);
    const candidates: Point[] = [];
    surfaceRoutes(
      w,
      from,
      reject,
      28,
      (p) => {
        if (
          p.y >= Math.floor(from.y) &&
          distance(p, home) <= left - (relay ? 3 : 4) &&
          distance(p, primary.survey) >= 3 &&
          !w.block(p)?.endsWith("_door")
        )
          candidates.push(p);
      },
      (n) => galleryFloor(n) || n.endsWith("_stairs"),
    )();
    for (const p of candidates.sort(
      (a, b) => distance(a, home) - distance(b, home),
    )) {
      const step = leg(
        p,
        "帰路の未到達区間を避けて坑道の中継点へ",
        relay ? 0.45 : 1,
      );
      if (available(step)) {
        checks?.add("帰路", "再試行待ちの間に開通済みの区間を進む");
        return step;
      }
    }
  }
  private wallStop: Point | undefined;
  private branch: Branch | undefined;
  private alternativeLanding = false;
  private faceStops = 0;
  private galleryStop = false;
  private relayEntry: Point | undefined;
  private resumedFace = false;
  resumeLevel(c: Context, home: Point) {
    this.dimension = c.dimension;
    this.home = home;
    this.recordResult(
      {
        phase: "採鉄高度で作業位置を再確認",
        survey: cell(c.position),
        gallery: true,
        resumeFace: true,
        returning: false,
      },
      true,
    );
  }
  resumeWorkshop(c: Context, home: Point, entry: Point) {
    this.dimension = c.dimension;
    this.home = home;
    if (
      this.branch ||
      (this.relayEntry &&
        this.wallStop &&
        distance(this.wallStop, cell(c.position)) === 0)
    )
      return;
    this.recordResult(
      {
        phase: "前線から再開",
        survey: cell(c.position),
        gallery: true,
        relayEntry: entry,
        returning: false,
      },
      true,
    );
  }
  get returningToBase() {
    return this.homebound;
  }
  get onDescent() {
    return (
      !!this.wallStop &&
      !this.branch &&
      !this.homebound &&
      !this.misses &&
      !!this.attempts.at(-1)?.stairSteps
    );
  }
  get undergroundWork() {
    return !!this.opening || !!this.wallStop || !!this.branch;
  }
  // A workshop can be deep underground itself. Its vertical offset
  // alone cannot distinguish the workshop from a previously visited
  // working tread. Require the actual stop, never just a nearby marker.
  revisitedLanding(c: Context, e: Experience, now: number) {
    const here = cell(c.position);
    if (
      !this.wallStop ||
      !this.home ||
      this.relayEntry ||
      this.misses ||
      this.dimension !== c.dimension ||
      e.dimension !== c.dimension ||
      !e.depart ||
      !canWorkAtDepth(this.home, here.y, this.resumedFace) ||
      !onIronLevel(this.home, here.y)
    )
      return false;
    if (this.branch) return true;
    if (!e.alarm || distance(here, this.wallStop) !== 0) return false;
    const stop = address(this.galleryStop ? "gallery" : "stairs", here);
    return e.sites.some(
      (s) =>
        s.key === stop &&
        s.at >= (e.depart ?? now) &&
        s.at <= now &&
        s.result === "再訪・目標差分なし",
    );
  }
  branchStep(
    w: World,
    c: Context,
    reject: (q: Point) => boolean,
    e: Experience,
    checks?: DecisionChecks,
    canIlluminate = true,
    canBridge = false,
  ) {
    const here = cell(c.position);
    if (
      (!e.alarm &&
        !this.relayEntry &&
        // A confirmed descent is a work site even when a recent iron
        // pickup cleared the stall alarm. Keep the dry-trip cooldown.
        !(
          e.depart &&
          (this.branch ||
            this.resumedFace ||
            (this.onDescent && e.descended && e.until <= Date.now()))
        )) ||
      !this.wallStop ||
      !this.home ||
      this.dimension !== c.dimension ||
      this.misses ||
      !canWorkAtDepth(this.home, here.y, this.resumedFace)
    ) {
      if (this.wallStop) checks?.reject("掘進", "作業高度または到達条件外");
      return;
    }
    if (checks && !this.branch && !climbBack(w, here, this.home, reject))
      checks.add("掘進", "上り道は未確定・現地の岩面を調査");
    const rested = (branch: Branch) =>
      e.dryPassages?.some(
        (d) => d.retry > Date.now() && d.key === passageKey(branch),
      );
    if (this.branch) {
      let stop = "";
      const straight = segment(
        w,
        c,
        this.branch,
        reject,
        e,
        (reason) => {
          stop = reason;
        },
        canIlluminate,
        canBridge,
        !!this.relayEntry,
      );
      if (straight) {
        // On a repeat trip, an open workshop corridor may lead only to
        // exhausted junctions. Prefer a visible, non-overlapping new cut.
        if (
          this.relayEntry &&
          straight.kind === "walk" &&
          straight.p.y === here.y &&
          rested(this.branch)
        ) {
          const side = crosscut(
            w,
            c,
            this.branch,
            reject,
            e,
            "visibleFace",
            canIlluminate,
          );
          if (side && !overlap(e, here, side.branch)) {
            checks?.add("掘進", "前回収穫のない通路から未調査の側壁へ転進");
            return side;
          }
        }
        if (
          straight.kind === "dig" &&
          straight.p.y === here.y + 1 &&
          !straight.rock.endsWith("_ore")
        ) {
          const cost = overlap(e, here, this.branch);
          const other = cost
            ? crosscut(w, c, this.branch, reject, e)
            : undefined;
          if (other && overlap(e, here, other.branch) < cost) {
            checks?.add("掘進", "既設坑道に沿う重複を避けて転進");
            return other;
          }
          const sample = lateralSample(w, c, this.branch, e, reject);
          if (sample) return sample;
        }
        return straight;
      }
      const side = crosscut(
        w,
        c,
        this.branch,
        reject,
        e,
        !!this.relayEntry,
        canIlluminate,
      );
      if (side) {
        checks?.add("掘進", "直進先から見えている横の通路・岩面へ転進");
        return side;
      }
      checks?.reject("掘進", stop);
      // Cutting a head block can reveal a stair under it. No horizontal
      // step has been walked yet, so a crosscut may not have a valid tip.
      // Keep the same landing history and require a workable, visible face.
      if (stop === preservedTread && !this.galleryStop && !this.homebound)
        return this.inspectLanding(w, c, reject, e, checks, rested);
      // A dry bank one step above the flooded heading can itself be the
      // next work site. Keep a reachable tip ahead of starting a new cut.
      if (
        !localPassageEnd(c, e) ||
        here.y !== this.branch.origin.y + 1 ||
        !onIronLevel(this.home, here.y) ||
        c.food < 12 ||
        !galleryFloor(w.block({ ...here, y: here.y - 1 }) ?? "") ||
        nearbyTip(w, c, e, reject)
      )
        return;
    }
    // The next marker can be inside a hostile mob's reach. Prefer a
    // deeper safe stop, otherwise work from the last covered landing.
    if (
      !this.branch &&
      this.home.y - here.y < 30 &&
      !this.alternativeLanding &&
      !this.galleryStop &&
      markedDescent(w, c.position, this.home, reject, this.attempts)?.preferred
    )
      return;
    if (!this.branch && distance(here, this.wallStop) > 2) return;
    // Resume only from the witnessed landing and recheck each block,
    // support, sight line, hazard and light before advancing.
    const remember = e.passage;
    let passage: ReturnType<typeof segment>;
    let onward: ReturnType<typeof segment>;
    let lastCut: ReturnType<typeof segment>;
    let fallback: ReturnType<typeof segment>;
    let score = Infinity;
    if (
      !this.branch &&
      remember &&
      !rested(remember) &&
      Date.now() >= remember.at &&
      Date.now() - remember.at < 3600000 &&
      distance(here, remember.origin) === 0
    ) {
      const again = segment(
        w,
        c,
        { origin: here, dx: remember.dx, dz: remember.dz },
        reject,
        e,
        undefined,
        canIlluminate,
        canBridge,
      );
      // Finishing a cut and advancing an active branch keep priority.
      // Before walking an old passage again, compare the exposed faces.
      if (again && (!remember.walked || again.kind === "dig")) {
        if (
          again.kind !== "dig" ||
          again.p.y !== here.y + 1 ||
          again.rock.endsWith("_ore") ||
          !overlap(e, here, remember)
        )
          return again;
        fallback = again;
        score = overlap(e, here, remember);
      }
      passage = again;
    }
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const attempt = segment(
        w,
        c,
        { origin: here, dx, dz },
        reject,
        e,
        (reason) => checks?.reject("岩面", reason),
        canIlluminate,
        canBridge,
      );
      if (rested({ origin: here, dx, dz })) {
        if (attempt?.kind === "dig" && !attempt.rock.endsWith("_ore")) {
          checks?.add("掘進", "前回鉄を得られなかった方向より別の岩面を優先");
          lastCut ??= attempt;
          continue;
        }
        if (attempt?.kind !== "dig") continue;
      }
      if (attempt?.kind === "dig") {
        const cost =
          attempt.p.y === here.y + 1 && !attempt.rock.endsWith("_ore")
            ? overlap(e, here, attempt.branch)
            : 0;
        if (!cost) {
          if (fallback) checks?.add("掘進", "既設坑道と重ならない岩面を優先");
          return attempt;
        }
        if (cost < score) {
          score = cost;
          fallback = attempt;
        }
        continue;
      }
      if (this.branch) continue;
      // The exit beyond the workshop may predate the retained probe history.
      // Only credit a step after walking it, never from the relay geometry.
      if (
        this.relayEntry &&
        distance(here, this.wallStop) === 0 &&
        dx === Math.sign(here.x - this.relayEntry.x) &&
        dz === Math.sign(here.z - this.relayEntry.z)
      )
        onward = attempt;
      if (
        attempt &&
        e.sites.some(
          (s) =>
            s.key === address("probe", attempt.p) && s.result === "新しい岩面",
        )
      ) {
        passage ??= attempt;
      }
    }
    if (fallback) return fallback;
    if (lastCut) {
      checks?.add("掘進", "別の岩面がないため前回の方向を再調査");
      return lastCut;
    }
    if (this.branch) return;
    if (onward) {
      checks?.add("掘進", "中継拠点の先の通路を再確認して続行");
      return onward;
    }
    if (passage) {
      checks?.add("掘進", "前回開いた通路を再検証して続行");
      return passage;
    }
    // An unproductive trip is evidence about yield, not a blocked exit.
    // Prefer every fresh option above, then revalidate the workshop exit.
    if (this.relayEntry && distance(here, this.wallStop) === 0) {
      const dx = Math.sign(here.x - this.relayEntry.x);
      const dz = Math.sign(here.z - this.relayEntry.z);
      const exit = { origin: here, dx, dz };
      if (Math.abs(dx) + Math.abs(dz) === 1 && rested(exit)) {
        const retry = segment(
          w,
          c,
          exit,
          reject,
          e,
          (reason) => checks?.reject("岩面", reason),
          canIlluminate,
          canBridge,
        );
        if (retry) {
          checks?.add("掘進", "代替の岩面がないため前線の奥を再確認");
          return retry;
        }
      }
    }
    checks?.reject("掘進", "到着地点の四方に試掘面・再開可能な通路なし");
    return this.inspectLanding(w, c, reject, e, checks, rested);
  }
  private inspectLanding(
    w: World,
    c: Context,
    reject: (q: Point) => boolean,
    e: Experience,
    checks: DecisionChecks | undefined,
    rested: (branch: Branch) => boolean | undefined,
  ) {
    const here = cell(c.position);
    if (
      !this.home ||
      this.faceStops >= 2 ||
      // A gallery ends the long-range survey, but is still a work site.
      // Allow a local move only to a face already seen from this stop.
      (!this.galleryStop &&
        (!this.attempts.at(-1)?.stairSteps || this.homebound)) ||
      e.until > Date.now() ||
      reject(here)
    )
      return;
    // Spend only unused steps, including the first approach in the cost.
    // A change of footing is an inspection, never a new face or a yield.
    const budget = this.attempts.reduce(
      (n, leg) => n - (leg.stairSteps ?? 30),
      150,
    );
    if (budget < 1) return;
    const home = this.home;
    const depth = new Map<Point, number>();
    const supported: Point[] = [];
    const inspections: Point[] = [];
    surfaceRoutes(
      w,
      here,
      reject,
      Math.min(4, budget),
      (p, parent) => {
        const prev = depth.get(parent);
        if (
          (prev === undefined && distance(parent, here) !== 0) ||
          home.y - p.y < 14 ||
          p.y < lowestIronLanding(home) ||
          !/^(air|torch)$/u.test(w.block(p) ?? "") ||
          !/^(stone|andesite|granite|diorite|tuff)$/u.test(
            w.block({ ...p, y: p.y - 1 }) ?? "",
          )
        )
          return;
        depth.set(p, (prev ?? 0) + 1);
        if (
          this.attempts.some((a) => distance(p, a) === 0) ||
          e.sites.some(
            (s) =>
              s.key === address("stairs", p) &&
              (s.retry > Date.now() || Date.now() - s.at < 900000),
          )
        )
          return;
        // Look from the actual player. Only an exposed face can motivate a
        // move. Re-run segment from the new position before any excavation.
        let witnessed = false;
        for (const [dx, dz] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const head = { x: p.x + dx, y: p.y + 1, z: p.z + dz };
          if (
            !reject(head) &&
            w.visibleFloor?.({ ...head, y: head.y + 1 }) &&
            /^(stone|granite|diorite|andesite|tuff)$/u.test(
              w.block(head) ?? "",
            ) &&
            !e.sites.some(
              (s) => s.key === address("probe", head) && s.retry > Date.now(),
            )
          ) {
            const branch = { origin: p, dx, dz };
            if (rested(branch)) continue;
            witnessed = true;
            // Preview reachability only. Recheck visibility after moving.
            if (
              segment(w, { ...c, position: p }, branch, reject, e)?.kind ===
              "dig"
            ) {
              supported.push(p);
              return;
            }
          }
        }
        if (witnessed && !this.galleryStop && !this.branch) inspections.push(p);
      },
      (n) => n === "tuff",
    )();
    for (const p of [...supported, ...inspections]) {
      const steps = depth.get(p);
      if (!steps) continue;
      if (supported.includes(p) && inspections.length)
        checks?.add(
          "岩面",
          "見えている岩壁のうち支持・周囲の安全条件を満たす候補を優先",
        );
      checks?.add(
        "探索",
        "露出した岩壁を視認・足場を" + String(steps) + "歩移動して再確認",
      );
      return { kind: "inspect" as const, p, steps };
    }
  }
  rememberBranch(branch: Branch, ok: boolean) {
    if (!ok) {
      this.wallStop = undefined;
      this.branch = undefined;
      return;
    }
    this.branch = branch;
  }

  private samples = 0;

  sampleWall(
    w: World,
    c: Context,
    reject: (p: Point) => boolean,
    checks?: DecisionChecks,
  ) {
    const at = this.wallStop,
      home = this.home;
    const here = {
      x: Math.floor(c.position.x),
      y: Math.floor(c.position.y),
      z: Math.floor(c.position.z),
    };
    if (
      !home ||
      !at ||
      this.dimension !== c.dimension ||
      this.misses ||
      distance(here, at) > 2 ||
      home.y - here.y < 34 ||
      here.y < lowestIronLanding(home)
    )
      return;
    if (reject(here) || !w.visibleFloor) {
      checks?.reject("探索", "試掘位置の制限または視認情報なし");
      return;
    }
    let nearest: { position: Point; rock: string; steps: number } | undefined;
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      // Only the first visible face along a straight, eye-level line.
      // A newly opened hole can reveal the next face on a later observation.
      // Bound this scan by arm reach, not by the number of samples taken.
      const reach = 4.5;
      for (
        let step = 1;
        step <= Math.ceil(reach) && (!nearest || step < nearest.steps);
        step++
      ) {
        const p = {
          x: here.x + dx * step,
          y: here.y + 1,
          z: here.z + dz * step,
        };
        if (
          Math.hypot(p.x + 0.5 - c.position.x, p.z + 0.5 - c.position.z) >
            reach ||
          reject(p)
        )
          break;
        const rock = w.block(p);
        if (rock === "air" || rock === "cave_air") continue;
        // Leave the walked staircase intact when sampling lateral rock.
        if (
          step > 1 &&
          w.block({ ...p, y: here.y }) !== "air" &&
          w.block({ ...p, y: here.y + 2 }) === "air"
        )
          break;
        const above = { ...p, y: p.y + 1 };
        if (
          !rock ||
          !/^(stone|granite|diorite|andesite|tuff)$/u.test(rock) ||
          !w.visibleFloor(above)
        )
          break;
        // Do not prefer the far end of a tunnel over a reachable side wall.
        if (!nearest || step < nearest.steps)
          nearest = { position: p, rock, steps: step };
        break;
      }
    }
    if (nearest) {
      checks?.add(
        "探索",
        "試掘候補を視認 ・ この往復で実施 " + String(this.samples) + " 回",
      );
      return { position: nearest.position, rock: nearest.rock };
    }
    checks?.reject("探索", "試掘できる岩壁なし");
  }
  recordSample(ok: boolean) {
    if (ok) this.samples++;
    else this.wallStop = undefined;
  }

  get resumeAt() {
    return this.next;
  }
  private clearApproach() {
    this.faceStops = 0;
    this.branch = undefined;
    this.samples = 0;
    this.wallStop = undefined;
    this.homebound = false;
    this.attempts = [];
    this.opening = undefined;
    this.misses = 0;
    this.inspections = 0;
    this.missedInspection = undefined;
  }
  private pause() {
    const empty = this.misses > 0 && this.misses === this.attempts.length;
    this.clearApproach();
    this.excluded = [];
    this.retryDescent = false;
    this.next = Date.now() + (empty ? 60000 : 180000);
    this.reconsiderAt = empty ? Infinity : Date.now() + 20000;
    this.home = undefined;
  }
  recordResult(
    a: Walk,
    arrived: boolean,
    recent: Point[] = [],
    dimension = this.dimension,
  ) {
    this.opening = undefined;
    if (a.inspectFace) {
      this.faceStops++;
      if (!arrived || this.faceStops >= 2) this.homebound = true;
    }
    this.branch = undefined;
    this.galleryStop = arrived && a.gallery === true && !a.returning;
    this.alternativeLanding = arrived && a.alternativeLanding === true;
    this.wallStop =
      arrived && !a.returning && (a.stairSteps !== undefined || a.gallery)
        ? a.survey
        : undefined;
    if (a.returning) {
      if (a.via || !arrived) {
        this.homebound = true;
        if (!arrived) this.next = Date.now() + 15000;
        return;
      }
      this.pause();
      return;
    }
    if (a.restartFrom) {
      this.reconsiderAt = Infinity;
      if (!arrived) {
        this.excluded.push(a.survey);
        // Keep the original pause and attempt history. Only another
        // connected descent can restart it after the normal grace period.
        if (!a.gallery) {
          this.retryDescent = true;
          this.reconsiderAt = Date.now() + 20000;
        }
        return;
      }
      this.retryDescent = false;
      // A departure from a nearby bed can bypass the workshop. A prior
      // return has cleared home and a fresh planner has no dimension yet.
      this.dimension = dimension;
      this.home = a.restartFrom;
      this.next = 0;
    }
    this.relayEntry = arrived ? a.relayEntry : undefined;
    this.resumedFace = arrived && !!a.resumeFace;
    if (this.relayEntry || this.resumedFace) {
      // This is a new underground work site within the same expedition.
      this.homebound = false;
      this.faceStops = 0;
      this.attempts = [];
      this.opening = undefined;
      this.misses = 0;
      this.next = 0;
    } else if (a.gallery) this.homebound = true;
    this.attempts.push(
      arrived && a.stairSteps !== undefined
        ? { ...a.survey, stairSteps: a.stairSteps }
        : a.survey,
    );
    this.turn = (this.turn + (this.attempts.length === 1 ? 1 : 2)) % 12;
    if (!arrived) {
      this.misses++;
      return;
    }
    recent.push(a.survey);
    if (recent.length > 18) recent.shift();
  }
}

// Probe sparse columns near the current elevation. Only visible natural
// walking surfaces count. Do not use ore names or tunnel through a bank.
// Check a continuous route in both directions (surfaceRoutes steps +/-1).
function rockBench(
  w: World,
  from: Point,
  home: Point,
  avoid: (p: Point) => boolean,
  reachable: (p: Point) => boolean,
) {
  const rock = /^(?:stone|andesite|diorite|granite)$/u;
  for (const radius of [18, 13, 9, 22]) {
    for (let i = 0; i < 24; i++) {
      const angle = (i * Math.PI) / 12;
      const x = Math.floor(from.x + radius * Math.cos(angle)),
        z = Math.floor(from.z + radius * Math.sin(angle));
      for (let y = Math.floor(from.y) + 4; y >= Math.floor(from.y) - 6; y--) {
        const p = { x, y, z };
        if (
          !rock.test(w.block({ x, y: y - 1, z }) ?? "") ||
          w.block(p) !== "air" ||
          w.block({ x, y: y + 1, z }) !== "air" ||
          distance(p, home) > 48 ||
          distance(p, home) < 12 ||
          avoid(p) ||
          !w.visibleFloor?.(p, true)
        )
          continue;
        if (reachable(p)) return p;
      }
    }
  }
}

// A surface waypoint is only a candidate. The movement controller still
// verifies a path and the next decision uses fresh terrain and threats.
function landing(
  w: World,
  from: Point,
  x: number,
  z: number,
  elevation: number,
  reject: (p: Point) => boolean,
  blocked: (p: Point) => boolean,
) {
  for (let dy = 6; dy >= -8; dy--) {
    const y = Math.floor(elevation) + dy;
    const p = { x, y, z };
    if (
      !/^(?:grass_block|magma_block|stone|dirt|podzol|gravel|andesite|granite)$/u.test(
        w.block({ ...p, y: y - 1 }) ?? "",
      ) ||
      !/^(?:air|short_grass|fern)$/u.test(w.block(p) ?? "") ||
      w.block({ ...p, y: y + 1 }) !== "air"
    )
      continue;
    if (distance(p, from) < 9 || distance(p, from) > 37 || reject(p)) return;

    const steps = Math.ceil(distance(p, from));
    for (let k = 1; k < steps; k++) {
      const q = {
        x: Math.floor(from.x + ((x - from.x) * k) / steps),
        y: Math.floor(from.y + ((y - from.y) * k) / steps),
        z: Math.floor(from.z + ((z - from.z) * k) / steps),
      };
      if (blocked(q)) return;
    }
    return p;
  }
}

// Respect protected cells even on a direct route. Every new leg must make
// measurable progress, even when the pathfinder stops short of the target.
export function shelterLeg(
  w: World,
  from: Point,
  home: Point,
  blocked: (p: Point) => boolean,
  purpose: "travel" | "supply" = "travel",
) {
  const remaining = distance(from, home);
  if (remaining < 18) return;
  let fallback: Point | undefined;
  const bearing = Math.atan2(home.z - from.z, home.x - from.x);
  for (const radius of [22, 12]) {
    for (const turn of [0, 1, -1, 2, -2, 3, -3]) {
      const angle = bearing + (turn * Math.PI) / 9;
      const p = landing(
        w,
        from,
        Math.floor(from.x + radius * Math.cos(angle)),
        Math.floor(from.z + radius * Math.sin(angle)),
        from.y,
        (q) => distance(q, home) > remaining - 5 || blocked(q),
        blocked,
      );
      if (p && w.safeApproach?.(p, purpose) !== false) return p;
      fallback ??= p;
    }
  }
  return fallback;
}

export function closerLeg(
  w: World,
  from: Point,
  home: Point,
  reject: (p: Point) => boolean,
  fromField = false,
) {
  const initial = distance(from, home);
  const options: Point[] = [];
  surfaceRoutes(
    w,
    from,
    reject,
    18,
    (q) => {
      if (distance(q, home) <= initial - 4 && !w.block(q)?.endsWith("_door"))
        options.push(q);
    },
    (n) => n.endsWith("_stairs") || (fromField && n === "farmland"),
  )();
  return (
    options
      .sort((a, b) => distance(a, home) - distance(b, home))
      .find((q) => w.safeApproach?.(q, "travel")) ?? options[0]
  );
}

// Lazily flood the observed walking surface once per decision. Several banks
// may share the same doorway. Never excavate a shortcut or cross open water.
// The body still validates actual movement, including door interactions.
export function surfaceRoutes(
  w: Pick<World, "block">,
  from: Point,
  reject: (p: Point) => boolean,
  limit = 54,
  discovered?: (p: Point, from: Point) => void,
  additionalFloor?: (name: string) => boolean,
  surveyBudget = 6800,
) {
  const start = {
    x: Math.floor(from.x),
    y: Math.floor(from.y),
    z: Math.floor(from.z),
  };
  const id = (q: Point) => [q.x, q.y, q.z].join(",");
  const floor =
    /^(?:grass_block|magma_block|dirt|dirt_path|stone|smooth_stone|iron_block|glass|stone_bricks|cobblestone|bricks|polished_deepslate|deepslate_tiles|andesite|granite|diorite|gravel|podzol|[a-z_]+_planks)$/u;
  const open = (p: Point) => {
    const b = w.block(p);
    return (
      !!b &&
      (/^(?:air|cave_air|fire|soul_fire|sweet_berry_bush|wither_rose|short_grass|fern|torch|wall_torch|[a-z_]+_pressure_plate)$/u.test(
        b,
      ) ||
        b.endsWith("_fence_gate") ||
        (b.endsWith("_door") && b !== "iron_door"))
    );
  };
  const queue = [{ p: start, n: 0 }];
  const seen = new Set([id(start)]);
  let head = 0;
  // With no destination, enumerate the bounded, connected surface for
  // the discovery callback. A scan never certifies arrival.
  return (target?: Point) => {
    const key = target ? id(target) : "";
    // Full surveys have their own horizontal and step budgets.
    const budget = target ? 4800 : surveyBudget;
    while (!seen.has(key) && head < queue.length && head < budget) {
      const cur = queue[head++];
      if (!cur || cur.n >= limit) break;
      for (const [dx, dz] of [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
      ] as const) {
        const x = cur.p.x + dx,
          z = cur.p.z + dz;
        for (const dy of [0, 1, -1]) {
          const y = cur.p.y + dy,
            p = { x, y, z },
            ground = { x, y: y - 1, z };
          if (seen.has(id(p))) break;
          const support = w.block(ground) ?? "";
          if (
            (!floor.test(support) && !additionalFloor?.(support)) ||
            // Only routes that explicitly admit tilled soil can cross a
            // wheat row. The crop occupies the feet, never the head.
            (!open(p) && !(support === "farmland" && w.block(p) === "wheat")) ||
            !open({ x, y: y + 1, z })
          )
            continue;
          if (
            (dy > 0 && !open({ ...cur.p, y: y + 1 })) ||
            (dy < 0 && !open({ x, y: y + 2, z })) ||
            reject(ground) ||
            reject(p) ||
            reject({ x, y: y + 1, z })
          )
            break;
          seen.add(id(p));
          discovered?.(p, cur.p);
          queue.push({ p, n: cur.n + 1 });
          break;
        }
      }
    }
    return seen.has(key);
  };
}

// Only after a failed patrol leg. Require a connected, loaded walking surface
// all the way to the requested point. A waypoint is never a patrol visit.
export function patrolWaypoint(
  w: World,
  from: Point,
  target: Point,
  reject: (p: Point) => boolean,
) {
  const prev = new Map<string, Point>();
  const id = (p: Point) => [p.x, p.y, p.z].join(",");
  if (distance(from, target) > 55 || reject(target)) return;
  const reachable = surfaceRoutes(w, from, reject, 54, (p, parent) =>
    prev.set(id(p), parent),
  );
  if (!reachable(target)) return;
  const path: Point[] = [];
  let p = prev.get(id(target));
  while (p) {
    path.push(p);
    p = prev.get(id(p));
  }
  // Aim beyond a corner, never at a door leaf. Exclude the goal radius and
  // points already within reach, even on a winding path.
  for (const q of path.slice(-9)) {
    if (
      distance(q, from) < 3 ||
      distance(q, target) < 2 ||
      w.block(q)?.endsWith("_door")
    )
      continue;
    return q;
  }
}

// Follow an existing marked descent, never the location of underground
// resources. Only the walking surface and placed lighting inform this route.
// The separate ore survey has to see a face on arrival before it can mine.
// A broad flood around the house can exhaust its budget before reaching
// the marker. Re-check a short, previously travelled approach on foot.
// No digging or discovery is authorized by this entry waypoint.
export function rememberedEntry(
  w: World,
  from: Point,
  home: Point,
  reject: (p: Point) => boolean,
  e: Experience,
) {
  const now = Date.now();
  if (distance(from, home) > 13) return;
  const entries = e.sites.flatMap((site) => {
    if (
      !site.key.startsWith("stairs/") ||
      site.result === "未到達" ||
      site.at > now ||
      now - site.at > 3600000
    )
      return [];
    const [, x = NaN, y = NaN, z = NaN] = site.key.split("/").map(Number);
    const p = { x, y, z };
    return Number.isInteger(x) &&
      Number.isInteger(y) &&
      Number.isInteger(z) &&
      distance(p, home) >= 14 &&
      distance(p, home) <= 30 &&
      home.y - y >= 2 &&
      home.y - y < 8 &&
      distance(from, p) > 6
      ? [p]
      : [];
  });
  if (!entries.length) return;
  const previous = new Map<string, Point>();
  const key = (q: Point) => [q.x, q.y, q.z].join(",");
  const connected = surfaceRoutes(
    w,
    from,
    reject,
    30,
    (q, parent) => previous.set(key(q), parent),
    (n) => n.endsWith("_stairs"),
  );
  for (const end of entries) {
    if (!connected(end)) continue;
    let steps = 0;
    let q: Point | undefined = end;
    while (q && previous.has(key(q))) {
      steps++;
      q = previous.get(key(q));
    }
    if (q && !previous.has(key(q)) && steps > 0 && steps <= 30)
      return { end, steps };
  }
}

function markedDescent(
  w: World,
  from: Point,
  home: Point,
  reject: (p: Point) => boolean,
  recent: Point[],
  checks?: DecisionChecks,
  memory?: Experience,
  service?: Point,
  excluded: readonly Point[] = [],
) {
  const prev = new Map<Point, Point>();
  const landings: Point[] = [];
  let markers = 0,
    dim = 0,
    threats = 0,
    visited = 0;
  surfaceRoutes(
    w,
    from,
    (p) => distance(p, home) > (home.y - from.y >= 8 ? 110 : 65) || reject(p),
    84,
    (p, parent) => {
      prev.set(p, parent);
      if (
        home.y - p.y < 8 ||
        p.y < lowestIronLanding(home) ||
        p.y > from.y - 3 ||
        w.block(p) !== "torch" ||
        !/^(stone|andesite|granite|diorite|tuff)$/u.test(
          w.block({ ...p, y: p.y - 1 }) ?? "",
        )
      )
        return;
      markers++;
      let cursor: Point | undefined = p;
      for (let i = 0; i < 3; i++) {
        const up: Point | undefined = prev.get(cursor);
        if (up?.y !== cursor.y + 1) return;
        cursor = up;
      }
      landings.push(p);
    },
    (n) => n.endsWith("_stairs") || n === "tuff",
  )();
  let fallback:
    | {
        end: Point;
        target: Point;
        steps: number;
        alternative: boolean;
        service: boolean;
        preferred: boolean;
      }
    | undefined;
  for (const target of landings.sort((a, b) => a.y - b.y)) {
    if (recent.slice(-9).some((q) => distance(q, target) < 5)) {
      visited++;
      continue;
    }
    const path: Point[] = [];
    let p: Point | undefined = target;
    while (p && prev.has(p)) {
      path.push(p);
      p = prev.get(p);
    }
    path.reverse();
    // Prefer covered, lit routes. Keep the first usable leg as a fallback.
    let alternative = false;
    let leg = path.slice(0, 30);
    // A long movement can skip an intermediate workstation. Split only
    // an already reconstructed descent. Never target a remembered point
    // through a wall or grant extra legs to reach it.
    const stop = service
      ? leg.findIndex((p) => distance(p, service) === 0)
      : -1;
    const via = stop >= 0 && !!service && distance(service, from) > 4;
    if (via) leg = leg.slice(0, stop + 1);
    const tip = leg.at(-1);
    if (!via && memory?.alarm && tip && home.y - tip.y >= 14) {
      const visit = (p: Point) =>
        memory.sites.find((s) => s.key === address("stairs", p));
      const count = visit(tip)?.dry ?? 0;
      if (count >= 2) {
        // Vary the stop along the same connected, lit stairs. Only use
        // visited waypoints, visible walking space and observed lighting;
        // never choose a location by sampling what lies inside the wall.
        // A less-used stop can itself be exhausted. Rank all candidates
        // before testing travel safety. Break ties toward the deeper stop.
        const now = Date.now();
        const alt = leg
          .slice(-13, -2)
          .reverse()
          .map((p) => ({ p, site: visit(p) }))
          .filter(
            ({ site }) => (site?.retry ?? 0) <= now && (site?.dry ?? 0) < count,
          )
          .sort((a, b) => (a.site?.dry ?? 0) - (b.site?.dry ?? 0))
          .find(
            ({ p }) =>
              home.y - p.y >= 14 &&
              distance(from, p) > 5 &&
              !recent.slice(-3).some((q) => distance(q, p) < 4) &&
              (w.blockLight?.(p) ?? 0) >= 4 &&
              w.safeApproach?.(p, "travel"),
          );
        if (alt) {
          checks?.add(
            "探索候補",
            "同じ階段で成果のない到着が少ない足場を選択（" +
              String(count) +
              "回から" +
              String(alt.site?.dry ?? 0) +
              "回）",
          );
          alternative = true;
          leg = leg.slice(0, leg.indexOf(alt.p) + 1);
        }
      }
    }
    const end = leg.at(-1);
    if (
      !end ||
      (!via && end === target && deferred(memory, "stairs", end)) ||
      excluded.some((q) => distance(q, end) < 10) ||
      distance(from, end) <= 4 ||
      recent.slice(-3).some((q) => distance(q, end) < 4)
    ) {
      visited++;
      continue;
    }
    const candidate = {
      end,
      target,
      steps: leg.length,
      alternative,
      service: via,
      preferred: false,
    };
    if (leg.some((q) => q.y < home.y - 8 && (w.blockLight?.(q) ?? 0) < 2)) {
      dim++;
      fallback ??= candidate;
      continue;
    }
    if (
      leg.some(
        (q, i) =>
          (i % 5 === 4 || q === end) &&
          !w.safeApproach?.(q, q === end ? "travel" : "supply"),
      )
    ) {
      threats++;
      fallback ??= candidate;
      continue;
    }
    if (via)
      checks?.add(
        "探索",
        "補給が必要なため確認済みの下り道を中継拠点の入口で区切る",
      );
    return { ...candidate, preferred: true };
  }
  checks?.add(
    "探索",
    "下り道の照明 " +
      String(markers) +
      " / 階段候補 " +
      String(landings.length) +
      " / 明るさ不足 " +
      String(dim) +
      " / 接近に危険 " +
      String(threats) +
      " / 再訪など " +
      String(visited),
    true,
  );
  return fallback;
}

// A threat can interrupt the first descent before there is a gallery or
// a relay to navigate back to. Rebuild the uphill route from loaded cells
// even after reconnecting. Stay on the side away from every visible threat.
export function leaveContestedStair(
  w: Pick<World, "block">,
  from: Point,
  threats: readonly Point[],
  reject: (p: Point) => boolean,
) {
  if (!threats.length) return;
  const start = cell(from);
  const hazard =
    /^(?:fire|soul_fire|sweet_berry_bush|wither_rose|magma_block)$/u;
  let best: Point | undefined;
  let bestGap = 0;
  const valid = new Set<Point>();
  surfaceRoutes(
    w,
    from,
    (p) => bestGap >= 13 || reject(p) || hazard.test(w.block(p) ?? ""),
    14,
    (p, parent) => {
      if (
        parent.y === start.y &&
        parent.x === start.x &&
        parent.z === start.z
      ) {
        if (p.y <= parent.y) return;
      } else if (!valid.has(parent) || p.y < parent.y) return;
      const dx = p.x - parent.x,
        dz = p.z - parent.z;
      const x = parent.x + 0.5,
        z = parent.z + 0.5;
      if (threats.some((t) => (t.x - x) * dx + (t.z - z) * dz > 0)) return;
      valid.add(p);
      const gap = Math.min(
        ...threats.map((t) => Math.hypot(p.x + 0.5 - t.x, p.z + 0.5 - t.z)),
      );
      if (gap > bestGap) {
        best = p;
        bestGap = gap;
      }
    },
    (n) => n === "tuff" || n === "deepslate",
    512,
  )();
  return best;
}

// Retrace connected walkable ground out of a deep survey. The home
// landmark can be a chest, so require progress toward it, not a stand on it.
export function climbBack(
  w: World,
  from: Point,
  home: Point,
  reject: (p: Point) => boolean,
) {
  const prev = new Map<Point, Point>(),
    candidates: Point[] = [];
  const left = distance(from, home);
  surfaceRoutes(
    w,
    from,
    (p) => reject(p) || distance(p, home) > left + 4,
    28,
    (p, parent) => {
      prev.set(p, parent);
      if (
        p.y >= from.y + 3 &&
        distance(p, home) < left - 8 &&
        !w.block(p)?.endsWith("_door")
      )
        candidates.push(p);
    },
    (n) => n.endsWith("_stairs") || n === "tuff",
  )();
  candidates.sort((a, b) => distance(a, home) - distance(b, home));
  // The surface walk already bounds this search. A crowded landing can
  // have many blocked endpoints beyond a perfectly usable earlier step.
  // Evaluate each shared prefix only once, for this observation only.

  const checked = new Map<Point, boolean>();
  function connected(p: Point): boolean {
    const parent = prev.get(p);
    if (!parent) return true;
    const known = checked.get(p);
    if (known !== undefined) return known;
    const ok =
      connected(parent) &&
      (p.y >= home.y - 8 || (w.blockLight?.(p) ?? 0) >= 2) &&
      w.safeApproach?.(p, "ascent") !== false;
    checked.set(p, ok);
    return ok;
  }
  return candidates.find(connected) ?? candidates.at(-1);
}

// Only use passage geometry and light. Test a real climb from the
// destination before going there, with the same budget as on return.
// No ore lookup, excavation or extra day/night allowance.
function litGallery(
  w: World,
  from: Point,
  home: Point,
  reject: (p: Point) => boolean,
  recent: Point[],
  limit: number,
) {
  const prev = new Map<Point, Point>();
  const options: Point[] = [];
  const y = Math.floor(from.y);
  surfaceRoutes(
    w,
    from,
    (p) => Math.abs(p.y - y) > 3 || distance(p, home) > 109 || reject(p),
    limit,
    (p, parent) => {
      prev.set(p, parent);
      if (
        Math.abs(p.y - y) > 1 ||
        distance(from, p) < 7 ||
        distance(home, p) <= 32 ||
        distance(home, p) > 105 ||
        !/^(?:torch|wall_torch)$/u.test(w.block(p) ?? "") ||
        recent.some((q) => distance(q, p) < 5)
      )
        return;
      options.push(p);
    },
    (n) => n.endsWith("_stairs") || n === "tuff",
  )();
  let fallback: Point | undefined;
  for (const target of options
    .sort((a, b) => distance(from, b) - distance(from, a))
    .slice(0, 6)) {
    let p: Point | undefined = target;
    let risk = w.safeApproach?.(target, "travel") === false;
    while (p && prev.has(p)) {
      if (Math.abs(p.y - y) > 1) break;
      risk ||=
        (w.blockLight?.(p) ?? 0) < 2 || w.safeApproach?.(p, "supply") === false;
      p = prev.get(p);
    }
    if (!p || prev.has(p)) continue;
    fallback ??= target;
    if (!risk && climbBack(w, target, home, reject)) return target;
  }
  return fallback;
}
