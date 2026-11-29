// Builds www/ for the iPhone app from web/ (the same files that go on vPages).
// Chart.js comes from node_modules instead of the CDN so the app opens without a connection,
// and the page gets Capacitor plus native.js (which hands the forecast to the widgets).
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const web = join(root, "web"), www = join(root, "www"), nm = join(root, "node_modules");
rmSync(www, { recursive: true, force: true });
cpSync(web, www, { recursive: true });
mkdirSync(join(www, "vendor"), { recursive: true });

const copyFirst = (to, ...from) => {
  const src = from.map(f => join(nm, f)).find(existsSync);
  if (!src) throw new Error(`missing ${from[0]}; run npm install`);
  cpSync(src, join(www, "vendor", to));
};
copyFirst("chart.js", "chart.js/dist/chart.umd.js", "chart.js/dist/chart.umd.min.js");
copyFirst("capacitor.js", "@capacitor/core/dist/capacitor.js");

const swap = (file, from, to) => {
  const p = join(www, file);
  const s = readFileSync(p, "utf8");
  if (!s.includes(from)) throw new Error(`${file}: expected to find ${from}`);
  writeFileSync(p, s.split(from).join(to));
};

// Edge to edge (native.js pads for the notch), and no page zoom: iOS zooms in when the search
// box gets focus and doesn't zoom back out.
swap("index.html", '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">');
swap("index.html", '<script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js"></script>',
  '<script src="vendor/chart.js"></script>');
swap("index.html", '<script src="moon.js"></script>',
  '<script src="vendor/capacitor.js"></script>\n<script src="native.js"></script>\n<script src="moon.js"></script>');
rmSync(join(www, "README.md"), { force: true });
console.log("www/ is ready");
