const fs = require('node:fs');
const ts = require('typescript');
const path = require('node:path');
const web = path.resolve(process.argv[2], 'node_modules/onnxruntime-web');
const read = p => fs.readFileSync(path.join(web,'dist',p));
const model = fs.readFileSync('assets/folio-panel-model.onnx');
if (require('node:crypto').createHash('sha256').update(model).digest('hex') !== '506242d8ce2239cf572f3951dafb433ddf630b3df5ab6389b7dd0d1de474a465') throw Error('Unexpected model revision');
const code = ['yolo-layout','input'].map(name => fs.readFileSync('src/guided/'+name+'.ts','utf8').replace(/^import .*$/gm,'').replace(/^export /gm,'')).join('\n');
const helpers = ts.transpile(code,{target:ts.ScriptTarget.ES2020});
const engine = read('ort.wasm.min.js').toString().replace(/\/\/# sourceMappingURL=.*/g,'');
const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' 'unsafe-eval' blob:; img-src data:"><script>
${engine}
</script><script>
(async () => {
const send = data => window.ReactNativeWebView.postMessage(JSON.stringify(data));
try {
${helpers}
const bytes = data => Uint8Array.from(atob(data), c => c.charCodeAt(0));
ort.env.wasm.numThreads = 1;
const moduleURL=URL.createObjectURL(new Blob([bytes('${read('ort-wasm-simd-threaded.mjs').toString('base64')}')],{type:'text/javascript'}));
ort.env.wasm.wasmPaths={mjs:moduleURL};
ort.env.wasm.wasmBinary = bytes('${read('ort-wasm-simd-threaded.wasm').toString('base64')}');
const session = await ort.InferenceSession.create(bytes('${model.toString('base64')}'),{executionProviders:['wasm']});
ort.env.wasm.wasmBinary = undefined;
window.scan = async (id, jpeg) => {
 try {
  const image = new Image();
  image.src = 'data:image/jpeg;base64,' + jpeg;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.width; canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image,0,0);
  const {pixels,letterbox} = inputTensor(ctx.getImageData(0,0,image.width,image.height));
  canvas.width = canvas.height = 0;
  const input = new ort.Tensor('float32',pixels,[1,3,640,640]);
  try {
   const out = (await session.run({[session.inputNames[0]]:input}))[session.outputNames[0]];
   try {send({id,layout:yoloLayout(out.data,letterbox)});} finally {out.dispose();}
  } finally {input.dispose();}
 } catch(e){send({id,error:String(e)});}
};
send({ready:true});
} catch(e){send({error:String(e)});}
})();
</script>`;
fs.writeFileSync('assets/panels.html',html);
