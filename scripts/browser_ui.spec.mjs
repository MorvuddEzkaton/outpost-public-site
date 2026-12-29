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

function slugFor(pagePath) {
  return pagePath === "/" ? "home" : pagePath.replace(/^\//, "").replace(/[^a-zA-Z0-9_-]+/g, "-");
}

function overlaps(a, b) {
  const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return x > 1 && y > 1;
}

async function exerciseHamburger(page, pageErrors, viewportWidth, tolerance) {
  const toggle = page.locator("[data-nav-toggle]");
  if (!(await toggle.count()) || !(await toggle.isVisible())) {
    pageErrors.push("hamburger is expected but is not visibly actionable");
    return;
  }

  await toggle.click({ timeout: 2500 });
  await page.waitForTimeout(80);
  const openState = await page.evaluate(() => {
    const nav = document.querySelector("[data-nav]");
    const toggleElement = document.querySelector("[data-nav-toggle]");
    if (!nav || !toggleElement) return null;
    const style = getComputedStyle(nav);
    const r = nav.getBoundingClientRect();
    const visible = style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || 1) > 0.01 && r.width > 0 && r.height > 0;
    return {
      visible,
      expanded: toggleElement.getAttribute("aria-expanded"),
      left: r.left,
      right: r.right,
      height: r.height,
    };
  });

  if (!openState || !openState.visible || openState.expanded !== "true") pageErrors.push("hamburger does not open navigation visibly");
  else if (openState.left < -tolerance || openState.right > viewportWidth + tolerance) pageErrors.push("opened mobile navigation is clipped horizontally");

  await page.keyboard.press("Escape");
  await page.waitForTimeout(50);
  const closed = await toggle.getAttribute("aria-expanded");
  if (closed !== "false") pageErrors.push("Escape does not close mobile navigation");
}


test("changelog: hero copy and actions use styled responsive layout", async ({ browser }) => {
  for (const width of [1366, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    const page = await context.newPage();
    await page.goto(origin + "/changelog", { waitUntil: "domcontentloaded" });
    const hero = page.locator(".changelog-hero");
    const primary = hero.getByRole("link", { name: /^Завантажити v\d+\.\d+\.\d+$/ });
    const secondary = hero.getByRole("link", { name: "Усі можливості" });
    await expect(hero.getByRole("heading", { name: "Історія версій OutPOSt" })).toBeVisible();
    await expect(primary).toBeVisible();
    await expect(secondary).toBeVisible();
    const layout = await page.evaluate(() => {
      const hero = document.querySelector(".changelog-hero");
      const main = document.querySelector(".changelog-hero-inner");
      const firstButton = document.querySelector(".changelog-primary");
      const header = document.querySelector(".topbar");
      const bounds = node => node.getBoundingClientRect();
      return {
        heroBackground: getComputedStyle(hero).backgroundColor,
        buttonDisplay: getComputedStyle(firstButton).display,
        buttonColor: getComputedStyle(firstButton).color,
        paddingLeft: bounds(main).left,
        buttonLeft: bounds(firstButton).left,
        buttonRight: bounds(firstButton).right,
        headerHeight: bounds(header).height,
      };
    });
    expect(layout.heroBackground).not.toBe("rgba(0, 0, 0, 0)");
    expect(["flex", "inline-flex"]).toContain(layout.buttonDisplay);
    expect(layout.paddingLeft).toBeGreaterThanOrEqual(8);
    expect(layout.buttonLeft).toBeGreaterThanOrEqual(4);
    expect(layout.buttonRight).toBeLessThanOrEqual(width - 4);
    expect(layout.headerHeight).toBeLessThan(100);
    await context.close();
  }
});

test("visual tour: all 18 screenshots open in one keyboard-accessible gallery", async ({ browser }) => {
  for (const width of [1366, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    const page = await context.newPage();
    await page.goto(origin + "/interfeis", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("РЕАЛЬНІ ЕКРАНИ OUTPOST")).toBeVisible();
    await expect(page.getByText("РЕАЛЬНІ ЕКРАНИ ФУНКЦІЙ")).toBeVisible();
    await expect(page.locator(".tour-integrations a[href='/oblik-tovariv-u-magazyni']")).toHaveCount(1);
    await expect(page.locator(".tour-integrations a[href='/avtomatyzatsiya-zakupivel-i-skladu']")).toHaveCount(1);
    await expect(page.locator(".tour-integrations a[href='/avtomatyzatsiya-rozdribnoi-torgivli']")).toHaveCount(1);
    const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(pageOverflow).toBeLessThanOrEqual(1);
    const links = page.locator("a[data-tour-gallery]");
    await expect(links).toHaveCount(18);
    await expect(page.locator("[data-tour-thumbs] button")).toHaveCount(0);
    expect(await links.evaluateAll(elements => elements.every(e => !e.hasAttribute("target")))).toBe(true);
    const first = links.first();
    await first.click();
    const lightbox = page.locator("[data-tour-lightbox]");
    await expect(lightbox).toBeVisible();
    await expect(page.locator("[data-tour-thumbs] button")).toHaveCount(18);
    await expect(page.locator("[data-tour-count]")).toHaveText("Скріншот 1 із 18");
    await page.getByRole("button", { name: "Наступний скріншот" }).click();
    await expect(page.locator("[data-tour-count]")).toHaveText("Скріншот 2 із 18");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator("[data-tour-count]")).toHaveText("Скріншот 1 із 18");
    await page.getByRole("button", { name: /^Показати 5:/ }).click();
    await expect(page.locator("[data-tour-count]")).toHaveText("Скріншот 5 із 18");
    const sizing = await lightbox.evaluate(element => {
      const r = element.getBoundingClientRect();
      return { left:r.left, right:r.right, top:r.top, bottom:r.bottom };
    });
    expect(sizing.left).toBeGreaterThanOrEqual(-2);
    expect(sizing.right).toBeLessThanOrEqual(width + 2);
    await page.keyboard.press("Escape");
    await expect(lightbox).not.toBeVisible();
    await expect(first).toBeFocused();
    await context.close();
  }
});


test("homepage hero and feature rail never overlap or clip key copy", async ({ browser }) => {
  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
    const page = await context.newPage();
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    const m = await page.evaluate(() => {
      const bounds = (selector) => document.querySelector(selector)?.getBoundingClientRect();
      const header = bounds(".topbar");
      const hero = bounds("#main > .hero");
      const eyebrow = bounds("#main > .hero .eyebrow");
      const trust = bounds("#main > .hero .hero-trust");
      const rail = bounds("#capabilities");
      const cards = [...document.querySelectorAll("#capabilities .cap")].map((item) => item.getBoundingClientRect());
      return {
        headerBottom: header?.bottom, heroBottom: hero?.bottom, eyebrowTop: eyebrow?.top,
        trustBottom: trust?.bottom, railTop: rail?.top, railHeight: rail?.height,
        cardsInsideRail: cards.every((card) => card.top >= rail.top - 1 && card.bottom <= rail.bottom + 1),
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
    expect(m.eyebrowTop, viewport.name).toBeGreaterThanOrEqual(m.headerBottom - 2);
    expect(m.heroBottom, viewport.name).toBeGreaterThanOrEqual(m.trustBottom - 1);
    expect(m.railTop, viewport.name).toBeGreaterThanOrEqual(m.heroBottom - 1);
    expect(m.cardsInsideRail, viewport.name).toBe(true);
    expect(m.scrollWidth, viewport.name).toBeLessThanOrEqual(viewport.width + 2);
    if (viewport.width === 1440) {
      expect(m.railHeight, "desktop feature rail remains compact").toBeLessThanOrEqual(190);
    }
    await context.close();
  }
});

for (const viewport of viewports) {
  test(`${viewport.name}: all sitemap pages keep responsive layout contracts`, async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
    const page = await context.newPage();
    const failures = [];
    const paths = sitemapPaths();

    for (const pagePath of paths) {
      const pageErrors = [];
      const onPageError = (error) => pageErrors.push(`uncaught JS error: ${error.message}`);
      page.on("pageerror", onPageError);

      const response = await page.goto(`${origin}${pagePath}`, { waitUntil: "domcontentloaded", timeout: 20_000 });
      if (!response || !response.ok()) pageErrors.push(`HTTP ${response?.status() ?? "no response"}`);
      await page.waitForTimeout(120);

      const metrics = await page.evaluate(() => {
        const rect = (element) => {
          if (!element) return null;
          const r = element.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        };
        const visible = (element) => {
          if (!element) return false;
          const style = getComputedStyle(element);
          const r = element.getBoundingClientRect();
          return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || 1) > 0.01 && r.width > 0 && r.height > 0;
        };

        const header = document.querySelector("[data-header]");
        const nav = document.querySelector("[data-nav]");
        const navToggle = document.querySelector("[data-nav-toggle]");
        const brand = document.querySelector(".brand");
        const menu = document.querySelector(".nav-more-menu");
        const menuStyle = menu ? getComputedStyle(menu) : null;

        const controls = [...document.querySelectorAll(".button, .nav-download, [data-nav-toggle]")]
          .filter(visible)
          .map((element) => ({ label: (element.textContent || element.getAttribute("aria-label") || element.className).trim().slice(0, 80), box: rect(element) }));

        const images = [...document.images]
          .filter((img) => img.complete && img.naturalWidth === 0)
          .map((img) => img.getAttribute("src") || img.getAttribute("alt") || "<image>");

        const distortedImages = [...document.images]
          .filter((img) => visible(img) && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0)
          .map((img) => {
            const naturalRatio = img.naturalWidth / img.naturalHeight;
            const renderedRatio = img.clientWidth / img.clientHeight;
            const drift = Math.abs(renderedRatio / naturalRatio - 1);
            return {
              src: img.getAttribute("src") || img.getAttribute("alt") || "<image>",
              natural: `${img.naturalWidth}x${img.naturalHeight}`,
              rendered: `${img.clientWidth}x${img.clientHeight}`,
              drift,
              objectFit: getComputedStyle(img).objectFit,
            };
          })
          .filter((img) => img.objectFit === "fill" && img.drift > 0.02);

        const desktopItems = nav && visible(nav)
          ? [...nav.children].filter(visible).map((element) => ({ label: (element.textContent || element.tagName).trim().replace(/\s+/g, " ").slice(0, 60), box: rect(element) }))
          : [];

        return {
          htmlScrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          header: rect(header),
          nav: rect(nav),
          navVisible: visible(nav),
          navToggleVisible: visible(navToggle),
          brand: rect(brand),
          menuPresent: Boolean(menu),
          menuVisibility: menuStyle?.visibility ?? null,
          menuOpacity: menuStyle ? Number(menuStyle.opacity) : null,
          controls,
          brokenImages: images,
          distortedImages,
          desktopItems,
        };
      });

      const tolerance = 2;
      if (metrics.htmlScrollWidth > viewport.width + tolerance || metrics.bodyScrollWidth > viewport.width + tolerance) {
        pageErrors.push(`horizontal overflow: html=${metrics.htmlScrollWidth}px body=${metrics.bodyScrollWidth}px viewport=${viewport.width}px`);
      }
      if (!metrics.header) pageErrors.push("site header missing");
      else {
        if (metrics.header.height > 100) pageErrors.push(`header too tall while closed: ${metrics.header.height.toFixed(1)}px`);
        if (metrics.header.left < -tolerance || metrics.header.right > viewport.width + tolerance) pageErrors.push("header extends beyond viewport");
      }
      if (!metrics.brand || metrics.brand.left < -tolerance || metrics.brand.right > viewport.width + tolerance) pageErrors.push("brand is clipped or missing");
      for (const control of metrics.controls) {
        if (!control.box) continue;
        if (control.box.left < -tolerance || control.box.right > viewport.width + tolerance) {
          pageErrors.push(`visible control clipped horizontally: ${control.label} (${control.box.left.toFixed(1)}..${control.box.right.toFixed(1)})`);
        }
      }
      if (metrics.brokenImages.length) pageErrors.push(`broken images: ${metrics.brokenImages.join(", ")}`);
      if (metrics.distortedImages.length) {
        pageErrors.push(
          `distorted images: ${metrics.distortedImages.map((img) => `${img.src} natural=${img.natural} rendered=${img.rendered} drift=${(img.drift * 100).toFixed(2)}%`).join(", ")}`
        );
      }

      if (viewport.width > 1120) {
        if (!metrics.navVisible) pageErrors.push("desktop navigation is not visibly available");
        if (metrics.navToggleVisible) pageErrors.push("hamburger is visible above desktop breakpoint");
        if (metrics.menuPresent && (metrics.menuVisibility !== "hidden" || (metrics.menuOpacity ?? 1) > 0.05)) {
          pageErrors.push(`desktop nav-more menu is visible while closed (visibility=${metrics.menuVisibility}, opacity=${metrics.menuOpacity})`);
        }
        if (metrics.brand && metrics.nav && overlaps(metrics.brand, metrics.nav)) pageErrors.push("brand overlaps desktop navigation");
        for (let i = 0; i < metrics.desktopItems.length; i += 1) {
          for (let j = i + 1; j < metrics.desktopItems.length; j += 1) {
            if (overlaps(metrics.desktopItems[i].box, metrics.desktopItems[j].box)) {
              pageErrors.push(`desktop nav items overlap: ${metrics.desktopItems[i].label} / ${metrics.desktopItems[j].label}`);
            }
          }
        }

        const more = page.locator("[data-nav-more]");
        if (await more.count()) {
          await more.hover();
          await page.waitForTimeout(240);
          const openMenu = await page.locator(".nav-more-menu").evaluate((element) => {
            const style = getComputedStyle(element);
            const r = element.getBoundingClientRect();
            return { visibility: style.visibility, opacity: Number(style.opacity), left: r.left, right: r.right, width: r.width, height: r.height };
          });
          if (openMenu.visibility === "hidden" || openMenu.opacity < 0.9 || openMenu.width <= 0 || openMenu.height <= 0) {
            pageErrors.push("desktop nav-more menu does not open on hover");
          }
          if (openMenu.left < -tolerance || openMenu.right > viewport.width + tolerance) {
            pageErrors.push(`desktop nav-more menu is clipped (${openMenu.left.toFixed(1)}..${openMenu.right.toFixed(1)} of ${viewport.width})`);
          }
          await page.mouse.move(1, viewport.height - 1);
          await page.waitForTimeout(220);
        }
      } else if (metrics.menuPresent) {
        // Pages using the shared nav-more contract switch to hamburger at <=1120px.
        if (!metrics.navToggleVisible) pageErrors.push("shared navigation hamburger is hidden at <=1120px");
        if (metrics.navVisible) pageErrors.push("shared mobile navigation is visibly open before hamburger activation");
        if (metrics.navToggleVisible) await exerciseHamburger(page, pageErrors, viewport.width, tolerance);
      } else {
        // A page may have its own narrower breakpoint (Support Center currently does).
        // Accept desktop navigation while it fits; once its hamburger becomes visible, require a genuinely closed nav.
        if (metrics.navToggleVisible) {
          if (metrics.navVisible) pageErrors.push("custom mobile navigation is visibly open before hamburger activation");
          await exerciseHamburger(page, pageErrors, viewport.width, tolerance);
        } else if (!metrics.navVisible) {
          pageErrors.push("neither desktop navigation nor a visible hamburger is available");
        }
      }

      if (pageErrors.length) {
        const screenshot = path.join(artifactRoot, `${viewport.name}-${slugFor(pagePath)}.png`);
        await page.screenshot({ path: screenshot, fullPage: true });
        failures.push(`${pagePath}: ${pageErrors.join("; ")}`);
      }
      page.off("pageerror", onPageError);
    }

    await context.close();
    expect(failures, failures.join("\n")).toEqual([]);
  });
}

test("interface page exposes eight real director and payroll screenshots", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/interfeis", {waitUntil:"load"});
    await expect(page.locator("#director-v02422")).toContainText("10 директорських розділів");
    await expect(page.locator("#payroll-v02422")).toContainText("600 грн");
    await expect(page.locator("#payroll-history-v02422")).toContainText("управлінський розрахунок винагороди");
    const directorShots = page.locator('a[data-tour-gallery][href*="/02422/director-payroll/"]');
    await expect(directorShots).toHaveCount(8);
    await expect(page.locator(".tour-lightbox-bar strong")).toHaveText("OutPOSt · Реальні скріншоти");
    const first = directorShots.first();
    await first.click();
    const dialog = page.locator("dialog.tour-lightbox");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("[data-tour-image]")).toHaveAttribute("src", /\/02422\/director-payroll\/01-ohliad-dyrektora\.webp$/);
    await dialog.locator("[data-tour-close]").click();
    await expect(dialog).toBeHidden();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("small-shop, FOP and offline pages reflect current batch capabilities", async ({page}) => {
  const cases = [
    {path:"/programa-dlya-nevelykogo-magazynu",expect:["FEFO-контроль","автоматично створити партію","59 українських тем"]},
    {path:"/programa-dlya-fop",expect:["партійний контур охоплює автооблік нових партій","повернення відновлює вихідні партії","списання конкретних партій підтримується","партійна інвентаризація конкретних партій поки потребує окремої звірки"]},
    {path:"/offline-programa-dlya-magazynu",expect:["FEFO-контролю","Автооблік нових партій","Модульна «Справка»","явні партійні переміщення та списання","потрібна повна звірка партій"]},
  ];
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    for (const item of cases) {
      await page.goto(origin + item.path, {waitUntil:"load"});
      for (const phrase of item.expect) await expect(page.locator("main")).toContainText(phrase);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    }
  }
});

