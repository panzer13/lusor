import { describe, expect, test } from "bun:test";
import { rowReading, sameReading } from "../src/row-reading.js";

const same = (a: readonly string[], b: readonly string[]) => sameReading(rowReading(a), rowReading(b));

describe("rowReading / sameReading", () => {
  test("preserves numeric and decimal boundaries so distinct numeric rows do not collide", () => {
    expect(same(["Storage 1.25 GB"], ["Storage 12.5 GB"])).toBe(false);
    expect(same(["Storage 1.25GB"], ["Storage 12.5GB"])).toBe(false);
    expect(same(["$1,250"], ["$12.50"])).toBe(false);
    expect(same(["$1,250"], ["$12,50"])).toBe(false);
    expect(same(["1,25 €"], ["12,5 €"])).toBe(false);
    expect(same(["1,25 €"], ["125 €"])).toBe(false);
    expect(same(["1.250"], ["1,250"])).toBe(false);
    expect(same(["1'250 CHF"], ["12'50 CHF"])).toBe(false);
    expect(same(["10 20"], ["1020"])).toBe(false);
    expect(same(["10 20"], ["102 0"])).toBe(false);
    expect(same(["12", "5"], ["1", "25"])).toBe(false);
    expect(same(["v1.2.3"], ["v12.3"])).toBe(false);
    expect(same(["v1.2.3"], ["v1.23"])).toBe(false);
    expect(same(["1:25 PM"], ["12:5 PM"])).toBe(false);
    expect(same(["1:25"], ["1.25"])).toBe(false);
    expect(same(["1/25"], ["12/5"])).toBe(false);
    expect(same(["1-25"], ["12-5"])).toBe(false);
    expect(same(["Storage .5 GB"], ["Storage 5 GB"])).toBe(false);
    expect(same(["$.50"], ["$50"])).toBe(false);
    expect(same(["Battery 1.5 h · 25%"], ["Battery 15 h · 2.5%"])).toBe(false);
    expect(same(["o", "Storage 1.25 GB"], ["Storage 12.5 GB"])).toBe(false);
    expect(same(["Storage 1.25 GB"], ["Storage 1.26 GB"])).toBe(false);
  });

  test("preserves OCR-typo, icon-prefix, case, diacritic, and whitespace tolerance for identical rows", () => {
    expect(same(["Storage 1.25 GB"], ["Storage 1.25 GB"])).toBe(true);
    expect(same(["Storage", "1.25 GB"], ["Storage 1.25 GB"])).toBe(true);
    expect(same(["Storage 1.25GB"], ["Storage 1.25 GB"])).toBe(true);
    expect(same(["Storage 1.25 GB"], ["Storoge 1.25 GB"])).toBe(true);
    expect(same(["o", "Storage 1.25 GB"], ["Storage 1.25 GB"])).toBe(true);
    expect(same(["o", "Storage 1.25 GB"], ["x", "Storoge 1.25 GB"])).toBe(true);
    expect(same(["App Settings"], ["App Settlngs"])).toBe(true);
    expect(same(["Café 1.25"], ["Cafe 1.25"])).toBe(true);
    expect(same(["Version 1.25."], ["Version 1.25"])).toBe(true);
    expect(same(["Wi-Fi", "5G"], ["WiFi 5G"])).toBe(true);
    expect(same(["iPhone15"], ["iPhone 15"])).toBe(true);
    expect(same(["Battery 1.5 h · 25%"], ["Batery 1.5 h · 25%"])).toBe(true);
  });

  test("does not strip alphanumeric prefixes as icons and rejects empty readings", () => {
    expect(same(["a1"], ["1"])).toBe(false);
    expect(same(["v1.2.3"], ["1.2.3"])).toBe(false);
    expect(same([], [])).toBe(false);
    expect(same(["---"], ["..."])).toBe(false);
  });

  test("preserves distinct numeric tokens in RowReading fields", () => {
    const a = rowReading(["Storage 1.25 GB"]);
    const b = rowReading(["Storage 12.5 GB"]);
    expect(a.digits).toBe("1.25");
    expect(b.digits).toBe("12.5");
    expect(a.words).toEqual(["storage", "1.25", "gb"]);
    expect(b.words).toEqual(["storage", "12.5", "gb"]);
  });
});
