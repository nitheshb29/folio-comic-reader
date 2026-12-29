const {webkit}=require(require('path').resolve(process.argv[2],'node_modules/playwright'));
const {execFileSync}=require('child_process');
const comic=process.argv[3];
(async()=>{
const b=await webkit.launch();
try {
 const page=await b.newPage();
 await page.context().setOffline(true);
 page.on('pageerror',e=>console.log(String(e).slice(0,180)));
 await page.addInitScript(()=>{window.ReactNativeWebView={postMessage:s=>window.reply=JSON.parse(s)}});
 await page.goto(require('url').pathToFileURL(require('path').resolve('assets/panels.html')).href);
 await page.waitForFunction(()=>window.reply,null,{timeout:15000});
 const ready=await page.evaluate(()=>window.reply);
 if(!ready.ready)throw Error(JSON.stringify(ready));
 const files=execFileSync('tar',['-tf',comic],{encoding:'utf8'}).trim().split(/\r?\n/).filter(s=>/\.jpg$/i.test(s)).sort();
 let hits=0;
 for(const [id,name] of files.entries()){
 const jpeg=execFileSync('tar',['-xOf',comic,name],{maxBuffer:20e6}).toString('base64');
 const result=await page.evaluate(async ([i,s])=>{
 const image=new Image();image.src='data:image/jpeg;base64,'+s;await image.decode();
 const c=document.createElement('canvas'),r=768/Math.max(image.width,image.height);
 c.width=Math.round(image.width*r);c.height=Math.round(image.height*r);
 c.getContext('2d').drawImage(image,0,0,c.width,c.height);
 await window.scan(i,c.toDataURL('image/jpeg',.95).split(',')[1]);return window.reply;
 },[id,jpeg]);
 if(result.error||result.id!==id)throw Error(JSON.stringify(result));
 if(result.layout)hits++;
 console.log(id+1,JSON.stringify(result.layout).match(/"left"/g)?.length||0);
 }
 console.log(hits,'guided pages of',files.length);
}finally{await b.close()}
})();
