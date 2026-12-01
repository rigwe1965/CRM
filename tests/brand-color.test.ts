import { describe, expect, it } from "vitest";
import { brandColorCss, hexToHsl } from "@/lib/brand-color";

describe("brand colour", () => {
  it("changes nothing when unset or invalid, so a deployment keeps the theme's own colour", () => {
    for (const v of [undefined, "", "   ", "blue", "#abc", "#12345g", "#2B4ACB;}body{display:none"]) {
      expect(brandColorCss(v)).toBe("");
    }
  });

  it("converts hex to the theme's HSL token format", () => {
    expect(hexToHsl("#2B4ACB")).toEqual([228, 65, 48]);
    expect(hexToHsl("#FFFFFF")).toEqual([0, 0, 100]);
  });

  it("overrides the colour tokens for light and dark, and nothing else", () => {
    const css = brandColorCss("#2b4acb");
    expect(css).toBe(
      ":root{--primary:228 65% 48%;--ring:228 65% 48%;--chart-1:228 65% 48%;--accent:228 100% 97%;--accent-foreground:228 65% 40%}" +
        ".dark{--primary:228 75% 66%;--ring:228 75% 66%;--chart-1:228 75% 66%;--accent:228 40% 20%;--accent-foreground:228 100% 92%}",
    );
    expect(css).not.toMatch(/--(success|warning|destructive|background|foreground)\b/);
  });
});
