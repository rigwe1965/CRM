// A made-up supplier invoice for the sample data. Every name, number and price is invented: never put a real supplier's sheet here.
// Row tuple: [ref, style, description, color, density, lengthInches, qty, unitPrice, lineTotal, resalePrice, note]
export type SampleRow = [string, string, string, string, string, number, number, number, number, number, string | null];

export const sampleInvoice = {
  number: "PI-SAMPLE-001",
  invoiceDate: new Date("2026-01-15T00:00:00Z"),
  vendorName: "Example Hair Supply Co. (sample)",
  vendorRep: "Sample Contact",
  vendorPhone: "+1 202 555 0100",
  billTo: "Sample Business",
  subtotal: 2600,
  shipping: 80,
  total: 2680,
  notes: "Sample invoice. All names and prices are made up.",
  rows: [
    ["1-1", "Body wave", "Body wave bundle", "1B", "100 g", 16, 4, 50, 200, 80, null],
    ["1-2", "Body wave", "Body wave bundle", "1B", "100 g", 18, 4, 60, 240, 95, null],
    ["1-3", "Body wave", "Body wave bundle", "1B", "100 g", 20, 4, 70, 280, 110, null],
    ["2-1", "Straight", "Straight bundle", "#4", "100 g", 14, 5, 40, 200, 65, null],
    ["2-2", "Straight", "Straight bundle", "#4", "100 g", 16, 5, 50, 250, 80, null],
    ["3-1", "Loose wave", "Closure 5x5", "1B", "130%", 16, 3, 60, 180, 100, null],
    ["3-2", "Loose wave", "Closure 5x5", "1B", "130%", 18, 3, 70, 210, 115, null],
    ["4-1", "Water wave", "Frontal 13x4", "Natural", "130%", 18, 2, 90, 180, 150, null],
    ["4-2", "Water wave", "Frontal 13x4", "Natural", "130%", 20, 2, 100, 200, 165, null],
    ["5-1", "Deep wave", "Lace wig", "1B", "180%", 20, 2, 150, 300, 240, "Pre-plucked"],
    ["5-2", "Deep wave", "Lace wig", "1B", "180%", 22, 1, 170, 170, 270, "Pre-plucked"],
    ["6-1", "Kinky curly", "Ponytail", "1B", "120 g", 22, 5, 38, 190, 60, null],
  ] as SampleRow[],
};
