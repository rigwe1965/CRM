import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTenantDb } from "@/lib/tenant-db";
import { createTwoTenants, testDatabaseUrl, type TwoTenants } from "./helpers/two-tenants";

// The Make.com customer endpoint on a real database holding two businesses, with the real tenant client and row-level
// security: the contact and its task are written as the configured business, the idempotency key is read back from the
// audit log by the restricted role, and the other business sees nothing. Needs TEST_DATABASE_URL (CI sets it); skipped without.

const { holder, lazy } = vi.hoisted(() => {
  const holder = { db: null as unknown, platform: null as unknown };
  const lazy = (pick: () => unknown) =>
    new Proxy(
      {},
      {
        get: (_t, key) => {
          const target = pick() as Record<string | symbol, unknown>;
          const v = target[key];
          return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
      },
    );
  return { holder, lazy };
});
vi.mock("@/lib/db", () => ({ db: lazy(() => holder.db) }));
vi.mock("@/lib/platform-db", () => ({ platformDb: lazy(() => holder.platform) }));

import { POST } from "@/app/api/webhooks/make/customers/route";

const run = testDatabaseUrl() ? describe : describe.skip;
const TOKEN = "make-db-test-token-0123456789abcdefghijklmnopqrstuvwxyz";

const post = (body: unknown, key: string) =>
  POST(
    new Request("https://crm.test/api/webhooks/make/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, "Idempotency-Key": key },
      body: JSON.stringify(body),
    }),
  );

run("Make customer integration on a real database", () => {
  let t: TwoTenants;

  beforeAll(async () => {
    t = await createTwoTenants();
    holder.db = createTenantDb(t.appDb);
    holder.platform = t.db;
  }, 180_000);
  afterAll(async () => {
    await t?.dispose();
  }, 60_000);
  beforeEach(() => {
    vi.stubEnv("MAKE_INTEGRATION_ENABLED", "1");
    vi.stubEnv("MAKE_INTEGRATION_TENANT_ID", t.a.tenantId);
    vi.stubEnv("MAKE_INTEGRATION_TOKEN_SHA256", createHash("sha256").update(TOKEN).digest("hex"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const ada = { firstName: "Grace", lastName: "Mensah", email: "grace@make.test", country: "DE" };

  it("creates the customer and its onboarding task in the configured business only", async () => {
    const res = await post(ada, "make-db-0001");
    expect(res.status).toBe(201);
    const { data } = (await res.json()) as { data: { status: string; contactId: string } };
    expect(data.status).toBe("created");
    const made = await t.db.contact.findUniqueOrThrow({ where: { id: data.contactId }, include: { tasks: true } });
    expect(made).toMatchObject({ tenantId: t.a.tenantId, type: "CUSTOMER", source: "Make", ownerId: t.a.admin, email: "grace@make.test" });
    expect(made.tasks).toHaveLength(1);
    expect(made.tasks[0]).toMatchObject({ tenantId: t.a.tenantId, assigneeId: t.a.admin });
    expect(await t.db.contact.count({ where: { tenantId: t.b.tenantId, email: "grace@make.test" } })).toBe(0);
    expect(await t.db.auditLog.count({ where: { tenantId: t.a.tenantId, entity: "integration:make", entityId: "make-db-0001" } })).toBe(1);
  });

  it("replays a repeated key from the audit log, and matches a repeated email without a second contact", async () => {
    const replay = await post(ada, "make-db-0001");
    expect(((await replay.json()) as { data: { status: string } }).data.status).toBe("replayed");
    const again = await post({ ...ada, email: "GRACE@make.test" }, "make-db-0002");
    expect(again.status).toBe(200);
    expect(((await again.json()) as { data: { status: string } }).data.status).toBe("existing");
    expect(await t.db.contact.count({ where: { tenantId: t.a.tenantId, email: "grace@make.test" } })).toBe(1);
  });

  it("does not see another business's contact with the same email, or its keys", async () => {
    await t.db.contact.create({ data: { tenantId: t.b.tenantId, firstName: "Other", lastName: "Business", email: "shared@make.test", ownerId: t.b.sales } });
    await t.db.auditLog.create({ data: { tenantId: t.b.tenantId, action: "integration.make.customer_created", entity: "integration:make", entityId: "make-db-0003", data: { contactId: "x", payloadHash: "0".repeat(64) } } });
    const res = await post({ firstName: "Same", lastName: "Email", email: "shared@make.test" }, "make-db-0003");
    expect(res.status).toBe(201);
    expect(await t.db.contact.count({ where: { email: "shared@make.test" } })).toBe(2);
  });

  it("refuses an email that belongs to a deleted contact in the business", async () => {
    await t.db.contact.create({ data: { tenantId: t.a.tenantId, firstName: "Gone", lastName: "Away", email: "gone@make.test", ownerId: t.a.sales, deletedAt: new Date() } });
    const res = await post({ firstName: "Gone", lastName: "Away", email: "gone@make.test" }, "make-db-0004");
    expect(res.status).toBe(409);
  });
});
