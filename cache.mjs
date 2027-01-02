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
const noticePattern =
  /^(?:licen[sc]e|notice|copying|copyright|ofl|third[-_ ]?party[-_ ]?notices)(?:[._ -]|$)/i;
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

const files = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name !== "sw.js")
  .map((f) => f.parentPath.replaceAll("\\", "/").slice(4) + "/" + f.name);
// Keep first-use PDF imports offline without hundreds of separate install requests.
const resources = {};
const parts = [];
let offset = 0;
for (const path of files.filter((path) => path.startsWith("/pdf/"))) {
  if (/license|notice/i.test(path)) continue;
  const bytes = readFileSync("dist" + path);
  resources[path] = [offset, offset + bytes.length];
  parts.push(bytes);
  offset += bytes.length;
}
const pack = "/pdf-resources.bin";
writeFileSync("dist" + pack, Buffer.concat(parts));
const optional = files.filter((path) => path.includes("/ort-wasm-"));
const assets = [
  ...files.filter(
    (path) =>
      !optional.includes(path) &&
      !path.startsWith("/pdf/") &&
      !path.startsWith("/licenses/") &&
      !path.endsWith("/LICENSE") &&
      !path.includes("/assets/worker-bundle-") &&
      path !== pack,
  ),
  pack,
];
const hash = createHash("sha256").update(
  JSON.stringify({ resources, optional }),
);
for (const url of assets) hash.update(url).update(readFileSync("dist" + url));
const worker = `const version="folio-${hash.digest("hex").slice(0, 16)}"
const assets=${JSON.stringify(assets.map((path) => (path === "/index.html" ? "/" : path)))}
const optional=${JSON.stringify(optional)}
const resources=${JSON.stringify(resources)}
const pack=${JSON.stringify(pack)}
// Let open readers finish using their version before removing its lazy chunks.
self.oninstall=e=>e.waitUntil(caches.open(version).then(c=>c.addAll(assets.map(url=>new Request(url,{cache:'no-cache'})))))
self.onactivate=e=>e.waitUntil((async()=>{
 const current=await caches.open(version)
 for(const k of await caches.keys())if(k.startsWith('folio-')&&k!==version){
   const old=await caches.open(k)
   for(const path of optional){
     const response=await old.match(path)
     if(response)await current.put(path,response)
   }
   await caches.delete(k)
 }
 await clients.claim()
})())
let pdfData
self.onfetch=e=>{
 const url=new URL(e.request.url)
 if(url.origin!==location.origin||e.request.method!=='GET')return
 const path=['/sync','/read','/reader','/index.html'].includes(url.pathname)?'/':url.pathname
 if(resources[path]){
   const [start,end]=resources[path]
   pdfData ??= caches.open(version).then(c=>c.match(pack)).then(r=>r?.blob())
   const type=path.endsWith('.wasm')?'application/wasm':path.endsWith('.js')?'text/javascript':'application/octet-stream'
   e.respondWith(pdfData.then(blob=>blob?new Response(blob.slice(start,end,type)):fetch(e.request)))
 }else if(assets.includes(path)||optional.includes(path)){
   e.respondWith(caches.open(version).then(async c=>{
     const hit=await c.match(path)
     if(hit)return hit
     const response=await fetch(e.request)
     if(response.ok)await c.put(path,response.clone()).catch(()=>{})
     return response
   }))
 }
}`;
writeFileSync("dist/sw.js", worker);
