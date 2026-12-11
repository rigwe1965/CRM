import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, audit, assertWithinPlan, rateLimit, webhookThrottle, noteWebhookRejected, withTenant } = vi.hoisted(() => ({
  db: {
    tenant: { findFirst: vi.fn() },
    auditLog: { findFirst: vi.fn() },
    contact: { findFirst: vi.fn(), create: vi.fn() },
    automationSetting: { findUnique: vi.fn() },
    user: { findFirst: vi.fn() },
  },
  audit: vi.fn(async (..._a: unknown[]) => undefined),
  assertWithinPlan: vi.fn(async (..._a: unknown[]) => undefined),
  rateLimit: vi.fn(async (..._a: unknown[]) => ({ allowed: true, retryAfter: 0 })),
  webhookThrottle: vi.fn(async (..._a: unknown[]): Promise<Response | null> => null),
  noteWebhookRejected: vi.fn(),
  withTenant: vi.fn((_t: string, fn: () => PromiseLike<unknown>) => Promise.resolve(fn())),
}));
vi.mock("@/lib/db", () => ({ db }));
vi.mock("@/lib/audit", () => ({ audit }));
vi.mock("@/lib/plan-limits", () => ({ assertWithinPlan }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit, webhookThrottle, clientIp: () => "1.2.3.4", LIMITS: { integration: { max: 300, windowMs: 3_600_000 } } }));
vi.mock("@/lib/webhook-stats", () => ({ noteWebhookRejected }));
vi.mock("@/lib/tenant-context", () => ({ withTenant }));

import { POST } from "@/app/api/webhooks/make/customers/route";
import { IDEMPOTENCY_ENTITY, makeIntegrationConfig, tokenMatches } from "@/lib/integration-customer";
import { isPublicPath } from "@/lib/rbac";

