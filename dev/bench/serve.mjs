// Static server for the performance bench. Serves the bench page plus one
// extension build. Run: node dev/bench/serve.mjs --port 8799 --ext <dir>
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? process.argv[at + 1] : fallback;
};
const ext = path.resolve(arg("ext", path.resolve(import.meta.dirname, "../../extension")));
const port = Number(arg("port", 8799));
const manifest = JSON.parse(fs.readFileSync(path.join(ext, "manifest.json"), "utf8"));
const css = manifest.content_scripts[0].css
  .map((p) => `<link rel="stylesheet" href="/${p}">`)
  .join("");
const scripts = manifest.content_scripts[0].js
  .map((p) => `<script src="/${p}"></script>`)
  .join("");

const ROWS = Number(arg("rows", 200));
const MESSAGES = Number(arg("messages", 60));

const rows = Array.from(
  { length: ROWS },
  (_, i) => `<div role="row"><div data-testid="cell-frame-container"><img alt="avatar" src="/pixel.svg"><div data-testid="cell-frame-title"><span title="Contact ${i}">Contact ${i}</span></div><div data-testid="cell-frame-secondary"><span id="preview${i}">Private preview ${i}: long message text that keeps going</span><div role="gridcell">${i % 9}</div></div></div></div>`,
).join("");
const messages = Array.from(
  { length: MESSAGES },
  (_, i) => `<div data-testid="msg-container"><span data-testid="selectable-text">Private message ${i}: details that should stay blurred</span><div data-testid="document-thumb">Private document ${i}.pdf</div><div data-testid="link-preview-container"><span data-testid="link-preview-title">Private link title ${i}</span><span data-testid="link-description">Private description ${i}</span></div><span data-testid="quoted-message-preview">Quoted private text ${i}</span><span id="stamp${i}">12:${String(i % 60).padStart(2, "0")}</span></div>`,
).join("");

const page = `<!doctype html><meta charset="utf-8"><title>Pebble bench</title>
${css}
<style>body{font:14px/19px Arial;background:#111b21;color:#e9edef;margin:0;display:flex;height:100vh}#pane-side{width:340px;overflow-y:auto;background:#111b21}#main{flex:1;overflow-y:auto;padding:10px}[data-testid="msg-container"]{margin:15px 0;padding:12px;background:#005c4b;border-radius:8px}[data-testid="document-thumb"],[data-testid="link-preview-container"]{padding:8px;border-radius:6px;background:#06cf9c33}img{width:40px;height:40px}</style>
<script src="/mock.js"></script>
<div id="pane-side"><div role="grid">${rows}</div></div>
<div id="main"><header><span title="Contact 0">Contact 0</span></header>${messages}</div>
${scripts}`;

const off = process.argv.includes("--off");
const seedPrefs = `{
  pebbleEnabled: false,
  idleTimeoutSec: 0,
  on: ${off ? "false" : "true"},
  toggles: { names: true, names_list: true, names_header: true, names_info: true,
             pics: true, pics_list: true, pics_header: true, pics_info: true },
}`;
const mock = `window.hub = { sync: { prefs: ${seedPrefs} }, local: {}, changed: [] };
const listeners = [];
const fire = (c) => listeners.forEach((l) => l(c, "mock"));
const area = {
  get: async (keys) => keys == null ? structuredClone(window.hub[area.name]) : {},
  set: async () => {},
  remove: async () => {},
};
function makeArea(name) {
  const a = Object.create(area);
  a.name = name;
  a.get = async (keys) => keys == null ? structuredClone(window.hub[name]) : Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter((k)=>k in window.hub[name]).map((k)=>[k,structuredClone(window.hub[name][k])]));
  a.set = async () => {};
  a.remove = async () => {};
  a.onChanged = { addListener: () => {}, removeListener: () => {} };
  return a;
}
window.chrome = {
  storage: { sync: makeArea("sync"), local: makeArea("local"), onChanged: { addListener: (fn) => listeners.push(fn), removeListener: () => {} } },
  runtime: {
    id: "pebble-bench",
    getManifest: () => (${JSON.stringify(manifest)}),
    sendMessage: async () => ({ panic: false }),
    onMessage: { addListener: () => {}, removeListener: () => {} },
    onInstalled: { addListener: () => {}, removeListener: () => {} },
    onStartup: { addListener: () => {}, removeListener: () => {} },
  },
};`;

const pixel = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#00a884"/></svg>`;

const types = {
  "/mock.js": ["application/javascript", mock],
  "/pixel.svg": ["image/svg+xml", pixel],
  "/": ["text/html", page],
};
http
  .createServer((req, res) => {
    const url = req.url.split("?")[0];
    if (types[url]) {
      res.writeHead(200, { "content-type": types[url][0] });
      res.end(types[url][1]);
      return;
    }
    const file = path.join(ext, url.replace(/^\//, ""));
    if (file.startsWith(ext) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      const type = file.endsWith(".css")
        ? "text/css"
        : file.endsWith(".js")
          ? "application/javascript"
          : "application/octet-stream";
      res.writeHead(200, { "content-type": type });
      res.end(fs.readFileSync(file));
      return;
    }
    res.writeHead(404);
    res.end();
  })
  .listen(port, () => console.log(`bench server :${port} ext=${ext} rows=${ROWS} messages=${MESSAGES}`));
