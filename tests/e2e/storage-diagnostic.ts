// Logs from the isolated world may reach CI. Map observations to a fixed
// vocabulary. Never serialize a decision, its reason, or the inventory.
export function storageStage(
  boxes: number,
  held: number,
  crafted: boolean,
  placed: boolean,
  transferred: boolean,
  decision?: {
    health: number;
    food: number;
    op?: string | undefined;
    checks: readonly { area: string; blocked: boolean }[];
  },
) {
  if (boxes > 1) return "duplicate";
  if (transferred) return "readback";
  if (boxes) return "transfer";
  if (placed) return "registration";
  if (held) return "placement";
  if (crafted) return "inventory";
  if (!decision) return "no-decision";
  if (decision.health < 14) return "health";
  if (decision.food < 12) return "hunger";
  if (decision.checks.some((c) => c.blocked && c.area === "安全"))
    return "unsafe";
  if (decision.checks.some((c) => c.blocked && c.area === "拠点作業"))
    return "upkeep";
  if (!decision.op) return "deferred";
  return decision.op === "craft" ? "craft" : "before-craft";
}
