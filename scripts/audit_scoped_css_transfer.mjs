// Read-only, exact Git blob comparison. Compressed sizes are estimates, not live transfer/CWV.
import {execFileSync} from "node:child_process";
import {gzipSync,brotliCompressSync} from "node:zlib";
import {createHash} from "node:crypto";
const baseline="1b496b508f955c83c6e68a84e9732a9377404a06";
const candidate="63345ee5360291684b5b512d9320ae43510d2448";
const routes=["/","/modules","/oblik-tovariv-u-magazyni","/interfeis","/features"];
const origin="https://outpost.com.ua";
const read=(sha,p)=>execFileSync("git",["show",sha+":"+p],{maxBuffer:8*1024*1024});
const sha256=b=>createHash("sha256").update(b).digest("hex");
const sizes=b=>({raw:b.length,gzip:gzipSync(b).length,brotli:brotliCompressSync(b).length});
const getCss=(sha,route)=>{
 const html=read(sha,"site/"+(route==="/"?"index":route.slice(1))+".html").toString("utf8");
 const urls=[...html.matchAll(/<link\b[^>]*>/g)].map(x=>x[0]).filter(t=>/\brel=["']stylesheet["']/.test(t)).map(t=>t.match(/\bhref=["']([^"']+)["']/)?.[1]);
 if(urls.some(u=>!u||!u.startsWith("/")||u.startsWith("//")))throw Error("Unexpected stylesheet URL");
 if(new Set(urls).size!==urls.length)throw Error("Duplicate stylesheet link");
 return urls;
};
const measure=(sha,sequence,reuse)=>{
 const seen=new Set();const total={raw:0,gzip:0,brotli:0};const requests=[];
 for(const route of sequence)for(const url of getCss(sha,route)){
  if(reuse&&seen.has(url))continue;
  seen.add(url);
  const b=read(sha,"site"+new URL(url,origin).pathname);
  const s=sizes(b);requests.push({route,url,...s});
  for(const k of Object.keys(total))total[k]+=s[k];
 }
 return {...total,requests:requests.length};
};
for(const route of routes){
 console.log("CSS_COLD "+JSON.stringify({route,before:measure(baseline,[route],false),after:measure(candidate,[route],false)}));
}
for(const sequence of [routes.slice(1,4),routes,["/","/modules"],["/","/oblik-tovariv-u-magazyni"],["/modules","/oblik-tovariv-u-magazyni"]]){
 for(const reuse of [false,true])console.log("CSS_JOURNEY "+JSON.stringify({sequence,assumption:reuse?"perfect same-URL reuse":"no reuse",before:measure(baseline,sequence,reuse),after:measure(candidate,sequence,reuse)}));
}
const paths=["/assets/interface-scope-v1.css","/assets/inventory-modules-scope-v1.css"];
for(const url of paths){
 const b=read(candidate,"site"+url);
 console.log("CSS_EXPECTED "+JSON.stringify({url,sha256:sha256(b),...sizes(b)}));
}
if(process.argv.includes("--live")){
 // Workflow checks accepted exact main before enabling this read-only mode.
 for(const url of paths){
  const b=read(candidate,"site"+url);
  const response=await fetch(origin+url,{redirect:"error",headers:{"Cache-Control":"no-cache"},signal:AbortSignal.timeout(20000)});
  if(response.status!==200||!response.headers.get("content-type")?.toLowerCase().startsWith("text/css"))throw Error("Unexpected public CSS response: "+url);
  const actual=Buffer.from(await response.arrayBuffer());
  const match=actual.equals(b);
  console.log("CSS_LIVE "+JSON.stringify({url,status:response.status,bytes:actual.length,expectedSha256:sha256(b),actualSha256:sha256(actual),match,cacheControl:response.headers.get("cache-control"),contentEncoding:response.headers.get("content-encoding")}));
  if(!match)throw Error("Public CSS mismatch: "+url);
 }
 for(const route of routes.slice(1,4)){
  const response=await fetch(origin+route,{redirect:"error",headers:{"Cache-Control":"no-cache"},signal:AbortSignal.timeout(20000)});
  if(response.status!==200)throw Error("Unexpected public page response: "+route);
  const html=await response.text();
  const keys=[...html.matchAll(/<link\b[^>]*>/g)].map(x=>x[0]).filter(t=>/\brel=["']stylesheet["']/.test(t)).map(t=>t.match(/\bhref=["']([^"']+)["']/)?.[1]);
  const expected=getCss(candidate,route);
  const match=JSON.stringify(keys)===JSON.stringify(expected);
  console.log("CSS_LIVE_ROUTE "+JSON.stringify({route,match,keys}));
  if(!match)throw Error("Public stylesheet keys mismatch: "+route);
 }
}
