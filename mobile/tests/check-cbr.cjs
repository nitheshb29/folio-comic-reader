const fs = require("fs"),
  ts = require("typescript"),
  Module = require("module");
const bytes = fs.readFileSync(process.argv[2]);
const orig = Module._load;
let pages = 0;
Module._load = function (id, ...args) {
  if (id === "expo-file-system")
    return {
      FileMode: {},
      Directory: class {
        exists = true;
      },
      File: class {
        constructor(dir,name){ this.uri=name ?? dir; }
        async copy(){}
        exists = true;
        open() {
          return {
            size: bytes.length,
            close() {},
            readBytes(n) {
              return Uint8Array.from(
                bytes.subarray(this.offset, this.offset + n),
              );
            },
          };
        }
        create() {}
        write(data) {
          pages++;
        }
      },
    };
  return orig.call(this, id, ...args);
};
require.extensions[".ts"] = (m, p) =>
  m._compile(
    ts.transpile(fs.readFileSync(p, "utf8"), {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    }),
    p,
  );
const {extractCbrPages,importClassicArchive}=require("../src/formats/cbr.ts");
const assert=require("node:assert/strict");
(async()=>{
  console.time("cover");
  const paths=await importClassicArchive("comic","pages");
  console.timeEnd("cover");
  assert.equal(pages,1);
  pages=0;
  console.time("all");
  const full=await extractCbrPages("comic","pages");
  console.timeEnd("all");
  assert.deepEqual(full,paths);
  assert.equal(pages,paths.length);
  console.log(pages,"verified pages");
})();
