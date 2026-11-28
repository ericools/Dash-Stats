import express, { type Express } from "express";
import path from "node:path";

// Stable URLs: unlike Vite's content-hashed paths these survive normal rebuilds.
export const siteImages: Record<string, string> = {
  "dash-logo.png": "attached_assets/dash_logo_2018_rgb_for_screens_1770933767158.png",
  "dash-evolution-logo.png": "attached_assets/logo_dash_evo_full_color_512px_1770933674709.png",
  "doge-mascot.webp": "attached_assets/doge-mascot-optimized.webp",
};

export function registerPublicAssets(app: Express) {
  for (const [name, source] of Object.entries(siteImages)) {
    app.get(`/site-assets/${name}`, (_req, res) => {
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.sendFile(path.resolve(source));
    });
  }
  // Also permits inspecting the exact upload build without changing the main app.
  app.use("/dash-site-preview", express.static(path.resolve("dist/dash-site")));
  app.use("/dash-site-snapshot-preview", express.static(path.resolve("dist/dash-site-snapshot")));
}
