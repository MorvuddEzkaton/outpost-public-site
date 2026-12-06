import { test, expect } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const siteRoot = path.join(repoRoot, "site");
const artifactRoot = path.join(repoRoot, "browser-ui-artifacts");
const origin = "http://127.0.0.1:4173";

const viewports = [
  { name: "desktop-1440", width: 1440, height: 1000 },
  { name: "desktop-edge-1121", width: 1121, height: 900 },
  { name: "laptop-1024", width: 1024, height: 900 },
  { name: "tablet-780", width: 780, height: 900 },
  { name: "mobile-430", width: 430, height: 900 },
  { name: "mobile-360", width: 360, height: 800 },
];

const mime = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".xml", "application/xml; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"],
  [".ico", "image/x-icon"],
  [".exe", "application/octet-stream"],
  [".sha256", "text/plain; charset=utf-8"],
]);

function sitemapPaths() {
  const xml = fs.readFileSync(path.join(siteRoot, "sitemap.xml"), "utf8");
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1].trim()));
  const paths = urls.map((url) => url.pathname || "/");
  if (!paths.length) throw new Error("site/sitemap.xml contains no <loc> entries");
  if (new Set(paths).size !== paths.length) throw new Error("site/sitemap.xml contains duplicate paths");
  return paths;
}

function sourcePathForRequest(requestPath) {
  const clean = decodeURIComponent(requestPath.split("?")[0]).replace(/^\/+/, "");
  if (!clean) return path.join(siteRoot, "index.html");

  const direct = path.join(siteRoot, clean);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;

  if (!path.extname(clean)) {
    const html = path.join(siteRoot, `${clean}.html`);
    if (fs.existsSync(html) && fs.statSync(html).isFile()) return html;
    const nested = path.join(siteRoot, clean, "index.html");
    if (fs.existsSync(nested) && fs.statSync(nested).isFile()) return nested;
  }
  return null;
}

let server;

test.beforeAll(async () => {
  fs.rmSync(artifactRoot, { recursive: true, force: true });
  fs.mkdirSync(artifactRoot, { recursive: true });
  server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url || "/", origin);
    if (requestUrl.pathname.startsWith("/api/")) {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
      res.end('{"ok":false}');
      return;
    }

    const target = sourcePathForRequest(requestUrl.pathname);
    if (!target || !target.startsWith(siteRoot)) {
      const fallback = path.join(siteRoot, "404.html");
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      res.end(fs.existsSync(fallback) ? fs.readFileSync(fallback) : "Not found");
      return;
    }

    const type = mime.get(path.extname(target).toLowerCase()) || "application/octet-stream";
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    if (req.method === "HEAD") res.end();
    else res.end(fs.readFileSync(target));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(4173, "127.0.0.1", resolve);
  });
});

test.afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