test("cashier page documents current FEFO while keeping older base-sale screenshots explicit", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/programa-dlya-kasy-windows", {waitUntil:"load"});
    await expect(page.getByRole("heading",{name:"FEFO-контроль партій"})).toBeVisible();
    await expect(page.locator(".scenario-section").first()).toContainText("Прострочені партії не використовуються");
    await expect(page.locator(".scenario-section").first()).toContainText("Повернення відновлює саме ті вихідні партії");
    await expect(page.locator(".scenario-section").first()).toContainText("Переміщення та списання конкретних партій уже підтримуються");
    const tour = page.locator(".feature-tour");
    await expect(tour.locator(".tour-eyebrow")).toHaveText("БАЗОВИЙ КАСОВИЙ СЦЕНАРІЙ");
    await expect(tour).toContainText("Цей самий шлях також враховує акції, бонуси та FEFO-контроль");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("shared real screenshot carousels have equal-sized stages and same-page lightbox", async ({page}) => {
  const cases = [
    {path:"/modules",groups:[7,2,8]},
    {path:"/avtomatyzatsiya-magazynu",groups:[4,8]},
    {path:"/features",groups:[7]},
    {path:"/prodazh-v-borg",groups:[7,1]},
    {path:"/programa-dlya-fop",groups:[5]},
    {path:"/programa-dlya-nevelykogo-magazynu",groups:[6]},
    {path:"/offline-programa-dlya-magazynu",groups:[5]},
    {path:"/support",groups:[1]},
    {path:"/oblik-tovariv-u-magazyni",groups:[5,8,6]},
    {path:"/avtomatyzatsiya-zakupivel-i-skladu",groups:[6,6]},
    {path:"/avtomatyzatsiya-rozdribnoi-torgivli",groups:[6]},
    {path:"/programa-dlya-kasy-windows",groups:[6]},
    {path:"/mini-t400",groups:[3]},
    {path:"/prro-checkbox",groups:[2]},
    {path:"/eakcyz",groups:[2]},
    {path:"/tsinnyky-ta-etyketky",groups:[3]},
    {path:"/bezkoshtovna-programa-dlya-magazynu",groups:[4]},
  ];
  await page.setViewportSize({width:1280,height:900});
  for (const item of cases) {
    await page.goto(origin + item.path, {waitUntil:"load"});
    const groups = page.locator(".feature-tour .live-shot-carousel");
    await expect(groups).toHaveCount(item.groups.length);
    for (const [groupIndex,n] of item.groups.entries()) {
      const carousel = groups.nth(groupIndex);
      const figures = carousel.locator("figure");
      await expect(figures).toHaveCount(n);
      await expect(figures.first()).toBeVisible();
      const box = await figures.first().boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(465);
      if (n > 1) {
        await carousel.locator(".live-shot-next").click();
        await expect(figures.nth(1)).toBeVisible();
        await expect(figures.first()).toBeHidden();
        const second = await figures.nth(1).boundingBox();
        expect(Math.abs(second.height - box.height), `${item.path} carousel ${groupIndex + 1}: first=${box.height}px second=${second.height}px`).toBeLessThanOrEqual(2);
        await expect(carousel.locator(".live-shot-counter")).toHaveText("Крок 2 із " + n);
      }
      const current = figures.nth(n > 1 ? 1 : 0);
      const opener = current.locator("a:has(img)").first();
      expect(await opener.getAttribute("target")).toBeNull();
      await opener.click();
      const dialog = page.locator("dialog.live-shot-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.locator("img")).toHaveJSProperty("complete", true);
      await dialog.locator(".live-shot-dialog-close").click();
      await expect(dialog).toBeHidden();
      await expect(opener).toBeFocused();
    }
  }
});


test("veteran license page shows the full product without document imagery", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/bezkoshtovna-programa-dlya-magazynu", {waitUntil:"load"});
    const tour = page.locator(".feature-tour");
    await expect(tour).toHaveCount(1);
    await expect(tour).toContainText("Пільгова ліцензія відкриває той самий повний продукт");
    await expect(tour.locator("img")).toHaveCount(4);
    await expect(tour.locator("img[src='/assets/screenshots/02410/overview.webp']")).toHaveCount(1);
    await expect(tour.locator("img[src='/assets/screenshots/02410/sales.webp']")).toHaveCount(1);
    await expect(tour.locator("img[src='/assets/screenshots/02410/products.webp']")).toHaveCount(1);
    await expect(tour.locator("img[src='/assets/screenshots/02410/reports.webp']")).toHaveCount(1);
    await expect(tour).toContainText("немає документів для підтвердження пільги чи персональних даних");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("Lite landing offers the free product first and preserves the full UBD benefit",async({page})=>{
  test.setTimeout(45_000);
  const output=process.env.OUTPOST_LITE_QA_DIRECTORY||artifactRoot;
  fs.mkdirSync(output,{recursive:true});
  for(const width of [1280,390]){
    await page.setViewportSize({width,height:900});
    await page.goto(origin+"/bezkoshtovna-programa-dlya-magazynu",{waitUntil:"load"});
    const hero=page.locator("#lite");
    await expect(hero.locator("h1")).toContainText("OutPOSt Lite");
    await expect(hero).toContainText("Без реєстрації та ліцензійного ключа");
    await expect(hero.locator('a[download]')).toHaveAttribute("href","/downloads/OutPOSt-Lite-Setup-v1.1.1.exe");
    await expect(page.locator(".lite-grid article")).toHaveCount(6);
    const start=page.locator("#lite-start");
    await expect(start.locator("ol > li")).toHaveCount(3);
    await expect(start).toContainText("Lite не формує фіскальні чеки");
    await expect(start.locator('a[href="/prro"]')).toBeVisible();
    await expect(start.locator('a[href="/oblik-tovariv-u-magazyni"]')).toBeVisible();
    await expect(start.locator('a[href="#lite"]')).toBeVisible();
    await start.screenshot({path:path.join(output,"lite-first-start-"+width+".png")});
    await expect(page.locator("#ubd")).toContainText("чинного посвідчення УБД");
    await expect(page.locator("#ubd")).toContainText("2 роки");
    await expect(page.locator(".feature-tour img")).toHaveCount(4);
    await page.locator(".lite-faq details").first().locator("summary").click();
    await expect(page.locator(".lite-faq details").first()).toContainText("Будь-хто");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await hero.screenshot({path:path.join(output,"lite-landing-"+width+".png")});
    await page.goto(origin+"/",{waitUntil:"load"});
    await expect(page.locator(".lite-home h2")).toContainText("OutPOSt Lite");
    await expect(page.locator('.lite-home a[href="/bezkoshtovna-programa-dlya-magazynu"]')).toHaveCount(1);
    await page.locator(".lite-home").screenshot({path:path.join(output,"lite-home-"+width+".png")});
  }
});

test("fiscal screenshots stay assigned to the correct provider", async ({page}) => {
  await page.setViewportSize({width:1280,height:900});

  await page.goto(origin + "/prro-checkbox", {waitUntil:"load"});
  await expect(page.locator(".feature-tour img[src='/assets/screenshots/02410/checkbox/01-settings-entry.webp']")).toHaveCount(1);
  await expect(page.locator(".feature-tour img[src='/assets/screenshots/02410/checkbox/02-control-center.webp']")).toHaveCount(1);
  await expect(page.locator(".feature-tour")).toContainText("Точка входу");
  await expect(page.locator(".feature-tour")).toContainText("CheckBox Control Center");
  await expect(page.locator(".feature-tour")).toContainText("станом касира");

  await page.goto(origin + "/prro", {waitUntil:"load"});
  await expect(page.locator(".feature-tour img[src='/assets/screenshots/02410/checkbox/02-control-center.webp']")).toHaveCount(0);
  await expect(page.locator(".feature-tour img[src='/assets/screenshots/02410/prro/01-control-center.webp']")).toHaveCount(0);
  await expect(page.locator(".pg-steps img")).toHaveCount(6);
  await expect(page.locator(".pg-hero img[src='/assets/screenshots/prro-v0261/cashier-workspace.webp']")).toHaveCount(1);
  await expect(page.locator(".pg-history img[src='/assets/screenshots/prro-v0261/receipt-history.webp']")).toHaveCount(1);

  await page.goto(origin + "/features", {waitUntil:"load"});
  await expect(page.locator(".feature-tour img[src='/assets/screenshots/02410/prro/02-routing.webp']")).toHaveCount(1);
  await expect(page.locator(".feature-tour img[src='/assets/screenshots/02410/prro/01-control-center.webp']")).toHaveCount(0);
});

test("download product cards align their facts, actions and details", async ({page}) => {
  for (const width of [1024,1280,1536]) {
    await page.setViewportSize({width,height:1000});
    await page.goto(origin + "/download", {waitUntil:"load"});
    const cards = page.locator(".download-triple > .download-card-new");
    await expect(cards).toHaveCount(3);
    const positions = await cards.evaluateAll(nodes => nodes.map(card => {
      const box = el => { const r = el.getBoundingClientRect(); return {top:r.top,height:r.height}; };
      return {facts:box(card.querySelector(".download-facts")), cells:[...card.querySelectorAll(".download-facts > div")].map(box),
        primary:box(card.querySelector(".download-card-actions > .btn-primary")), details:box(card.querySelector(".download-card-details > summary"))};
    }));
    for (const other of positions.slice(1)) {
      for (const item of ["facts","primary","details"]) expect(Math.abs(other[item].top-positions[0][item].top)).toBeLessThan(1);
      for (let i=0;i<4;i++) {
        expect(Math.abs(other.cells[i].top-positions[0].cells[i].top)).toBeLessThan(1);
        expect(Math.abs(other.cells[i].height-positions[0].cells[i].height)).toBeLessThan(1);
      }
    }
  }
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin + "/download", {waitUntil:"load"});
  const bounds = await page.locator(".download-triple > .download-card-new").evaluateAll(nodes => nodes.map(n => {
    const r=n.getBoundingClientRect();return {top:r.top,bottom:r.bottom,width:r.width};
  }));
  expect(bounds[1].top).toBeGreaterThan(bounds[0].bottom);
  expect(bounds[2].top).toBeGreaterThan(bounds[1].bottom);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
});

test("PRRO guide exposes every setup step and accessible full-size screenshots", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/prro", {waitUntil:"load"});
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator(".pg-step")).toHaveCount(6);
    for (let step=1;step<=6;step++) await expect(page.locator("#step-"+step)).toBeVisible();
    await expect(page.locator("main")).not.toContainText("фінальні польові перевірки перед об’єднанням");
    await expect(page.locator("#status")).toContainText("Автономна фіскалізація");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
    await expect(page.locator(".pg-lightbox img")).toHaveCount(0);
    const shot = page.locator("#step-3 .pg-image-link");
    await shot.click();
    const dialog = page.locator(".pg-lightbox");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("img")).toHaveJSProperty("naturalWidth",1204);
    await expect(dialog.getByRole("button",{name:"Закрити",exact:true})).toBeFocused();
    await dialog.getByRole("button",{name:"Масштаб 100%",exact:true}).click();
    await expect(dialog).toHaveAttribute("data-zoomed","true");
    expect(await dialog.locator("img").evaluate(image=>image.getBoundingClientRect().width)).toBeGreaterThanOrEqual(1204);
    await dialog.getByRole("button",{name:"Умістити",exact:true}).click();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(shot).toBeFocused();
  }
  const faq = await page.locator(".pg-faq summary").evaluateAll(nodes => nodes.map(node =>
    [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.textContent).join("").trim()));
  const structured = await page.locator('script[type="application/ld+json"]').evaluateAll(nodes => {
    const data=nodes.flatMap(n=>JSON.parse(n.textContent)["@graph"]||[]);
    return data.find(n=>n["@type"]==="FAQPage").mainEntity.map(n=>n.name);
  });
  expect(structured).toEqual(faq);
});

test("goods accounting page explains local multiwarehouse transfers without cloud overclaim", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/oblik-tovariv-u-magazyni", {waitUntil:"load"});
    const section = page.locator(".scenario-section").filter({hasText:"03 · КІЛЬКА ЛОКАЛЬНИХ СКЛАДІВ"});
    await expect(section).toHaveCount(1);
    await expect(section).toContainText("стан «у дорозі» й часткове приймання");
    await expect(section).toContainText("однієї локальної бази OutPOSt");
    await expect(section).toContainText("Чернетка без прихованого резерву");
    await expect(section).toContainText("Часткове приймання");
    await expect(section).toContainText("проведене відправлення не реверсується цим сценарієм");
    await expect(section).toContainText("для партійного переміщення конкретні партії вибираються явно");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("batch FEFO walkthrough keeps eight FEFO stages with current boundaries", async ({page}) => {
  await page.setViewportSize({width:1280,height:900});
  await page.goto(origin + "/oblik-tovariv-u-magazyni", {waitUntil:"load"});
  const tour = page.locator(".feature-tour.batch-expiry-slider");
  const slider = tour.locator(".live-shot-carousel");
  const figures = slider.locator("figure.tour-shot");
  await expect(figures).toHaveCount(8);
  await expect(slider.locator(".live-shot-dots")).toHaveCount(0);
  await expect(tour.getByText("Партії, FEFO-продаж і повернення — від закупівлі до історії")).toBeVisible();
  await expect(tour.locator(".tour-eyebrow")).toHaveText("РЕАЛЬНИЙ СЦЕНАРІЙ · ПАРТІЇ ТА FEFO");
  await expect(tour.locator(".tour-note")).toContainText("ідентифікація фізичної упаковки");
  await expect(tour.locator(".tour-note")).toContainText("явне переміщення");
  await expect(tour.locator(".tour-note")).toContainText("списання конкретних партій");
  await expect(tour.locator(".tour-note")).toContainText("інвентаризація конкретних партій");
  const heights = [];
  for (let i=0;i<8;i++) {
    if (i) await slider.locator(".live-shot-next").click();
    await expect(figures.nth(i)).toBeVisible();
    await expect(slider.locator(".live-shot-counter")).toHaveText("Крок " + (i + 1) + " із 8");
    const figBox = await figures.nth(i).boundingBox();
    const imageBox = await figures.nth(i).locator("a:has(img)").boundingBox();
    const captionBox = await figures.nth(i).locator("figcaption").boundingBox();
    expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height - 2);
    expect(await figures.nth(i).locator("figcaption").evaluate(el => getComputedStyle(el).textAlign)).toBe("center");
    heights.push(figBox.height);
    const opener = figures.nth(i).locator("a:has(img)");
    expect(await opener.getAttribute("target")).toBeNull();
    await opener.click({position:{x:Math.round(imageBox.width/2),y:Math.round(imageBox.height/2)}});
    const viewer = page.locator("dialog.live-shot-dialog");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("img")).toHaveAttribute("src", new RegExp("/02423/batch-fefo/"));
    await viewer.locator(".live-shot-dialog-close").click();
    await expect(viewer).toBeHidden();
  }
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(3);
  await expect(slider.locator(".live-shot-next")).toBeDisabled();
});

test("writeoff walkthrough shows six real batch stages and same-page lightbox", async ({page}) => {
  await page.setViewportSize({width:1280,height:900});
  await page.goto(origin + "/oblik-tovariv-u-magazyni", {waitUntil:"load"});
  const tour = page.locator(".feature-tour.writeoff-batch-slider");
  const slider = tour.locator(".live-shot-carousel");
  const figures = slider.locator("figure.tour-shot");
  await expect(figures).toHaveCount(6);
  await expect(slider.locator(".live-shot-dots")).toHaveCount(0);
  await expect(tour.getByText("Списання конкретних партій — від документа до контрольованого скасування")).toBeVisible();
  await expect(tour.locator(".tour-eyebrow")).toHaveText("РЕАЛЬНИЙ СЦЕНАРІЙ · СПИСАННЯ ПАРТІЙ");
  await expect(tour.locator(".tour-note")).toContainText("явний вибір конкретних партій");
  await expect(tour.locator(".tour-note")).toContainText("Чернетки списання");
  await expect(tour).toHaveAttribute("id","writeoff-tour");
  await expect(tour.locator(".tour-note")).toContainText("Cabinet, D1 і хмарна статистика не використовувалися");
  const heights = [];
  for (let i=0;i<6;i++) {
    if (i) await slider.locator(".live-shot-next").click();
    await expect(figures.nth(i)).toBeVisible();
    await expect(slider.locator(".live-shot-counter")).toHaveText("Крок " + (i + 1) + " із 6");
    const figBox = await figures.nth(i).boundingBox();
    const imageBox = await figures.nth(i).locator("a:has(img)").boundingBox();
    const captionBox = await figures.nth(i).locator("figcaption").boundingBox();
    expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height - 2);
    expect(await figures.nth(i).locator("figcaption").evaluate(el => getComputedStyle(el).textAlign)).toBe("center");
    heights.push(figBox.height);
    const opener = figures.nth(i).locator("a:has(img)");
    expect(await opener.getAttribute("target")).toBeNull();
    await opener.click({position:{x:Math.round(imageBox.width/2),y:Math.round(imageBox.height/2)}});
    const viewer = page.locator("dialog.live-shot-dialog");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("img")).toHaveAttribute("src", new RegExp("/02426/writeoff/"));
    await viewer.locator(".live-shot-dialog-close").click();
    await expect(viewer).toBeHidden();
  }
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(3);
  await expect(slider.locator(".live-shot-next")).toBeDisabled();
});

test("purchasing workflow shows six real stages in the finalized single-stage carousel", async ({page}) => {
  await page.setViewportSize({width:1280,height:900});
  await page.goto(origin + "/avtomatyzatsiya-zakupivel-i-skladu", {waitUntil:"load"});
  const tour = page.locator(".feature-tour.purchasing-single-slider");
  const slider = tour.locator(".live-shot-carousel");
  const figures = slider.locator("figure.tour-shot");
  await expect(figures).toHaveCount(6);
  await expect(slider.locator(".live-shot-dots")).toHaveCount(0);
  await expect(tour.getByText("Від плану поповнення до часткового приймання")).toBeVisible();
  await expect(tour.locator(".tour-eyebrow")).toHaveText("РЕАЛЬНИЙ СЦЕНАРІЙ · ЗАКУПІВЛІ ТА ПРИЙМАННЯ");
  const heights = [];
  for (let i=0;i<6;i++) {
    if (i) await slider.locator(".live-shot-next").click();
    await expect(figures.nth(i)).toBeVisible();
    await expect(slider.locator(".live-shot-counter")).toHaveText("Крок " + (i + 1) + " із 6");
    const figBox = await figures.nth(i).boundingBox();
    const imageBox = await figures.nth(i).locator("a:has(img)").boundingBox();
    const captionBox = await figures.nth(i).locator("figcaption").boundingBox();
    expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height - 2);
    expect(await figures.nth(i).locator("figcaption").evaluate(el => getComputedStyle(el).textAlign)).toBe("center");
    heights.push(figBox.height);
    const opener = figures.nth(i).locator("a:has(img)");
    await opener.click({position:{x:Math.round(imageBox.width/2),y:Math.round(imageBox.height/2)}});
    const viewer = page.locator("dialog.live-shot-dialog");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("img")).toHaveAttribute("src", new RegExp("/02418/purchasing/"));
    await viewer.locator(".live-shot-dialog-close").click();
    await expect(viewer).toBeHidden();
  }
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(3);
  await expect(slider.locator(".live-shot-next")).toBeDisabled();
});

test("store automation page reflects current director and batch capabilities", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/avtomatyzatsiya-magazynu", {waitUntil:"load"});
    await expect(page.locator("main")).toContainText("Кабінет директора працює локально");
    const grocery = page.locator("#grocery-store-workflow");
    await expect(grocery.getByRole("heading",{name:"Автоматизація продуктового магазину: від приймання до закриття зміни"})).toBeVisible();
    await expect(grocery.locator("article.scenario-card")).toHaveCount(3);
    await expect(grocery).toContainText("6 упаковок молока");
    await expect(grocery).toContainText("увімкніть контроль для товару та складу");
    await expect(grocery).toContainText("Локальний облік продажу не замінює фіскальний чек");
    for(const href of ["/avtomatyzatsiya-zakupivel-i-skladu#procurement-workflow","/oblik-tovariv-u-magazyni","/prro","/programa-dlya-nevelykogo-magazynu#small-store-start","/demo"]) {
      await expect(grocery.locator('a[href="'+href+'"]')).toBeVisible();
    }
    await expect(page.locator("main")).toContainText("Управлінська зарплатня");
    await expect(page.locator("main")).toContainText("8 модульних напрямків");
    await expect(page.locator("main")).toContainText("Замовлення постачальникам.");
    await expect(page.locator("main")).toContainText("Автопоповнення.");
    await expect(page.locator("main")).toContainText("Вебкабінет і мережевий read-only контур");
    await expect(page.locator("main")).toContainText("Read-only вебкабінет — окремий local-first мережевий контур");
    await expect(page.locator("main")).toContainText("8 модульних напрямків");
    await expect(page.locator("main")).toContainText("FEFO-контроль продажів і повернень");
    await expect(page.locator("main")).toContainText("Партії, строки придатності та FEFO-контроль");
    await expect(page.locator("main")).toContainText("59 тем у 14 категоріях");
    await expect(page.locator("main")).toContainText("явні переміщення та списання конкретних партій");
    const directorTour = page.locator("#director-payroll-tour");
    await expect(directorTour.getByRole("heading",{name:"Від огляду магазину до контрольованої виплати зарплатні"})).toBeVisible();
    await expect(directorTour.locator("figure.tour-shot")).toHaveCount(8);
    await expect(directorTour).toContainText("Вісім реальних екранів OutPOSt показують локальний Кабінет директора");
    await expect(directorTour).not.toContainText("v0.24.22");
    await expect(directorTour).toContainText("Це управлінський розрахунок винагороди, а не податкова або кадрова звітність");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("small-shop and offline pages separate local director from web cabinet", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});

    await page.goto(origin + "/programa-dlya-nevelykogo-magazynu", {waitUntil:"load"});
    await expect(page.locator("main")).toContainText("Локальний Кабінет директора");
    await expect(page.locator("main")).toContainText("управлінська зарплатня");
    await expect(page.locator("main")).toContainText("web/network контур");

    await page.goto(origin + "/offline-programa-dlya-magazynu", {waitUntil:"load"});
    await expect(page.locator("main")).toContainText("Локальний Кабінет директора та управлінська зарплатня");
    await expect(page.locator("main")).toContainText("Read-only вебкабінет власника та мережевий контур");
    await expect(page.locator("main")).not.toContainText("Онлайн — тільки за потреби: CheckBox / Native ПРРО, Кабінет директора");

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("FOP page presents director and payroll as management features", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/programa-dlya-fop", {waitUntil:"load"});
    await expect(page.locator("main")).toContainText("Локальний Кабінет директора");
    await expect(page.locator("main")).toContainText("10 розділів");
    await expect(page.locator("main")).toContainText("Управлінська зарплатня");
    await expect(page.locator("main")).toContainText("не заявляється як регламентований кадровий або податковий облік");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("Multi-store purchasing links share the primary button style at desktop and mobile widths", async ({browser}) => {
  for (const width of [320,390,1440]) {
    for (const [route,links] of [["/",["/buhgalteriya#remote-purchases","/avtomatyzatsiya-zakupivel-i-skladu","/support#accounting-faq"]],["/en",["/buhgalteriya#remote-purchases","/en/purchasing","/en/support#accounting-faq"]]]) {
      // Fresh visitor for each locale: the site deliberately remembers English in localStorage.
      const context=await browser.newContext({viewport:{width,height:900},locale:route==="/"?"uk-UA":"en-GB"});
      try {
      const page=await context.newPage();
      await page.goto(origin+route,{waitUntil:"load"});
      const actions=page.locator("#multi-store-purchasing .scenario-actions");
      const buttons=actions.locator("a.btn.btn-primary");
      await expect(buttons).toHaveCount(3);
      const bounds=await buttons.evaluateAll(elements=>elements.map(el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,height:r.height,background:s.backgroundColor,color:s.color,radius:s.borderRadius}}));
      for(let i=0;i<links.length;i++){
        await expect(buttons.nth(i)).toBeVisible();
        await expect(buttons.nth(i)).toHaveAttribute("href",links[i]);
        await buttons.nth(i).focus();
        await expect(buttons.nth(i)).toBeFocused();
        const b=bounds[i];
        expect(b.left).toBeGreaterThanOrEqual(0);
        expect(b.right).toBeLessThanOrEqual(width+1);
        expect(b.height).toBeGreaterThanOrEqual(44);
        expect(b.background).toBe(bounds[0].background);
        expect(b.color).toBe(bounds[0].color);
        expect(b.radius).toBe(bounds[0].radius);
        for(const prev of bounds.slice(0,i)) expect(b.left>=prev.right-1||b.top>=prev.bottom-1).toBe(true);
      }
      } finally { await context.close(); }
    }
  }
});

test("homepage surfaces the current store-management capabilities", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/", {waitUntil:"load"});
    await expect(page.locator(".hero-copy")).toContainText("Кабінет директора");
    await expect(page.locator(".hero-copy")).toContainText("автопоповнення");
    await expect(page.locator(".hero-copy")).toContainText("партії й FEFO");
    await expect(page.locator(".hero-copy")).toContainText("12 базових валютах");
    await expect(page.locator("#capabilities")).toContainText("знижки й бонуси");
    await expect(page.locator("#capabilities")).toContainText("кілька складів");
    await expect(page.locator("#capabilities")).toContainText("замовлення");
    await expect(page.locator("#capabilities a[href='/oblik-tovariv-u-magazyni']")).toHaveCount(1);
    await expect(page.locator("#capabilities a[href='/avtomatyzatsiya-zakupivel-i-skladu']")).toHaveCount(1);
    await expect(page.locator("#capabilities a[href='/features']")).toHaveCount(1);
    await expect(page.locator(".operations-strip")).toContainText("РОЗШИРЕНА АНАЛІТИКА");
    await expect(page.locator(".operations-strip")).toContainText("10 розділів і управлінська зарплатня");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

for (const width of [390,1440]) {
  test(`Cash learning exercises work on one page without JavaScript at ${width}px`, async ({browser}) => {
    test.setTimeout(45_000);
    const context = await browser.newContext({ viewport:{width,height:860}, javaScriptEnabled:false });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5_000);
      const response = await page.goto(origin + "/navchannia", {waitUntil:"domcontentloaded", timeout:10_000});
      expect(response.ok()).toBe(true);
      for (const [id,answer] of [["zmishana-oplata","200 грн"],["prodazh-i-pohashennia-borhu","200 грн"],["chastkove-povernennia","Одну."]]) {
        const link = page.locator(`.learning-sidebar a[href="#${id}"]`);
        await link.focus();
        await link.press("Enter");
        await expect(page).toHaveURL(origin + "/navchannia#" + id);
        const lesson = page.locator("#" + id);
        await expect(lesson.locator("h3")).toBeVisible();
        await expect(lesson.locator("img")).toHaveCount(0);
        const summary = lesson.locator("summary");
        await summary.focus();
        await page.keyboard.press("Enter");
        await expect(lesson.locator("details p")).toBeVisible();
        await expect(lesson.locator("details p")).toContainText(answer);
      }
    } finally { await context.close(); }
  });
}