const TOKEN = "make-test-token-0123456789abcdefghijklmnopqrstuvwxyz";
const OLD_TOKEN = "make-old-token-0123456789abcdefghijklmnopqrstuvwxyz";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const TENANT = "tenant_ivycandy";
const customer = { firstName: "Ada", lastName: "Okafor", email: "Ada@Example.test", phone: "+49 159 0646 2275", city: "Berlin" };

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request("https://crm.test/api/webhooks/make/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, "Idempotency-Key": "form-submission-0001", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

const ENV = ["MAKE_INTEGRATION_ENABLED", "MAKE_INTEGRATION_TENANT_ID", "MAKE_INTEGRATION_TOKEN_SHA256", "MAKE_INTEGRATION_TOKEN_SHA256_PREVIOUS"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

beforeEach(() => {
  vi.clearAllMocks();
  process.env.MAKE_INTEGRATION_ENABLED = "1";
  process.env.MAKE_INTEGRATION_TENANT_ID = TENANT;
  process.env.MAKE_INTEGRATION_TOKEN_SHA256 = hash(TOKEN);
  delete process.env.MAKE_INTEGRATION_TOKEN_SHA256_PREVIOUS;
  rateLimit.mockResolvedValue({ allowed: true, retryAfter: 0 });
  webhookThrottle.mockResolvedValue(null);
  db.tenant.findFirst.mockResolvedValue({ status: "ACTIVE", plan: "internal", billingStatus: "ACTIVE", trialEndsAt: null, currentPeriodEnd: null, deletionRequestedAt: null });
  db.auditLog.findFirst.mockResolvedValue(null);
  db.contact.findFirst.mockResolvedValue(null);
  db.contact.create.mockResolvedValue({ id: "c1" });
  db.automationSetting.findUnique.mockResolvedValue(null);
  db.user.findFirst.mockResolvedValue({ id: "admin1", name: "Boss", email: "boss@x.test" });
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("Make integration: switched off", () => {
  it("answers 404 and touches nothing unless it is switched on", async () => {
    delete process.env.MAKE_INTEGRATION_ENABLED;
    const res = await post(customer);
    expect(res.status).toBe(404);
    expect(webhookThrottle).not.toHaveBeenCalled();
    expect(db.contact.create).not.toHaveBeenCalled();
  });

  it("stays off when switched on but half configured", () => {
    expect(makeIntegrationConfig({ MAKE_INTEGRATION_ENABLED: "1", MAKE_INTEGRATION_TOKEN_SHA256: hash(TOKEN) })).toBeNull();
    expect(makeIntegrationConfig({ MAKE_INTEGRATION_ENABLED: "1", MAKE_INTEGRATION_TENANT_ID: TENANT })).toBeNull();
    expect(makeIntegrationConfig({ MAKE_INTEGRATION_ENABLED: "1", MAKE_INTEGRATION_TENANT_ID: TENANT, MAKE_INTEGRATION_TOKEN_SHA256: TOKEN })).toBeNull(); // the token itself, not a hash
    expect(makeIntegrationConfig({ MAKE_INTEGRATION_ENABLED: "0", MAKE_INTEGRATION_TENANT_ID: TENANT, MAKE_INTEGRATION_TOKEN_SHA256: hash(TOKEN) })).toBeNull();
    expect(makeIntegrationConfig({ MAKE_INTEGRATION_ENABLED: "1", MAKE_INTEGRATION_TENANT_ID: TENANT, MAKE_INTEGRATION_TOKEN_SHA256: hash(TOKEN) })).toEqual({ tenantId: TENANT, hashes: [hash(TOKEN)] });
  });

  it("is reachable without a session, like the other webhooks", () => {
    expect(isPublicPath("/api/webhooks/make/customers")).toBe(true);
  });
});

describe("Make integration: authentication", () => {
  it("refuses a missing, wrong or malformed token before reading the body", async () => {
    for (const authorization of ["", "Bearer wrong-token-0123456789abcdefghijklmnop", `Basic ${TOKEN}`, `Bearer ${hash(TOKEN)}`]) {
      const res = await post(customer, { Authorization: authorization });
      expect(res.status, authorization).toBe(401);
      expect((await res.json()).code).toBe("UNAUTHORIZED");
    }
    expect(noteWebhookRejected).toHaveBeenCalledWith("make", "bad_signature");
    expect(db.tenant.findFirst).not.toHaveBeenCalled();
    expect(db.contact.create).not.toHaveBeenCalled();
  });

  it("accepts the previous token during a rotation, and only the hashes that are configured", () => {
    expect(tokenMatches(`Bearer ${OLD_TOKEN}`, [hash(TOKEN)])).toBe(false);
    expect(tokenMatches(`Bearer ${OLD_TOKEN}`, [hash(TOKEN), hash(OLD_TOKEN)])).toBe(true);
    expect(tokenMatches(`Bearer ${TOKEN}`, [hash(TOKEN), hash(OLD_TOKEN)])).toBe(true);
    expect(tokenMatches(null, [hash(TOKEN)])).toBe(false);
  });

  it("stops at the shared webhook throttle", async () => {
    webhookThrottle.mockResolvedValueOnce(new Response("{}", { status: 429 }));
    expect((await post(customer)).status).toBe(429);
    expect(db.contact.create).not.toHaveBeenCalled();
  });

  it("caps requests per business with a Retry-After", async () => {
    rateLimit.mockResolvedValueOnce({ allowed: false, retryAfter: 120 });
    const res = await post(customer);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("120");
    expect(rateLimit).toHaveBeenCalledWith(`integration:make:${TENANT}`, expect.anything());
  });
});

describe("Make integration: input", () => {
  it("requires an Idempotency-Key", async () => {
    for (const key of ["", "short", "has spaces in it", "x".repeat(201)]) {
      const res = await post(customer, { "Idempotency-Key": key });
      expect(res.status, key).toBe(400);
      expect((await res.json()).code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    }
  });

  it("refuses a body that is not JSON, too large, or invalid", async () => {
    expect((await post("not json")).status).toBe(400);
    expect((await post({ ...customer, city: "x".repeat(10_001) })).status).toBe(413);
    const res = await post({ firstName: "Ada", email: "not-an-email" });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(Object.keys(body.fieldErrors)).toEqual(expect.arrayContaining(["lastName", "email"]));
  });

  it("refuses unknown fields, so the business, owner or type can't be chosen by the caller", async () => {
    for (const extra of [{ tenantId: "tenant_other" }, { ownerId: "u2" }, { type: "LEAD" }, { source: "Other" }]) {
      const res = await post({ ...customer, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(422);
    }
    expect(db.contact.create).not.toHaveBeenCalled();
  });
});

describe("Make integration: creating a customer", () => {
  it("creates a CUSTOMER in the configured business, with an onboarding task, and records the key", async () => {
    const res = await post(customer);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { status: "created", contactId: "c1" } });
    expect(withTenant).toHaveBeenCalledWith(TENANT, expect.any(Function));
    const data = db.contact.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ tenantId: TENANT, firstName: "Ada", lastName: "Okafor", email: "ada@example.test", phoneE164: "+4915906462275", city: "Berlin", type: "CUSTOMER", leadStatus: null, source: "Make", ownerId: "admin1" });
    expect(data.tasks.create).toMatchObject({ tenantId: TENANT, assigneeId: "admin1", createdById: "admin1", priority: "HIGH", title: "Onboard new customer" });
    expect(audit).toHaveBeenCalledWith(
      { email: "integration:make", tenantId: TENANT },
      expect.objectContaining({ action: "integration.make.customer_created", entity: IDEMPOTENCY_ENTITY, entityId: "form-submission-0001", data: expect.objectContaining({ contactId: "c1", status: "created" }) }),
    );
  });

  it("refuses when the business is suspended or read-only", async () => {
    db.tenant.findFirst.mockResolvedValueOnce({ status: "SUSPENDED", plan: "pro", billingStatus: "ACTIVE", trialEndsAt: null, currentPeriodEnd: null, deletionRequestedAt: null });
    const res = await post(customer);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("TENANT_UNAVAILABLE");
    expect(db.contact.create).not.toHaveBeenCalled();
  });

  it("refuses at the plan's contact limit", async () => {
    const { ApiError } = await import("@/lib/api");
    assertWithinPlan.mockRejectedValueOnce(new ApiError(403, "Your plan's contact limit is reached", "PLAN_LIMIT"));
    const res = await post(customer);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("PLAN_LIMIT");
    expect(db.contact.create).not.toHaveBeenCalled();
  });

  it("answers 500 without details when the database fails", async () => {
    db.contact.create.mockRejectedValueOnce(new Error("connection reset"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post(customer);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("connection reset");
    expect(audit).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("Make integration: repeats and duplicates", () => {
  it("never duplicates or changes a contact that already has the email", async () => {
    db.contact.findFirst.mockResolvedValueOnce({ id: "c9", deletedAt: null });
    const res = await post(customer);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { status: "existing", contactId: "c9" } });
    expect(db.contact.create).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "integration.make.customer_existing", entityId: "form-submission-0001" }));
  });

  it("refuses an email that belongs to a deleted contact", async () => {
    db.contact.findFirst.mockResolvedValueOnce({ id: "c9", deletedAt: new Date() });
    const res = await post(customer);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("CONTACT_DELETED");
    expect(db.contact.create).not.toHaveBeenCalled();
  });

  it("returns the first answer for a repeated key with the same customer", async () => {
    await post(customer);
    const first = audit.mock.calls[0][1] as { data: { payloadHash: string } };
    db.auditLog.findFirst.mockResolvedValueOnce({ data: { contactId: "c1", payloadHash: first.data.payloadHash, status: "created" } });
    vi.clearAllMocks();
    // Same customer, keys in a different order and the email in other case: still the same request.
    const res = await post({ city: "Berlin", phone: "+49 159 0646 2275", email: "ada@example.test", lastName: "Okafor", firstName: "Ada" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { status: "replayed", contactId: "c1" } });
    expect(db.contact.create).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("looks the key up in this business only, and only for 30 days", async () => {
    await post(customer);
    const where = db.auditLog.findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({ tenantId: TENANT, entity: IDEMPOTENCY_ENTITY, entityId: "form-submission-0001" });
    const days = (Date.now() - where.createdAt.gte.getTime()) / 86_400_000;
    expect(Math.round(days)).toBe(30);
  });

  it("refuses a repeated key with a different customer", async () => {
    db.auditLog.findFirst.mockResolvedValueOnce({ data: { contactId: "c1", payloadHash: "0".repeat(64), status: "created" } });
    const res = await post(customer);
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(db.contact.create).not.toHaveBeenCalled();
  });

  it("answers 'existing' when a request at the same moment created the email first", async () => {
    db.contact.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "c7", deletedAt: null });
    db.contact.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" }));
    const res = await post(customer);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { status: "existing", contactId: "c7" } });
  });
});
