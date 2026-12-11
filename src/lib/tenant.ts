/**
 * The original business. The 20261028000000_tenants migration creates this tenant and every business table's
 * `tenantId` column defaults to it, so the app works unchanged until Phase 1 of MULTI_TENANCY_PLAN.md makes
 * queries and creates tenant-aware and removes the default.
 */
export const DEFAULT_TENANT_ID = "tenant_ivycandy";

/**
 * The business whose admins see the platform's own System tab (Settings → System, /api/admin/system-check). That tab
 * describes the whole installation, not one business, so exactly one business gets it: PLATFORM_OWNER_TENANT_ID when
 * set, otherwise the original business. Server-side only (reads the environment).
 */
export const platformOwnerTenantId = (env: Record<string, string | undefined> = process.env) => env.PLATFORM_OWNER_TENANT_ID?.trim() || DEFAULT_TENANT_ID;

/** True when admins of this business may see the System tab. */
export const isPlatformOwnerTenant = (tenantId: string, env: Record<string, string | undefined> = process.env) => tenantId === platformOwnerTenantId(env);

/** Audit entries that belong to no business (a sign-in attempt for an unknown email) carry this instead of a tenant id. */
export const PLATFORM_TENANT_ID = "platform";