for (const width of [390,1440]) {
  test(`Catalog exercises open from their feature card and stay on one page at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({ viewport:{width,height:860}, javaScriptEnabled:false });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator("#learn-catalog summary").press("Enter");
      await page.locator('#learn-catalog a[href="/navchannia#kataloh-tsiny-excel"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#kataloh-tsiny-excel");
      const module = page.locator("#kataloh-tsiny-excel");
      await expect(module.locator("article")).toHaveCount(3);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#excel-import-katalohu"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#excel-import-katalohu");
      await module.locator("#excel-import-katalohu summary").press("Enter");
      await expect(module.locator("#excel-import-katalohu details p")).toBeVisible();
    } finally { await context.close(); }
  });
}

for (const width of [390,1440]) {
  test(`Purchase exercises are linked and readable without JavaScript at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({ viewport:{width,height:860}, javaScriptEnabled:false });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator("#learn-purchase summary").press("Enter");
      await page.locator('#learn-purchase a[href="/navchannia#zakupivli-i-postachalnyky"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#zakupivli-i-postachalnyky");
      const module = page.locator("#zakupivli-i-postachalnyky");
      await expect(module.locator("article")).toHaveCount(3);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#rozrakhunok-z-postachalnykom"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#rozrakhunok-z-postachalnykom");
      await module.locator("#rozrakhunok-z-postachalnykom summary").press("Enter");
      await expect(module.locator("#rozrakhunok-z-postachalnykom details p")).toContainText("280 грн");
      await expect(module.locator("#rozrakhunok-z-postachalnykom details p")).toBeVisible();
    } finally { await context.close(); }
  });
}

for (const width of [390,1440]) {
  test(`Stock exercises are linked and readable without JavaScript at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({ viewport:{width,height:860}, javaScriptEnabled:false });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator("#learn-inventory summary").press("Enter");
      await page.locator('#learn-inventory a[href="/navchannia#sklad-i-inventaryzatsiia"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#sklad-i-inventaryzatsiia");
      const module = page.locator("#sklad-i-inventaryzatsiia");
      await expect(module.locator("article")).toHaveCount(3);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#faktychnyi-pidrakhunok"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#faktychnyi-pidrakhunok");
      await module.locator("#faktychnyi-pidrakhunok summary").press("Enter");
      await expect(module.locator("#faktychnyi-pidrakhunok details p")).toContainText("7 одиниць");
      await expect(module.locator("#faktychnyi-pidrakhunok details p")).toBeVisible();
    } finally { await context.close(); }
  });
}

for (const width of [390,1440]) {
  test(`Replenishment and transfer exercises are linked and readable without JavaScript at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({ viewport:{width,height:860}, javaScriptEnabled:false });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator("#learn-purchase summary").press("Enter");
      await page.locator('#learn-purchase a[href="/navchannia#avtopopovnennia-i-peremishchennia"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#avtopopovnennia-i-peremishchennia");
      const module = page.locator("#avtopopovnennia-i-peremishchennia");
      await expect(module.locator("article")).toHaveCount(3);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#chastkove-pryimannia-peremishchennia"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#chastkove-pryimannia-peremishchennia");
      await module.locator("#chastkove-pryimannia-peremishchennia summary").press("Enter");
      await expect(module.locator("#chastkove-pryimannia-peremishchennia details p")).toContainText("4 одиниці");
      await expect(module.locator("#chastkove-pryimannia-peremishchennia details p")).toBeVisible();
    } finally { await context.close(); }
  });
}

for (const width of [390,1440]) {
  test(`Batch and FEFO exercises are linked and readable without JavaScript at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({ viewport:{width,height:860}, javaScriptEnabled:false });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator("#learn-batch summary").press("Enter");
      await page.locator('#learn-batch a[href="/navchannia#partii-stroky-fefo"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#partii-stroky-fefo");
      const module = page.locator("#partii-stroky-fefo");
      await expect(module.locator("article")).toHaveCount(3);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#povernennia-u-partiiu"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#povernennia-u-partiiu");
      await module.locator("#povernennia-u-partiiu summary").press("Enter");
      await expect(module.locator("#povernennia-u-partiiu details p")).toContainText("До партії Б");
      await expect(module.locator("#povernennia-u-partiiu details p")).toBeVisible();
    } finally { await context.close(); }
  });
}

for (const width of [390,1440]) {
  test(`Loyalty and labels exercises are linked and readable without JavaScript at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({ viewport:{width,height:860}, javaScriptEnabled:false });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator("#learn-loyalty summary").press("Enter");
      await page.locator('#learn-loyalty a[href="/navchannia#aktsii-bonusy-etyketky"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#aktsii-bonusy-etyketky");
      const module = page.locator("#aktsii-bonusy-etyketky");
      await expect(module.locator("article")).toHaveCount(3);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#bonusna-znyzhka"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#bonusna-znyzhka");
      await module.locator("#bonusna-znyzhka summary").press("Enter");
      await expect(module.locator("#bonusna-znyzhka details p")).toContainText("180 грн");
      await expect(module.locator("#bonusna-znyzhka details p")).toBeVisible();
    } finally { await context.close(); }
  });
}

for (const width of [390,1440]) {
  test(`Finance exercises are linked and readable without JavaScript at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({ viewport:{width,height:860}, javaScriptEnabled:false });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator("#learn-finance summary").press("Enter");
      await page.locator('#learn-finance a[href="/navchannia#finansy-zvity-analityka"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#finansy-zvity-analityka");
      const module = page.locator("#finansy-zvity-analityka");
      await expect(module.locator("article")).toHaveCount(4);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#pidsumok-kasovoi-zminy"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#pidsumok-kasovoi-zminy");
      await module.locator("#pidsumok-kasovoi-zminy summary").press("Enter");
      await expect(module.locator("#pidsumok-kasovoi-zminy details p")).toContainText("10 грн");
      await expect(module.locator("#pidsumok-kasovoi-zminy details p")).toBeVisible();
      await module.locator('a[href="#hodyny-roboty-i-vyruchka"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#hodyny-roboty-i-vyruchka");
      const exercise = module.locator("#hodyny-roboty-i-vyruchka");
      await exercise.locator("summary").press("Enter");
      await expect(exercise.locator("details p")).toContainText("15 хвилин");
      await expect(exercise.locator("details p")).toBeVisible();
      await page.goto(origin + "/kabinet-dyrektora", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator('a[href="/navchannia#hodyny-roboty-i-vyruchka"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#hodyny-roboty-i-vyruchka");
      await expect(page.locator("#hodyny-roboty-i-vyruchka-title")).toBeVisible();
    } finally { await context.close(); }
  });
}

for (const width of [390,1440]) {
  test(`Staff exercises are linked and readable without JavaScript at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({ viewport:{width,height:860}, javaScriptEnabled:false });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features#management", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator('#management a[href="/navchannia#roli-chas-zarplatnia"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#roli-chas-zarplatnia");
      const module = page.locator("#roli-chas-zarplatnia");
      await expect(module.locator("article")).toHaveCount(3);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#zmina-i-robochyi-chas"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#zmina-i-robochyi-chas");
      await module.locator("#zmina-i-robochyi-chas summary").press("Enter");
      await expect(module.locator("#zmina-i-robochyi-chas details p")).toContainText("6 годин");
      await expect(module.locator("#zmina-i-robochyi-chas details p")).toBeVisible();
    } finally { await context.close(); }
  });
}

for (const width of [390,1440]) {
  test(`reserve cash exercises work without JavaScript at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({javaScriptEnabled:false,viewport:{width,height:900}});
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features#learn-reserve", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator("#learn-reserve summary").press("Enter");
      await page.locator('#learn-reserve a[href="/navchannia#rezervna-kasa-pid-chas-zboiu"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#rezervna-kasa-pid-chas-zboiu");
      const module = page.locator("#rezervna-kasa-pid-chas-zboiu");
      await expect(module.locator("article")).toHaveCount(3);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#rezerv-zvirka"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#rezerv-zvirka");
      await module.locator("#rezerv-zvirka summary").press("Enter");
      await expect(module.locator("#rezerv-zvirka details p")).toContainText("не проводити продаж удруге");
      await expect(module.locator("#rezerv-zvirka details p")).toBeVisible();
    } finally { await context.close(); }
  });
}
for (const width of [390,1440]) {
  test(`backup and recovery exercises work without JavaScript at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({javaScriptEnabled:false,viewport:{width,height:900}});
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features#learn-backup", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator("#learn-backup summary").press("Enter");
      await page.locator('#learn-backup a[href="/navchannia#kopii-vidnovlennia-onovlennia"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#kopii-vidnovlennia-onovlennia");
      const module = page.locator("#kopii-vidnovlennia-onovlennia");
      await expect(module.locator("article")).toHaveCount(3);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#kopii-onovlennia"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#kopii-onovlennia");
      await module.locator("#kopii-onovlennia summary").press("Enter");
      await expect(module.locator("#kopii-onovlennia details p")).toContainText("Не запускати інсталятор");
      await expect(module.locator("#kopii-onovlennia details p")).toBeVisible();
    } finally { await context.close(); }
  });
}
for (const width of [390,1440]) {
  test(`accounting handoff exercises work without JavaScript at ${width}px`, async ({browser}) => {
    const context = await browser.newContext({javaScriptEnabled:false,viewport:{width,height:900}});
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin + "/features#learn-accounting", {waitUntil:"domcontentloaded", timeout:10000});
      await page.locator("#learn-accounting summary").press("Enter");
      await page.locator('#learn-accounting a[href="/navchannia#zviazok-iz-buhhalteriieiu"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#zviazok-iz-buhhalteriieiu");
      const module = page.locator("#zviazok-iz-buhhalteriieiu");
      await expect(module.locator("article")).toHaveCount(3);
      await expect(module.locator("img")).toHaveCount(0);
      await module.locator('a[href="#oblik-dubl"]').press("Enter");
      await expect(page).toHaveURL(origin + "/navchannia#oblik-dubl");
      await module.locator("#oblik-dubl summary").press("Enter");
      await expect(module.locator("#oblik-dubl details p")).toContainText("не має додавати другу копію");
      await expect(module.locator("#oblik-dubl details p")).toBeVisible();
    } finally { await context.close(); }
  });
}

test("cashier and debt pages reflect the loyalty contract", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});

    await page.goto(origin + "/programa-dlya-kasy-windows", {waitUntil:"load"});
    await expect(page.locator("main")).toContainText("Акції та бонуси");
    await expect(page.locator("main")).toContainText("одна найвигідніша акція або ручна знижка");
    await expect(page.locator("main")).toContainText("1 бонус = 1 грн знижки");
    await expect(page.locator("main")).toContainText("це не окремий спосіб оплати");

    await page.goto(origin + "/prodazh-v-borg", {waitUntil:"load"});
    await expect(page.locator("main")).toContainText("Борг і бонусна програма");
    await expect(page.locator("main")).toContainText("лише на фактично оплачену частину чека");
    await expect(page.locator("main")).toContainText("Подальше погашення старого боргу також не нараховує бонуси");
    await expect(page.locator("main")).toContainText("Бонуси залишаються знижкою, а не способом оплати");

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("sales assistant is optional and leaves the demo draft untouched", async ({page}) => {
  test.setTimeout(60_000);
  for (const width of [320,390,1440]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/demo", {waitUntil:"load"});
    await page.locator('.demo-nav[data-view="sale"]').click();
    const toggle = page.locator("#demo-sale-help-open");
    const panel = page.locator("#demo-sale-help");
    await expect(panel).toBeHidden();
    await page.locator("#focus-product-search").click();
    await page.locator("[data-f7-product]").first().click();
    await page.locator("#f7-add-selected").click();
    const rows = page.locator("#cart-lines [data-cart-row]");
    await expect(rows).not.toHaveCount(0);
    const cart = await rows.allTextContents();
    const total = await page.locator("#cart-total").textContent();
    await toggle.focus();
    await page.keyboard.press("Enter");
    const start = panel.locator("[data-help-start]");
    await expect(start).toBeFocused();
    const courseLink = panel.getByRole("link", {name:"Урок для Windows: перша зміна і продаж"});
    await expect(courseLink).toBeVisible();
    await expect(courseLink).toHaveAttribute("href", "/navchannia#persha-zmina-i-prodazh");
    await page.keyboard.press("Enter");
    const next = panel.locator("[data-help-next]");
    await expect(next).toBeFocused();
    await expect(panel.locator("[data-help-step]")).toContainText("1 із 4");
    await page.keyboard.press("Enter");
    await expect(page.locator("#product-search")).toHaveClass(/demo-sale-help-target/);
    await panel.locator("[data-help-show]").click();
    await expect(page.locator("#product-search")).toBeFocused();
    await next.click();
    await next.click();
    await expect(next).toHaveText("Завершити");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(page.locator(".demo-sale-help-target")).toHaveCount(0);
    await expect(page.locator("#cart-total")).toHaveText(total);
    expect(await rows.allTextContents()).toEqual(cart);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  }
});

test("online demo is clearly separated from the full desktop product", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/demo", {waitUntil:"load"});
    await expect(page.locator(".demo-stability-notice")).toContainText("не відтворює всі можливості та зовнішній вигляд повної Windows-версії");
    await expect(page.locator(".demo-stability-notice")).toContainText("окремим приблизним preview");
    await expect(page.locator(".demo-webbar")).toContainText("preview, не версія Windows");
    await expect(page.locator(".app-version").first()).toHaveText("web demo · preview");
    await expect(page.getByText("OutPOSt v0.24.6")).toHaveCount(0);
    await expect(page.locator(".about-panel")).toContainText("Повна Windows-версія:");
    await expect(page.locator(".about-panel")).toContainText("окрема настільна програма");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("mobile acquisition journey connects homepage, browser demo, Windows editions and Lite", async ({page}) => {
  test.setTimeout(60_000);
  for (const width of [320,390]) {
    await page.setViewportSize({width,height:844});
    await page.goto(origin + "/", {waitUntil:"domcontentloaded"});
    await page.locator('.hero-buttons a[href="/demo"]').click();
    await expect(page).toHaveURL(origin + "/demo");
    const windows = page.locator('.demo-webbar a[href="/download"]');
    await expect(windows).toBeVisible();
    await expect(page.locator(".demo-stability-notice")).toContainText("не відтворює всі можливості");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await windows.click();
    await expect(page).toHaveURL(origin + "/download");
    const preview = page.locator('.service-hero-copy a[href="/demo"]');
    await expect(preview).toBeVisible();
    await expect(page.locator(".service-hero-copy")).toContainText("Для повної роботи потрібен Windows-ПК.");
    await preview.click();
    await expect(page).toHaveURL(origin + "/demo");
    await page.locator('.demo-webbar a[href="/download"]').click();
    const editions = page.locator(".download-triple > .download-card-new");
    await expect(editions).toHaveCount(3);
    const lite = page.locator('[data-download-product="lite"]');
    await expect(lite.locator('a[download]')).toHaveAttribute("href", "/downloads/OutPOSt-Lite-Setup-v1.1.1.exe");
    const compare = "/bezkoshtovna-programa-dlya-magazynu#lite-compare-title";
    await lite.locator(`a[href="${compare}"]`).click();
    await expect(page).toHaveURL(origin + compare);
    await expect(page.locator("#lite-start")).toBeVisible();
    await expect(page.locator("#lite-compare-title")).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
});

test("English downloads open the Lite comparison directly on mobile", async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin + "/en/download", {waitUntil:"domcontentloaded"});
  const compare = "/en/lite#lite-compare-title";
  await page.locator(`#lite-download a[href="${compare}"]`).click();
  await expect(page).toHaveURL(origin + compare);
  await expect(page.locator("#lite-compare-title")).toBeInViewport();
});

test("modern demo keeps every section usable across desktop, tablet and narrow phones", async ({page}) => {
  test.setTimeout(90_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const width of [1440, 780, 390, 320]) {
    await page.setViewportSize({width,height:960});
    await page.goto(origin + "/demo", {waitUntil:"load"});
    const paymentHeights = await page.locator('.pay-btn').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().height));
    expect(paymentHeights.every(height => height >= 44), `payment target height at ${width}px`).toBe(true);
    for (const view of ["sale","home","purchases","stockops","products","customers","finance","reports","settings"]) {
      const nav = page.locator(`.demo-nav[data-view="${view}"]`);
      await nav.click();
      await expect(nav).toHaveAttribute("aria-current", "page");
      await expect(page.locator(`.demo-view[data-view-panel="${view}"]`)).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(overflow, `${view} at ${width}px`).toBeLessThanOrEqual(1);
    }
    await page.locator('#appearance-theme').selectOption('dark');
    await page.locator('#appearance-accent').selectOption('purple');
    await page.locator('#appearance-font').selectOption('18');
    await page.locator('#appearance-apply').click();
    await page.locator('.demo-nav[data-view="sale"]').click();
    await page.locator('#focus-product-search').click();
    await expect(page.locator('#product-search-dialog')).toBeVisible();
    const dialogOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(dialogOverflow, `search dialog at ${width}px with enlarged text`).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('#product-search-dialog')).not.toBeVisible();
    await page.screenshot({path:path.join(artifactRoot, `modern-demo-${width}.png`),fullPage:true});
  }
  expect(errors).toEqual([]);
});

test("demo home follows the native Modern command center hierarchy", async ({page}) => {
  await page.setViewportSize({width:1068,height:900});
  await page.goto(origin+'/demo',{waitUntil:'load'});
  await page.locator('.demo-nav[data-view="home"]').click();
  await expect(page.getByRole('heading',{name:'Командний центр магазину',exact:true})).toBeVisible();
  await expect(page.locator('.dashboard-status')).toHaveCount(5);
  await expect(page.locator('.dashboard-kpi')).toHaveCount(11);
  const order=await page.locator('.dashboard-kpi').evaluateAll(nodes=>nodes.map(n=>n.dataset.dashboardMetric));
  expect(order).toEqual(['CashBalance','Revenue','Receipts','Cash','Card','Returns','StockValue','LowStock','NegativeStock','SupplierDebt','FiscalProblems']);
  const boxes=await page.locator('.dashboard-kpi').evaluateAll(nodes=>nodes.map(n=>({top:n.getBoundingClientRect().top,height:n.getBoundingClientRect().height})));
  expect(new Set(boxes.slice(0,4).map(b=>b.top)).size).toBe(1);
  expect(boxes[0].height).toBeLessThan(90);
  const panels=await page.locator('.dashboard-panel').evaluateAll(nodes=>nodes.map(n=>n.dataset.dashboardSection));
  expect(panels).toEqual(['Chart','Attention','LowStockTable','SupplierDebtTable']);
  await expect(page.locator('#dashboard-chart svg')).toHaveAccessibleName('Оплати продажів за 7 днів');
  await expect(page.locator('#dashboard-low-stock tr')).toHaveCount(5);
  const box=await page.locator('#command-center').boundingBox();
  expect(Math.round(box.width)).toBe(842);
  await page.screenshot({path:path.join(artifactRoot,'command-center-native-size.png'),clip:{x:box.x,y:box.y,width:box.width,height:510}});
});