export function buildScopedCss(source, canOmit){
  const legacy=/^(?:body)?\.(?:design-v16|veteran-v16|design-v17)(?=[\s.:[>#~+]|$)/;
  let removed=0;
  function scan(s,start,stops){
    let quote="",parens=0,brackets=0,braces=0;
    for(let i=start;i<s.length;i++){
      const c=s[i],next=s[i+1];
      if(quote){if(c==="\\"){i++;continue}if(c===quote)quote="";continue}
      if(c==="/"&&next==="*"){const end=s.indexOf("*/",i+2);if(end<0)throw Error("Unclosed CSS comment");i=end+1;continue}
      if(c==="'"||c==='"'){quote=c;continue}
      if(c==="\\"){i++;continue}
      if(c==="(")parens++;
      else if(c===")")parens--;
      else if(c==="[")brackets++;
      else if(c==="]")brackets--;
      else if(!parens&&!brackets){
        if(!braces&&stops.includes(c))return i;
        if(c==="{")braces++;
        else if(c==="}")braces--;
      }
      if(parens<0||brackets<0||braces<0)throw Error("Unbalanced CSS");
    }
    if(quote||parens||brackets||braces)throw Error("Unbalanced CSS at EOF");
    return s.length;
  }
  function rewrite(s){
    let out="",i=0;
    while(i<s.length){
      const prefix=s.slice(i).match(/^(?:\s+|\/\*[\s\S]*?\*\/)*/)[0];out+=prefix;i+=prefix.length;if(i===s.length)break;
      const end=scan(s,i,"{;}");
      if(end===s.length||s[end]==="}")throw Error("Unexpected rule ending");
      if(s[end]===";"){out+=s.slice(i,end+1);i=end+1;continue}
      const close=scan(s,end+1,"}");
      if(close===s.length)throw Error("Unclosed CSS block");
      const header=s.slice(i,end),body=s.slice(end+1,close);
      if(/^@media\b/i.test(header))out+=header+"{"+rewrite(body)+"}";
      else if(!header.startsWith("@")&&canOmit(header)){removed++;}
      else out+=s.slice(i,close+1);
      i=close+1;
    }
    return out;
  }
  const css=rewrite(source);
  return {css,removed};
}

// Only known page-specific positive classes, never generic layout/nav/button
// selectors or functional/attribute selector groups. Check HTML and linked JS
// sources for each token; a sampled absence is not production safety proof.
const families=/^(?:hardware|accounting|prro|veteran|ledger|release|activation|fiscal|fop|telegram|ukraine|retail|stats|product-grid|product-main|product-mini|cap-rail|cap-grid|hero-approved)(?:-|$)/;
function omitPredicate(text){
  return header=>{
    if(/[()\[\]\\]/.test(header))return false;
    return header.split(",").every(raw=>{
      const m=raw.trim().match(/^(?:body\.design-v(?:18|19|20)\s+)?\.([a-zA-Z_][\w-]*)(?=[\s.:[>#~+]|$)/);
      return m && families.test(m[1]) && !text.includes(m[1]);
    });
  };
}
for(const route of ["/interfeis","/modules","/oblik-tovariv-u-magazyni"]){
  test("scoped CSS candidate parity "+route,async({browser})=>{
    test.setTimeout(360000);
    const html=fs.readFileSync(sourcePathForRequest(route),"utf8");
    const cssPath=route==="/interfeis"?"/assets/site-modern-scope.css":"/assets/site.css";
    const original=fs.readFileSync(sourcePathForRequest(cssPath),"utf8");
    const scripts=[...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m=>m[1]).filter(p=>p.startsWith("/"));
    const sourceText=html+"\n"+scripts.map(p=>fs.readFileSync(sourcePathForRequest(p),"utf8")).join("\n");
    const candidate=buildScopedCss(original,omitPredicate(sourceText));
    const savings=Buffer.byteLength(original)-Buffer.byteLength(candidate.css);
    console.log("SCOPE_SIZE "+JSON.stringify({route,original:Buffer.byteLength(original),candidate:Buffer.byteLength(candidate.css),savings,removed:candidate.removed,scripts}));
    expect(candidate.removed).toBeGreaterThan(0);
    for(const width of [320,390,780,1121,1440]){
      const context=await browser.newContext({viewport:{width,height:900},reducedMotion:"reduce",serviceWorkers:"block"});
      await context.route("**/*",r=>{const u=new URL(r.request().url());return u.origin===origin&&!u.pathname.startsWith("/api/")&&!u.pathname.startsWith("/downloads/")?r.continue():r.abort();});
      const page=await context.newPage();
      try{
        for(const scenario of ["initial","navigation","interactive"]){
          await page.goto(origin+route,{waitUntil:"load"});
          if(scenario==="navigation"){
            const toggle=page.locator("[data-nav-toggle]");
            if(await toggle.isVisible()){await toggle.click();await expect(toggle).toHaveAttribute("aria-expanded","true");}
            else {await page.locator("[data-nav-more]").hover();await expect(page.locator(".nav-more-menu")).toBeVisible();}
          }else if(scenario==="interactive"){
            if(route==="/interfeis"){await page.locator("a[data-tour-gallery]").first().click();await expect(page.locator("[data-tour-lightbox]")).toBeVisible();}
            else {
              await page.evaluate(()=>{for(const d of document.querySelectorAll("main details"))d.open=true;});
              const next=page.locator(".live-shot-next").first();
              if(await next.isVisible()&&await next.isEnabled())await next.click();
            }
          }
          await page.evaluate(()=>document.fonts.ready);
          const result=await page.evaluate(({cssPath,css})=>{
            const link=[...document.querySelectorAll("link[rel=stylesheet]")].find(l=>new URL(l.href).pathname===cssPath);
            if(!link)throw Error("baseline link absent");
            const elements=[document.documentElement,...document.querySelectorAll("body,body *")];
            const snap=()=>elements.map(el=>{
              const styles=[null,"::before","::after"].map(p=>{const c=getComputedStyle(el,p);return Array.from(c,k=>c.getPropertyValue(k));});
              const r=el.getBoundingClientRect();return JSON.stringify({styles,rect:[r.x,r.y,r.width,r.height]});
            });
            const before=snap();
            const style=document.createElement("style");style.textContent=css;link.replaceWith(style);
            const after=snap(),mismatches=[];
            for(let i=0;i<elements.length;i++)if(before[i]!==after[i]&&mismatches.length<10)mismatches.push({tag:elements[i].tagName,id:elements[i].id,className:elements[i].getAttribute("class")});
            return {elements:elements.length,mismatches,overflow:document.documentElement.scrollWidth-innerWidth};
          },{cssPath,css:candidate.css});
          console.log("SCOPE_PARITY "+JSON.stringify({route,width,scenario,...result}));
          expect(result.mismatches).toEqual([]);
          expect(result.overflow).toBeLessThanOrEqual(2);
        }
      }finally{await context.close();}
    }
  });
}
