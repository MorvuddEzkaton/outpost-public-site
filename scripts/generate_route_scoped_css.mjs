// Deterministic route-specific CSS; generated outputs must match current HTML/JS and baseline.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {buildScopedCss} from "./generate_scoped_css.mjs";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
export const routes=[
  {
    "route": "/interfeis",
    "path": "site/interfeis.html",
    "base": "site/assets/site-modern-scope.css",
    "target": "site/assets/interface-scope-v1.css"
  },
  {
    "route": "/modules",
    "path": "site/modules.html",
    "base": "site/assets/site.css",
    "target": "site/assets/inventory-modules-scope-v1.css"
  },
  {
    "route": "/oblik-tovariv-u-magazyni",
    "path": "site/oblik-tovariv-u-magazyni.html",
    "base": "site/assets/site.css",
    "target": "site/assets/inventory-modules-scope-v1.css"
  }
];
const families=/^(?:hardware|accounting|prro|veteran|ledger|release|activation|fiscal|fop|telegram|ukraine|retail|stats|product-grid|product-main|product-mini|cap-rail|cap-grid|hero-approved)(?:-|$)/;
function omitPredicate(text){return header=>{if(/[()\[\]\\]/.test(header))return false;return header.split(",").every(raw=>{const m=raw.trim().match(/^(?:body\.design-v(?:18|19|20)\s+)?\.([a-zA-Z_][\w-]*)(?=[\s.:[>#~+]|$)/);return m&&families.test(m[1])&&!text.includes(m[1]);});};}
export function expectedRouteCss(){
 const outputs=new Map();
 for(const q of routes){
  const html=fs.readFileSync(path.join(root,q.path),"utf8");
  const scripts=[...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m=>m[1]);
  if(scripts.some(p=>!p.startsWith("/")||p.startsWith("//")||p.includes("..")))throw Error("review new script path");
  const text=html+"\n"+scripts.map(p=>fs.readFileSync(path.join(root,"site",p.split("?")[0]),"utf8")).join("\n");
  const original=fs.readFileSync(path.join(root,q.base),"utf8");
  const candidate=buildScopedCss(original,omitPredicate(text));
  if(!candidate.removed)throw Error("no scoped rules: review "+q.route);
  if(outputs.has(q.target)&&outputs.get(q.target)!==candidate.css)throw Error("shared candidates diverged; review separate scope");
  outputs.set(q.target,candidate.css);
 }
 return outputs;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 for(const [p,css] of expectedRouteCss()){
  if(process.argv[2]==="--check"){if(fs.readFileSync(path.join(root,p),"utf8")!==css)throw Error("stale scoped CSS: "+p);}
  else if(process.argv[2]==="--write")fs.writeFileSync(path.join(root,p),css,"utf8");
  else throw Error("use --check or --write");
 }
}