test("features page presents current inventory, FEFO, analytics and director workflows", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/features", {waitUntil:"load"});
    await expect(page.locator("#purchases")).toContainText("Замовлення постачальникам і автопоповнення");
    await expect(page.locator("#stock")).toContainText("Скасовану інвентаризацію можна повернути в чернетку");
    await expect(page.locator("#stock")).toContainText("Кілька локальних складів");
    await expect(page.locator("#stock")).toContainText("До 30 збережених наборів звіту");
    await expect(page.locator("#stock")).toContainText("FEFO");
    await expect(page.locator("#stock")).toContainText("Повернення відновлює саме початкові партії");
    await expect(page.locator("#management")).toContainText("10 розділів");
    await expect(page.locator("#management")).toContainText("Управлінська зарплатня");
    await expect(page.locator("#management")).toContainText("управлінський розрахунок");
    await expect(page.locator("#management")).toContainText("59 тем у 14 категоріях");
    await expect(page.locator("#management")).toContainText("кнопку «Справка»");
    await expect(page.locator("#modules")).toContainText("Вісім робочих модулів для щоденних задач магазину");
    await expect(page.locator("#modules")).toContainText("Партії, строки та FEFO");
    const featureTour = page.locator(".feature-tour");
    await expect(featureTour.locator("figure.tour-shot")).toHaveCount(7);
    await expect(featureTour.locator("img[src='/assets/screenshots/02422/director-payroll/01-ohliad-dyrektora.webp']")).toHaveCount(1);
    await expect(featureTour.locator("a[href='/interfeis#director-v02422']")).toHaveText("Повний директорський сценарій →");
    await expect(featureTour).toContainText("Локальний огляд, динаміка, результати продавців і управлінська зарплатня");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("modules page presents current module capabilities without milestone history", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/modules", {waitUntil:"load"});
    await expect(page.locator(".modules-grid .module-card")).toHaveCount(8);
    await expect(page.locator(".modules-detail .module-section")).toHaveCount(8);
    await expect(page.getByText("8 мають робочий контур")).toBeVisible();
    await expect(page.getByRole("link",{name:"Публічне завантаження"})).toHaveCount(2);
    await expect(page.getByText("7 напрямків продовжують розвиватися")).toHaveCount(0);
    await expect(page.getByText("Опис відповідає поточним можливостям програми")).toBeVisible();
    await expect(page.locator("#advanced-analytics .module-badge")).toHaveText("Робочий сценарій");
    await expect(page.locator("#batch-expiry .module-badge")).toHaveText("Робочий сценарій");
    await expect(page.locator("#batch-expiry")).toContainText("автоматичне створення партій");
    await expect(page.locator("#batch-expiry")).toContainText("FEFO під час продажу");
    await expect(page.locator("#batch-expiry")).toContainText("Повернення відновлює саме початкові партії");
    await expect(page.locator("#batch-expiry")).toContainText("переміщення та списання конкретних партій");
    await expect(page.locator("#promotions-loyalty .module-badge")).toHaveText("Робочий сценарій");
    await expect(page.locator("#multi-location-transfers .module-badge")).toHaveText("Робочий сценарій");
    await expect(page.locator("#director-network")).toContainText("ВЕБКАБІНЕТ І МЕРЕЖЕВИЙ КОНТУР");
    await expect(page.locator("#director-network")).toContainText("директорський workspace працює всередині Windows-програми");
    await expect(page.locator(".modules-hero")).toContainText("МОДУЛЬНИЙ ЦЕНТР");
    await expect(page.locator("#purchase-orders a[href='/avtomatyzatsiya-zakupivel-i-skladu']")).toHaveCount(1);
    await expect(page.locator("#promotions-loyalty a[href='/avtomatyzatsiya-rozdribnoi-torgivli']")).toHaveCount(1);
    await expect(page.locator("#batch-expiry a[href='#batch-registry-tour']")).toHaveCount(1);
    await expect(page.locator("#batch-registry-tour figure.tour-shot")).toHaveCount(7);
    await expect(page.locator("#batch-writeoff-tour figure.tour-shot")).toHaveCount(2);
    await expect(page.locator("#batch-writeoff-tour img[src='/assets/screenshots/02426/writeoff/01-dokument-spysannia.webp']")).toHaveCount(1);
    await expect(page.locator("#batch-writeoff-tour a[href='/oblik-tovariv-u-magazyni#writeoff-tour']")).toHaveCount(1);
    await expect(page.locator("#batch-expiry")).toContainText("Чернетки списання");
    await expect(page.locator("#batch-registry-tour")).toContainText("Сім реальних екранів OutPOSt");
    await expect(page.locator("#batch-registry-tour")).not.toContainText("v0.24.19");
    await expect(page.locator("#batch-registry-tour .tour-note a[href='/oblik-tovariv-u-magazyni']")).toHaveCount(1);
    await expect(page.locator("#labels-printing a[href='/tsinnyky-ta-etyketky']")).toHaveCount(1);
    await expect(page.locator(".feature-tour img[src='/assets/screenshots/02414/labels/01-editor.webp']")).toHaveCount(1);
    await expect(page.locator(".feature-tour img[src='/assets/screenshots/02414/labels/02-library.webp']")).toHaveCount(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("labels page shows real editor and printing boundaries", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/tsinnyky-ta-etyketky", {waitUntil:"load"});
    await expect(page.getByRole("heading",{name:"Цінники та етикетки без зовнішнього дизайнера"})).toBeVisible();
    await expect(page.locator(".feature-tour img[src='/assets/screenshots/02414/labels/01-editor.webp']")).toHaveCount(1);
    await expect(page.locator(".feature-tour img[src='/assets/screenshots/02414/labels/02-library.webp']")).toHaveCount(1);
    await expect(page.locator(".feature-tour img[src='/assets/screenshots/02414/labels/03-purchase-print.webp']")).toHaveCount(1);
    for (const src of [
      "/assets/screenshots/02414/labels/01-editor.webp",
      "/assets/screenshots/02414/labels/02-library.webp",
      "/assets/screenshots/02414/labels/03-purchase-print.webp",
    ]) {
      const stats = await page.evaluate(async src => {
        const response = await fetch(src, {cache:"no-store"});
        if (!response.ok) throw new Error(`image fetch failed: ${response.status} ${src}`);
        const blob = await response.blob();
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 32;
        const ctx = canvas.getContext("2d", {willReadFrequently:true});
        ctx.drawImage(bitmap, 0, 0, 32, 32);
        const data = ctx.getImageData(0, 0, 32, 32).data;
        let min = 255, max = 0;
        const colors = new Set();
        for (let i=0;i<data.length;i+=4) {
          const lum = Math.round((data[i] + data[i+1] + data[i+2]) / 3);
          min = Math.min(min, lum);
          max = Math.max(max, lum);
          colors.add(`${data[i]}:${data[i+1]}:${data[i+2]}`);
        }
        const result = {width:bitmap.width,height:bitmap.height,range:max-min,colors:colors.size,bytes:blob.size};
        bitmap.close();
        return result;
      }, src);
      expect(stats.width).toBeGreaterThanOrEqual(750);
      expect(stats.height).toBeGreaterThanOrEqual(500);
      expect(stats.bytes).toBeGreaterThanOrEqual(18000);
      expect(stats.range).toBeGreaterThanOrEqual(60);
      expect(stats.colors).toBeGreaterThanOrEqual(40);
    }
    await expect(page.locator(".feature-tour")).toContainText("Друк із закупівлі");
    await expect(page.locator("main")).toContainText("Code128");
    await expect(page.locator("main")).toContainText("A4 або рулонний формат");
    await expect(page.locator("main")).toContainText("Друк залежить від фізичного принтера та його драйвера");
    await expect(page.locator("a[href='/modules#labels-printing']")).toHaveCount(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("procurement page explains automatic batches and batch boundaries", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/avtomatyzatsiya-zakupivel-i-skladu", {waitUntil:"load"});
    const section = page.locator("#batch-fefo");
    await expect(section).toHaveCount(1);
    await expect(section).toContainText("04 · ПАРТІЇ ТА FEFO");
    await expect(section).toContainText("Автооблік не вмикається сам");
    await expect(section).toContainText("Прострочені партії не використовуються");
    await expect(section).toContainText("Повернення відновлює саме початкові партії");
    await expect(section).toContainText("Партійна інвентаризація конкретних партій поки не заявляється як завершений сценарій");
    await expect(section).toContainText("59 тем у 14 категоріях");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("multiwarehouse walkthrough shows six real stages with local-database boundaries", async ({page}) => {
  await page.setViewportSize({width:1280,height:900});
  await page.goto(origin + "/avtomatyzatsiya-zakupivel-i-skladu", {waitUntil:"load"});
  const tour = page.locator(".feature-tour.multiwarehouse-single-slider");
  const slider = tour.locator(".live-shot-carousel");
  const figures = slider.locator("figure.tour-shot");
  await expect(figures).toHaveCount(6);
  await expect(slider.locator(".live-shot-dots")).toHaveCount(0);
  await expect(tour.getByText("Від чернетки переміщення до часткового приймання")).toBeVisible();
  await expect(tour.locator(".tour-eyebrow")).toHaveText("РЕАЛЬНИЙ СЦЕНАРІЙ · ПЕРЕМІЩЕННЯ МІЖ СКЛАДАМИ");
  await expect(tour.locator(".tour-note")).toContainText("однієї локальної бази OutPOSt");
  await expect(tour.locator(".tour-note")).toContainText("не є залишком складу-одержувача");
  await expect(tour.locator(".tour-note")).toContainText("не скасовується");
  const heights = [];
  for (let i=0;i<6;i++) {
    if (i) await slider.locator(".live-shot-next").click();
    await expect(figures.nth(i)).toBeVisible();
    await expect(slider.locator(".live-shot-counter")).toHaveText("Крок " + (i + 1) + " із 6");
    const figBox = await figures.nth(i).boundingBox();
    const imageBox = await figures.nth(i).locator("a:has(img)").boundingBox();
    const captionBox = await figures.nth(i).locator("figcaption").boundingBox();
    expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height - 2);
    expect(await figures.nth(i).locator("figcaption").evaluate(el => getComputedStyle(el).textAlign)).toBe("center");
    heights.push(figBox.height);
    const opener = figures.nth(i).locator("a:has(img)");
    expect(await opener.getAttribute("target")).toBeNull();
    await opener.click({position:{x:Math.round(imageBox.width/2),y:Math.round(imageBox.height/2)}});
    const viewer = page.locator("dialog.live-shot-dialog");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("img")).toHaveAttribute("src", new RegExp("/02421/multiwarehouse/"));
    await viewer.locator(".live-shot-dialog-close").click();
    await expect(viewer).toBeHidden();
  }
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(3);
  await expect(slider.locator(".live-shot-next")).toBeDisabled();
});

test("retail automation page reflects FEFO, director and payroll workflows", async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin + "/avtomatyzatsiya-rozdribnoi-torgivli", {waitUntil:"load"});
    const management = page.locator(".scenario-section").filter({hasText:"05 · КЕРУВАННЯ І ПРОДАВЦІ"});
    await expect(management).toHaveCount(1);
    await expect(management).toContainText("10 директорських розділів");
    await expect(management).toContainText("Управлінська зарплатня");
    await expect(management).toContainText("Самовиплата продавцем вимкнена за замовчуванням");
    await expect(management).toContainText("зарплатний блок — управлінський");
    await expect(management).toContainText("59 тем у 14 категоріях");
    await expect(page.locator("main")).toContainText("FEFO-контроль партій");
    await expect(page.locator("main")).toContainText("Прострочені партії не використовуються");
    await expect(page.locator("main")).toContainText("повернення відновлює саме початкові партії продажу");
    await expect(page.locator("main")).toContainText("Автооблік партій");
    await expect(page.locator("main")).toContainText("Не вмикається сам після оновлення");
    await expect(page.locator("main")).not.toContainText("foundation для кількох складів");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test("promotions and loyalty walkthrough shows six real stages with explicit discount boundaries", async ({page}) => {
  await page.setViewportSize({width:1280,height:900});
  await page.goto(origin + "/avtomatyzatsiya-rozdribnoi-torgivli", {waitUntil:"load"});
  const tour = page.locator(".feature-tour.loyalty-single-slider");
  const slider = tour.locator(".live-shot-carousel");
  const figures = slider.locator("figure.tour-shot");
  await expect(figures).toHaveCount(6);
  await expect(slider.locator(".live-shot-dots")).toHaveCount(0);
  await expect(tour.getByRole("heading",{name:"Автоматизація програми лояльності: від акцій до бонусів і статистики",exact:true})).toBeVisible();
  await expect(tour.locator(".tour-eyebrow")).toHaveText("РЕАЛЬНИЙ СЦЕНАРІЙ · АКЦІЇ ТА ЛОЯЛЬНІСТЬ");
  await expect(tour.locator(".tour-note")).toContainText("бонуси в OutPOSt — це знижка");
  await expect(tour.locator(".tour-note")).toContainText("вони не складаються");
  await expect(tour.locator(".tour-note")).toContainText("«2+1»");
  const heights = [];
  for (let i=0;i<6;i++) {
    if (i) await slider.locator(".live-shot-next").click();
    await expect(figures.nth(i)).toBeVisible();
    await expect(slider.locator(".live-shot-counter")).toHaveText("Крок " + (i + 1) + " із 6");
    const figBox = await figures.nth(i).boundingBox();
    const imageBox = await figures.nth(i).locator("a:has(img)").boundingBox();
    const captionBox = await figures.nth(i).locator("figcaption").boundingBox();
    expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height - 2);
    expect(await figures.nth(i).locator("figcaption").evaluate(el => getComputedStyle(el).textAlign)).toBe("center");
    heights.push(figBox.height);
    const opener = figures.nth(i).locator("a:has(img)");
    expect(await opener.getAttribute("target")).toBeNull();
    await opener.click({position:{x:Math.round(imageBox.width/2),y:Math.round(imageBox.height/2)}});
    const viewer = page.locator("dialog.live-shot-dialog");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("img")).toHaveAttribute("src", new RegExp("/02420/loyalty/"));
    await viewer.locator(".live-shot-dialog-close").click();
    await expect(viewer).toBeHidden();
  }
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(3);
  await expect(slider.locator(".live-shot-next")).toBeDisabled();
});

test("Windows POS sale walkthrough uses finalized single-stage template across all six real screenshots", async ({page}) => {
  await page.setViewportSize({width:1280,height:900});
  await page.goto(origin + "/programa-dlya-kasy-windows", {waitUntil:"load"});
  const tour = page.locator(".feature-tour.single-shot-slider");
  const slider = tour.locator(".live-shot-carousel");
  const figures = slider.locator("figure.tour-shot");
  await expect(figures).toHaveCount(6);
  await expect(slider.locator(".live-shot-dots")).toHaveCount(0);
  await expect(tour.getByText("Як відбувається продаж")).toBeVisible();
  const related = page.locator(".scenario-related");
  const belowCoreContent = await tour.evaluate((el) => el.getBoundingClientRect().top > document.querySelector(".scenario-section.dark").getBoundingClientRect().top);
  expect(belowCoreContent).toBeTruthy();
  await expect(related).toBeVisible();
  const overlay = slider.locator(".live-shot-controls");
  expect(await overlay.evaluate(el => getComputedStyle(el).position)).toBe("absolute");
  const heights = [];
  for (let i=0;i<6;i++) {
    if (i) await slider.locator(".live-shot-next").click();
    await expect(figures.nth(i)).toBeVisible();
    await expect(slider.locator(".live-shot-counter")).toHaveText("Крок " + (i + 1) + " із 6");
    const figBox = await figures.nth(i).boundingBox();
    const imageBox = await figures.nth(i).locator("a:has(img)").boundingBox();
    const captionBox = await figures.nth(i).locator("figcaption").boundingBox();
    expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height - 2);
    const centered = await figures.nth(i).locator("figcaption").evaluate(el => getComputedStyle(el).textAlign);
    expect(centered).toBe("center");
    heights.push(figBox.height);
    const opener = figures.nth(i).locator("a:has(img)");
    expect(await opener.getAttribute("target")).toBeNull();
    await opener.click({position:{x:Math.round(imageBox.width/2),y:Math.round(imageBox.height/2)}});
    const viewer = page.locator("dialog.live-shot-dialog");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("img")).toHaveAttribute("src", new RegExp("/02412/pos-sale/"));
    await viewer.locator(".live-shot-dialog-close").click();
    await expect(viewer).toBeHidden();
  }
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(3);
  await expect(slider.locator(".live-shot-next")).toBeDisabled();
});

test("debt walkthrough has seven compact bottom-positioned slides, overlaid arrows and every photo opens in-page", async ({page}) => {
  await page.setViewportSize({width:1280,height:900});
  await page.goto(origin + "/prodazh-v-borg", {waitUntil:"load"});
  const tour = page.locator(".feature-tour.debt-single-slider");
  const slider = tour.locator(".live-shot-carousel");
  const figures = slider.locator("figure.debt-story-item");
  await expect(figures).toHaveCount(7);
  await expect(slider.locator(".live-shot-dots")).toHaveCount(0);
  await expect(tour.locator(".debt-story-zoom")).toHaveCount(0);
  const below = await tour.evaluate(el => el.getBoundingClientRect().top > document.querySelector(".scenario-related").getBoundingClientRect().top);
  expect(below).toBeTruthy();
  const overlay = slider.locator(".live-shot-controls");
  expect(await overlay.evaluate(el => getComputedStyle(el).position)).toBe("absolute");
  const heights = [];
  for (let i=0;i<7;i++) {
    if (i) await slider.locator(".live-shot-next").click();
    await expect(figures.nth(i)).toBeVisible();
    await expect(slider.locator(".live-shot-counter")).toHaveText("Крок " + (i+1) + " із 7");
    const figBox = await figures.nth(i).boundingBox();
    const imageBox = await figures.nth(i).locator(".debt-story-image").boundingBox();
    const captionBox = await figures.nth(i).locator(".debt-story-copy").boundingBox();
    expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height - 2);
    heights.push(figBox.height);
    const opener = figures.nth(i).locator(".debt-story-image");
    await opener.click({position:{x:Math.round(imageBox.width/2),y:Math.round(imageBox.height/2)}});
    const viewer = page.locator("dialog.live-shot-dialog");
    await expect(viewer).toBeVisible();
    const toolbarBox = await viewer.locator(".live-shot-dialog-toolbar").boundingBox();
    const titleBox = await viewer.locator(".live-shot-dialog-title").boundingBox();
    expect(Math.abs((toolbarBox.x + toolbarBox.width / 2) - (titleBox.x + titleBox.width / 2))).toBeLessThanOrEqual(2);
    await expect(viewer.locator("img")).toHaveAttribute("src", new RegExp("/0?2410/debt-sale/"));
    await viewer.locator(".live-shot-dialog-close").click();
    await expect(viewer).toBeHidden();
  }
  expect(Math.max(...heights)-Math.min(...heights)).toBeLessThanOrEqual(3);
  await expect(slider.locator(".live-shot-next")).toBeDisabled();
  await slider.locator(".live-shot-prev").click();
  await expect(slider.locator(".live-shot-counter")).toHaveText("Крок 6 із 7");
});

test("migrated batch and payroll tours keep all steps, intrinsic dimensions and keyboard isolation", async ({page}) => {
  test.setTimeout(120000);
  const cases = [
    {path:"/modules",selector:"#batch-registry-tour",count:7,prefix:"/assets/screenshots/02419/batch-expiry/"},
    {path:"/avtomatyzatsiya-magazynu",selector:"#director-payroll-tour",count:8,prefix:"/assets/screenshots/02422/director-payroll/"},
  ];
  for (const width of [1280,390,360]) {
    await page.setViewportSize({width,height:900});
    for (const item of cases) {
      await page.goto(origin + item.path, {waitUntil:"load"});
      const ids = await page.locator("[id]").evaluateAll(nodes => nodes.map(n=>n.id));
      expect(new Set(ids).size, "duplicate page IDs").toBe(ids.length);
      const tour = page.locator(item.selector);
      const carousel = tour.locator(".live-shot-carousel");
      const figures = carousel.locator("figure.tour-shot");
      await expect(figures).toHaveCount(item.count);
      await expect(carousel.locator(".live-shot-prev")).toBeDisabled();
      const sources = await figures.locator("img").evaluateAll(nodes => nodes.map(n=>n.getAttribute("src")));
      expect(new Set(sources).size).toBe(item.count);
      expect(sources.every(src=>src.startsWith(item.prefix))).toBe(true);
      const heights = [];
      for (let i=0;i<item.count;i++) {
        if (i) {await carousel.focus();await page.keyboard.press("ArrowRight");}
        const figure = figures.nth(i);
        await expect(figure).toBeVisible();
        await expect(carousel.locator(".live-shot-counter")).toHaveText(`Крок ${i+1} із ${item.count}`);
        const opener = figure.locator("a:has(img)");
        await opener.scrollIntoViewIfNeeded();
        const img = opener.locator("img");
        await expect(img).toHaveJSProperty("complete",true);
        const dimensions = await img.evaluate(n=>({actual:[n.naturalWidth,n.naturalHeight],declared:[Number(n.getAttribute("width")),Number(n.getAttribute("height"))],alt:n.getAttribute("alt")}));
        expect(dimensions.actual[0]).toBeGreaterThan(0);
        expect(dimensions.declared).toEqual(dimensions.actual);
        expect(dimensions.alt?.trim()).toBeTruthy();
        const caption = figure.locator("figcaption");
        const captionSize = await caption.evaluate(n=>({scroll:n.scrollHeight,client:n.clientHeight}));
        expect(captionSize.scroll, `${item.path} ${width}px step${i+1}: clipped caption`).toBeLessThanOrEqual(captionSize.client+1);
        const figureBox = await figure.boundingBox();
        const imageBox = await opener.boundingBox();
        const captionBox = await caption.boundingBox();
        expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y+imageBox.height-2);
        heights.push(figureBox.height);
        if (i===0 && width!==360) await page.screenshot({path:path.join(artifactRoot,`migrated-${slugFor(item.path)}-${width}.png`),fullPage:false});
        await opener.focus();
        await page.keyboard.press("Enter");
        const viewer = page.locator("dialog.live-shot-dialog");
        await expect(viewer).toBeVisible();
        await expect(viewer.locator("img")).toHaveAttribute("src",sources[i]);
        await expect(viewer.locator(".live-shot-dialog-count")).toHaveText(`${i+1} / ${item.count}`);
        if (i===0 && width===1280) await page.screenshot({path:path.join(artifactRoot,`migrated-${slugFor(item.path)}-viewer.png`),fullPage:false});
        await page.keyboard.press("ArrowRight");
        await expect(viewer.locator("img")).toHaveAttribute("src",sources[(i+1)%item.count]);
        await page.keyboard.press("ArrowLeft");
        await expect(viewer.locator("img")).toHaveAttribute("src",sources[i]);
        await viewer.evaluate(node=>{node.dataset.qaClosed="0";node.addEventListener("close",()=>{node.dataset.qaClosed="1";},{once:true});});
        await page.keyboard.press("Escape");
        await expect(viewer).toHaveAttribute("data-qa-closed","1");
        await expect(viewer).toBeHidden();
        await expect(opener).toBeFocused();
      }
      expect(Math.max(...heights)-Math.min(...heights)).toBeLessThanOrEqual(3);
      await expect(carousel.locator(".live-shot-next")).toBeDisabled();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
    }
    await page.goto(origin+"/features",{waitUntil:"load"});
    const carousel = page.locator(".feature-tour .live-shot-carousel");
    for(let i=0;i<6;i++){await carousel.focus();await page.keyboard.press("ArrowRight");}
    const last = carousel.locator("figure.tour-shot").nth(6);
    await expect(last).toBeVisible();
    await expect(last.getByRole("link",{name:"Повний директорський сценарій →"})).toHaveAttribute("href","/interfeis#director-v02422");
    const target = page.locator("#director-v02422");
    await last.getByRole("link",{name:"Повний директорський сценарій →"}).click();
    await expect(page).toHaveURL(origin+"/interfeis#director-v02422");
    await expect(target).toBeVisible();
  }
});

test("remaining migrated galleries load every image and keep separate debt flows", async ({page}) => {
  test.setTimeout(120000);
  const cases = [
    {path:"/programa-dlya-fop",selector:".feature-tour.single-shot-slider",count:5},
    {path:"/programa-dlya-nevelykogo-magazynu",selector:".feature-tour.single-shot-slider",count:6},
    {path:"/offline-programa-dlya-magazynu",selector:".feature-tour.single-shot-slider",count:5},
    {path:"/support",selector:".feature-tour.single-shot-slider",count:1,asset:"/assets/screenshots/02410/help/01-help-window.webp"},
    {path:"/prodazh-v-borg",selector:".feature-tour.single-shot-slider",count:1,asset:"/assets/screenshots/02410/debt-sale/08-underpayment-to-debt.webp"},
  ];
  for(const width of [1280,390,360]) {
    await page.setViewportSize({width,height:900});
    for(const item of cases) {
      await page.goto(origin+item.path,{waitUntil:"load"});
      const tour=page.locator(item.selector);
      const carousel=tour.locator(".live-shot-carousel");
      const figures=tour.locator("figure.tour-shot");
      await expect(figures).toHaveCount(item.count);
      const ids=await page.locator("[id]").evaluateAll(nodes=>nodes.map(n=>n.id));
      expect(new Set(ids).size).toBe(ids.length);
      if(item.path==="/prodazh-v-borg") {
        await expect(page.locator(".debt-single-slider figure.debt-story-item")).toHaveCount(7);
        await expect(tour).toContainText("25,40 грн");
      }
      if(item.path==="/support") {
        await expect(tour).toContainText("реальний екран довідки OutPOSt з демонстраційної бази");
        await expect(tour).not.toContainText("0.24.10");
        await expect(page.locator('link[rel="stylesheet"][href="/assets/feature-tour-v1.css"]')).toHaveCount(1);
      }
      for(let i=0;i<item.count;i++) {
        if(i) await carousel.locator(".live-shot-next").click();
        const figure=figures.nth(i);
        await expect(figure).toBeVisible();
        const opener=figure.locator("a:has(img)");
        await opener.scrollIntoViewIfNeeded();
        const img=opener.locator("img");
        await expect(img).toHaveJSProperty("complete",true);
        const dims=await img.evaluate(n=>({actual:[n.naturalWidth,n.naturalHeight],declared:[Number(n.getAttribute("width")),Number(n.getAttribute("height"))]}));
        expect(dims.actual[0]).toBeGreaterThan(0);
        expect(dims.declared).toEqual(dims.actual);
        expect(await img.evaluate(n=>getComputedStyle(n).objectFit)).toBe("contain");
        const source=await img.getAttribute("src");
        if(item.asset) expect(source).toBe(item.asset);
        const caption=await figure.locator("figcaption").evaluate(n=>({scroll:n.scrollHeight,client:n.clientHeight}));
        expect(caption.scroll).toBeLessThanOrEqual(caption.client+1);
        await opener.focus();await page.keyboard.press("Enter");
        const viewer=page.locator("dialog.live-shot-dialog");
        await expect(viewer).toBeVisible();
        await expect(viewer.locator("img")).toHaveAttribute("src",source);
        await expect(viewer.locator(".live-shot-dialog-count")).toHaveText(`${i+1} / ${item.count}`);
        await page.keyboard.press("Escape");
        await expect(viewer).toBeHidden();
        await expect(opener).toBeFocused();
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
      if(item.asset&&width!==360) await tour.screenshot({path:path.join(artifactRoot,`remaining-${slugFor(item.path)}-${width}.png`)});
    }
  }
});

test("screenshot viewer keeps its headline centered at mobile width", async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin + "/prodazh-v-borg", {waitUntil:"load"});
  const opener = page.locator(".debt-single-slider .debt-story-item").first().locator(".debt-story-image");
  await opener.click();
  const viewer = page.locator("dialog.live-shot-dialog");
  await expect(viewer).toBeVisible();
  const toolbarBox = await viewer.locator(".live-shot-dialog-toolbar").boundingBox();
  const titleBox = await viewer.locator(".live-shot-dialog-title").boundingBox();
  expect(Math.abs((toolbarBox.x + toolbarBox.width / 2) - (titleBox.x + titleBox.width / 2))).toBeLessThanOrEqual(2);
  await viewer.locator(".live-shot-modal-next").click();
  await expect(viewer.locator(".live-shot-dialog-count")).toHaveText("2 / 7");
  const newTitle = await viewer.locator(".live-shot-dialog-title").boundingBox();
  expect(Math.abs((toolbarBox.x + toolbarBox.width / 2) - (newTitle.x + newTitle.width / 2))).toBeLessThanOrEqual(2);
  await viewer.locator(".live-shot-dialog-close").click();
  await expect(viewer).toBeHidden();
});


