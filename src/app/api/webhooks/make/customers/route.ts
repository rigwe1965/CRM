import { handleMakeCustomer } from "@/lib/integration-customer";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/webhooks/make/customers: Make.com creates one confirmed customer. Off by default. See `handleMakeCustomer`. Not wrapped in authed(). */
export const POST = (req: Request) => handleMakeCustomer(req);
