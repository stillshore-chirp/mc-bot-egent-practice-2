import type { Recorder } from "../dashboard/recorder.js";
import type { CompanionAgent, Suggestion } from "../player/agent.js";
import {
  assertNoCredentialLikeContent,
  type CompanionStore,
} from "../player/store.js";
import { key, type Point, isAir } from "../minecraft/survey.js";
import type {
  PlayerOperation,
  PlayerBodyObservation,
} from "../minecraft/player-body.js";
import {
  roomSchema,
  envelope,
  inside,
  volume,
  box,
  type Job,
  type Plan,
  type Message,
  type RoomState,
  type Cell,
  type Design,
  type Stock,
} from "./model.js";
import {
  estimate,
  allowed,
  due,
  order,
  step,
  allocate,
  version,
  type World,
} from "./planning.js";

interface Operator {
  interrupted(): void;
  stop(): Promise<boolean>;
  resume(): Promise<boolean>;
  stopped(): boolean;
}
export type Execute = (
  op: PlayerOperation,
  phase: string,
  expected?: string,
) => Promise<PlayerBodyObservation | null>;

function expand(d: NonNullable<Suggestion["design"]>): Design {
  const blocks = new Map<string, Cell>();
  for (const part of d.parts)
    for (const p of box(part)) {
      if (
        part.hollow &&
        (["x", "y", "z"] as const).every(
          (k) => p[k] !== part.a[k] && p[k] !== part.b[k],
        )
      )
        continue;
      if (isAir(part.item)) blocks.delete(key(p));
      else blocks.set(key(p), { ...p, item: part.item, stage: part.stage });
      if (blocks.size > 4096) throw Error();
    }
  if (!blocks.size) throw Error();
  return { title: d.title, cells: [...blocks.values()] };
}