test("desktop-only home panorama is not transferred on mobile", async ({browser}) => {
  for (const {width,shouldFetch} of [{width:390,shouldFetch:false},{width:1440,shouldFetch:true}]) {
    const page = await browser.newPage({viewport:{width,height:900}});
    const panoramaRequests = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/assets/hero-approved-panorama-v1.webp") {
        panoramaRequests.push(request.url());
      }
    });
    try {
      await page.goto(origin + "/", {waitUntil:"networkidle"});
      const panorama = page.locator(".hero-approved-bg");
      if (shouldFetch) {
        await expect(panorama).toBeVisible();
        await expect(panorama).toHaveCSS("background-image", /hero-approved-panorama-v1\.webp/);
        expect(panoramaRequests.length).toBeGreaterThan(0);
      } else {
        await expect(panorama).toBeHidden();
        expect(panoramaRequests).toEqual([]);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    } finally {
      await page.close();
    }
  }
});

test("MINI-T400 first-screen device image is not lazy loaded", async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin + "/mini-t400", {waitUntil:"load"});
  const device = page.locator("img.hardware-device");
  await expect(device).toHaveAttribute("loading", "eager");
  await expect(device).toHaveAttribute("fetchpriority", "high");
  await expect(device).toBeVisible();
});

test("homepage landmark order and label-workflow links stay accessible", async ({page}) => {
  await page.goto(origin + "/", {waitUntil:"load"});
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.locator("main .seo-depth-section")).toHaveCount(1);
  await expect(page.locator("main footer")).toHaveCount(0);
  await expect(page.locator("body > footer.footer")).toHaveCount(1);
  await expect(page.locator('.scenario-more a[href="/tsinnyky-ta-etyketky"]')).toHaveCount(1);
  await page.goto(origin + "/oblik-tovariv-u-magazyni", {waitUntil:"load"});
  await expect(page.locator('main a[href="/tsinnyky-ta-etyketky"]')).toHaveCount(1);
  await page.goto(origin + "/avtomatyzatsiya-zakupivel-i-skladu", {waitUntil:"load"});
  await expect(page.locator('main a[href="/tsinnyky-ta-etyketky"]')).toHaveCount(1);
  await page.goto(origin + "/programa-dlya-fop", {waitUntil:"load"});
  await expect(page.locator('main a[href="/buhgalterska-programa-dlya-fop"]')).toHaveCount(1);
  await page.goto(origin + "/oblik-tovariv-u-magazyni", {waitUntil:"load"});
  await expect(page.locator('main a[href="/buhgalterskyi-oblik-dlya-magazynu"]')).toHaveCount(1);
  await page.goto(origin + "/prro", {waitUntil:"load"});
  await expect(page.locator('main a[href="/prro-checkbox"]')).toHaveCount(1);
});


test("feature cards deep-link to the existing inventory and loyalty screenshot tours", async ({page}) => {
  const cases = [
    {href:"/oblik-tovariv-u-magazyni#inventory-tour",anchor:"#inventory-tour",count:5},
    {href:"/avtomatyzatsiya-rozdribnoi-torgivli#loyalty-tour",anchor:"#loyalty-tour",count:6},
  ];
  for (const item of cases) {
    await page.goto(origin + "/features", {waitUntil:"load"});
    const link = page.locator('main a[href="' + item.href + '"]:not(#feature-learning a)');
    await expect(link).toHaveCount(1);
    await link.click();
    await expect(page).toHaveURL(origin + item.href);
    await expect(page.locator(item.anchor + " figure.tour-shot")).toHaveCount(item.count);
    await expect(page.locator(item.anchor + " img[src^='/assets/screenshots/']")).toHaveCount(item.count);
  }
});


test("public Ukrainian controls preserve readable text on mobile", async ({page}) => {
  await page.route("**/api/telegram/health", route => route.fulfill({json:{enabled:true}}));
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin + "/download", {waitUntil:"load"});
  const details = page.locator('[data-download-product="lite"] details.download-card-details');
  const summary = details.locator("summary");
  const label = summary.locator(".disclosure-label");
  await expect(label).toHaveText("Розгорнути");
  await summary.click();
  await expect(label).toHaveText("Згорнути");
  await summary.click();
  await expect(label).toHaveText("Розгорнути");
  await expect(page.locator("[data-telegram-contact]")).toHaveAttribute("aria-label","Написати в Telegram — підтримка OutPOSt");

  const trigger = page.locator("[data-outpost-footer-question]");
  await trigger.click();
  const dialog = page.locator("#outpost-public-question-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading",{name:"Написати в OutPOSt"})).toBeVisible();
  await expect(dialog.getByRole("textbox",{name:"Ім’я"})).toBeVisible();
  await expect(dialog.getByRole("textbox",{name:"Тема"})).toBeVisible();
  await expect(dialog.getByRole("textbox",{name:"Повідомлення"})).toBeVisible();
  await expect(dialog.getByRole("button",{name:"Надіслати"})).toBeVisible();
  await dialog.getByRole("button",{name:"Скасувати"}).click();
  await expect(dialog).toBeHidden();
});


test("mobile payload diagnostic produces cold local Chromium resource measurements", async () => {
  test.setTimeout(180000);
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { stdout } = await promisify(execFile)(process.execPath,
    [path.join(repoRoot, "scripts/audit_mobile_payload.mjs")],
    {cwd:repoRoot,timeout:150000,maxBuffer:4*1024*1024});
  const report = JSON.parse(stdout);
  expect(report.mode).toBe("local-static");
  expect(report.results).toHaveLength(12);
  for (const sample of report.results) {
    expect(sample.error, sample.route).toBeUndefined();
    expect(sample.byType.document.decodedBodyBytes).toBeGreaterThan(0);
    expect(sample.byType.css.decodedBodyBytes).toBeGreaterThan(0);
    expect(sample.byType.js.decodedBodyBytes).toBeGreaterThan(0);
    expect(sample.horizontalOverflow).toBeLessThanOrEqual(2);
    const transferBytes = Object.values(sample.byType).reduce((n,r)=>n+r.transferBytes,0);
    console.log("MOBILE_PAYLOAD_SAMPLE "+JSON.stringify({
      route:sample.route,width:sample.viewport.width,transferBytes,
      byType:sample.byType,loadMs:sample.loadMs,overflow:sample.horizontalOverflow
    }));
  }
  const interfaceMobile = report.results.find(r=>r.route==="/interfeis" && r.viewport.width===390);
  const interfaceDesktop = report.results.find(r=>r.route==="/interfeis" && r.viewport.width===1440);
  for (const sample of [interfaceMobile,interfaceDesktop]) {
    const image = sample.byType.image ?? {requests:0,transferBytes:0};
    expect(image.requests).toBeLessThan(19);
    expect(image.transferBytes).toBeLessThan(632128);
  }
  const mobile = report.results.find(r=>r.route==="/" && r.viewport.width===390);
  const desktop = report.results.find(r=>r.route==="/" && r.viewport.width===1440);
  const panorama = "/assets/hero-approved-panorama-v1.webp";
  expect(mobile.resources.some(r=>r.path===panorama)).toBe(false);
  expect(desktop.resources.some(r=>r.path===panorama)).toBe(true);
  await fs.promises.writeFile(path.join(artifactRoot,"mobile-payload-local.json"),JSON.stringify(report,null,2));
});


test("CSS coverage diagnostic reports initial-render usage without changing styles", async () => {
  test.setTimeout(180000);
  const {execFile} = await import("node:child_process");
  const {promisify} = await import("node:util");
  const {stdout} = await promisify(execFile)(process.execPath,
    [path.join(repoRoot,"scripts/audit_mobile_payload.mjs"),"--css-coverage"],
    {cwd:repoRoot,timeout:150000,maxBuffer:4*1024*1024});
  const report = JSON.parse(stdout);
  expect(report.cssCoverageEnabled).toBe(true);
  expect(report.results).toHaveLength(12);
  for (const sample of report.results) {
    expect(sample.error, sample.route).toBeUndefined();
    const expectedShared = sample.route==="/interfeis"?"/assets/interface-scope-v1.css":sample.route==="/modules"?"/assets/inventory-modules-scope-v1.css":"/assets/site.css";
    const shared = sample.cssCoverage.find(r=>r.path===expectedShared);
    expect(sample.cssCoverage.filter(r=>["/assets/site.css","/assets/site-modern-scope.css","/assets/interface-scope-v1.css","/assets/inventory-modules-scope-v1.css"].includes(r.path)).map(r=>r.path)).toEqual([expectedShared]);
    expect(shared, sample.route).toBeDefined();
    expect(shared.usedBytes).toBeGreaterThan(0);
    expect(shared.usedBytes).toBeLessThanOrEqual(shared.totalBytes);
    for (const sheet of sample.cssCoverage) {
      expect(sheet.usedBytes).toBeGreaterThanOrEqual(0);
      expect(sheet.usedBytes).toBeLessThanOrEqual(sheet.totalBytes);
    }
    console.log("CSS_COVERAGE_SAMPLE "+JSON.stringify({
      route:sample.route,width:sample.viewport.width,sheets:sample.cssCoverage
    }));
  }
  await fs.promises.writeFile(path.join(artifactRoot,"css-coverage-local.json"),
    JSON.stringify(report,null,2));
});


// A deliberately conservative experiment; the production stylesheet remains untouched.
// Compare the actual cascade after removing exclusively legacy-class-scoped rules.
test("legacy CSS candidate rules preserve interface and modules rendered styles", async ({browser}) => {
  test.setTimeout(240000);
  for (const width of [320,390,1440]) {
    const context = await browser.newContext({viewport:{width,height:900},reducedMotion:"reduce"});
    const page = await context.newPage();
    // Serve the unpruned baseline at the interface stylesheet URL only for this diagnostic.
    for(const cssPath of ["/assets/interface-scope-v1.css","/assets/inventory-modules-scope-v1.css"]) await page.route(origin+cssPath,r=>r.fulfill({status:200,contentType:"text/css; charset=utf-8",body:fs.readFileSync(path.join(siteRoot,"assets/site.css"),"utf8")}));
    for (const route of ["/interfeis","/modules"]) {
      const scenarios = ["initial","navigation",route==="/interfeis"?"gallery":"disclosure"];
      for (const scenario of scenarios) {
        await page.goto(origin+route,{waitUntil:"load"});
        if (scenario==="navigation") {
          if (width<=390) {
            await page.locator("[data-nav-toggle]").click();
            await expect(page.locator("[data-nav-toggle]")).toHaveAttribute("aria-expanded","true");
          } else {
            await page.locator("[data-nav-more]").hover();
            await expect(page.locator(".nav-more-menu")).toBeVisible();
          }
        } else if (scenario==="gallery") {
          await page.locator("a[data-tour-gallery]").first().click();
          await expect(page.locator("[data-tour-lightbox]")).toBeVisible();
          await expect(page.locator("[data-tour-thumbs] button")).toHaveCount(18);
        } else if (scenario==="disclosure") {
          const disclosure = page.locator("main details > summary").first();
          if (await disclosure.count()) {
            if (!(await disclosure.evaluate(e=>e.parentElement.open))) await disclosure.click();
            await expect(disclosure.locator("..")).toHaveAttribute("open","");
          } else {
            // Modules may use only static cards; exercise the bottom of the page.
            await page.locator("footer").scrollIntoViewIfNeeded();
          }
        }
        await page.evaluate(()=>document.fonts.ready);
        const result = await page.evaluate(() => {
          const sharedPath=location.pathname==="/interfeis"?"/assets/interface-scope-v1.css":"/assets/inventory-modules-scope-v1.css";
          const sheet = [...document.styleSheets].find(s=>s.href && new URL(s.href).pathname===sharedPath);
          if (!sheet) throw Error("shared stylesheet missing");
          const legacy = /^(?:body)?\.(?:design-v16|veteran-v16|design-v17)(?=[\s.:[>#~+]|$)/;
          if(document.querySelector(".design-v16,.veteran-v16,.design-v17"))
            throw Error("legacy class is present in live DOM");
          const elements = [...document.querySelectorAll("body,body *")];
          // Compare every computed CSS property of every element and generated pseudo-element.
          const snap = () => elements.map(el=>{
            const styles = [null,"::before","::after"].map(pseudo=>{
              const c = getComputedStyle(el,pseudo);
              return Array.from(c,k=>c.getPropertyValue(k));
            });
            const r=el.getBoundingClientRect();
            return {styles,rect:[r.x,r.y,r.width,r.height]};
          });
          const before = snap();
          let removed=0,cssomBytes=0;
          function prune(container) {
            for(let i=container.cssRules.length-1;i>=0;i--){
              const rule=container.cssRules[i];
              if(rule.type===CSSRule.MEDIA_RULE) prune(rule);
              else if(rule.type===CSSRule.STYLE_RULE && rule.selectorText.split(",").every(s=>legacy.test(s.trim()))){
                cssomBytes+=new TextEncoder().encode(rule.cssText).length;
                container.deleteRule(i);
                removed++;
              }
            }
          }
          prune(sheet);
          const after=snap();
          const mismatches=[];
          for(let i=0;i<elements.length;i++){
            if(JSON.stringify(before[i])!==JSON.stringify(after[i])){
              mismatches.push({tag:elements[i].tagName,id:elements[i].id,className:elements[i].getAttribute("class")});
              if(mismatches.length>=10)break;
            }
          }
          const overflowing=elements.filter(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.right>innerWidth+2;}).slice(0,12).map(el=>({tag:el.tagName,className:el.getAttribute("class"),right:Math.round(el.getBoundingClientRect().right)}));
          return {removed,cssomBytes,elements:elements.length,mismatches,overflow:document.documentElement.scrollWidth-innerWidth,overflowing};
        });
        expect(result.removed).toBeGreaterThan(0);
        expect(result.mismatches,route+" "+width+" "+scenario).toEqual([]);
        console.log("LEGACY_CSS_PARITY "+JSON.stringify({route,width,scenario,...result}));
        expect(result.overflow,route+" "+width+" "+scenario+" "+JSON.stringify(result.overflowing)).toBeLessThanOrEqual(2);
      }
    }
    await context.close();
  }
});


test("generated scoped CSS exactly matches browser-pruned CSSOM and reports compressed cost", async ({browser}) => {
  const {buildScopedCss,expectedScopedCss}=await import("./generate_scoped_css.mjs");
  const {gzipSync,brotliCompressSync}=await import("node:zlib");
  const {createHash}=await import("node:crypto");
  const original=fs.readFileSync(path.join(siteRoot,"assets/site.css"),"utf8");
  const generated=expectedScopedCss(original);
  expect(generated).toEqual(expectedScopedCss(original));
  expect(fs.readFileSync(path.join(siteRoot,"assets/site-modern-scope.css"),"utf8")).toBe(generated.css);
  expect(generated.css).toContain(createHash("sha256").update(original,"utf8").digest("hex"));
  expect(generated.removed).toBeGreaterThan(0);
  // Mixed selector groups must never be removed; preserve unknown at-rules and quoted braces.
  const fixture='.design-v16 .old{color:red} .design-v17 .old,.current{color:blue} @media(max-width:600px){body.veteran-v16 .old{color:green}.current::before{content:"}";}}';
  expect(buildScopedCss(fixture)).toEqual({css:' .design-v17 .old,.current{color:blue} @media(max-width:600px){.current::before{content:"}";}}',removed:2});
  expect(()=>buildScopedCss(".design-v16{color:red")).toThrow();
  const context=await browser.newContext({viewport:{width:390,height:900}});
  const page=await context.newPage();
  // Verify the retained legacy-pruned baseline independently of the new route layer.
  await page.route(origin+"/assets/interface-scope-v1.css",r=>r.fulfill({status:200,contentType:"text/css; charset=utf-8",body:generated.css}));
  await page.goto(origin+"/interfeis",{waitUntil:"load"});
  const parsed=await page.evaluate(original=>{
    const generatedSheet=[...document.styleSheets].find(s=>s.href && new URL(s.href).pathname==="/assets/interface-scope-v1.css");
    if(!generatedSheet)throw Error("deployed scoped stylesheet missing");
    if([...document.styleSheets].some(s=>s.href&&new URL(s.href).pathname==="/assets/site.css"))throw Error("duplicate full stylesheet");
    const shared=new CSSStyleSheet();
    shared.replaceSync(original);
    const legacy=/^(?:body)?\.(?:design-v16|veteran-v16|design-v17)(?=[\s.:[>#~+]|$)/;
    let removed=0;
    function prune(container){
      for(let i=container.cssRules.length-1;i>=0;i--){
        const rule=container.cssRules[i];
        if(rule.type===CSSRule.MEDIA_RULE)prune(rule);
        else if(rule.type===CSSRule.STYLE_RULE && rule.selectorText.split(",").every(s=>legacy.test(s.trim()))){
          container.deleteRule(i);
          removed++;
        }
      }
    }
    prune(shared);
    const expected=[...shared.cssRules].map(r=>r.cssText);
    const actual=[...generatedSheet.cssRules].map(r=>r.cssText);
    return {removed,equal:JSON.stringify(expected)===JSON.stringify(actual),expectedRules:expected.length,actualRules:actual.length};
  },original);
  await context.close();
  expect(parsed.removed).toBe(generated.removed);
  expect(parsed.equal).toBe(true);
  fs.writeFileSync(path.join(artifactRoot,"scoped-css-prototype.css"),generated.css,"utf8");
  const sizes=value=>({raw:Buffer.byteLength(value),gzip:gzipSync(value).length,brotli:brotliCompressSync(value).length});
  console.log("SCOPED_CSS_GENERATION "+JSON.stringify({removed:generated.removed,original:sizes(original),generated:sizes(generated.css),...parsed}));
});


// Read-only A/B diagnostic: never modify public HTML until the evidence supports it.
test("procurement first screenshot eager versus lazy resource diagnostic", async ({browser}) => {
  test.setTimeout(90000);
  const route = "/avtomatyzatsiya-zakupivel-i-skladu";
  const imagePath = "/assets/screenshots/02418/purchasing/01-plan-popovnennia.webp";
  const source = fs.readFileSync(path.join(siteRoot,route.slice(1)+".html"),"utf8");
  const original = '<img src="'+imagePath+'"';
  const tags = [...source.matchAll(/<img\b[^>]*>/g)].map(m=>m[0]).filter(t=>t.startsWith(original));
  expect(tags).toHaveLength(1);
  expect(tags[0]).toContain('loading="lazy"');
  const eagerTag = tags[0].replace('loading="lazy"','loading="eager"');
  const report = [];
  for (const viewport of [{width:390,height:844},{width:1440,height:900}]) {
    for (const mode of ["eager","lazy"]) {
      const context = await browser.newContext({viewport,reducedMotion:"reduce"});
      try {
        const page = await context.newPage();
        const requests = [];
        page.on("request",r=>{
          if(r.resourceType()==="image" && new URL(r.url()).pathname===imagePath) requests.push(r.url());
        });
        // Both arms use identical route interception (Playwright disables cache);
        // only one loading attribute differs. No network throttling or field CWV claims.
        await page.route(origin+route,async r=>{
          await r.fulfill({status:200,contentType:"text/html; charset=utf-8",
            body:mode==="eager"?source.replace(tags[0],eagerTag):source});
        });
        await page.goto(origin+route,{waitUntil:"load"});
        const image = page.locator('img[src="'+imagePath+'"]');
        await expect(image).toHaveCount(1);
        const before = await image.evaluate(el=>{
          const box=el.getBoundingClientRect();
          return {top:Math.round(box.top),height:Math.round(box.height),viewport:innerHeight,
            complete:el.complete,naturalWidth:el.naturalWidth,
            resource:performance.getEntriesByName(el.src).map(r=>({startMs:Math.round(r.startTime),
              responseEndMs:Math.round(r.responseEnd),transferBytes:r.transferSize,
              encodedBytes:r.encodedBodySize}))};
        });
        const requestedBeforeScroll=requests.length;
        await image.scrollIntoViewIfNeeded();
        await expect.poll(()=>image.evaluate(el=>el.complete&&el.naturalWidth>0)).toBe(true);
        await image.evaluate(el=>el.decode());
        await expect(image).toBeVisible();
        const after = await image.evaluate(el=>({naturalWidth:el.naturalWidth,naturalHeight:el.naturalHeight,
          resource:performance.getEntriesByName(el.src).map(r=>({startMs:Math.round(r.startTime),
            responseEndMs:Math.round(r.responseEnd),transferBytes:r.transferSize,
            encodedBytes:r.encodedBodySize}))}));
        const sample={viewport,mode,before,requestedBeforeScroll,after,totalRequests:requests.length};
        report.push(sample);
        console.log("PROCUREMENT_IMAGE_AB "+JSON.stringify(sample));
      } finally {await context.close();}
    }
  }
  expect(report).toHaveLength(4);
  for (const width of [390,1440]) {
    const pair=report.filter(r=>r.viewport.width===width);
    expect(pair[0].after.naturalWidth).toBe(pair[1].after.naturalWidth);
    expect(pair[0].after.naturalHeight).toBe(pair[1].after.naturalHeight);
  }
  await fs.promises.writeFile(path.join(artifactRoot,"procurement-image-ab.json"),JSON.stringify(report,null,2));
});


test("procurement lazy screenshot preserves native image access without JavaScript", async ({browser}) => {
  const context = await browser.newContext({viewport:{width:390,height:844},javaScriptEnabled:false});
  try {
    const page = await context.newPage();
    await page.goto(origin+"/avtomatyzatsiya-zakupivel-i-skladu",{waitUntil:"load"});
    const path = "/assets/screenshots/02418/purchasing/01-plan-popovnennia.webp";
    const image = page.locator('img[src="'+path+'"]');
    await expect(image).toHaveAttribute("loading","lazy");
    await expect(image.locator("..")).toHaveAttribute("href",path);
    await image.scrollIntoViewIfNeeded();
    await expect.poll(()=>image.evaluate(el=>el.complete&&el.naturalWidth>0)).toBe(true);
    await expect(image).toBeVisible();
    await image.click();
    await expect(page).toHaveURL(origin+path);
  } finally {await context.close();}
});


test("priority landings preserve Windows download and expose contextual browser preview", async ({browser}) => {
  test.setTimeout(150_000);
  for (const width of [320,390,1440]) {
    const context = await browser.newContext({viewport:{width,height:900}});
    try {
      const page = await context.newPage();
      for (const route of ["/avtomatyzatsiya-zakupivel-i-skladu","/programa-dlya-nevelykogo-magazynu","/avtomatyzatsiya-rozdribnoi-torgivli","/oblik-tovariv-u-magazyni","/programa-dlya-kasy-windows","/avtomatyzatsiya-magazynu"]) {
        await page.goto(origin+route,{waitUntil:"domcontentloaded"});
        const hero=page.locator(".scenario-hero-copy");
        await expect(hero.locator('.scenario-actions a.btn-primary')).toHaveAttribute("href","/download");
        await expect(hero.locator('.scenario-actions a[href="/features"]')).toBeVisible();
        const entry=hero.locator(".scenario-demo-entry");
        await expect(entry).toContainText("тестових даних");
        await expect(entry).toContainText("спрощена версія");
        await expect(entry).toContainText("Windows-ПК");
        if(route==="/avtomatyzatsiya-rozdribnoi-torgivli"||route==="/programa-dlya-kasy-windows") {
          await expect(entry).toContainText("«Продаж»");
          await expect(entry).toContainText("без реальної фіскалізації");
        }
        if(route==="/avtomatyzatsiya-magazynu") {
          await expect(entry).toContainText("без реальної фіскалізації");
          await expect(hero).not.toContainText("код із листа");
          const security=page.locator(".scenario-card").filter({has:page.getByRole("heading",{name:"Захист і автономність",exact:true})});
          await expect(security).toContainText("код із листа");
          await expect(security).toContainText("Центр оновлення");
        }
        if(route==="/oblik-tovariv-u-magazyni") await expect(entry).toContainText("«Товари / Склад»");
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
        await entry.getByRole("link",{name:"Спробуйте онлайн-демо"}).click();
        await expect(page).toHaveURL(origin+"/demo");
        await expect(page.locator(".demo-stability-notice")).toContainText("не відтворює всі можливості");
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content",/noindex/);
        await page.locator('.demo-webbar a[href="/download"]').click();
        await expect(page).toHaveURL(origin+"/download");
      }
    } finally {await context.close();}
  }
  const noJs=await browser.newContext({javaScriptEnabled:false,viewport:{width:390,height:844}});
  try {
    const page=await noJs.newPage();
    for (const route of ["/avtomatyzatsiya-zakupivel-i-skladu","/programa-dlya-nevelykogo-magazynu","/avtomatyzatsiya-rozdribnoi-torgivli","/oblik-tovariv-u-magazyni","/programa-dlya-kasy-windows","/avtomatyzatsiya-magazynu"]) {
      await page.goto(origin+route,{waitUntil:"domcontentloaded"});
      await page.locator('.scenario-demo-entry a[href="/demo"]').click();
      await expect(page).toHaveURL(origin+"/demo");
      await expect(page.locator(".demo-stability-notice")).toBeVisible();
    }
  } finally {await noJs.close();}
});


for (const width of [320, 390, 1440]) {
  test(`Locale recovery from Ukrainian demo and HTTP 404 at ${width}px`, async ({browser}) => {
    test.setTimeout(90_000);
    const context = await browser.newContext({viewport:{width,height:900}});
    try {
      const page = await context.newPage();
      await page.goto(origin + "/en");
      context.setDefaultTimeout(10_000);
      context.setDefaultNavigationTimeout(15_000);
      const demoLink = page.locator('main a[href="/demo"]').first();
      await expect(demoLink).toBeVisible();
      await demoLink.click();
      await expect(page).toHaveURL(origin + "/demo");
      await expect(page.locator("html")).toHaveAttribute("lang","uk");
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
      await expect(page.locator(".demo-stability-notice")).toBeVisible();
      const top = page.locator(".demo-webbar");
      await expect(top.locator('a[data-site-language-recovery][href="/en"]')).toBeVisible();
      await expect(top.locator('a[data-site-language-recovery][href="/en/download"]')).toBeVisible();
      await expect(top.locator('[data-site-language="en"]')).toHaveAttribute("href","/en");
      await expect(top.locator('[data-reset-demo]')).toBeVisible();
      const fit = await top.evaluate(el => [...el.querySelectorAll("a,button")].every(a => {
        const box = a.getBoundingClientRect();
        return box.left >= -1 && box.right <= innerWidth + 1;
      }));
      expect(fit).toBe(true);
      await top.locator('a[data-site-language-recovery][href="/en/download"]').click();
      await expect(page).toHaveURL(origin + "/en/download");
      await page.goto(origin + "/demo");
      await Promise.all([
        page.waitForNavigation({waitUntil:"load"}),
        top.locator('[data-site-language="uk"]').click()
      ]);
      await expect(page).toHaveURL(origin + "/demo");
      await expect(top.locator('a[data-site-language-recovery][href="/download"]')).toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem("outpost.site.language.v1"))).toBe("uk");
      await top.locator('[data-site-language="en"]').click();
      await expect(page).toHaveURL(origin + "/en");
      const missing = origin + "/locale-recovery-not-found-test";
      const response = await page.goto(missing);
      expect(response?.status()).toBe(404);
      await expect(page).toHaveURL(missing);
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
      await expect(page.locator("html")).toHaveAttribute("lang","uk");
      await expect(page.locator('main .button[data-site-language-recovery]')).toHaveAttribute("href","/en");
      expect(await page.evaluate(() => document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      await page.locator('main .button[data-site-language-recovery]').click();
      await expect(page).toHaveURL(origin + "/en");
      await page.goto(missing);
      await page.locator('[data-site-language="uk"]').click();
      await expect(page).toHaveURL(origin + "/");
      expect(await page.evaluate(() => localStorage.getItem("outpost.site.language.v1"))).toBe("uk");
    } finally { await context.close(); }
  });
}

test("Utility locale links work when JavaScript or preference storage is unavailable", async ({browser}) => {
  for (const javaScriptEnabled of [false,true]) {
    const context = await browser.newContext({javaScriptEnabled,viewport:{width:390,height:844}});
    try {
      if (javaScriptEnabled) await context.addInitScript(() => {
        Object.defineProperty(window, "localStorage", {get(){throw new Error("Storage unavailable");}});
      });
      const page = await context.newPage();
      const response = await page.goto(origin + "/locale-recovery-not-found-test");
      expect(response?.status()).toBe(404);
      await expect(page.locator('main .button[data-site-language-recovery]')).toHaveAttribute("href","/");
      await page.locator('[data-site-language="en"]').click();
      await expect(page).toHaveURL(origin + "/en");
      if (!javaScriptEnabled) {
        await page.goto(origin + "/demo");
        await expect(page.locator('.demo-webbar [data-site-language="en"]')).toHaveAttribute("href","/en");
        await page.locator('.demo-webbar [data-site-language="en"]').click();
        await expect(page).toHaveURL(origin + "/en");
      }
    } finally { await context.close(); }
  }
});


test("English footer navigation keeps translated support and license destinations without JavaScript", async ({browser}) => {
  const context = await browser.newContext({javaScriptEnabled:false,viewport:{width:390,height:844}});
  try {
    const page=await context.newPage();
    for (const route of ["/en","/en/lite","/en/download","/en/support","/en/features","/en/license"]) {
      await page.goto(origin+route,{waitUntil:"domcontentloaded"});
      const footer=page.locator("footer");
      await expect(footer.locator('a[href="/support"],a[href="/license"]')).toHaveCount(0);
      const links=footer.locator('a[href="/en/support"],a[href="/en/license"]');
      expect(await links.count(),route).toBeGreaterThan(0);
      const target=await links.first().getAttribute("href");
      await links.first().click({timeout:10_000});
      await expect(page).toHaveURL(origin+target);
      await expect(page.locator("html")).toHaveAttribute("lang","en");
    }
  } finally { await context.close(); }
});


// The shipped scoped resource must preserve native navigation and original image access.
test("interface scoped stylesheet preserves no-JS image access",async ({browser})=>{
  for(const width of [320,390,1440]){
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/interfeis",{waitUntil:"load"});
      await expect(page.locator('link[rel="stylesheet"][href="/assets/interface-scope-v1.css"]')).toHaveCount(1);
      await expect(page.locator('link[rel="stylesheet"][href="/assets/site.css"]')).toHaveCount(0);
      const layout=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth-innerWidth,offenders:[...document.querySelectorAll("body *")].filter(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.right>innerWidth+2;}).slice(0,12).map(el=>({tag:el.tagName,className:el.getAttribute("class"),right:Math.round(el.getBoundingClientRect().right)}))}));
      expect(layout.overflow,`${width}px ${JSON.stringify(layout.offenders)}`).toBeLessThanOrEqual(2);
      const footer=page.locator(".tour-footer nav a");
      for(const item of await footer.all()) {await expect(item).toBeVisible();expect(await item.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1})).toBe(true);}
      const link=page.locator("a[data-tour-gallery]").first();
      const href=await link.getAttribute("href");
      expect(href).toMatch(/^\/assets\/screenshots\//);
      await link.scrollIntoViewIfNeeded();
      await expect(link).toBeVisible();
      await link.click();
      await expect(page).toHaveURL(origin+href);
    }finally{await context.close()}
  }
});


