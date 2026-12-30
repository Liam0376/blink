import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Blink — expenses in 3 seconds",
    short_name: "Blink",
    description: "Local-first expense and income tracker. Data stays on your device.",
    start_url: "/",
    display: "standalone",
    background_color: "#f7f8fc",
    theme_color: "#23205f",
    orientation: "portrait",
    categories: ["finance", "productivity"],
    icons: [
      { src: "/icon-192?v=2", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon?v=2", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable?v=2", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/apple-icon?v=2", sizes: "180x180", type: "image/png", purpose: "any" },
    ],
  };
}
