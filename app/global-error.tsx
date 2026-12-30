"use client";

import "./globals.css";
import { ErrorCard } from "./error";
import { LEGACY_THEME_KEY, THEME_KEY } from "@/lib/keys";

const themeInit = `(function(){try{var k='${THEME_KEY}',o='${LEGACY_THEME_KEY}';var s=localStorage.getItem(k);if(s===null){s=localStorage.getItem(o);if(s!==null){localStorage.setItem(k,s);localStorage.removeItem(o);}}var d=s?s==='1':(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('dark')}catch(e){}})();`;

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  console.error("Global error:", error);
  return (
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <title>Blink — Error</title>
        <meta name="theme-color" content="#7c3aed" />
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
      </head>
      <body className="min-h-full flex items-center justify-center px-4" style={{ background: "var(--background)", color: "var(--foreground)" }}>
        <ErrorCard error={error} reset={reset} />
      </body>
    </html>
  );
}
