import { ApiError } from "@/lib/api";
import { noteWebhookRejected } from "@/lib/webhook-stats";

/**
 * Fixed-window rate limiter.
 *  - With UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN the counters are shared by every
 *    serverless instance (use this in production on Vercel).
 *  - Otherwise counters live in process memory: fine for `next dev` and a single server, but
 *    each serverless instance keeps its own count, so limits are only best-effort.
 * If Redis is unreachable the error is logged and the request is allowed (fail open), except for
 * limits marked `failClosed` (sign-in, password reset, magic link), which block instead.
 */

type Result = { allowed: boolean; retryAfter: number };

const memory = new Map<string, { count: number; resetAt: number }>();

function memoryHit(key: string, windowMs: number, max: number): Result {
  const now = Date.now();
  if (memory.size > 5000) for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);
  let entry = memory.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    memory.set(key, entry);
  }
  entry.count++;
  return { allowed: entry.count <= max, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
}

async function redisHit(key: string, windowMs: number, max: number): Promise<Result> {
  const url = process.env.UPSTASH_REDIS_REST_URL!;
  const windowSec = Math.ceil(windowMs / 1000);
  const bucket = `rl:${key}:${Math.floor(Date.now() / windowMs)}`;
  const res = await fetch(`${url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify([["INCR", bucket], ["EXPIRE", bucket, String(windowSec), "NX"]]),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Upstash responded ${res.status}`);
  const [incr] = (await res.json()) as Array<{ result: number }>;
  return { allowed: incr.result <= max, retryAfter: windowSec - (Math.floor(Date.now() / 1000) % windowSec) };
}

export async function rateLimit(key: string, opts: { max: number; windowMs: number; failClosed?: boolean }): Promise<Result> {
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    try {
      return await redisHit(key, opts.windowMs, opts.max);
    } catch (e) {
      console.error("[rate-limit] redis failed", opts.failClosed ? "(blocking)" : "(allowing)", e instanceof Error ? e.message : e);
      return opts.failClosed ? { allowed: false, retryAfter: 60 } : { allowed: true, retryAfter: 0 };
    }
  }
  return memoryHit(key, opts.windowMs, opts.max);
}

// ── Known sign-in addresses ───────────────────────────────────────────────────────────────────
// The per-account sign-in limit counts attempts from every address, so on its own anyone could lock
// a victim out by failing 40 times an hour. Addresses an account has signed in from successfully in
// the last 30 days are exempt from that one limit (the per-address limits still apply), so the real
// owner keeps getting in during an attack while guessing from new addresses stays capped.
const KNOWN_IP_TTL_SEC = 30 * 24 * 60 * 60;
const knownMemory = new Map<string, number>();
const redisConfigured = () => !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);

async function redisPipeline(commands: string[][]): Promise<Array<{ result: unknown }>> {
  const res = await fetch(`${process.env.UPSTASH_REDIS_REST_URL}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Upstash responded ${res.status}`);
  return (await res.json()) as Array<{ result: unknown }>;
}

const knownKey = (userId: string, ip: string) => `known:${userId}:${ip}`;

export async function markKnownIp(userId: string, ip: string): Promise<void> {
  if (ip === "unknown") return;
  try {
    if (redisConfigured()) await redisPipeline([["SET", knownKey(userId, ip), "1", "EX", String(KNOWN_IP_TTL_SEC)]]);
    else knownMemory.set(knownKey(userId, ip), Date.now() + KNOWN_IP_TTL_SEC * 1000);
  } catch (e) {
    console.error("[rate-limit] could not record known address", e instanceof Error ? e.message : e);
  }
}

/** Errors count as "not known": the account limit then applies as before. */
export async function isKnownIp(userId: string, ip: string): Promise<boolean> {
  if (ip === "unknown") return false;
  try {
    if (redisConfigured()) return (await redisPipeline([["GET", knownKey(userId, ip)]]))[0]?.result === "1";
    return (knownMemory.get(knownKey(userId, ip)) ?? 0) > Date.now();
  } catch (e) {
    console.error("[rate-limit] could not read known address", e instanceof Error ? e.message : e);
    return false;
  }
}

/**
 * Client IP for rate limiting. X-Forwarded-For is client-controlled except for what OUR proxies
 * append, so the leftmost entry can be forged. We read from the right instead:
 *  - On Vercel the platform overwrites the header: its single value is the client.
 *  - Elsewhere set TRUSTED_PROXY_COUNT to the number of reverse proxies in front of the app
 *    (default 1, e.g. nginx or a load balancer): the entry that many places from the right is the
 *    address the outermost trusted proxy saw. The app must not be reachable directly, bypassing them.
 */
