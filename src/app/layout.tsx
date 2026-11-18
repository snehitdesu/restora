import type { Metadata } from "next";
import { Fraunces, Inter } from "next/font/google";
import "./globals.css";
import { THEME_BOOTSTRAP } from "@/theme/theme";

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
});

// Editorial display serif for headings (self-hosted at build time by next/font: no runtime CDN, CSP font-src 'self').
const display = Fraunces({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-display",
  axes: ["opsz", "SOFT"],
});

export const metadata: Metadata = {
  title: "RESTORA — The Operating System for Restaurants",
  description: "RESTORA: POS, QR ordering, kitchen display, inventory, procurement, finance and analytics for restaurants.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const demo = process.env.DEMO_DEPLOYMENT === "true";
  return (
    // data-theme is set before paint by THEME_BOOTSTRAP (the stored daylight / evening choice); React must not
    // "correct" it during hydration, hence suppressHydrationWarning on <html> only.
    <html lang="en" data-theme="light" suppressHydrationWarning className={`${inter.variable} ${display.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body className="bg-ink-50 text-ink-900 font-sans antialiased">
        {demo ? (
          <p role="status" className="bg-ink-900 text-white text-center text-sm py-2 px-3">
            Demonstration only — sample restaurant data and simulated payments. No live charges.
          </p>
        ) : null}
        {children}
      </body>
    </html>
  );
}
