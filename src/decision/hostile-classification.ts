interface EntityRegistry {
  readonly entitiesByName: Readonly<
    Record<
      string,
      | {
          readonly type?: string;
          readonly category?: string;
          readonly metadataKeys?: readonly string[];
        }
      | undefined
    >
  >;
}

/** Registry type is authoritative; legacy mob adapters can fall back to category. */
export function isHostileEntity(
  name: string,
  type: string,
  registry: EntityRegistry,
  metadata?: readonly unknown[],
): boolean {
  if (type === "player") return false;
  const entity = registry.entitiesByName[name];
  // The species is classified as hostile even while passive. Only the
  // synchronized angry flag describes a current target. It does not say who.
  if (name === "enderman") {
    const index = entity?.metadataKeys?.indexOf("creepy") ?? -1;
    const angry = index < 0 ? undefined : metadata?.[index];
    return angry === true || angry === 1;
  }
  if (entity === undefined) return type === "hostile";
  if (entity.type === "hostile") return true;
  if (type !== "mob" && type !== "hostile") return false;
  if (entity.type !== undefined && entity.type !== "mob") return false;
  return entity.category === "Hostile mobs";
}
