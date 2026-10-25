import type { Metadata } from "next";
import { Fraunces, Inter, Instrument_Sans } from "next/font/google";
import { SiteNav } from "@/site/components/SiteNav";
import { SiteFooter } from "@/site/components/SiteFooter";
import { RevealController } from "@/site/components/Reveal";
import { SITE_DESCRIPTION, SITE_NAME, SITE_TAGLINE, SITE_URL } from "@/site/config";
import "./globals.css";
import "./site.css";
import "./site-art.css";

// Brand faces (the same as the RESTORA app), self-hosted at build time by next/font: no runtime font CDN.
const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });
const display = Fraunces({ subsets: ["latin"], display: "swap", variable: "--font-display", axes: ["opsz", "SOFT"] });
// Website body face.
const siteSans = Instrument_Sans({ subsets: ["latin"], display: "swap", variable: "--font-site" });

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: `${SITE_NAME}: ${SITE_TAGLINE}`, template: `%s | ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    title: `${SITE_NAME}: ${SITE_TAGLINE}`,
    description: SITE_DESCRIPTION,
    images: [{ url: "/site/og.png", width: 1200, height: 630, alt: "RESTORA, the operating system for restaurants" }],
  },
  twitter: { card: "summary_large_image", title: `${SITE_NAME}: ${SITE_TAGLINE}`, description: SITE_DESCRIPTION, images: ["/site/og.png"] },
  robots: { index: true, follow: true },
  icons: { icon: [{ url: "/site/restora-mark.svg", type: "image/svg+xml" }] },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${display.variable}`}>
      <body className="bg-ink-50 text-ink-900 font-sans antialiased">
        <div className={`site ${siteSans.variable}`}>
          <a href="#main" className="s-skip">
            Skip to content
          </a>
          <SiteNav />
          <main id="main">{children}</main>
          <SiteFooter />
          <RevealController />
        </div>
      </body>
    </html>
  );
}
