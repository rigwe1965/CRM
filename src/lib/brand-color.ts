/**
 * Optional main colour for this deployment: NEXT_PUBLIC_BRAND_COLOR, a 6-digit hex colour such as "#2B4ACB".
 *
 * Unset (or not a valid hex colour), nothing changes: the theme keeps its own indigo from globals.css. When set, the root
 * layout adds a small <style> that overrides the theme's colour tokens (--primary, --ring, --accent, --chart-1, light and
 * dark) with shades of the brand colour. Status colours (success, warning, destructive) and chart category colours are
 * not touched. Read at build time, like every NEXT_PUBLIC_ value.
 */
const HEX = /^#[0-9a-f]{6}$/i;

type Hsl = [h: number, s: number, l: number];

/** "#2B4ACB" -> [225, 65, 48] (whole numbers, the format the theme tokens use). */
export function hexToHsl(hex: string): Hsl {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

const t = (h: number, s: number, l: number) => `${h} ${Math.min(100, Math.max(0, s))}% ${Math.min(100, Math.max(0, l))}%`;

/** The override CSS for a colour value, or "" when the value is unset or not a 6-digit hex colour. */
export function brandColorCss(value: string | undefined): string {
  const v = value?.trim();
  if (!v || !HEX.test(v)) return "";
  const [h, s, l] = hexToHsl(v);
  const light = `--primary:${t(h, s, l)};--ring:${t(h, s, l)};--chart-1:${t(h, s, l)};--accent:${t(h, 100, 97)};--accent-foreground:${t(h, s, 40)}`;
  const dark = `--primary:${t(h, s + 10, l + 18)};--ring:${t(h, s + 10, l + 18)};--chart-1:${t(h, s + 10, l + 18)};--accent:${t(h, 40, 20)};--accent-foreground:${t(h, 100, 92)}`;
  return `:root{${light}}.dark{${dark}}`;
}

/** This deployment's override ("" when NEXT_PUBLIC_BRAND_COLOR is not set). Named in full so Next.js inlines it. */
export const BRAND_COLOR_CSS = brandColorCss(process.env.NEXT_PUBLIC_BRAND_COLOR);