test("shared screenshot galleries preserve focus and distinguish horizontal swipes from scrolling", async ({browser}) => {
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  try {
    const page=await context.newPage();
    await page.goto(origin+"/oblik-tovariv-u-magazyni",{waitUntil:"load"});
    const gallery=page.locator(".feature-tour .live-shot-carousel").first();
    const track=gallery.locator(".tour-shots");
    const next=gallery.locator(".live-shot-next"), prev=gallery.locator(".live-shot-prev");
    const counter=gallery.locator(".live-shot-counter");
    const figures=gallery.locator("figure");
    await expect(figures).toHaveCount(5);
    await expect(gallery.locator(".live-shot-dots")).toHaveCount(0);
    const gesture=async (dx,dy,cancel=false,multi=false)=>track.evaluate((el,{dx,dy,cancel,multi})=>{
      const point=(identifier,x,y)=>new Touch({identifier,target:el,clientX:x,clientY:y});
      const start=point(1,240,180), end=point(1,240+dx,180+dy);
      el.dispatchEvent(new TouchEvent("touchstart",{bubbles:true,touches:[start]}));
      if(multi)el.dispatchEvent(new TouchEvent("touchstart",{bubbles:true,touches:[start,point(2,260,200)]}));
      if(cancel)el.dispatchEvent(new TouchEvent("touchcancel",{bubbles:true,changedTouches:[start]}));
      el.dispatchEvent(new TouchEvent("touchend",{bubbles:true,touches:[],changedTouches:[end]}));
    },{dx,dy,cancel,multi});
    await expect(counter).toHaveText("Крок 1 із 5");
    await gesture(-80,170); await expect(counter).toHaveText("Крок 1 із 5");
    await gesture(-120,10,true); await expect(counter).toHaveText("Крок 1 із 5");
    await gesture(-120,10,false,true); await expect(counter).toHaveText("Крок 1 із 5");
    await gesture(-120,10); await expect(counter).toHaveText("Крок 2 із 5");
    const opener=figures.nth(1).locator("a:has(img)").first();
    await opener.focus();
    await gesture(-120,10); await expect(counter).toHaveText("Крок 3 із 5");
    await expect(gallery).toBeFocused();
    await next.focus(); await next.press("Enter"); await expect(counter).toHaveText("Крок 4 із 5");
    await next.focus(); await next.press("Enter"); await expect(counter).toHaveText("Крок 5 із 5");
    await expect(next).toBeDisabled(); await expect(gallery).toBeFocused();
    await gallery.press("ArrowLeft"); await expect(counter).toHaveText("Крок 4 із 5");
    await prev.focus(); await prev.press("Enter"); await prev.press("Enter"); await prev.press("Enter");
    await expect(counter).toHaveText("Крок 1 із 5"); await expect(prev).toBeDisabled(); await expect(gallery).toBeFocused();
    await gesture(120,0); await expect(counter).toHaveText("Крок 1 із 5");
    // Exercise the supported non-single-stage layout with the same real HTML.
    // This is a local test fixture, not a change to published markup.
    await page.route(origin+"/oblik-tovariv-u-magazyni",route=>route.fulfill({
      status:200,contentType:"text/html; charset=utf-8",
      body:fs.readFileSync(path.join(siteRoot,"oblik-tovariv-u-magazyni.html"),"utf8").replace('class="feature-tour single-shot-slider" id="inventory-tour"','class="feature-tour" id="inventory-tour"')
    }));
    await page.reload({waitUntil:"load"});
    const dots=page.locator("#inventory-tour .live-shot-dots");
    await expect(dots.locator("button")).toHaveCount(5);
    const second=dots.locator("button").nth(1);
    await second.click(); await expect(second).toHaveAttribute("aria-current","step");
  } finally { await context.close(); }
});


test("floating Telegram contact follows readiness on Ukrainian and English pages", async ({browser}) => {
  const cases = [
    {name:"ready",status:200,body:'{"enabled":true}',visible:true},
    {name:"disabled",status:200,body:'{"enabled":false}',visible:false},
    {name:"unavailable",status:503,body:'{"enabled":true}',visible:false},
    {name:"invalid response",status:200,body:'not json',visible:false},
    {name:"missing readiness flag",status:200,body:'{}',visible:false},
  ];
  for (const routePath of ["/download","/en/support"]) {
    for (const scenario of cases) {
      const context=await browser.newContext({viewport:{width:390,height:844}});
      try {
        const page=await context.newPage();
        let requests=0, release;
        const gate=new Promise(resolve=>{release=resolve});
        await page.route("**/api/telegram/health",async route=>{
          requests++;
          await gate;
          await route.fulfill({status:scenario.status,contentType:"application/json",body:scenario.body});
        });
        const request=page.waitForRequest("**/api/telegram/health");
        await page.goto(origin+routePath,{waitUntil:"domcontentloaded"});
        await request;
        const widget=page.locator("[data-telegram-contact]");
        await expect(widget,routePath+" before "+scenario.name).toHaveCount(0);
        const response=page.waitForResponse("**/api/telegram/health");
        release();
        await (await response).finished();
        // Let the browser settle the fetch/json promise chain; no real API calls.
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        if(scenario.visible){
          await expect(widget).toHaveCount(1);
          await expect(widget).toBeVisible();
          await expect(widget).toHaveAttribute("href","https://t.me/OutPOStUA_bot?start=site");
          await expect(widget).toHaveAttribute("aria-label",routePath.startsWith("/en")?"Contact OutPOSt support on Telegram":"Написати в Telegram — підтримка OutPOSt");
        }else await expect(widget,routePath+" "+scenario.name).toHaveCount(0);
        expect(requests).toBe(1);
        // Explicit support/activation links are not the floating widget.
        await expect(page.locator('a[href*="t.me/OutPOStUA_bot"]:not([data-telegram-contact])').first()).toBeAttached();
      } finally { await context.close(); }
    }
  }
});


test("modern navigation owner preserves synchronized mobile state without legacy handlers", async ({page}) => {
  for (const route of ["/", "/download", "/oblik-tovariv-u-magazyni"]) {
    await page.setViewportSize({width:390,height:844});
    await page.goto(origin+route,{waitUntil:"load"});
    const toggle=page.locator("[data-nav-toggle]");
    const nav=page.locator("[data-nav]");
    const state=async open=>{
      await expect(toggle).toHaveAttribute("aria-expanded",String(open));
      await expect(nav).toHaveClass(open?/\bopen\b/:/^(?!.*\bopen\b).*$/);
      expect(await page.evaluate(()=>[document.body.classList.contains("nav-open"),document.documentElement.classList.contains("outpost-nav-lock")])).toEqual([open,open]);
    };
    await toggle.click(); await state(true);
    await toggle.click(); await state(false);
    await toggle.click(); await state(true);
    await page.keyboard.press("Escape"); await state(false); await expect(toggle).toBeFocused();
    await toggle.click(); await state(true);
    await page.setViewportSize({width:1440,height:900}); await state(false);
  }
});


test("FOP accounting context and specialist link are present with and without JavaScript", async ({browser}) => {
  const snapshots=[];
  for (const javaScriptEnabled of [false,true]) {
    const context=await browser.newContext({javaScriptEnabled,viewport:{width:390,height:844}});
    try {
      const page=await context.newPage();
      await page.goto(origin+"/programa-dlya-fop",{waitUntil:"load"});
      const card=page.locator("main .scenario-card").filter({has:page.getByRole("heading",{name:"Бухгалтерія",exact:true})});
      await expect(card).toHaveCount(1);
      await expect(card).toContainText("OutPOSt Бухгалтерія входить до основного пакета без окремої ліцензії на модуль.");
      await expect(card).toContainText("Windows-інсталятор доступний для завантаження та пройшов приймальні перевірки.");
      await expect(card).toContainText("Authenticode-підпису ще немає");
      const specialist=page.locator('main a[href="/buhgalterska-programa-dlya-fop"]');
      await expect(specialist).toHaveCount(1);
      await expect(page.locator("[data-outpost-fop-accounting-note]")).toHaveCount(0);
      snapshots.push({card:await card.innerText(),link:await specialist.innerText(),href:await specialist.getAttribute("href")});
    } finally {await context.close();}
  }
  expect(snapshots[1]).toEqual(snapshots[0]);
});


test("public footer privacy wording is native and stable without JavaScript", async ({browser}) => {
  const snapshots = [];
  for (const javaScriptEnabled of [false, true]) {
    const context = await browser.newContext({javaScriptEnabled, viewport:{width:390,height:844}});
    try {
      const page = await context.newPage();
      const footers = [];
      for (const route of ["/", "/download"]) {
        await page.goto(origin + route, {waitUntil:"load"});
        const footer = page.locator("footer .footer-bottom");
        await expect(footer).toHaveCount(1);
        await expect(footer).toContainText("Без cookies · Без онлайн‑платежів");
        await expect(footer).not.toContainText("Без аналітики");
        footers.push(await footer.innerText());
      }
      snapshots.push(footers);
    } finally { await context.close(); }
  }
  expect(snapshots[1]).toEqual(snapshots[0]);
});


test("visual tour lightbox rejects cancelled, vertical and multi-touch swipes", async ({browser}) => {
  const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  try {
    const page = await context.newPage();
    await page.goto(origin+"/interfeis",{waitUntil:"load"});
    const first = page.locator("a[data-tour-gallery]").first();
    await first.click();
    const stage = page.locator("[data-tour-stage]");
    const counter = page.locator("[data-tour-count]");
    const gesture = async (dx,dy,mode="normal") => stage.evaluate((el,{dx,dy,mode}) => {
      const point=(id,x,y)=>new Touch({identifier:id,target:el,clientX:x,clientY:y});
      const start=point(1,240,180), end=point(mode==="wrong-id"?2:1,240+dx,180+dy);
      const extra=point(2,260,200);
      el.dispatchEvent(new TouchEvent("touchstart",{bubbles:true,touches:[start]}));
      if(mode==="multi")el.dispatchEvent(new TouchEvent("touchstart",{bubbles:true,touches:[start,extra]}));
      if(mode==="cancel")el.dispatchEvent(new TouchEvent("touchcancel",{bubbles:true,changedTouches:[start]}));
      el.dispatchEvent(new TouchEvent("touchend",{bubbles:true,touches:mode==="remaining"?[extra]:[],changedTouches:[end]}));
    },{dx,dy,mode});
    await expect(counter).toHaveText("Скріншот 1 із 18");
    for(const [dx,dy,mode] of [[-80,170,"normal"],[-120,10,"cancel"],[-120,10,"multi"],[-120,10,"wrong-id"],[-120,10,"remaining"],[-30,0,"normal"]]) {
      await gesture(dx,dy,mode);
      await expect(counter).toHaveText("Скріншот 1 із 18");
    }
    await gesture(-120,10);
    await expect(counter).toHaveText("Скріншот 2 із 18");
    await expect(page.locator("[data-tour-thumbs] button").nth(1)).toHaveAttribute("aria-current","true");
    await gesture(120,10);
    await expect(counter).toHaveText("Скріншот 1 із 18");
    await gesture(120,0);
    await expect(counter).toHaveText("Скріншот 18 із 18");
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-tour-lightbox]")).not.toBeVisible();
    await expect(first).toBeFocused();
  } finally { await context.close(); }
});


