import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Make.com token opens one door: POST /api/webhooks/make/customers. Everywhere else it is just an unknown header:
// the routes need a signed-in session (authed() → requireApiUser → auth()), which a Bearer token does not give.

const { auth, db } = vi.hoisted(() => {
  const touched = () => {
    throw new Error("the database must not be reached without a session");
  };
  return {
    auth: vi.fn(async () => null),
    db: new Proxy({}, { get: touched }),
  };
});
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/db", () => ({ db }));
vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: vi.fn(), rateLimit: vi.fn(async () => ({ allowed: true, retryAfter: 0 })), clientIp: () => "1.2.3.4", LIMITS: {} }));

import * as contacts from "@/app/api/contacts/route";
import * as contact from "@/app/api/contacts/[id]/route";
import * as deals from "@/app/api/deals/route";
import * as auditRoute from "@/app/api/admin/audit/route";
import * as exportFull from "@/app/api/export/full/route";
import { isPublicPath } from "@/lib/rbac";

const TOKEN = "make-scope-token-0123456789abcdefghijklmnopqrstuvwxyz";
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

beforeEach(() => {
  vi.stubEnv("MAKE_INTEGRATION_ENABLED", "1");
  vi.stubEnv("MAKE_INTEGRATION_TENANT_ID", "tenant_ivycandy");
  vi.stubEnv("MAKE_INTEGRATION_TOKEN_SHA256", createHash("sha256").update(TOKEN).digest("hex"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  auth.mockClear();
});

const ROUTES: [string, string, Handler, Record<string, string>][] = [
  ["GET", "/api/contacts", contacts.GET as Handler, {}],
  ["POST", "/api/contacts", contacts.POST as Handler, {}],
  ["GET", "/api/contacts/c1", contact.GET as Handler, { id: "c1" }],
  ["PATCH", "/api/contacts/c1", contact.PATCH as Handler, { id: "c1" }],
  ["DELETE", "/api/contacts/c1", contact.DELETE as Handler, { id: "c1" }],
  ["GET", "/api/deals", deals.GET as Handler, {}],
  ["GET", "/api/admin/audit", auditRoute.GET as Handler, {}],
  ["POST", "/api/export/full", exportFull.POST as Handler, {}],
];

describe("the Make token outside its own endpoint", () => {
  for (const [method, path, handler, params] of ROUTES) {
    it(`${method} ${path} refuses it (401) without reading data`, async () => {
      const body = ["POST", "PATCH"].includes(method) ? JSON.stringify({ firstName: "A", lastName: "B" }) : undefined;
      const res = await handler(new Request(`https://crm.test${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body }), { params: Promise.resolve(params) });
      expect(res.status).toBe(401);
      expect(auth).toHaveBeenCalled(); // refused by the session check, not by something else
    });
  }

  it("those addresses are not public, so the middleware sends a token-only caller to sign in", () => {
    for (const [, path] of ROUTES) expect(isPublicPath(path), path).toBe(false);
  });

  it("only the integration's own module reads its settings", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
      });
    const readers = files("src")
      .filter((f) => /MAKE_INTEGRATION_/.test(readFileSync(f, "utf8")))
      .map((f) => relative(".", f).replaceAll("\\", "/"))
      .sort();
    // env.ts only validates the settings at start-up; it never acts on them.
    expect(readers).toEqual(["src/lib/env.ts", "src/lib/integration-customer.ts"]);
  });
});
