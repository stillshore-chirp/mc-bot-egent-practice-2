import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import nbt from "prismarine-nbt";
import { afterEach, expect, it } from "vitest";
import { savedLight } from "../e2e/ordeal-shared.js";

const root = "region",
  dimension = "dimensions/minecraft/overworld/region";
const point = { x: -1, y: 70, z: 0 };
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});

function region(x = -1) {
  const light = Array<number>(2048).fill(0);
  light[775] = -30; // high nibble 14, low nibble 2
  const raw = nbt.writeUncompressed({
    type: "compound",
    name: "",
    value: {
      xPos: nbt.int(x),
      zPos: nbt.int(0),
      sections: {
        type: "list",
        value: {
          type: "compound",
          value: [{ Y: nbt.byte(4), BlockLight: nbt.byteArray(light) }],
        },
      },
    },
  });
  const payload = deflateSync(raw);
  const buf = Buffer.alloc(12288);
  buf.writeUInt32BE(513, 31 * 4);
  buf.writeUInt32BE(payload.length + 1, 8192);
  buf[8196] = 2;
  payload.copy(buf, 8197);
  return buf;
}
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "fixture-light-"));
  dirs.push(dir);
  return {
    dir,
    save: async (path: string, value: Buffer) => {
      const folder = join(dir, "companion-fixture", path);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "r.-1.0.mca"), value);
    },
  };
}
it.each([root, dimension])(
  "reads only the selected chunk and light nibble in %s",
  async (path) => {
    const { dir, save } = await fixture();
    await mkdir(join(dir, "companion-fixture", path), { recursive: true });
    await expect(savedLight(dir, point)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await save(path, region());
    expect(await savedLight(dir, point)).toBe(14);
    expect(await savedLight(dir, { ...point, x: -2 })).toBe(2);
    await save(path, region(0));
    await expect(savedLight(dir, point)).rejects.toThrow();
    await save(path, Buffer.alloc(2));
    await expect(savedLight(dir, point)).rejects.toThrow();
    await save(path, Buffer.alloc(8192));
    await expect(savedLight(dir, point)).rejects.toThrow();
  },
);
it("does not switch overworld when a region is missing, ambiguous or only in another dimension", async () => {
  const { dir, save } = await fixture();
  await save("dimensions/minecraft/the_nether/region", region());
  await expect(savedLight(dir, point)).rejects.toThrow();
  await save(root, region());
  await save(dimension, region());
  await expect(savedLight(dir, point)).rejects.toThrow();
});
