import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { PlayerOperation } from "../minecraft/player-body.js";
import type {
  CompanionMemory,
  CompanionOutcomeStatus,
} from "../player/contracts.js";
import type { Survey } from "../minecraft/survey.js";
import { assertNoCredentialLikeContent } from "../player/store.js";

type View = ReturnType<Survey["live"]>;
type Slabs = ReturnType<Survey["volume"]>;
interface Result {
  kind: PlayerOperation["kind"];
  status: CompanionOutcomeStatus;
  task?: { title: string; phase: string };
}
interface Event {
  result?: Result;
  id: number;
  at: number;
  parent: number | null;
  label: string;
  source: string;
  data: string;
}
interface Frame {
  at: number;
  eventLimit: number;
  data: Buffer;
  map: string[];
  rev: string;
  terrainAt: number;
  stats: number[];
  gap: boolean;
  progressKey: string;
}
interface Slice {
  data: Buffer;
  refs: number;
}
const size = (s: string) => Buffer.byteLength(s, "utf8");
const hash = (s: string) =>
  createHash("sha256").update(s).digest("hex").slice(0, 24);
const pack = (s: string) => deflateRawSync(s, { level: 1 });
const unpack = (b: Buffer): unknown => JSON.parse(inflateRawSync(b).toString());
const clampText = (s: string) => s.slice(0, 120);

