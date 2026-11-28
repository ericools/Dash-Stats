import { build, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { readFile, readdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { siteImages } from "../server/public-assets";
import { validateSnapshot, type DashSnapshot } from "../shared/dash-snapshot";

const root = fileURLToPath(new URL("../", import.meta.url));

export async function buildDashSite(originValue: string, snapshot?: DashSnapshot) {
  if (snapshot) validateSnapshot(snapshot);
  const originUrl = new URL(originValue);
  if (originUrl.protocol !== "https:" || originUrl.username || originUrl.password || originUrl.pathname !== "/" || originUrl.search || originUrl.hash) {
    throw new Error("Supply the public HTTPS Replit origin without a path, query, or credentials.");
  }
  const origin = originUrl.origin;
  const output = path.join(root, snapshot ? "dist/dash-site-snapshot" : "dist/dash-site");
  const imageUrls = Object.fromEntries(Object.entries(siteImages).map(([name, source]) => [
    `@assets/${path.basename(source)}`, `${origin}/site-assets/${name}`,
  ]));
  const exportPlugin: Plugin = {
    name: "dash-site-export",
    enforce: "pre",
    resolveId(id) {
      return imageUrls[id] ? `\0remote-image:${id}` : null;
    },
    load(id) {
      return id.startsWith("\0remote-image:") ? `export default ${JSON.stringify(imageUrls[id.slice("\0remote-image:".length)])};` : null;
    },
    transform(code, id) {
      // This export uses the same dashboard, without unused routing, toast or
      // query-client providers. The original Replit entry point is untouched.
      if (id === path.join(root, "client/src/main.tsx")) {
        return `import {createRoot} from "react-dom/client";import Dashboard from "@/pages/dash-platform-stats";import "./index.css";createRoot(document.getElementById("root")!).render(<Dashboard/>);`;
      }
      // Remove the embedded SVG noise texture: no embedded or bundled images.
      if (id === path.join(root, "client/src/index.css")) {
        return code.replace(/background-image:\s*url\("data:image\/svg\+xml,[^"]*"\);/g, "background-image:none;");
      }
    },
    transformIndexHtml: {
      order: "post",
      handler(html) {
        return html
          .replace(/(property="og:image"\s+content=")[^"]*/g, `$1${origin}/opengraph.jpg`)
          .replace(/(name="twitter:image"\s+content=")[^"]*/g, `$1${origin}/opengraph.jpg`)
          .replace('href="/favicon.png"', `href="${origin}/favicon.png"`)
          .replace("</body>", `<noscript>This dashboard needs JavaScript to display live data. <a href="${origin}">Open the Replit version</a>.</noscript></body>`)
          .replace(/>\s+</g, "><")
          .trim();
      },
    },
    generateBundle() {
      if (snapshot) this.emitFile({ type: "asset", fileName: "data/snapshot.json", source: JSON.stringify(snapshot) });
    },
  };
  await build({
    configFile: false,
    root: path.join(root, "client"),
    base: "./",
    publicDir: false,
    plugins: [exportPlugin, react(), tailwindcss()],
    define: {
      "import.meta.env.VITE_PUBLIC_API_ORIGIN": JSON.stringify(origin),
      "import.meta.env.VITE_DASH_SNAPSHOT": JSON.stringify(snapshot ? "true" : "false"),
    },
    resolve: { alias: { "@": path.join(root, "client/src"), "@shared": path.join(root, "shared") } },
    css: { postcss: { plugins: [] } },
    build: { outDir: output, emptyOutDir: true, sourcemap: false, minify: "esbuild", reportCompressedSize: true },
  });
  const files: string[] = [];
  async function collect(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await collect(file);
      else files.push(file);
    }
  }
  await collect(output);
  if (files.some((file) => /\.(png|jpe?g|gif|webp|svg|ico|avif)$/i.test(file))) throw new Error("Image unexpectedly bundled in Dash export.");
  for (const file of files) {
    const text = await readFile(file, "utf8");
    if (/data:image\//.test(text)) throw new Error(`Embedded image unexpectedly found in ${file}`);
  }
  const zipPath = path.join(root, snapshot ? "generated-artifacts/dash-site-snapshot-upload.zip" : "generated-artifacts/dash-site-upload.zip");
  execFileSync("python", ["-c", [
    "from pathlib import Path",
    "from zipfile import ZipFile, ZIP_DEFLATED",
    "import sys",
    "root, output = map(Path, sys.argv[1:])",
    "output.parent.mkdir(parents=True, exist_ok=True)",
    "with ZipFile(output, 'w', ZIP_DEFLATED, compresslevel=9) as z:",
    "    for f in sorted(root.rglob('*')):",
    "        if f.is_file(): z.write(f, str(f.relative_to(root)))",
  ].join("\n"), output, zipPath]);
  console.log(`Dash Sites ZIP: ${zipPath} (${(await stat(zipPath)).size.toLocaleString()} bytes). API/images: ${origin}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const origin = process.argv[2];
  if (!origin) throw new Error("Usage: npm run build:dash-site -- https://your-published-replit-origin");
  await buildDashSite(origin);
}