test("public contact dialog keeps accessible names, form values and focus across results", async ({browser}) => {
  const context = await browser.newContext({viewport:{width:390,height:844}});
  try {
    const page = await context.newPage();
    const calls = [];
    await page.route(origin+"/api/public-question", async route => {
      calls.push(route.request().postDataJSON());
      await route.fulfill({status:calls.length===1?400:200,contentType:"application/json",
        body:JSON.stringify(calls.length===1?{ok:false,error:"Тестова помилка"}:{ok:true})});
    });
    await page.goto(origin+"/support",{waitUntil:"load"});
    const opener = page.locator('main a[data-outpost-open-question]').first();
    await expect(opener).toHaveAttribute("href",/^mailto:/);
    await opener.click();
    const dialog=page.locator("#outpost-public-question-dialog");
    await expect(dialog).toHaveAccessibleName("Написати в OutPOSt");
    const name=dialog.locator('[name="name"]');
    const email=dialog.locator('[name="email"]');
    const subject=dialog.locator('[name="subject"]');
    const message=dialog.locator('[name="message"]');
    const submit=dialog.locator(".outpost-question-submit");
    await expect(name).toBeFocused();
    await submit.click();
    expect(calls).toHaveLength(0);
    await name.fill("Local test");
    await email.fill("test@example.invalid");
    await subject.fill("Local test only");
    await message.fill("Synthetic browser fixture");
    await submit.click();
    await expect(dialog.getByRole("status")).toHaveText("Тестова помилка");
    await expect(dialog).toHaveAccessibleName("Написати в OutPOSt");
    await expect(message).toHaveValue("Synthetic browser fixture");
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(dialog).toHaveAccessibleName("Повідомлення надіслано");
    await expect(dialog.locator(".outpost-question-done")).toBeFocused();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    await dialog.locator(".outpost-question-done").click();
    await expect(dialog).not.toBeVisible();
    await expect(opener).toBeFocused();
    await opener.click();
    await expect(dialog).toHaveAccessibleName("Написати в OutPOSt");
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("");
    await expect(dialog.locator(".outpost-question-success")).not.toBeVisible();
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    // Capture only; suppress the native mailto action in this offline fixture.
    await page.evaluate(() => {
      HTMLDialogElement.prototype.showModal=undefined;
      window.addEventListener("click", e => {
        if(e.target.closest?.("[data-outpost-open-question]")) {
          document.body.dataset.questionFallbackPrevented=String(e.defaultPrevented);
          e.preventDefault();
        }
      },{once:true});
    });
    await opener.click();
    await expect(page.locator("body")).toHaveAttribute("data-question-fallback-prevented","false");
    await expect(dialog).not.toBeVisible();
    expect(calls).toHaveLength(2);
  } finally { await context.close(); }
});


test("English homepage uses Ukrainian production design components and responsive hero assets", async ({browser}) => {
  for(const width of [390,1440]){
    const context=await browser.newContext({viewport:{width,height:900}});
    try{
      const page=await context.newPage();
      const requested=new Set();
      page.on("request",r=>requested.add(new URL(r.url()).pathname));
      await page.goto(origin+"/en",{waitUntil:"networkidle"});
      await expect(page.locator("header.topbar .nav-shell")).toBeVisible();
      await expect(page.locator("main > .hero .hero-copy")).toBeVisible();
      await expect(page.locator("#capabilities .cap")).toHaveCount(6);
      await expect(page.locator("#products .product-main")).toBeVisible();
      await expect(page.locator("#products .product-mini")).toBeVisible();
      await expect(page.locator("footer.footer .footer-grid-real")).toBeVisible();
      await expect(page.locator("main .hero .btn-primary")).toHaveAttribute("href","/en/download");
      await expect(page.locator("main .hero .btn-outline")).toHaveAttribute("href","/en/lite");
      expect(requested.has("/assets/hero-approved-panorama-v1.webp")).toBe(width===1440);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      if(width===390){
        const toggle=page.locator("[data-nav-toggle]");
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-expanded","true");
        await expect(page.locator("[data-nav] a.mobile-download")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(toggle).toBeFocused();
      }
    }finally{await context.close();}
  }
});


test("English pages share the Ukrainian navigation and footer, with real download and feature components", async ({browser})=>{
  test.setTimeout(120000);
  const routes=["/en","/en/lite","/en/download","/en/support","/en/features","/en/license","/en/interface","/en/inventory","/en/purchasing","/en/offline","/en/stock-forecast"];
  for(const width of [390,1440]){
    const context=await browser.newContext({viewport:{width,height:900}});
    try{
      const page=await context.newPage();
      for(const route of routes){
        await page.goto(origin+route,{waitUntil:"load"});
        await expect(page.locator("header.topbar .nav-shell")).toBeVisible();
        await expect(page.locator("footer.footer .footer-grid-real")).toBeVisible();
        await expect(page.locator("header [data-site-language='en']")).toHaveAttribute("aria-current","true");
        await expect(page.locator("footer a[href='/en/support']")).toHaveCount(1);
        await expect(page.locator("footer a[href='/en/license']")).toHaveCount(1);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),route+" "+width).toBeLessThanOrEqual(1);
        if(width===390){
          const toggle=page.locator("[data-nav-toggle]");
          await toggle.click();
          await expect(toggle).toHaveAttribute("aria-expanded","true");
          await expect(page.locator("[data-nav] .mobile-download")).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(toggle).toBeFocused();
        }
      }
      await page.goto(origin+"/en/download");
      await expect(page.locator("main .service-hero")).toBeVisible();
      await expect(page.locator("#download-editions .download-triple .download-card-new")).toHaveCount(3);
      await page.goto(origin+"/en/features");
      await expect(page.locator("main .page-hero-features .feature-hero-device")).toBeVisible();
      await expect(page.locator("#feature-topics nav a")).toHaveCount(10);
    }finally{await context.close();}
  }
});


test("English workflow tours reuse localized production carousel and native originals",async ({browser})=>{
  test.setTimeout(120000);
  for(const [route,id,count] of [["/en/offline","offline-tour",5],["/en/inventory","inventory-tour",5],["/en/purchasing","procurement-workflow",6]]){
    for(const width of [390,1440]){
      const context=await browser.newContext({viewport:{width,height:900}});
      try{
        const page=await context.newPage();
        await page.goto(origin+route,{waitUntil:"load"});
        await expect(page.locator(".scenario-hero .scenario-visual")).toBeVisible();
        const tour=page.locator("#"+id),carousel=tour.locator(".live-shot-carousel");
        await expect(tour.locator("figure.tour-shot")).toHaveCount(count);
        await expect(carousel).toHaveAttribute("aria-roledescription","carousel");
        await expect(tour.locator(".live-shot-counter")).toHaveText("Step 1 of "+count);
        const next=tour.getByRole("button",{name:"Next step",exact:true});
        await next.click();
        await expect(tour.locator(".live-shot-counter")).toHaveText("Step 2 of "+count);
        const current=tour.locator("figure.tour-shot:not([hidden]) a").first();
        await current.click();
        const modal=page.getByRole("dialog",{name:"Screenshot viewer"});
        await expect(modal).toBeVisible();
        await expect(modal.locator(".live-shot-dialog-count")).toHaveText("2 / "+count);
        await modal.getByRole("button",{name:"Close viewer"}).click();
        await expect(modal).not.toBeVisible();
        await expect(current).toBeFocused();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),route+" "+width).toBeLessThanOrEqual(1);
      }finally{await context.close();}
    }
  }
});


for(const width of [390,1440]){
  test(`English Features seven-screen carousel at ${width}px`,async ({browser})=>{
    const context=await browser.newContext({viewport:{width,height:900}});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/features");
      const source=await page.locator(".feature-tour.single-shot-slider .tour-shot img").evaluateAll(els=>els.map(el=>el.getAttribute("src")));
      expect(source).toHaveLength(7);
      await page.goto(origin+"/en/features",{waitUntil:"load"});
      const tour=page.locator("#features-real-ui"), carousel=tour.locator(".live-shot-carousel");
      const figures=tour.locator(".tour-shot"), counter=tour.locator(".live-shot-counter");
      await expect(figures).toHaveCount(7);
      expect(await figures.locator("img").evaluateAll(els=>els.map(el=>el.getAttribute("src")))).toEqual(source);
      await expect(carousel).toHaveAttribute("aria-roledescription","carousel");
      await expect(tour).toContainText("not the latest English UI");
      for(let i=0;i<7;i++){
        await expect(counter).toHaveText("Step "+(i+1)+" of 7");
        const current=figures.nth(i);
        const img=current.locator("img");
        await img.scrollIntoViewIfNeeded();
        await expect.poll(()=>img.evaluate(el=>el.complete&&el.naturalWidth>0)).toBe(true);
        await expect(current.locator("a:has(img)")).toHaveAttribute("href",source[i]);
        if(i<6)await tour.getByRole("button",{name:"Next step",exact:true}).click();
      }
      const opener=figures.nth(6).locator("a:has(img)");
      await opener.click();
      const modal=page.getByRole("dialog",{name:"Screenshot viewer"});
      await expect(modal).toBeVisible();
      await expect(modal.locator(".live-shot-dialog-count")).toHaveText("7 / 7");
      await modal.getByRole("button",{name:"Close viewer"}).click();
      await expect(modal).not.toBeVisible();
      await expect(opener).toBeFocused();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    }finally{await context.close();}
  });
}
test("English Features gallery retains seven native image links without JavaScript",async ({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:900},javaScriptEnabled:false});
  try{
    const page=await context.newPage();
    await page.goto(origin+"/en/features");
    const tour=page.locator("#features-real-ui");
    await expect(tour.locator(".tour-shot")).toHaveCount(7);
    for(const opener of await tour.locator(".tour-shot a:has(img)").all()){
      await expect(opener).toBeVisible();
      expect(await opener.getAttribute("href")).toMatch(/^\/assets\/screenshots\//);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{await context.close();}
});

test("English interface uses the real Ukrainian tour layout and localized full-size gallery",async ({browser})=>{
  for(const width of [390,1440]){
    const context=await browser.newContext({viewport:{width,height:900}});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/en/interface",{waitUntil:"load"});
      await expect(page.locator(".tour-intro h1")).toBeVisible();
      await expect(page.locator("#interface-gallery .tour-section")).toHaveCount(8);
      await expect(page.locator("#interface-gallery .tour-section.tour-reverse")).toHaveCount(4);
      const opener=page.locator("#interface-gallery a[data-tour-gallery]").first();
      await opener.click();
      const modal=page.getByRole("dialog",{name:"OutPOSt screenshot gallery"});
      await expect(modal).toBeVisible();
      await expect(modal.locator("[data-tour-count]")).toHaveText("Screenshot 9 of 16");
      await modal.getByRole("button",{name:"Next screenshot"}).click();
      await expect(modal.locator("[data-tour-count]")).toHaveText("Screenshot 10 of 16");
      await page.keyboard.press("Escape");
      await expect(modal).not.toBeVisible();
      await expect(opener).toBeFocused();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    }finally{await context.close();}
  }
});


test("English Lite preserves the Ukrainian veteran layout and four activation steps",async ({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:900},javaScriptEnabled:false});
  try{
    const page=await context.newPage();
    await page.goto(origin+"/en/lite",{waitUntil:"load"});
    await expect(page.locator("main .scenario-hero .lite-brand-card")).toBeVisible();
    await expect(page.locator("main .scenario-factbar .shell>div")).toHaveCount(4);
    await expect(page.locator("main .veteran-benefits .scenario-card")).toHaveCount(3);
    await expect(page.locator("main .veteran-steps .scenario-flow article")).toHaveCount(4);
    await expect(page.locator("main .veteran-use")).toContainText("not a government grant");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  }finally{await context.close();}
});


for(const width of [390,1440]){
  test(`English purchasing and stock parity at ${width}px without JavaScript`,async ({browser})=>{
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/en/features");
      const hero=page.locator(".page-hero-features");
      await expect(hero.locator(".hero-buttons a")).toHaveCount(3);
      await expect(hero.locator(".hero-buttons a")).toHaveText(["Download and try Retail","License — UAH 2,000","Application screenshots →"]);
      await expect(hero.locator(".feature-screen img")).toHaveAttribute("src","/assets/screenshots/02410/sales.webp");
      await expect(page.locator(".lite-note h2")).toHaveText("OutPOSt Lite — free for everyone");
      await expect(page.locator(".lite-note a")).toHaveAttribute("href","/en/lite");
      await expect(page.locator("main .dense-section .dense-grid")).toHaveCount(6);
      await expect(page.locator("main .dense-section.dark .dense-grid")).toHaveCount(1);
      const flow=page.locator("section[aria-labelledby='purchases']");
      await expect(flow.locator(".compact-flow article")).toHaveCount(4);
      await expect(flow.locator(".deep-dive details")).toHaveCount(3);
      await expect(flow.locator(".compact-flow .step-title strong")).toHaveText(["Plan","Order","Receive","Settle"]);
      for(const label of await flow.locator(".compact-flow .step-title strong").all()) await expect(label).toHaveCSS("color","rgb(23, 40, 60)");
      const disclosureText=["Later exchange-rate changes do not rewrite posted history.","Recommendations and manually selected quantities remain distinct.","A genuine previous advance can be used once"];
      const disclosureListCounts=[9,5,5];
      for(let i=0;i<3;i++){
        const details=flow.locator("details").nth(i), summary=details.locator("summary");
        await expect(details).not.toHaveAttribute("open","");
        await expect(summary.locator(".disclosure-chevron")).toBeVisible();
        if(width===1440) await expect(summary.locator(".english-expand")).toBeVisible();
        else await expect(summary.locator(".english-expand")).toBeHidden();
        await summary.focus();
        await summary.press("Enter");
        await expect(details).toHaveAttribute("open","");
        await expect(details.locator(".detail-body")).toBeVisible();
        await expect(details.locator(".detail-body li")).toHaveCount(disclosureListCounts[i]);
        await expect(details).toContainText(disclosureText[i]);
        if(width===1440) await expect(summary.locator(".english-collapse")).toBeVisible();
        else await expect(summary.locator(".english-collapse")).toBeHidden();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
        await summary.press("Space");
        await expect(details).not.toHaveAttribute("open","");
        await expect(details.locator(".detail-body")).toBeHidden();
      }
      await expect(flow.locator('a[href="/en/purchasing"]')).toBeVisible();
      const stock=page.locator("section[aria-labelledby='stock']");
      await expect(stock.locator(".dense-card")).toHaveCount(6);
      await expect(stock.locator(".dense-card h3")).toHaveText(["Stock movements","Stocktaking","Multiple local warehouses","Batches and FEFO","Customer debt","Reports and analytics"]);
      for(let i=0;i<6;i++) await expect(stock.locator(".dense-card").nth(i).locator("li")).toHaveCount(4);
      await expect(stock.locator('a[href="/en/inventory#inventory-tour"]')).toBeVisible();
      await expect(stock).toContainText("the remainder stays in transit");
      await expect(stock).toContainText("Returns restore the original batches");
      await expect(stock).toContainText("Up to 30 saved report configurations");
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    }finally{await context.close();}
  });
  test(`English catalog and fiscal parity at ${width}px without JavaScript`,async ({browser})=>{
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/en/features");
      const catalog=page.locator("section[aria-labelledby='catalog']");
      await expect(catalog.locator(".dense-card")).toHaveCount(5);
      await expect(catalog.locator(".dense-card h3")).toHaveText(["Product cards","Bulk editing","Excel without Office","Historical data","Service cards"]);
      await expect(catalog.locator(".dense-card li")).toHaveCount(10);
      await expect(catalog.locator(".deep-dive details")).toHaveCount(2);
      const fiscal=page.locator("section[aria-labelledby='fiscal']");
      await expect(fiscal.locator("table thead th")).toHaveCount(4);
      await expect(fiscal.locator("table tbody tr")).toHaveCount(3);
      await expect(fiscal.locator("table tbody th")).toHaveText(["MINI-T400ME","CheckBox","Native OutPOSt PRRO"]);
      await expect(fiscal.locator(".status-ok")).toHaveText(["Supported","Optional module","Available online"]);
      await expect(fiscal.locator(".deep-dive details")).toHaveCount(2);
      const tableRegion=fiscal.locator(".english-fiscal-table");
      await tableRegion.focus();
      await expect(tableRegion).toBeFocused();
      if(width===390) expect(await tableRegion.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
      else expect(await tableRegion.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
      for(const section of [catalog,fiscal]){
        for(const details of await section.locator("details").all()){
          const summary=details.locator("summary");
          await expect(summary.locator(".disclosure-chevron")).toBeVisible();
          await summary.focus();
          await summary.press("Enter");
          await expect(details).toHaveAttribute("open","");
          await expect(details.locator(".detail-body")).toBeVisible();
          expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
          await summary.press("Space");
          await expect(details).not.toHaveAttribute("open","");
        }
      }
      await expect(catalog.locator(".deep-dive details").nth(0).locator("li")).toHaveCount(5);
      await expect(catalog.locator(".deep-dive details").nth(1).locator("li")).toHaveCount(4);
      await expect(fiscal).toContainText("Offline fiscalization and direct bank-terminal control are not claimed");
      await expect(fiscal.locator('a[href="/prro"]')).toHaveAttribute("hreflang","uk");
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    }finally{await context.close();}
  });
  test(`English sales management and safety parity at ${width}px without JavaScript`,async ({browser})=>{
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/en/features");
      const sales=page.locator("section[aria-labelledby='sales']");
      const management=page.locator("section[aria-labelledby='management']");
      const safety=page.locator("section[aria-labelledby='safety']");
      await expect(sales.locator(".dense-card")).toHaveCount(4);
      await expect(sales.locator(".dense-card .micro")).toHaveText(["WORKSPACE","PAYMENT","CONTROL","RETURNS"]);
      await expect(sales.locator(".dense-card li")).toHaveCount(11);
      await expect(sales.locator("#retail-scales")).toContainText("Retail scales (Retail 0.26.13)");
      await expect(sales.locator(".deep-dive details")).toHaveCount(2);
      for(let i=0;i<2;i++){
        const details=sales.locator("details").nth(i), summary=details.locator("summary");
        await expect(details.locator("li")).toHaveCount([5,4][i]);
        await summary.focus();
        await summary.press("Enter");
        await expect(details).toHaveAttribute("open","");
        await expect(details.locator(".detail-body")).toBeVisible();
        await summary.press("Space");
        await expect(details).not.toHaveAttribute("open","");
      }
      await expect(management.locator(".dense-card")).toHaveCount(6);
      await expect(management.locator(".dense-card li")).toHaveCount(20);
      await expect(management.locator(".contract-note")).toContainText("not tax or regulated personnel/payroll accounting");
      await expect(management.locator('a[href="/kabinet-dyrektora"]')).toHaveAttribute("hreflang","uk");
      await expect(safety.locator(".dense-card")).toHaveCount(4);
      await expect(safety.locator(".dense-card li")).toHaveCount(14);
      await expect(safety).toContainText("shop histories are not automatically merged");
      await expect(safety).toContainText("not an Authenticode signature");
      await expect(safety.locator('a[href="/en/offline"]')).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);

      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    }finally{await context.close();}
  });
  test(`English modules accounting licensing and anchors parity at ${width}px without JavaScript`,async ({browser})=>{
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/en/features");
      const modules=page.locator("section[aria-labelledby='modules']");
      await expect(modules.locator(".dense-card")).toHaveCount(8);
      await expect(modules.locator(".micro")).toHaveText(["MODULE 1","MODULE 2","MODULE 3","MODULE 4","MODULE 5","MODULE 6","MODULE 7","MODULE 8 · WEB / NETWORK"]);
      await expect(modules).toContainText("not a production excise integration");
      const accounting=page.locator("section[aria-labelledby='accounting']");
      await expect(accounting.locator(".fact-strip>div")).toHaveCount(4);
      await expect(accounting.locator(".fact-strip strong")).toHaveText(["Accounting v1.0.11","No separate license","Windows RC PASS","OutPOSt → Connector"]);
      for(const label of await accounting.locator(".fact-strip strong").all()) await expect(label).toHaveCSS("color","rgb(23, 40, 60)");
      await expect(accounting.locator(".maturity-anchor")).toContainText("Windows RC 406/406 passed");
      await expect(accounting).toContainText("pre-release");
      await expect(accounting).toContainText("not Authenticode-signed");
      const licensing=page.locator("section[aria-labelledby='licensing']");
      await expect(licensing.locator(".fact-strip>div")).toHaveCount(4);
      await expect(licensing.locator(".fact-strip strong")).toHaveText(["UAH 2,000","Perpetual","2 years","1 PC — UAH 0"]);
      await expect(licensing).toContainText("seven-day trial starts after first online activation");
      await expect(licensing.locator('a[href="/en/license"]')).toBeVisible();
      for(const id of ["purchases","fiscal","accounting","licensing"]) await expect(page.locator("#"+id)).toBeVisible();
      for(const id of ["sales","catalog","stock","management","safety","modules"]){
        await expect(page.locator("section[aria-labelledby='"+id+"'] .dense-card")).not.toHaveCount(0);
        await expect(page.locator("#"+id)).toBeVisible();
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    }finally{await context.close();}
  });
  test(`English inventory and purchasing routes parity at ${width}px without JavaScript`,async ({browser})=>{
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/en/features");
      await page.goto(origin+"/en/inventory#inventory-discrepancy-example");
      await expect(page.locator("#inventory-discrepancy-example .scenario-card")).toHaveCount(3);
      await expect(page.locator("#inventory-discrepancy-example")).toContainText("Uncounted products are not automatically treated as zero");
      await page.goto(origin+"/en/purchasing");
      await expect(page.locator("#purchase-currencies .scenario-card")).toHaveCount(3);
      await expect(page.locator("#purchase-currencies")).toContainText("remain in UAH");
      await expect(page.locator("#partial-delivery-example .scenario-card")).toHaveCount(3);
      await expect(page.locator("#partial-delivery-example")).toContainText("The other 8 remain outstanding");
      const order=await page.locator("main section[id]").evaluateAll(els=>els.map(el=>el.id));
      expect(order.indexOf("purchase-currencies")).toBeLessThan(order.indexOf("procurement-workflow"));
      expect(order.indexOf("procurement-workflow")).toBeLessThan(order.indexOf("replenishment-plan"));
      expect(order.indexOf("batch-fefo")).toBeLessThan(order.indexOf("partial-delivery-example"));
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    }finally{await context.close();}
  });
}


for(const width of [320,390,1440]){
  test(`English technical depth matches Ukrainian item counts and native disclosure behavior at ${width}px`,async ({browser})=>{
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/features");
      const ua=page.locator("#technical-depth details");
      await expect(ua).toHaveCount(13);
      const uaCounts=await ua.evaluateAll(els=>els.map(el=>el.querySelectorAll("li").length));
      expect(uaCounts).toEqual([10,10,10,8,6,9,6,7,7,10,8,7,5]);
      await page.goto(origin+"/en/features");
      const block=page.locator("#technical-depth");
      await expect(block).toBeVisible();
      const details=block.locator("details");
      await expect(details).toHaveCount(13);
      await expect(block.locator("li")).toHaveCount(103);
      expect(await details.evaluateAll(els=>els.map(el=>el.querySelectorAll("li").length))).toEqual(uaCounts);
      await expect(block.locator("details[open]")).toHaveCount(0);
      for(let i=0;i<13;i++){
        const item=details.nth(i), summary=item.locator("summary");
        await expect(summary.locator(".disclosure-chevron")).toBeVisible();
        if(width===1440) await expect(summary.locator(".english-expand")).toBeVisible();
        else await expect(summary.locator(".english-expand")).toBeHidden();
        await summary.focus();
        await summary.press("Enter");
        await expect(item).toHaveAttribute("open","");
        await expect(item.locator(".detail-body")).toBeVisible();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
        await summary.press("Space");
        await expect(item).not.toHaveAttribute("open","");
        await expect(item.locator(".detail-body")).toBeHidden();
      }
      await expect(block.locator('a[href="/eakcyz"]')).toHaveAttribute("hreflang","uk");
      await expect(block).toContainText("production and write operations are blocked");
      await expect(block).toContainText("Offline fiscalization and excise-goods operations are not claimed");
      await expect(block).toContainText("support duration is not license duration");
      await expect(block).toContainText("transaction must roll back");
    }finally{await context.close();}
  });
}