/** Owner-only session history. Data never enters the persistent world, logs or model context. */
export class Recorder {
  private frames: Frame[] = [];
  private readonly sliceKeys = new WeakMap<Slabs[number], string>();
  private slices = new Map<string, Slice>();
  private events = new Map<number, Event>();
  private next = 1;
  private bytes = 0;
  private eventBytes = 0;
  private broken = true;
  private timer?: NodeJS.Timeout;
  private links = new WeakMap<object, number>();
  private previous: View | undefined;
  private tickCost = 0;
  constructor(
    private readonly secrets: readonly string[] = [],
    private readonly limit = 64 * 1024 * 1024,
  ) {}
  link(value: object, id: number) {
    if (id) this.links.set(value, id);
  }
  id(value: object) {
    return this.links.get(value);
  }
  private safe(value: unknown) {
    return JSON.stringify(value, (k, v: unknown): unknown => {
      if (
        /^(?:.*token|authorization|cookie|api.?key|password|secret|private.?key|headers)$/iu.test(
          k,
        )
      )
        return "[非表示]";
      if (typeof v === "string") {
        if (
          this.secrets.some((s) => s && v.includes(s)) ||
          /(?:token|passphrase|passwd|cookie|credential|パスワード)\s*[:=]|(?:https?:\/\/)[^\s/]+@|-----BEGIN|\beyJ[\w-]+\.[\w-]+\./iu.test(
            v,
          )
        )
          return "[非表示]";
        try {
          assertNoCredentialLikeContent(v);
        } catch {
          return "[非表示]";
        }
      }
      return v;
    });
  }
  event(source: string, label: string, detail: unknown, parent?: number) {
    // Diagnostics must never change the outcome of an operation.
    try {
      const id = this.next++,
        at = Date.now();
      let data = this.safe(detail);
      if (size(data) > 256 * 1024) data = '{"omitted":"記録上限超過"}';
      const event = {
        id,
        at,
        parent: parent ?? null,
        label: clampText(label),
        source,
        data,
      };
      this.events.set(id, event);
      this.eventBytes += size(data);
      for (const [key, e] of this.events) {
        if (this.events.size <= 4096 && this.eventBytes <= 16 * 1024 * 1024)
          break;
        this.eventBytes -= size(e.data);
        this.events.delete(key);
      }
      return id;
    } catch {
      return 0;
    }
  }
  // Keep short operations between two samples without decoding event detail on every read.
  result(
    kind: Result["kind"],
    status: Result["status"],
    detail: unknown,
    parent?: number,
    task?: Result["task"],
  ) {
    const label = kind === "follow_owner" ? "追従終了" : kind + " · " + status;
    const id = this.event("結果", label, detail, parent);
    const event = this.events.get(id);
    if (event) {
      event.result = { kind, status };
      // A supply operation can begin and end between two frames. Only
      // retain its display labels, never the plan, trace or raw outcome.
      if (task) {
        try {
          const labels = this.safe({ title: task.title, phase: task.phase });
          const { title, phase } = JSON.parse(labels) as NonNullable<
            Result["task"]
          >;
          event.result.task = {
            title: clampText(title),
            phase: clampText(phase),
          };
        } catch {
          // Missing labels must not interfere with outcome persistence.
        }
      }
    }
    return id;
  }
  memories(saved: readonly CompanionMemory[], parent?: number) {
    this.event(
      "記憶",
      "保存済み",
      {
        updates: saved.map(
          ({ kind, source, content, importance, updatedAt }) => ({
            kind,
            source,
            content,
            importance,
            updatedAt,
          }),
        ),
      },
      parent,
    );
  }
  start(survey: Pick<Survey, "live" | "volume">, status: () => unknown) {
    if (this.timer) return;
    this.timer = setInterval(() => this.capture(survey, status), 500);
    this.timer.unref();
  }
  close() {
    clearInterval(this.timer);
    delete this.timer;
    this.frames = [];
    this.slices.clear();
    this.events.clear();
    this.bytes = this.eventBytes = 0;
    this.previous = undefined;
    this.broken = true;
  }
  capture(survey: Pick<Survey, "live" | "volume">, status: () => unknown) {
    const start = performance.now();
    try {
      const view = survey.live(),
        at = view.at,
        last = this.frames.at(-1);
      if (last && at <= last.at) {
        this.broken = true;
        return;
      }
      const prev = this.previous;
      const gap =
        this.broken ||
        !last ||
        prev?.dimension !== view.dimension ||
        at - last.at > 1500;
      const speed = gap
        ? 0
        : (Math.hypot(
            view.position.x - prev.position.x,
            view.position.z - prev.position.z,
          ) *
            1000) /
          (at - last.at);
      const state = status();
      const counters = state as
        | {
            usage?: { requests?: number };
            mission?: {
              id: number;
              status: string;
              matched: number;
              total?: number;
            };
            work?: {
              status: string;
              activity: string;
              origin: unknown;
              changes: number;
              attempts: number;
            };
          }
        | undefined;
      // A completed reservation may still be the latest one while autonomous work runs.
      const job =
        counters?.mission?.status === "working" ? counters.mission : undefined;
      const work =
        !job && counters?.work?.status === "active" ? counters.work : undefined;
      const progressKey = job?.total
        ? "design:" + String(job.id)
        : work
          ? JSON.stringify([work.activity, work.origin])
          : "";
      const sequence =
        !gap &&
        last.progressKey === progressKey &&
        (!work || work.changes >= (last.stats[11] ?? 0))
          ? (last.stats[12] ?? at)
          : at;
      const data = pack(
        this.safe({ view, status: state, speed, captureMs: this.tickCost }),
      );
      let map = last?.map ?? [],
        terrainAt = last?.terrainAt ?? 0;
      if (gap || at - terrainAt >= 1000) {
        const slabs = survey.volume();
        terrainAt = at;
        map = slabs.map((part) => {
          const known = this.sliceKeys.get(part);
          if (known && this.slices.has(known)) return known;
          const raw = JSON.stringify(part);
          const key = hash(raw);
          this.sliceKeys.set(part, key);
          if (!this.slices.has(key)) {
            const b = pack(raw);
            this.slices.set(key, { refs: 0, data: b });
            this.bytes += b.length;
          }
          return key;
        });
      }
      // Consecutive frames often share every slab, even after resampling.
      // Retain one index and one set of slice references per such run.
      if (
        last &&
        map !== last.map &&
        map.length === last.map.length &&
        map.every((key, i) => key === last.map[i])
      )
        map = last.map;
      if (map !== last?.map) {
        this.bytes += map.length * 32;
        for (const k of map) {
          const row = this.slices.get(k);
          if (row) row.refs++;
        }
      }
      const frame = {
        at,
        eventLimit: this.next,
        progressKey,
        data,
        map,
        rev: map === last?.map ? last.rev : hash(map.join()),
        terrainAt,
        gap,
        stats: [
          at,
          view.health,
          view.food,
          view.oxygen ?? -1,
          gap ? -1 : Math.round(speed * 10) / 10,
          view.position.x,
          view.position.z,
          view.entities.filter((e) => e.hostile).length,
          view.ping,
          counters?.usage?.requests ?? -1,
          Object.values(view.stock).reduce((a, b) => a + b, 0),
          job?.total ? job.matched : (work?.changes ?? -1),
          sequence,
          job?.total ? 1 : work ? 2 : 0,
        ],
      };
      this.frames.push(frame);
      this.bytes += data.length + 128;
      if (!gap && prev.health > view.health)
        this.event("世界", view.health <= 0 ? "死亡" : "被弾", {
          before: prev.health,
          after: view.health,
        });
      this.previous = view;
      this.broken = false;
      while (
        this.frames.length > 1 &&
        (this.bytes > this.limit || this.frames.length > 28800)
      ) {
        const old = this.frames.shift();
        if (!old) break;
        this.bytes -= old.data.length + 128;
        if (old.map === this.frames[0]?.map) continue;
        this.bytes -= old.map.length * 32;
        for (const k of old.map) {
          const row = this.slices.get(k);
          if (row && --row.refs === 0) {
            this.bytes -= row.data.length;
            this.slices.delete(k);
          }
        }
      }
    } catch {
      this.broken = true;
    }
    this.tickCost = Math.round((performance.now() - start) * 100) / 100;
  }
  read(query: string) {
    const detail = /^\?event=(\d{1,12})$/u.exec(query);
    if (detail) {
      const result = [];
      let id = Number(detail[1]);
      while (id && result.length < 16) {
        const e = this.events.get(id);
        if (!e) break;
        result.push({ ...e, data: JSON.parse(e.data) as unknown });
        id = e.parent ?? 0;
      }
      return { chain: result, missing: !!id };
    }
    const lite = query === "?at=0&lite=1";
    const match = /^\?at=(\d{1,14})(?:&rev=([a-f0-9]{24}))?(&delta=1)?$/u.exec(
      lite ? "?at=0" : query,
    );
    if (!match) return null;
    const at = Number(match[1]),
      f = this.frames,
      first = f[0],
      last = f.at(-1);
    if (!first || !last) return { empty: true };
    let low = 0,
      high = f.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((f[mid]?.at ?? Infinity) <= (at || last.at)) low = mid + 1;
      else high = mid;
    }
    const i = Math.max(0, low - 1),
      frame = f[i] ?? first;
    const parts: Slabs = [];
    const includeTerrain = !lite && match[2] !== frame.rev;
    const base =
      includeTerrain && match[3] && match[2]
        ? f.findLast((row) => row.rev === match[2])?.map
        : undefined;
    const known = new Set(base);
    const added: string[] = [];
    if (includeTerrain)
      for (const k of frame.map) {
        if (known.has(k)) continue;
        added.push(k);
        const part = this.slices.get(k);
        if (part) parts.push(unpack(part.data) as Slabs[number]);
      }
    const window = f.slice(Math.max(0, i - 119), i + 1);
    const cut = window.findLastIndex((v) => v.gap);
    const points = window.slice(Math.max(0, cut)).map((v) => v.stats);
    const since = Math.max(frame.at - 60_000, points[0]?.[0] ?? frame.at);
    const results: (Result & { at: number })[] = [];
    const events = [];
    const bySource: Record<string, { previous?: number; next?: number }> =
      Object.create(null) as Record<
        string,
        { previous?: number; next?: number }
      >;
    let death: number | undefined,
      previousEvent: number | undefined,
      nextEvent: number | undefined;
    const until = at ? Math.min(at, last.at) : Date.now();
    for (const {
      id,
      at: ts,
      parent,
      source,
      label,
      result,
    } of this.events.values()) {
      if (result && id < frame.eventLimit && ts >= since && ts <= frame.at)
        results.push({ at: ts, ...result });
      const times = (bySource[source] ??= {});
      if (ts > until) {
        nextEvent ??= ts;
        times.next ??= ts;
        continue;
      }
      if (ts < until) times.previous = ts;
      if (label === "死亡") death = ts;
      if (ts < until) previousEvent = ts;
      events.push({ id, at: ts, parent, source, label });
    }
    return {
      first: first.at,
      last: last.at,
      at: frame.at,
      prev: f[i - 1]?.at,
      next: f[i + 1]?.at,
      gap: at
        ? at < first.at || at > last.at || at - frame.at > 1500
        : this.broken || Date.now() - last.at > 1500,
      bytes: this.bytes + this.eventBytes,
      terrainAt: frame.terrainAt,
      rev: frame.rev,
      ...(includeTerrain
        ? { parts, ...(match[3] ? { keys: frame.map, added } : {}) }
        : {}),
      previousStock:
        !frame.gap && i > 0
          ? (unpack((f[i - 1] ?? frame).data) as { view: View }).view.stock
          : null,
      sample: unpack(frame.data),
      death,
      previousEvent,
      nextEvent,
      bySource,
      events: events.slice(-64),
      results,
      points,
    };
  }
}
