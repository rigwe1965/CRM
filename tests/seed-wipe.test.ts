import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CASCADED, CLEARED, KEPT, wipe } from "../prisma/wipe";

const schema = readFileSync("prisma/schema.prisma", "utf8").replace(/\r/g, "");
const lower = (s: string) => s[0].toLowerCase() + s.slice(1);
const models = [...schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)].map(([, name, body]) => ({
  name: lower(name),
  relations: [...body.matchAll(/^\s+\w+\s+(\w+)\??\s+@relation\([^)]*onDelete: (\w+)/gm)].map(([, to, onDelete]) => ({ to: lower(to), onDelete })),
}));

describe("what the seed wipes", () => {
  it("decides about every model in the schema, once", () => {
    expect([...CLEARED, ...CASCADED, ...KEPT].sort()).toEqual(models.map((m) => m.name).sort());
  });

  it("only calls a model cascaded when deleting a cleared one removes it", () => {
    const gone = new Set<string>(CLEARED);
    for (const name of CASCADED) {
      const model = models.find((m) => m.name === name);
      expect(model?.relations.some((r) => r.onDelete === "Cascade" && (gone.has(r.to) || (CASCADED as readonly string[]).includes(r.to))), name).toBe(true);
    }
  });

  it("deletes a record before the ones it holds with onDelete: Restrict", () => {
    const order: readonly string[] = CLEARED;
    for (const model of models.filter((m) => order.includes(m.name))) {
      for (const r of model.relations.filter((x) => x.onDelete === "Restrict")) {
        expect(order.indexOf(model.name), `${model.name} before ${r.to}`).toBeLessThan(order.indexOf(r.to));
      }
    }
  });

  it("empties each listed model, in order", async () => {
    const calls: string[] = [];
    const fake = new Proxy({}, { get: (_, model: string) => ({ deleteMany: async () => calls.push(model) }) });
    await wipe(fake as never);
    expect(calls).toEqual([...CLEARED]);
  });
});