test("English director gallery and support help reuse real originals and native FAQ anchors",async ({browser})=>{
  for(const width of [390,1440]){
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/en/interface");
      const originals=page.locator("main a[data-tour-gallery]");
      await expect(originals).toHaveCount(16);
      const director=originals.filter({has:page.locator("img[src*='/02422/director-payroll/']")});
      await expect(director).toHaveCount(8);
      for(let i=0;i<8;i++){
        const link=director.nth(i),img=link.locator("img");
        await img.scrollIntoViewIfNeeded();
        await expect.poll(()=>img.evaluate(el=>el.complete&&el.naturalWidth===760&&el.naturalHeight===427)).toBe(true);
        expect(await link.getAttribute("href")).toBe(await img.getAttribute("src"));
      }
      await director.first().click();
      await expect(page).toHaveURL(/\/assets\/screenshots\/02422\/director-payroll\/01-ohliad-dyrektora\.webp$/);
      await page.goto(origin+"/en/support");
      await expect(page.locator(".support-layout .support-group")).toHaveCount(10);
      await expect(page.locator(".lite-faq details")).toHaveCount(44);
      await expect(page.locator("#accounting-faq details").filter({hasText:"Can I prepare purchases for multiple shops and warehouses?"})).toHaveCount(1);
      await expect(page.locator("#updates-faq details").filter({hasText:"What is Hybrid80 and is it available now?"})).toHaveCount(1);
      await expect(page.locator("#updates-faq details").filter({hasText:"Does OutPOSt support retail scales, and how do I connect them?"})).toHaveCount(1);
      const summary=page.locator("#license-faq summary").first();
      await expect(summary.locator(".disclosure-chevron")).toBeVisible();
      if(width===1440) await expect(summary.locator(".english-expand")).toBeVisible();
      await summary.click();
      await expect(summary.locator("..")).toHaveAttribute("open","");
      if(width===1440) await expect(summary.locator(".english-collapse")).toBeVisible();
      await summary.click();
      await expect(summary.locator("..")).not.toHaveAttribute("open","");
      const link=page.locator(".support-nav a[href='#updates-faq']");
      await link.click();
      await expect(page).toHaveURL(origin+"/en/support#updates-faq");
      await expect(page.locator("section#updates-faq h2")).toBeVisible();
      const help=page.locator("section[aria-labelledby='support-help-heading'] img");
      await help.scrollIntoViewIfNeeded();
      await expect.poll(()=>help.evaluate(el=>el.complete&&el.naturalWidth===1100&&el.naturalHeight===760)).toBe(true);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    }finally{await context.close();}
  }
});

for(const width of [320,390,1440]){
  test(`Reserve checkout v0.26.3 bilingual guide and fiscal boundaries at ${width}px`,async ({browser})=>{
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      for(const [route,language,session,fiscal] of [["/rezervna-kasa","uk","до 8 годин","Резервний запис не є фіскальним чеком."],["/en/reserve-checkout","en","up to 8 hours","A reserve record is not a fiscal receipt."]]){
        await page.goto(origin+route);
        await expect(page.locator("html")).toHaveAttribute("lang",language);
        const guide=page.locator("#reserve-cash");
        await expect(guide.locator(".reserve-facts>div")).toHaveCount(4);
        await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href","https://outpost.com.ua"+route);
        await expect(page.locator("#reserve-questions details")).toHaveCount(7);
        if(language==="en"){
          const question=page.locator("#reserve-questions details").first();
          const summary=question.locator("summary");
          await expect(summary.locator(".disclosure-chevron")).toBeVisible();
          await summary.focus();
          await page.keyboard.press("Enter");
          await expect(question).toHaveAttribute("open","");
          await expect(question.locator("p")).toBeVisible();
          await page.keyboard.press("Space");
          await expect(question).not.toHaveAttribute("open","");
        }
        await expect(page.locator("#outage-scenarios .scenario-card")).toHaveCount(3);
        await expect(page.locator('header [data-site-language="'+(language==="uk"?"en":"uk")+'"]')).toHaveAttribute("href",language==="uk"?"/en/reserve-checkout":"/rezervna-kasa");
        await expect(guide.locator("#reserve-prepare li")).toHaveCount(5);
        await expect(guide.locator("#reserve-during .scenario-card")).toHaveCount(3);
        await expect(guide.locator("#reserve-reconcile .scenario-card")).toHaveCount(4);
        await expect(guide).toContainText(session);
        await expect(guide).toContainText(fiscal);
        await expect(guide).toContainText("JSON");
        await expect(guide.locator('a[href="https://reserve.outpost.com.ua/"]')).toBeVisible();
        await expect(guide.locator("#reserve-prepare h3")).toHaveCSS("color","rgb(23, 40, 60)");
        expect(await guide.locator(".reserve-facts").evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length)).toBe(width<=480?1:4);
        await page.goto(origin+(language==="uk"?"/":"/en"));
        const promotion=page.locator("#reserve-checkout-home");
        await expect(promotion.locator(".scenario-card")).toHaveCount(3);
        await expect(promotion.locator('a[href="'+route+'"]')).toBeVisible();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      }
    }finally{await context.close()}
  });
}

for(const width of [390,1440]){
  test(`Reserve checkout edition boundaries link to localized guide at ${width}px`,async ({browser})=>{
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      for(const [source,target,phrase] of [["/license","/rezervna-kasa","У повній версії Retail доступна"],["/en/license","/en/reserve-checkout","Full Retail includes"],["/bezkoshtovna-programa-dlya-magazynu","/rezervna-kasa","а не Lite"],["/en/lite","/en/reserve-checkout","full Retail, not Lite"]]){
        await page.goto(origin+source);
        const link=page.locator('main a[href="'+target+'"]');
        await expect(link).toHaveCount(1);
        await expect(link).toBeVisible();
        await expect(link.locator("..")).toContainText(phrase);
        await link.click();
        await expect(page).toHaveURL(origin+target);
        await expect(page.locator("#reserve-cash")).toBeVisible();
      }
    }finally{await context.close()}
  });
}

test("Retail scenario pages link directly to the reserve checkout guide without JavaScript",async ({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:900},javaScriptEnabled:false});
  try{
    const page=await context.newPage();
    for(const route of ["/programa-dlya-kasy-windows","/avtomatyzatsiya-magazynu","/avtomatyzatsiya-rozdribnoi-torgivli"]){
      await page.goto(origin+route);
      const links=page.locator('main a[href="/rezervna-kasa"]');
      await expect(links.first()).toBeAttached();
      const count=await links.count();
      if(route==="/avtomatyzatsiya-magazynu"){
        await expect(page.locator('#grocery-store-workflow a[href="/rezervna-kasa"]')).toBeVisible();
      }
      for(let i=0;i<count;i++){
        if(i>0)await page.goto(origin+route);
        const link=links.nth(i);
        const disclosure=link.locator("xpath=ancestor::details[1]");
        if(await disclosure.count()&&(await disclosure.getAttribute("open"))===null)await disclosure.locator("summary").click();
        await expect(link).toBeVisible();
        await link.click();
        await expect(page).toHaveURL(origin+"/rezervna-kasa");
        await expect(page.locator("#reserve-cash")).toBeVisible();
      }
    }
  }finally{await context.close()}
});

test("Commercial scenario links preserve reviewed contextual navigation without JavaScript",async ({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:900},javaScriptEnabled:false});
  try{
    const page=await context.newPage();
    const routes=[
      ["/features","#sales","/avtomatyzatsiya-rozdribnoi-torgivli"],
      ["/oblik-tovariv-u-magazyni",".scenario-hero","/avtomatyzatsiya-zakupivel-i-skladu"],
      ["/avtomatyzatsiya-magazynu","#store-automation-scenarios","/avtomatyzatsiya-rozdribnoi-torgivli"],
      ["/programa-dlya-nevelykogo-magazynu",".scenario-section.soft","/avtomatyzatsiya-magazynu#grocery-store-workflow"]
    ];
    for(const [source,section,target] of routes){
      await page.goto(origin+source);
      const link=page.locator('main '+section+' a[href="'+target+'"]').first();
      await expect(link).toBeVisible();
      await link.click();
      await expect(page).toHaveURL(origin+target);
      const [path,fragment]=target.split("#");
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href","https://outpost.com.ua"+path);
      await expect(page.locator("html")).toHaveAttribute("lang","uk");
      await expect(page.locator(fragment?"#"+fragment+" h2":"main h1")).toBeVisible();
    }
  }finally{await context.close()}
});

test("Accounting source cards connect to the corresponding operational scenarios without JavaScript",async ({browser})=>{
  const source="/buhgalterskyi-oblik-dlya-magazynu";
  const journeys=[
    ["Продажі та повернення","/avtomatyzatsiya-rozdribnoi-torgivli","retail-sales-workflow"],
    ["Закупівлі й постачальники","/avtomatyzatsiya-zakupivel-i-skladu","partial-delivery-example"],
    ["Запаси","/oblik-tovariv-u-magazyni","inventory-tour"]
  ];
  for(const width of [320,390,1440]){
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      for(const [heading,route,fragment] of journeys){
        await page.goto(origin+source);
        await expect(page.locator("main h1")).toHaveText("Бухгалтерський облік для магазину");
        await expect(page.locator('.scenario-hero a[href="/buhgalteriya"]')).not.toHaveCount(0);
        const card=page.locator("main .scenario-card").filter({has:page.getByRole("heading",{name:heading,exact:true})});
        await expect(card).toHaveCount(1);
        const link=card.locator('a[href="'+route+'#'+fragment+'"]');
        await expect(link).toBeVisible();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
        await link.click();
        await expect(page).toHaveURL(origin+route+"#"+fragment);
        await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href","https://outpost.com.ua"+route);
        await expect(page.locator("html")).toHaveAttribute("lang","uk");
        await expect(page.locator("#"+fragment+" h2")).toBeVisible();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      }
    }finally{await context.close()}
  }
});

test("FOP accounting landing directs visitors to the dedicated installer and checksum without JavaScript",async ({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:900},javaScriptEnabled:false});
  try{
    const page=await context.newPage();
    const source="/buhgalterska-programa-dlya-fop";
    for(const section of [".scenario-hero",".scenario-cta"]){
      await page.goto(origin+source);
      await expect(page.locator(".scenario-hero-copy")).toContainText("не каса магазину чи універсальний сервіс подання податкової звітності ФОП");
      const link=page.locator('main '+section+' a[href="/buhgalteriya#accounting-download"]');
      await expect(link).toBeVisible();
      await link.click();
      await expect(page).toHaveURL(origin+"/buhgalteriya#accounting-download");
      const download=page.locator("#accounting-download");
      await expect(download.locator("h2")).toBeVisible();
      await expect(download).toContainText("не має Authenticode-підпису");
      await expect(download.locator('a[download][href$=".exe"]')).toBeVisible();
      await expect(download.locator('a[href$=".sha256.txt"]')).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    }
  }finally{await context.close()}
});

test("Loyalty links connect commercial hub and retail workflow to the real six-frame tour without JavaScript",async ({browser})=>{
  const retail="/avtomatyzatsiya-rozdribnoi-torgivli";
  const hub="/avtomatyzatsiya-magazynu";
  for(const width of [320,390,1440]){
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      await page.goto(origin+hub);
      const link=page.locator('main .scenario-card a[href="'+retail+'#loyalty-tour"]');
      await expect(link).toHaveCount(1);
      await expect(link).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      await link.click();
      await expect(page).toHaveURL(origin+retail+"#loyalty-tour");
      const tour=page.locator("#loyalty-tour");
      await expect(tour.locator("h2")).toContainText("Автоматизація програми лояльності");
      await expect(tour.locator(".tour-shot a[href$='.webp']")).toHaveCount(6);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href","https://outpost.com.ua"+retail);
      await page.goto(origin+retail);
      const card=page.locator("#retail-sales-workflow .scenario-card").filter({has:page.getByRole("heading",{name:"Клієнт: знижки й бонуси",exact:true})});
      await expect(card.locator('a[href="/prodazh-v-borg"]')).toBeVisible();
      await card.locator('a[href="#loyalty-tour"]').click();
      await expect(page).toHaveURL(origin+retail+"#loyalty-tour");
      await expect(tour.locator("h2")).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    }finally{await context.close()}
  }
});

test("Retail owner links lead to director reporting and transparent automation costs without JavaScript",async ({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:900},javaScriptEnabled:false});
  try{
    const page=await context.newPage();
    const source="/avtomatyzatsiya-rozdribnoi-torgivli";
    await page.goto(origin+source);
    const owner=page.locator("#retail-sales-workflow .scenario-card").filter({has:page.getByRole("heading",{name:"Власник: результати продажів",exact:true})});
    const director=owner.locator('a[href="/kabinet-dyrektora"]');
    await expect(director).toBeVisible();
    await expect(owner.locator('a[href="/avtomatyzatsiya-zakupivel-i-skladu"]')).toHaveCount(0);
    await director.click();
    await expect(page).toHaveURL(origin+"/kabinet-dyrektora");
    await expect(page.locator("main h1")).toContainText("Кабінет директора");
    await page.goto(origin+source);
    const costs=page.locator('main .scenario-related a[href="/avtomatyzatsiya-magazynu#store-automation-cost"]');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await expect(costs).toBeVisible();
    await costs.click();
    await expect(page).toHaveURL(origin+"/avtomatyzatsiya-magazynu#store-automation-cost");
    const section=page.locator("#store-automation-cost");
    await expect(section.locator("h2")).toBeVisible();
    await expect(section).toContainText("2 000 грн");
    await expect(section).toContainText("4 000 грн");
    await expect(section).toContainText("зовнішні послуги можуть мати власну вартість");
  }finally{await context.close()}
});


for(const route of ["/interfeis","/modules","/oblik-tovariv-u-magazyni"]){
  test("scoped CSS candidate parity "+route,async({browser})=>{
    test.setTimeout(360000);
    const {routes,expectedRouteCss}=await import("./generate_route_scoped_css.mjs");
    const cfg=routes.find(x=>x.route===route);
    const cssPath=cfg.target.slice(4);
    const original=fs.readFileSync(path.join(repoRoot,cfg.base),"utf8");
    const css=fs.readFileSync(path.join(repoRoot,cfg.target),"utf8");
    expect(css).toBe(expectedRouteCss().get(cfg.target));
    expect(Buffer.byteLength(original)-Buffer.byteLength(css)).toBeGreaterThanOrEqual(29000);
    for(const width of [320,390,780,1121,1440]){
      const context=await browser.newContext({viewport:{width,height:900},reducedMotion:"reduce",serviceWorkers:"block"});
      await context.route("**/*",r=>{const u=new URL(r.request().url());return u.origin===origin&&!u.pathname.startsWith("/api/")&&!u.pathname.startsWith("/downloads/")?r.continue():r.abort();});
      const page=await context.newPage();
      await page.route(origin+cssPath,r=>r.fulfill({status:200,contentType:"text/css; charset=utf-8",body:original}));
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
          },{cssPath,css});
          console.log("SCOPE_PARITY "+JSON.stringify({route,width,scenario,...result}));
          expect(result.mismatches).toEqual([]);
          expect(result.overflow).toBeLessThanOrEqual(2);
        }
      }finally{await context.close();}
    }
  });
}


test("Features learning cards are usable without JavaScript and use real guide links",async ({browser})=>{
  const topics=[["first-sale","Перший продаж","/programa-dlya-kasy-windows#sale-tour-heading"],["mixed-payment","Змішана оплата","/avtomatyzatsiya-rozdribnoi-torgivli#retail-mixed-payment-example"],["returns","Повернення товару","/avtomatyzatsiya-rozdribnoi-torgivli#retail-sales-workflow"],["debt","Продаж у борг","/prodazh-v-borg#debt-sale-gallery"],["catalog","Каталог, штрихкоди й ціни","/interfeis#products"],["purchase","Закупівля і часткове приймання","/avtomatyzatsiya-zakupivel-i-skladu#partial-delivery-example"],["inventory","Інвентаризація","/oblik-tovariv-u-magazyni#inventory-tour"],["writeoff","Списання","/oblik-tovariv-u-magazyni#writeoff-tour"],["loyalty","Акції та бонуси","/avtomatyzatsiya-rozdribnoi-torgivli#loyalty-tour"],["batch","Партії та FEFO","/modules#batch-registry-tour"],["fiscal","ПРРО та апаратний РРО","/support#fiscal-faq"],["management","Кабінет директора","/kabinet-dyrektora#director-tour"],["backup","Резервні копії й оновлення","/support#updates-faq"],["reserve","Резервна каса на телефоні","/rezervna-kasa#reserve-reconcile"],["accounting","OutPOSt Бухгалтерія","/buhgalteriya#outpost-import"]];
  for(const width of [320,390,1440]){
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      await page.goto(origin+"/features",{waitUntil:"domcontentloaded"});
      await page.locator('.page-hero a[href="#feature-learning"]').click();
      await expect(page).toHaveURL(origin+"/features#feature-learning");
      const learning=page.locator("#feature-learning");
      const cards=learning.locator("[data-feature-lessons] > details");
      await expect(cards).toHaveCount(topics.length);
      for(const [id,title,target] of topics){
        const card=learning.locator("#learn-"+id);
        const summary=card.locator("summary");
        await expect(summary).toHaveText(title);
        await expect(card).not.toHaveAttribute("open","");
        await summary.focus();
        await page.keyboard.press("Enter");
        await expect(card).toHaveAttribute("open","");
        await expect(card.locator("ol > li")).toHaveCount(3);
        const link=card.locator('a[href="'+target+'"]');
        await expect(link).toBeVisible();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(2);
        await summary.press("Enter");
        await expect(card).not.toHaveAttribute("open","");
      }
    }finally{await context.close();}
  }
  const context=await browser.newContext({javaScriptEnabled:false});
  try{
    const page=await context.newPage();
    for(const [, ,target] of topics){
      const response=await page.request.get(origin+target.split("#")[0]);
      expect(response.status()).toBe(200);
      await page.goto(origin+target,{waitUntil:"domcontentloaded"});
      const id=target.split("#")[1];
      await expect(page.locator('[id="'+id+'"]')).toHaveCount(1);
    }
  }finally{await context.close();}
});


for(const width of [320,390,1440]){
  test(`One course page supports sidebar, direct lesson links and self-check without JavaScript at ${width}px`,async({browser})=>{
    const context=await browser.newContext({viewport:{width,height:900},javaScriptEnabled:false});
    try{
      const page=await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(origin+"/features",{waitUntil:"domcontentloaded"});
      const entry=page.locator('#feature-learning a[href="/navchannia"]');
      await expect(entry).toBeVisible();
      await entry.press("Enter");
      await expect(page).toHaveURL(origin+"/navchannia");
      await page.waitForLoadState("load");
      await expect(page.locator(".learning-layout")).toHaveCSS("display","grid");
      await expect(page.getByRole("heading",{level:1,name:"Навчання OutPOSt"})).toBeVisible();
      await expect(page.locator("ol.learning-map li")).toHaveCount(16);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(2);
      const sidebar=page.getByRole("navigation",{name:"Зміст навчання"});
      const box=await sidebar.boundingBox();
      const lessonBox=await page.locator("#persha-zmina-i-prodazh").boundingBox();
      if(width>=900) expect(box.x+box.width).toBeLessThanOrEqual(lessonBox.x+1);
      else expect(box.y+box.height).toBeLessThanOrEqual(lessonBox.y+1);
      const first=sidebar.getByRole("link",{name:"Перша зміна і продаж"});
      await first.focus();
      await first.press("Enter");
      const deepLink=origin+"/navchannia#persha-zmina-i-prodazh";
      await expect(page).toHaveURL(deepLink);
      const reopened=await context.newPage();
      reopened.setDefaultTimeout(5000);
      const response=await reopened.goto(deepLink,{waitUntil:"domcontentloaded"});
      expect(response.ok()).toBe(true);
      await expect(reopened.locator("article:target h2").first()).toHaveText("Перша зміна і продаж");
      await reopened.close();
      await sidebar.getByRole("link",{name:"Перевірте себе"}).press("Enter");
      await expect(page).toHaveURL(origin+"/navchannia#lesson-check");
      await expect(page.locator("#lesson-steps .learning-step")).toHaveCount(5);
      const summary=page.locator("#lesson-check summary").first();
      await summary.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByText("65 грн:",{exact:false})).toBeVisible();
      await expect(page.getByRole("link",{name:"Відкрити спрощене онлайн-демо"})).toHaveAttribute("href","/demo");
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(2);
    } finally {await context.close();}
  });
}


test("download task picker switches editions without changing official targets", async ({page}) => {
  for (const [url, lite, accounting] of [
    ["/download", "#lite-download", "#accounting-download"],
    ["/en/download", "/download#lite-download", "/buhgalteriya#accounting-download"]
  ]) {
    for (const width of [320, 1280]) {
      await page.setViewportSize({width,height:900});
      await page.goto(origin + url, {waitUntil:"domcontentloaded"});
      const picker=page.locator(".download-task-picker");
      await expect(picker.locator("#task-panel-retail .task-cta")).toHaveAttribute("href","/setup/OutPOSt-Setup.exe");
      await expect(picker.locator("#task-panel-retail")).toBeVisible();
      await expect(picker.locator("#task-panel-lite")).toBeHidden();
      await picker.locator('label[for="task-lite"]').click();
      await expect(picker.locator("#task-lite")).toBeChecked();
      await expect(picker.locator("#task-panel-lite")).toBeVisible();
      await expect(picker.locator("#task-panel-lite .task-cta")).toHaveAttribute("href",lite);
      await expect(picker.locator("#task-panel-retail")).toBeHidden();
      await picker.locator("#task-lite").press("ArrowRight");
      await expect(picker.locator("#task-accounting")).toBeChecked();
      await expect(picker.locator("#task-panel-accounting .task-cta")).toHaveAttribute("href",accounting);
      await expect(picker.locator("#task-panel-accounting")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      if (url === "/download") {
        await picker.locator("#task-panel-accounting .task-cta").click();
        await expect(page).toHaveURL(origin + "/download#accounting-download");
        await expect(page.locator("#accounting-download a[download]")).toBeVisible();
      }
    }
  }
});
