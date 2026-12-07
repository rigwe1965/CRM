import type { createPrismaClient } from "../src/lib/prisma-client";

// What the seed empties before it writes the sample data, so that nothing one demo visitor entered reaches the next.
// tests/seed-wipe.test.ts fails when a model in the schema is missing from all three lists.

/** Emptied one by one, in this order (a record must go before the ones it points at with onDelete: Restrict). */
export const CLEARED = [
  "campaign",
  "whatsappTemplate",
  "stockAdjustment",
  "invoice",
  "activity",
  "task",
  "deal",
  "contact",
  "organization",
  "tag",
  "emailTemplate",
  "stockThreshold",
  "knowledgeEntry",
  "automationSetting",
  "tenantIntegration",
  "aiConversation",
  "aiProposal",
  "aiInboxRun",
  "aiTriage",
  "aiUsage",
  "aiCredit",
  "jobRun",
  "verificationToken",
  "session",
  "account",
  "user",
] as const;

/** Removed by the database together with a record above (onDelete: Cascade). */
export const CASCADED = [
  "campaignRecipient",
  "contactTag",
  "savedFilter",
  "aiMessage",
  "knowledgeEntryVersion",
  "invoiceItem",
  "payment",
  "paymentLink",
  "customerOrderLink",
  "instalment",
  "instalmentReminder",
  "dealItem",
] as const;

/** Not emptied. The audit log is append-only (a database trigger refuses deletes); the original business is reset in place. */
export const KEPT = ["auditLog", "tenant"] as const;

type Client = ReturnType<typeof createPrismaClient>;
type Deletable = { deleteMany: () => Promise<unknown> };

export async function wipe(prisma: Client) {
  for (const model of CLEARED) await (prisma[model] as unknown as Deletable).deleteMany();
}
