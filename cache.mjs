import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

mkdirSync("dist/licenses", { recursive: true });
copyFileSync("LICENSE", "dist/licenses/Folio-LICENSE.txt");
copyFileSync("THIRD_PARTY_NOTICES.md", "dist/licenses/THIRD_PARTY_NOTICES.md");

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const noticePattern = /^(?:licen[sc]e|notice|copying|copyright|ofl|third[-_ ]?party[-_ ]?notices)(?:[._ -]|$)/i;
for (const [directory, dependency] of Object.entries(lock.packages)) {
  if (!directory || dependency.dev || dependency.optional) continue;
  const notices = readdirSync(directory, { withFileTypes: true }).filter(
    (file) => file.isFile() && noticePattern.test(file.name),
  );
  if (!notices.length) continue;
  const destination = join("dist/licenses/npm", directory);
  mkdirSync(destination, { recursive: true });
  for (const { name } of notices)
    copyFileSync(join(directory, name), join(destination, name));
}

const assets = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name !== "sw.js")
  .map((f) => f.parentPath.replaceAll("\\", "/").slice(4) + "/" + f.name);
const hash = createHash("sha256").update("root-v2");
for (const url of assets) hash.update(url).update(readFileSync("dist" + url));
writeFileSync(
  "dist/sw.js",
  `const version="folio-${hash.digest("hex").slice(0, 16)}"
const assets=${JSON.stringify(assets.map(path => path === "/index.html" ? "/" : path))}
self.oninstall=e=>e.waitUntil(caches.open(version).then(c=>c.addAll(assets.map(url=>new Request(url,{cache:'reload'})))).then(()=>self.skipWaiting()))
self.onactivate=e=>e.waitUntil((async()=>{
 for(const k of await caches.keys())if(k.startsWith('folio-')&&k!==version)await caches.delete(k)
 await clients.claim()
})())
self.onfetch=e=>{
 const url=new URL(e.request.url)
 if(url.origin!==location.origin||e.request.method!=='GET')return
 const path=url.pathname==='/sync'||url.pathname==='/read'||url.pathname==='/reader'||url.pathname==='/index.html'?'/':url.pathname
 if(assets.includes(path))e.respondWith(caches.open(version).then(async c=>await c.match(path)||fetch(e.request)))
}`,
);