export class ControlRoom {
  private data: RoomState;
  private conversation: AbortController | undefined;
  private running: number | undefined;
  private selected: PlayerOperation | undefined;
  private revision = Math.floor(Date.now() / 1000);
  private lastSample = 0;
  private lastUsage = 0;
  constructor(
    private store: CompanionStore,
    private world: World,
    private agent: Pick<CompanionAgent, "consult" | "status">,
    private recorder?: Recorder,
  ) {
    this.data = roomSchema.parse(store.readRoom());
    for (const j of this.data.jobs)
      if (j.status === "working") {
        if (j.intent.kind === "control")
          this.ask(j, "手動操作の結果が不明です。再試行しますか");
        else j.status = "queued";
      }
  }
  get mode() {
    return this.data.mode;
  }
  progress() {
    const j =
      this.data.jobs.find((job) => job.id === this.running) ??
      this.data.jobs.find((job) => job.status === "working") ??
      this.data.jobs[0];
    const design = j && version(this.data, j);
    return j
      ? {
          id: j.id,
          title: j.title,
          goal: design ? design.title + "を建築" : j.title,
          condition: j.goal,
          supply:
            j.intent.kind === "supply"
              ? { item: j.intent.item, count: j.intent.count }
              : undefined,
          selected: this.selected,
          phase: j.phase,
          status: j.status,
          matched: j.matched,
          total:
            j.triggered || j.status === "done"
              ? design?.cells.length
              : undefined,
          tries: j.tries,
          cursor: j.cursor,
          cycles: j.cycles,
        }
      : null;
  }
  private save() {
    try {
      this.store.writeRoom(this.data);
    } catch {
      this.cancel();
      this.data = roomSchema.parse(this.store.readRoom());
      this.revision++;
      throw Error("Control state could not be saved");
    }
    this.revision++;
  }
  private log(text: string) {
    this.data.events.unshift({ at: Date.now(), text });
    this.data.events.length = Math.min(this.data.events.length, 400);
  }
  private post(
    topic: Message["topic"],
    text: string,
    fields: Partial<Message> = {},
  ) {
    assertNoCredentialLikeContent(text);
    const m: Message = {
      id: ++this.data.seq,
      at: Date.now(),
      topic,
      text,
      from: "system",
      thread: null,
      important: false,
      read: false,
      resolved: false,
      job: null,
      approval: null,
      proposal: null,
      proposalDimension: null,
      version: null,
      ...fields,
    };
    this.data.messages.unshift(m);
    if (this.data.messages.length > 400) {
      const index = this.data.messages.findLastIndex(
        (v) =>
          v.resolved || (!v.important && v.topic !== "question" && !v.proposal),
      );
      if (index >= 0) this.data.messages.splice(index, 1);
    }
    return m;
  }
  private ask(j: Job, text: string, approval: string | null = null) {
    j.status = "waiting";
    j.phase = text;
    this.post("question", j.title + " ・ " + text, {
      job: j.id,
      important: true,
      approval,
      version: j.intent.kind === "build" ? j.intent.version : null,
    });
    this.log("確認待ち #" + String(j.id) + " " + text);
  }
  private register(design: Design, dimension: string) {
    if (
      this.data.versions.length >= 64 ||
      this.data.versions.reduce(
        (s, v) => s + v.design.cells.length,
        design.cells.length,
      ) > 32768
    )
      throw Error();
    const id = ++this.data.seq;
    this.data.versions.unshift({ id, at: Date.now(), dimension, design });
    this.log(
      "設計 v" +
        String(id) +
        " 保存 ・ " +
        String(design.cells.length) +
        " ブロック",
    );
    return id;
  }
  private add(plan: Plan, urgent: boolean, parent?: number) {
    const s = this.data,
      c = this.world.context(),
      i = plan.intent,
      t = plan.schedule;
    if ("a" in i && volume(i) > 4096) throw Error();
    if (
      i.kind === "build" &&
      !s.versions.some((v) => v.id === i.version && v.dimension === c.dimension)
    )
      throw Error();
    if (t.when === "after" && !s.jobs.some((j) => j.id === t.id)) throw Error();
    if (s.jobs.length >= 128) {
      const old = s.jobs.findLastIndex(
        (j) =>
          ["done", "cancelled"].includes(j.status) &&
          !s.jobs.some(
            (k) => k.schedule.when === "after" && k.schedule.id === j.id,
          ),
      );
      if (old < 0) throw Error();
      s.jobs.splice(old, 1);
    }
    const start =
      t.when === "game"
        ? c.day * 24000 + t.tick + (t.tick < c.tick ? 24000 : 0)
        : 0;
    const job: Job = {
      ...plan,
      id: ++s.seq,
      dimension: c.dimension,
      status: "queued",
      next: 0,
      cursor: 0,
      tries: 0,
      start,
      urgent,
      phase: "待機",
      approved: [],
      skipped: [],
      cycles: 0,
      matched: 0,
      triggered: false,
    };
    const trace = this.recorder?.event(
      "指令",
      "受付 #" + String(job.id),
      { plan, urgent },
      parent,
    );
    if (trace) this.recorder?.link(job, trace);
    s.jobs.unshift(job);
    this.log("受付 #" + String(job.id) + " " + plan.title);
    return job.id;
  }
  private async reply(m: Message, signal: AbortSignal) {
    try {
      const s = this.data,
        c = this.world.context();
      const selected = s.versions.find((v) => v.id === m.version);
      const result = await this.agent.consult(
        {
          request: m.text,
          topic: m.topic,
          world: c,
          design: selected
            ? {
                title: selected.design.title,
                count: selected.design.cells.length,
                sample: selected.design.cells.slice(0, 256),
              }
            : null,
          thread: s.messages
            .filter(
              (x) =>
                x.id !== m.id &&
                (x.id === m.thread ||
                  (x.topic === m.topic && x.thread === m.thread)),
            )
            .slice(0, 12)
            .reverse()
            .map((x) => ({ from: x.from, text: x.text })),
          missions: s.jobs
            .slice(0, 16)
            .map((j) => ({ id: j.id, title: j.title, phase: j.phase })),
          memories: this.store.recall(m.text, 6).map((x) => x.content),
          relationship: this.store.snapshot().relationshipSummary,
        },
        signal,
      );
      if (signal.aborted) return;
      assertNoCredentialLikeContent(JSON.stringify(result));
      const design = result.design
        ? this.register(expand(result.design), c.dimension)
        : null;
      const proposal = design
        ? { kind: "build" as const, version: design }
        : result.proposal;
      const posted = this.post(
        result.question ? "question" : m.topic,
        result.text,
        {
          thread: m.thread ?? m.id,
          from: "bot",
          important: result.question || !!proposal,
          version: design,
          proposal,
          proposalDimension: c.dimension,
        },
      );
      const trace = this.recorder?.id(signal);
      if (trace) this.recorder?.link(posted, trace);
      const recorded = this.store.remember([
        {
          kind: "episode",
          content: result.text.slice(0, 310),
          importance: 2,
          ownerQuote: null,
        },
      ]);
      this.recorder?.memories(recorded, trace);
    } catch {
      if (!signal.aborted)
        this.post(
          "question",
          "相談の回答を取得できません。利用枠や設計範囲を確認してください。",
          { thread: m.id, important: true },
        );
    } finally {
      if (!signal.aborted) this.save();
      if (this.conversation?.signal === signal) this.conversation = undefined;
    }
  }
  cancel() {
    this.conversation?.abort();
    this.conversation = undefined;
  }
  async command(input: unknown, operator: Operator) {
    const { request, dimension, command: cmd } = envelope.parse(input);
    let wake = false;
    let jobId: number | undefined;
    let consult: Message | undefined;
    const s = this.data;
    if (s.requests.includes(request)) return;
    if (cmd.op === "stop") {
      this.cancel();
      if (!(await operator.stop()) || !this.store.snapshot().stopped)
        throw Error();
      this.log("永続停止");
    } else if (cmd.op === "resume") {
      if (!operator.stopped()) throw Error();
      if (!(await operator.resume())) throw Error();
      this.log("永続停止を解除");
    } else {
      assertNoCredentialLikeContent(JSON.stringify(cmd));
      if (
        (["save", "add", "zone", "retreat"].includes(cmd.op) ||
          (cmd.op === "post" && cmd.consult)) &&
        dimension !== this.world.context().dimension
      )
        throw Error();
      switch (cmd.op) {
        case "mode":
          s.mode = cmd.mode;
          s.locks = cmd.locks;
          wake = true;
          this.log("運転モード " + s.mode);
          break;
        case "seen":
          s.seen = Date.now();
          break;
        case "post": {
          if (cmd.consult && (this.conversation || operator.stopped()))
            throw Error();
          if (
            cmd.consult &&
            cmd.version !== null &&
            !s.versions.some(
              (v) => v.id === cmd.version && v.dimension === dimension,
            )
          )
            throw Error();
          const m = this.post(cmd.topic, cmd.text, {
            from: "owner",
            read: true,
            thread: cmd.thread,
            important: cmd.important,
            version: cmd.version,
          });
          if (cmd.consult) consult = m;
          break;
        }
        case "discard": {
          const version = s.versions.find((v) => v.id === cmd.id);
          if (
            !version ||
            s.jobs.some(
              (j) =>
                j.intent.kind === "build" &&
                j.intent.version === cmd.id &&
                !["done", "cancelled"].includes(j.status),
            ) ||
            s.messages.some(
              (m) =>
                !m.resolved &&
                m.proposal?.kind === "build" &&
                m.proposal.version === cmd.id,
            )
          )
            throw Error();
          s.versions = s.versions.filter((v) => v !== version);
          this.log("設計 v" + String(cmd.id) + " 削除");
          break;
        }
        case "reserve":
        case "message": {
          const m = s.messages.find((x) => x.id === cmd.id);
          if (!m) throw Error();
          const action = cmd.op === "reserve" ? "accept" : cmd.action;
          if (cmd.op === "reserve" && (!m.proposal || m.resolved))
            throw Error();
          if (action !== "read" && !m.resolved) {
            const j = s.jobs.find((x) => x.id === m.job);
            if (j?.status === "waiting") {
              if (action === "accept" && m.approval)
                j.approved.push(m.approval);
              j.status =
                action === "reject" || action === "resolve"
                  ? "cancelled"
                  : "queued";
              j.tries = 0;
              j.skipped = [];
              wake = true;
            } else if (m.proposal && action === "accept") {
              if (
                dimension !== m.proposalDimension ||
                dimension !== this.world.context().dimension
              )
                throw Error();
              this.add(
                {
                  title: "提案 #" + String(m.id),
                  intent: m.proposal,
                  priority: cmd.op === "reserve" ? cmd.priority : 50,
                  schedule:
                    cmd.op === "reserve" ? cmd.schedule : { when: "now" },
                  goal: "",
                  deadline: cmd.op === "reserve" ? cmd.deadline : null,
                },
                false,
                this.recorder?.id(m),
              );
              wake = true;
            }
            m.resolved = true;
          }
          m.read = true;
          break;
        }
        case "save":
          this.register(cmd.design, this.world.context().dimension);
          break;
        case "zone": {
          const z = cmd.zone;
          if (s.zones.length >= 64 || (z.kind === "source" && volume(z) > 4096))
            throw Error();
          s.zones.unshift({
            ...z,
            id: ++s.seq,
            dimension: this.world.context().dimension,
          });
          wake = true;
          break;
        }
        case "remove":
          s.zones = s.zones.filter((z) => z.id !== cmd.id);
          s.chests = s.chests.filter((v) => v.zone !== cmd.id);
          wake = true;
          break;
        case "retreat": {
          const target = s.zones.find(
            (z) =>
              z.kind === "retreat" &&
              z.dimension === this.world.context().dimension,
          )?.a;
          if (!target) throw Error();
          this.add(
            {
              title: "緊急退避",
              intent: { kind: "move", target },
              priority: 100,
              schedule: { when: "now" },
              goal: "",
              deadline: null,
            },
            true,
          );
          wake = true;
          break;
        }
        case "add":
          jobId = this.add(cmd.plan, cmd.urgent);
          wake = cmd.urgent || !this.running;
          break;
        case "job": {
          const j = s.jobs.find((j) => j.id === cmd.id);
          if (!j || ["cancelled", "done"].includes(j.status)) throw Error();
          if (cmd.action === "edit") {
            j.priority = cmd.priority;
            j.deadline = cmd.deadline;
          } else if (cmd.action === "pause" || cmd.action === "cancel")
            j.status = cmd.action === "pause" ? "paused" : "cancelled";
          else {
            if (j.status === "waiting") throw Error();
            j.status = "queued";
            j.urgent = cmd.action === "interrupt";
            if (j.urgent) {
              j.priority = 100;
              j.triggered = true;
              j.next = 0;
            }
          }
          if (cmd.action === "cancel")
            for (const m of s.messages) if (m.job === j.id) m.resolved = true;
          wake = true;
          break;
        }
      }
    }
    s.requests = [request, ...s.requests.slice(0, 127)];
    this.save();
    const requestEvent = this.recorder?.event("指令", cmd.op, { command: cmd });
    if (wake && !operator.stopped()) operator.interrupted();
    if (consult) {
      this.conversation = new AbortController();
      if (requestEvent)
        this.recorder?.link(this.conversation.signal, requestEvent);
      void this.reply(consult, this.conversation.signal).catch(() =>
        this.cancel(),
      );
    }
    if (jobId !== undefined) return { jobId };
  }
  snapshot(since: number, versionId = 0) {
    const s = this.data;
    let allocations: ReturnType<typeof allocate> = [];
    let preview: ReturnType<typeof estimate> | null = null;
    try {
      const c = this.world.context();
      allocations = allocate(s, c, this.world);
      const v = s.versions.find(
        (v) => v.dimension === c.dimension && v.id === versionId,
      );
      if (v) {
        const free = { ...c.stock };
        for (const a of allocations) {
          const intent = s.jobs.find((j) => j.id === a.id)?.intent;
          if (intent?.kind === "build" && intent.version === versionId)
            continue;
          for (const [item, n] of Object.entries(a.reserved))
            free[item] = Math.max(0, (free[item] ?? 0) - n);
        }
        preview = estimate(v.design.cells, this.world, free);
      }
    } catch {
      /* disconnected */
    }
    const changed = since !== this.revision;
    return {
      revision: this.revision,
      busy: !!this.conversation,
      preview,
      allocations,
      ...(changed
        ? {
            state: {
              mode: s.mode,
              locks: s.locks,
              messages: s.messages,
              jobs: s.jobs,
              versions: s.versions,
              zones: s.zones,
              events: s.events,
              chests: s.chests,
              seen: s.seen,
            },
          }
        : {}),
    };
  }
  matches(p: Point, expected: string, dimension: string) {
    return (
      this.world.context().dimension === dimension &&
      this.world.block(p) === expected
    );
  }
  excludes(p: Point, dimension: string) {
    return this.data.zones.some(
      (z) => z.dimension === dimension && z.kind === "deny" && inside(p, z),
    );
  }
  permits(op: PlayerOperation, dimension: string) {
    return allowed(op, this.data, dimension) && this.data.mode !== "pause";
  }
  get idle() {
    return (
      this.data.mode !== "auto" ||
      this.data.jobs.some(
        (j) =>
          j.status === "working" &&
          j.dimension === this.world.context().dimension,
      )
    );
  }
  get active() {
    return this.running !== undefined;
  }
  sample() {
    if (Date.now() - this.lastSample < 1000) return;
    this.lastSample = Date.now();
    const c = this.world.context(),
      s = this.data;
    const tile =
      c.dimension +
      " " +
      String(Math.floor(c.position.x / 16)) +
      "," +
      String(Math.floor(c.position.z / 16));
    const events: string[] = [];
    const usage = this.agent.status().requests;
    if (usage !== this.lastUsage) {
      events.push(["LLM +", usage - this.lastUsage, " 回"].join(""));
      this.lastUsage = usage;
    }
    if (!s.visited.includes(tile)) {
      s.visited = [tile, ...s.visited.slice(0, 255)];
      events.push("新規区画 " + tile);
    }
    if (s.health !== c.health)
      events.push("HP " + String(s.health ?? "—") + " → " + String(c.health));
    const changes = [
      ...new Set([...Object.keys(s.stock), ...Object.keys(c.stock)]),
    ]
      .map((n) => [n, (c.stock[n] ?? 0) - (s.stock[n] ?? 0)] as const)
      .filter(([, n]) => n);
    if (changes.length)
      events.push(
        changes
          .map(([k, n]) => k + (n > 0 ? " +" : " ") + String(n))
          .join(" / "),
      );
    s.stock = c.stock;
    s.health = c.health;
    if (events.length) {
      this.log(events.join(" ・ "));
      this.save();
    }
  }
  life(type: string) {
    this.log(type);
    this.save();
  }
  ready() {
    if (this.store.snapshot().stopped) return;
    const c = this.world.context();
    return this.data.jobs
      .filter((j) => due(j, this.data, c, Date.now()))
      .sort(order)[0];
  }
  private complete(j: Job) {
    const s = j.schedule;
    j.cycles++;
    j.cursor = 0;
    j.approved = [];
    j.skipped = [];
    j.triggered = false;
    j.urgent = false;
    j.status = "done";
    if (s.when === "theme" || s.when === "repeat") {
      j.next = Date.now() + 1000 * s.seconds;
      j.status = "queued";
    }
    this.recorder?.event(
      "照合",
      "作業完了 #" + String(j.id),
      { phase: j.phase, matched: j.matched },
      this.recorder.id(j),
    );
    this.log("完了 #" + String(j.id) + " " + j.title + " " + j.phase);
    this.post("mission", j.title + " ・ " + j.phase + " 完了", {
      job: j.id,
      version: j.intent.kind === "build" ? j.intent.version : null,
    });
  }
  private async withdraw(
    j: Job,
    zone: number,
    item: string,
    view: PlayerBodyObservation,
    execute: Execute,
  ) {
    const window = view.window;
    if (!window) return false;
    try {
      const stock: Stock = {};
      for (const slot of window.slots.slice(0, window.inventoryStart))
        if (slot) stock[slot.name] = (stock[slot.name] ?? 0) + slot.count;
      this.data.chests = [
        { zone, at: Date.now(), stock },
        ...this.data.chests.filter((x) => x.zone !== zone),
      ];
      if (!stock[item]) {
        j.skipped.push(String(zone) + "/" + item);
        return true;
      }
      const need = allocate(this.data, this.world.context(), this.world).find(
        (a) => a.id === j.id,
      );
      const count = Math.min(
        64,
        stock[item],
        need?.short[item] ?? need?.ingredients[item] ?? 1,
      );
      const before = stock[item];
      const after = await execute(
        {
          kind: "window_transfer",
          direction: "window_to_inventory",
          item,
          count,
        },
        "引出し",
      );
      // While a container is open the authoritative player slots belong to
      // that window. bot.inventory can still reflect the pre-open contents.
      if (after?.window?.id !== window.id) return false;
      const remaining = after.window.slots
        .slice(0, after.window.inventoryStart)
        .reduce((sum, slot) => sum + (slot?.name === item ? slot.count : 0), 0);
      stock[item] = remaining;
      return remaining === before - count;
    } finally {
      await execute({ kind: "window_close" }, "保管庫を閉じる");
    }
  }
  async run(
    j: Job,
    view: PlayerBodyObservation,
    execute: Execute,
    current: () => boolean,
  ) {
    if (
      !current() ||
      this.store.snapshot().stopped ||
      !this.data.jobs.includes(j)
    )
      return;
    this.running = j.id;
    const s = this.data;
    try {
      if (j.deadline && Date.now() > j.deadline) {
        this.ask(j, "期限を過ぎました。期限の編集後に再試行してください");
        return;
      }
      const c = this.world.context();
      if (view.dimension !== j.dimension || c.dimension !== j.dimension) return;
      if (!j.triggered && j.intent.kind === "build") {
        const design = version(s, j);
        const initial =
          design?.cells.filter((p) => this.world.block(p) === p.item).length ??
          0;
        this.log(
          [
            "#",
            j.id,
            " 施工前 ",
            initial,
            " / ",
            design?.cells.length ?? 0,
          ].join(""),
        );
      }
      j.status = "working";
      j.triggered = true;
      const action = step(s, j, view, this.world, c);
      j.phase = action.phase;
      if (action.ask) {
        this.ask(j, action.ask, action.approval);
        return;
      }
      if (action.done) {
        if (j.intent.kind === "build")
          this.log(
            [
              "#",
              j.id,
              " 施工後 ",
              j.matched,
              " / ",
              version(s, j)?.cells.length ?? 0,
            ].join(""),
          );
        this.complete(j);
        return;
      }
      if (action.advance) {
        j.cursor++;
        return;
      }
      const op = action.op;
      if (!op || !this.permits(op, c.dimension)) {
        this.ask(j, "操作制限または保護範囲を確認してください");
        return;
      }
      this.save();
      // The runtime may first look at the site before attempting this interaction.
      this.selected = op;
      const after = await execute(op, action.phase, action.expectedBlock);
      this.selected = undefined;
      if (!current()) return;
      let ok = !!after;
      if (after && op.kind === "open_window" && action.chest)
        ok = await this.withdraw(
          j,
          action.chest.zone,
          action.chest.item,
          after,
          execute,
        );
      if (!current()) return;
      if (op.kind === "place")
        ok = ok && this.world.block(op.position) === op.item;
      if (op.kind === "dig")
        ok = ok && this.world.block(op.position) !== action.expectedBlock;
      if (op.kind === "craft")
        ok =
          ok &&
          (this.world.context().stock[op.item] ?? 0) > (c.stock[op.item] ?? 0);
      if (!ok) {
        if (++j.tries >= 3 || j.intent.kind === "control")
          this.ask(
            j,
            "現地で結果を確認できません。作業位置・道具・足場を確認してください",
          );
        else j.next = Date.now() + 500 * j.tries;
        return;
      }
      j.tries = 0;
      if (
        ["look", "look_sweep", "equip", "control"].includes(op.kind) &&
        ["look", "explore", "equip", "control"].includes(j.intent.kind)
      )
        this.complete(j);
    } finally {
      this.selected = undefined;
      this.running = undefined;
      this.save();
    }
  }
}
