import { describe, expect, it } from "vitest";
import { sampleInvoice } from "../prisma/sample-invoice";

describe("the sample invoice", () => {
  it("adds up: each line, the subtotal and the total", () => {
    for (const [ref, , , , , , quantity, unitPrice, lineTotal] of sampleInvoice.rows) expect(lineTotal, ref).toBe(quantity * unitPrice);
    expect(sampleInvoice.subtotal).toBe(sampleInvoice.rows.reduce((sum, row) => sum + row[8], 0));
    expect(sampleInvoice.total).toBe(sampleInvoice.subtotal + sampleInvoice.shipping);
  });

  it("is visibly made up, with a phone number from the range kept for fiction", () => {
    expect(sampleInvoice.number).toMatch(/SAMPLE/);
    expect(sampleInvoice.vendorName).toMatch(/\(sample\)/);
    expect(sampleInvoice.vendorPhone).toMatch(/555 01\d\d$/);
  });
});
