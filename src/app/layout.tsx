import type { Metadata } from "next";
import { headers } from "next/headers";
import localFont from "next/font/local";
import "./globals.css";
import { BRAND_COLOR_CSS } from "@/lib/brand-color";
import { ThemeProvider } from "@/components/theme-provider";

// Schibsted Grotesk (OFL), served from this app (no third-party font service). Used through --font-sans in globals.css.
const brandFont = localFont({
  src: "./fonts/SchibstedGrotesk-latin-wght.woff2",
  weight: "400 900",
  variable: "--font-brand",
  display: "swap",
});

export const metadata: Metadata = {
  title: "CRM",
  description: "Customer relationship management",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Set per request by src/middleware.ts; the theme script below must carry it to run under the CSP.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" className={brandFont.variable} suppressHydrationWarning>
      {/* NEXT_PUBLIC_BRAND_COLOR: optional, see src/lib/brand-color.ts. Unset adds nothing. */}
      {BRAND_COLOR_CSS ? <head><style dangerouslySetInnerHTML={{ __html: BRAND_COLOR_CSS }} /></head> : null}
      <body className="antialiased">
        <ThemeProvider nonce={nonce}>{children}</ThemeProvider>
      </body>
    </html>
  );
}
