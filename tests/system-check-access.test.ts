import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Settings → System describes the whole installation, so exactly one business's admins may see it:
// PLATFORM_OWNER_TENANT_ID when set, otherwise the original business (unchanged behaviour).

const { holder } = vi.hoisted(() => ({ holder: { user: null as null | { id: string; tenantId: string; role: string; tenantWritable: boolean } } }));
vi.mock("@/lib/auth-helpers", async () => {
  const { hasRole } = await import("@/lib/rbac");
  const { apiError } = await import("@/lib/api");
  return {
    requireApiUser: async (...roles: string[]) => {
      const user = holder.user;
      if (!user) return { ok: false, response: apiError("Unauthorized", 401) };
      if (!hasRole(user.role as never, roles as never)) return { ok: false, response: apiError("Forbidden", 403) };
      return { ok: true, user };
    },
  };
});
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: vi.fn(), clientIp: () => "1.2.3.4", LIMITS: {} }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(), wasAudited: () => true }));
vi.mock("@/lib/rls-check", () => ({ rowLevelSecurityWarning: async () => null }));
vi.mock("@/lib/job-runs", () => ({ jobStatus: async () => ({ stale: false, ageHours: 2, lastRunOk: true }) }));

import { GET } from "@/app/api/admin/system-check/route";
import { DEFAULT_TENANT_ID, isPlatformOwnerTenant, platformOwnerTenantId } from "@/lib/tenant";

const OWNER = "cmvz1p6wq0000vm3cp0d5z4t2";
const get = async () => (await GET(new Request("https://crm.test/api/admin/system-check"), { params: Promise.resolve({}) })).status;
const as = (tenantId: string, role = "ADMIN") => {
  holder.user = { id: "u1", tenantId, role, tenantWritable: true };
};

beforeEach(() => {
  holder.user = null;
});
afterEach(() => vi.unstubAllEnvs());

describe("who sees the System tab", () => {
  it("is the original business when PLATFORM_OWNER_TENANT_ID is not set (unchanged)", () => {
    expect(platformOwnerTenantId({})).toBe(DEFAULT_TENANT_ID);
    expect(platformOwnerTenantId({ PLATFORM_OWNER_TENANT_ID: "  " })).toBe(DEFAULT_TENANT_ID);
    expect(isPlatformOwnerTenant(DEFAULT_TENANT_ID, {})).toBe(true);
    expect(isPlatformOwnerTenant(OWNER, {})).toBe(false);
  });

  it("is only the named business when it is set", () => {
    const env = { PLATFORM_OWNER_TENANT_ID: ` ${OWNER} ` };
    expect(isPlatformOwnerTenant(OWNER, env)).toBe(true);
    expect(isPlatformOwnerTenant(DEFAULT_TENANT_ID, env)).toBe(false);
  });
});

describe("GET /api/admin/system-check", () => {
  it("without the setting: the original business's admin gets it, any other business 404", async () => {
    as(DEFAULT_TENANT_ID);
    expect(await get()).toBe(200);
    as(OWNER);
    expect(await get()).toBe(404);
  });

  it("with the setting: only the named business's admins get it", async () => {
    vi.stubEnv("PLATFORM_OWNER_TENANT_ID", OWNER);
    as(OWNER);
    expect(await get()).toBe(200);
    as(DEFAULT_TENANT_ID);
    expect(await get()).toBe(404);
    as("some_other_business");
    expect(await get()).toBe(404);
  });

  it("stays admins only, and needs a session", async () => {
    vi.stubEnv("PLATFORM_OWNER_TENANT_ID", OWNER);
    as(OWNER, "SALES");
    expect(await get()).toBe(403);
    holder.user = null;
    expect(await get()).toBe(401);
  });
});

describe("the settings page", () => {
  it("decides from the server's platformOwner flag, not from a business id in the browser", () => {
    const page = readFileSync("src/app/(app)/settings/page.tsx", "utf8");
    expect(page).not.toContain("DEFAULT_TENANT_ID");
    expect(page.match(/user\.platformOwner/g)?.length).toBe(2);
    const layout = readFileSync("src/app/(app)/layout.tsx", "utf8");
    expect(layout).toContain('platformOwner: user.role === "ADMIN" && isPlatformOwnerTenant(user.tenantId)');
  });
});
