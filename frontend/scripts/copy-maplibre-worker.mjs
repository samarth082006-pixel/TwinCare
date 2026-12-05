// MapLibre loads its web worker from a URL next to its own module, which bundlers rewrite.
// Serve the (self-contained) worker from /public instead; twin-map.tsx points MapLibre at it.
import { copyFileSync, mkdirSync } from "node:fs";
mkdirSync("public/vendor", { recursive: true });
copyFileSync("node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs", "public/vendor/maplibre-gl-worker.mjs");
