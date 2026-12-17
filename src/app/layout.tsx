import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { ServiceWorker } from "@/components/service-worker";
import { ThemeToggle } from "@/components/theme-toggle";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import "@/styles/globals.css";
import "@/styles/components.css";

const plex = localFont({
  src: [
    { path: "./fonts/plex-400.woff2", weight: "400", style: "normal" },
    { path: "./fonts/plex-500.woff2", weight: "500", style: "normal" },
    { path: "./fonts/plex-600.woff2", weight: "600", style: "normal" },
    { path: "./fonts/plex-700.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-plex",
  display: "swap",
});

const naskh = localFont({
  src: [{ path: "./fonts/naskh-variable.woff2", weight: "400 700", style: "normal" }],
  variable: "--font-naskh",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "كلام", template: "%s — كلام" },
  description: "محرك كتابة إبداعي عربي بيفهم السياق واللهجات",
  applicationName: "كلام",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "كلام", statusBarStyle: "default" },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#faf7f2" },
    { media: "(prefers-color-scheme: dark)", color: "#171410" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <body className={`${plex.variable} ${naskh.variable}`}>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <a className="skip-link" href="#main">
          تخطَّ إلى المحتوى
        </a>
        <header className="app-header">
          <div className="page app-header-inner">
            <a className="brand" href="/" aria-label="كلام — الرئيسية">
              <span className="brand-mark" aria-hidden="true">
                ك
              </span>
              كلام
            </a>
            <div className="header-actions">
              <ThemeToggle />
            </div>
          </div>
        </header>
        <main id="main">{children}</main>
        <footer className="app-footer">
          <div className="page">كلام — اكتب بلهجتك، وخلي الكلام شبهك.</div>
        </footer>
        <ServiceWorker />
      </body>
    </html>
  );
}