let warnedShortChain = false;
function warnShortChain(hops: number, proxies: number) {
  if (warnedShortChain) return;
  warnedShortChain = true;
  console.warn(`[rate-limit] X-Forwarded-For has ${hops} address(es) but TRUSTED_PROXY_COUNT is ${proxies}: the app may be reachable without going through the proxy, or the count is wrong. Check the deployment.`);
}

export function clientIp(headers: Headers): string {
  const forwarded = (headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (forwarded.length) {
    if (process.env.VERCEL) return forwarded[0];
    const proxies = Math.max(1, Number.parseInt(process.env.TRUSTED_PROXY_COUNT ?? "1", 10) || 1);
    if (forwarded.length < proxies) {
      // Fewer hops than proxies we were told about: the request did not pass through all of them (reached directly, or
      // the count is wrong). Everything to the left is client-controlled, so take the rightmost entry, never the leftmost.
      warnShortChain(forwarded.length, proxies);
      return forwarded[forwarded.length - 1];
    }
    return forwarded[forwarded.length - proxies];
  }
  return headers.get("x-real-ip") || "unknown";
}

export const LIMITS = {
  // The sign-in form calls mfa-check and then sign-in, so one honest login counts twice.
  signIn: { max: 15, windowMs: 15 * 60_000, failClosed: true },
  /** Per account across all IPs: stops a distributed guessing attack that rotates addresses. */
  signInAccount: { max: 40, windowMs: 60 * 60_000, failClosed: true },
  passwordForgot: { max: 5, windowMs: 60 * 60_000, failClosed: true },
  passwordReset: { max: 10, windowMs: 60 * 60_000, failClosed: true },
  // Self-service signup creates a business and sends an email, so it is capped per address, per email and overall.
  signup: { max: 5, windowMs: 60 * 60_000, failClosed: true },
  signupEmail: { max: 3, windowMs: 60 * 60_000, failClosed: true },
  signupAll: { max: 200, windowMs: 60 * 60_000, failClosed: true },
  magicLink: { max: 5, windowMs: 15 * 60_000, failClosed: true },
  sendEmail: { max: 30, windowMs: 60 * 60_000 },
  /** Public website form: per visitor address, and an overall cap so a botnet can't flood the inbox. */
  webLead: { max: 5, windowMs: 10 * 60_000 },
  webLeadAll: { max: 200, windowMs: 60 * 60_000 },
  /** The Make.com customer integration, per business: far above real onboarding volume, low enough to cap a leaked token. */
  integration: { max: 300, windowMs: 60 * 60_000 },
  /** Public webhooks (Stripe, Meta), per sender address and kind. Generous because providers retry in bursts; fails open so an outage here never drops a real payment or message. */
  webhookIp: { max: 300, windowMs: 60_000 },
  /** Pay now on a customer order page, per visitor address. */
  customerPay: { max: 10, windowMs: 10 * 60_000 },
  /** Customer list imports, per user: each one can create 500 contacts. */
  contactImport: { max: 10, windowMs: 60 * 60_000 },
  /** Two-step setup/disable attempts per user. */
  mfa: { max: 10, windowMs: 15 * 60_000, failClosed: true },
  /** Every authenticated API call, per user (reads and writes counted separately). */
  apiRead: { max: 600, windowMs: 60_000 },
  apiWrite: { max: 120, windowMs: 60_000 },
  /** Questions to AI, per user: stops a runaway script from spending a business's budget in minutes. */
  assistant: { max: 20, windowMs: 10 * 60_000 },
} as const;

/** Throws ApiError(429) when over the limit. For handlers that already catch ApiError. */
export async function enforceRateLimit(key: string, opts: { max: number; windowMs: number; failClosed?: boolean }) {
  const r = await rateLimit(key, opts);
  if (!r.allowed) throw new ApiError(429, `Too many requests. Try again in ${r.retryAfter}s.`, "RATE_LIMITED");
}

/**
 * Cheap first gate for a public webhook, run before any database read or decryption so a flood of unsigned requests
 * costs one counter bump instead of real work. Returns the 429 to send, or null to carry on.
 */
export async function webhookThrottle(req: Request, kind: string): Promise<Response | null> {
  const limit = await rateLimit(`webhook:${kind}:${clientIp(req.headers)}`, LIMITS.webhookIp);
  if (limit.allowed) return null;
  noteWebhookRejected(kind, "throttled");
  return new Response(JSON.stringify({ error: "Too many requests" }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": String(Math.max(limit.retryAfter, 1)) } });
}
