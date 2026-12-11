import { createHash, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, apiError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { assertWithinPlan } from "@/lib/plan-limits";
import { accessOf } from "@/lib/plans";
import { normalizePhone } from "@/lib/phone";
import { LIMITS, rateLimit, webhookThrottle } from "@/lib/rate-limit";
import { withTenant } from "@/lib/tenant-context";
import { integrationCustomerSchema } from "@/lib/validations/crm";
import { resolveLeadOwner } from "@/lib/web-lead";
import { noteWebhookRejected } from "@/lib/webhook-stats";

/**
 * POST /api/webhooks/make/customers: Make.com creates one confirmed customer in one business.
 *
 * Off unless MAKE_INTEGRATION_ENABLED=1 and a business and token hash are set; until then it answers 404 like any
 * unknown address. Not a signed-in user: the caller proves itself with `Authorization: Bearer <token>`, of which only
 * the SHA-256 hash is configured (MAKE_INTEGRATION_TOKEN_SHA256, plus _PREVIOUS while a rotation is under way). The
 * business comes from MAKE_INTEGRATION_TENANT_ID, never from the request, so a leaked token can only add customers to
 * that one business, and can't read anything: the answer carries the contact's id and nothing else.
 *
 * Repeats are safe, which matters because Make retries:
 *  - `Idempotency-Key` (required) names the event upstream. The same key with the same body returns the first answer
 *    ("replayed"); the same key with a different body is refused. Keys are remembered for 30 days, in the audit log.
 *  - An email that is already a contact is never duplicated or overwritten: the answer says "existing" with its id.
 *  - An email that belongs to a deleted contact is refused (409): a person decides whether to restore it.
 *  - Two identical requests at the same moment: the database's unique email per business lets only one create.
 *
 * A new customer gets the lead-form owner (or the oldest active admin) and an "Onboard" task for them. No email is sent.
 */

const KIND = "make";
const ACTOR = "integration:make";
/** Audit entries that record an idempotency key: entity is this, entityId is the key. */
export const IDEMPOTENCY_ENTITY = "integration:make";
const KEY_DAYS = 30;
const MAX_BODY = 10_000;
const KEY_FORMAT = /^[A-Za-z0-9._:-]{8,200}$/;

type Status = "created" | "existing";
type Config = { tenantId: string; hashes: string[] };

/** The integration's settings, or null when it is off or incomplete (then the endpoint does not exist). */
export function makeIntegrationConfig(env: Record<string, string | undefined> = process.env): Config | null {
  const on = env.MAKE_INTEGRATION_ENABLED === "1" || env.MAKE_INTEGRATION_ENABLED === "true";
  const tenantId = env.MAKE_INTEGRATION_TENANT_ID?.trim();
  const hashes = [env.MAKE_INTEGRATION_TOKEN_SHA256, env.MAKE_INTEGRATION_TOKEN_SHA256_PREVIOUS]
    .map((h) => h?.trim().toLowerCase() ?? "")
    .filter((h) => /^[0-9a-f]{64}$/.test(h));
  return on && tenantId && hashes.length ? { tenantId, hashes } : null;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** True when the Authorization header carries a token whose hash is configured. Compared in constant time. */
export function tokenMatches(authorization: string | null, hashes: string[]): boolean {
  const m = /^Bearer (\S{32,512})$/.exec(authorization ?? "");
  if (!m) return false;
  const given = Buffer.from(sha256(m[1]));
  // Every hash is compared, so the time taken doesn't say which one matched.
  return hashes.map((h) => timingSafeEqual(given, Buffer.from(h))).includes(true);
}

const fail = (status: number, message: string, code: string, fieldErrors?: Record<string, string[]>) => apiError(message, status, fieldErrors, code);
const success = (status: Status | "replayed", contactId: string, httpStatus = 200) => NextResponse.json({ data: { status, contactId } }, { status: httpStatus });

export async function handleMakeCustomer(req: Request): Promise<Response> {
  const config = makeIntegrationConfig();
  if (!config) return fail(404, "Not found", "NOT_FOUND");

  const throttled = await webhookThrottle(req, KIND);
  if (throttled) return throttled;
  if (!tokenMatches(req.headers.get("authorization"), config.hashes)) {
    noteWebhookRejected(KIND, "bad_signature");
    return fail(401, "Unauthorized", "UNAUTHORIZED");
  }

  const { tenantId } = config;
  const limit = await rateLimit(`integration:${KIND}:${tenantId}`, LIMITS.integration);
  if (!limit.allowed) {
    console.warn(`[integration] ${KIND}: hourly limit reached for ${tenantId}`);
    const res = fail(429, "Too many requests. Try again later.", "RATE_LIMITED");
    res.headers.set("Retry-After", String(Math.max(limit.retryAfter, 1)));
    return res;
  }

  const key = req.headers.get("idempotency-key")?.trim() ?? "";
  if (!KEY_FORMAT.test(key)) return fail(400, "Send an Idempotency-Key header: 8 to 200 letters, digits or . _ : -, unique per customer event", "IDEMPOTENCY_KEY_REQUIRED");

  const raw = await req.text();
  if (raw.length > MAX_BODY) return fail(413, "Request body is too large", "PAYLOAD_TOO_LARGE");
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return fail(400, "The body must be JSON", "BAD_REQUEST");
  }
  const parsed = integrationCustomerSchema.safeParse(json);
  if (!parsed.success) {
    const { fieldErrors, formErrors } = z.flattenError(parsed.error);
    return fail(422, formErrors[0] ?? "Please check the fields", "VALIDATION_ERROR", fieldErrors as Record<string, string[]>);
  }
  const input = parsed.data;
  // The parsed body has its keys in the schema's order, so the same customer always hashes the same.
  const payloadHash = sha256(JSON.stringify(input));

  try {
    return await withTenant(tenantId, () => createOrMatch(tenantId, key, payloadHash, input));
  } catch (e) {
    if (e instanceof ApiError) return fail(e.status, e.message, e.code ?? "ERROR");
    console.error(`[integration] ${KIND}: failed`, e instanceof Error ? e.message : e);
    return fail(500, "Internal server error", "INTERNAL_ERROR");
  }
}

async function createOrMatch(tenantId: string, key: string, payloadHash: string, input: z.infer<typeof integrationCustomerSchema>): Promise<Response> {
  const tenant = await db.tenant.findFirst({
    where: { id: tenantId },
    select: { status: true, plan: true, billingStatus: true, trialEndsAt: true, currentPeriodEnd: true, deletionRequestedAt: true },
  });
  if (!tenant || !accessOf(tenant).writable) {
    console.error(`[integration] ${KIND}: business ${tenantId} is missing or read-only`);
    return fail(403, "This business can't accept new customers right now", "TENANT_UNAVAILABLE");
  }

  const since = new Date(Date.now() - KEY_DAYS * 24 * 60 * 60_000);
  const prior = await db.auditLog.findFirst({
    where: { tenantId, entity: IDEMPOTENCY_ENTITY, entityId: key, createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    select: { data: true },
  });
  if (prior) {
    const was = prior.data as { contactId?: string; payloadHash?: string } | null;
    if (was?.payloadHash !== payloadHash || !was.contactId) return fail(422, "This Idempotency-Key was already used for a different customer", "IDEMPOTENCY_KEY_REUSED");
    return success("replayed", was.contactId);
  }

  const name = `${input.firstName} ${input.lastName}`;
  const record = (status: Status, contactId: string) =>
    audit(
      { email: ACTOR, tenantId },
      { action: `integration.${KIND}.customer_${status}`, entity: IDEMPOTENCY_ENTITY, entityId: key, summary: name, data: { contactId, payloadHash, status } },
    );

  const matchExisting = async (): Promise<Response | null> => {
    const found = await db.contact.findFirst({ where: { tenantId, email: { equals: input.email, mode: "insensitive" } }, select: { id: true, deletedAt: true } });
    if (!found) return null;
    if (found.deletedAt) return fail(409, "A deleted contact has this email. Restore it in the CRM, or send a different email.", "CONTACT_DELETED");
    await record("existing", found.id);
    return success("existing", found.id);
  };

  const matched = await matchExisting();
  if (matched) return matched;

  await assertWithinPlan(tenantId, "contacts");
  const owner = await resolveLeadOwner(tenantId);
  if (!owner) throw new Error("No active admin to own the new customer");

  let contactId: string;
  try {
    // The task is created in the same write as the contact, so a contact never exists without its onboarding task.
    contactId = (
      await db.contact.create({
        data: {
          tenantId,
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          phone: input.phone ?? null,
          phoneE164: normalizePhone(input.phone ?? null),
          address: input.address ?? null,
          city: input.city ?? null,
          state: input.state ?? null,
          postalCode: input.postalCode ?? null,
          country: input.country ?? null,
          type: "CUSTOMER",
          leadStatus: null,
          source: "Make",
          ownerId: owner.id,
          tasks: {
            create: { tenantId, title: "Onboard new customer", priority: "HIGH", dueDate: new Date(), assigneeId: owner.id, createdById: owner.id },
          },
        },
        select: { id: true },
      })
    ).id;
  } catch (e) {
    // Another request created the same email a moment ago: answer as for an existing contact.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const raced = await matchExisting();
      if (raced) return raced;
    }
    throw e;
  }
  await record("created", contactId);
  return success("created", contactId, 201);
}
