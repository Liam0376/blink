import type { Metadata, Viewport } from "next";
import "./globals.css";
import RegisterSW from "./RegisterSW";
import { LEGACY_THEME_KEY, THEME_KEY } from "@/lib/keys";

export const metadata: Metadata = {
  title: "Blink — expenses in 3 seconds",
  description: "Local-first expense and income tracker. Data stays on your device.",
  applicationName: "Blink",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Blink",
  },
  formatDetection: {
    telephone: false,
  },
  manifest: "/manifest.webmanifest?v=2",
  icons: {
    icon: "/icon?v=2",
    apple: "/apple-icon?v=2",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f8fc" },
    { media: "(prefers-color-scheme: dark)", color: "#13141c" },
  ],
};

// Set the theme class before first paint (avoids light→dark flash). Also
// carries the old theme key forward, because this runs before the app does.
const themeInit = `(function(){try{var k='${THEME_KEY}',o='${LEGACY_THEME_KEY}';var s=localStorage.getItem(k);if(s===null){s=localStorage.getItem(o);if(s!==null){localStorage.setItem(k,s);localStorage.removeItem(o);}}var d=s?s==='1':(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('dark')}catch(e){}})();`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
      <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
      </head>
      <body className="min-h-full flex flex-col">
        <RegisterSW />
        {children}
      </body>
    </html>
  );
}
