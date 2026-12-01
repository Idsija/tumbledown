// Screenshot helper for development: node tools/shot.mjs <out.png> [url-query] [script.json]
// Opens the game in headless Chromium (WebGL 2 through SwiftShader: no GPU here), waits for it to load, optionally
// drives the car with a list of timed controls, and saves a screenshot.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright'); }
const { chromium } = pw;
const [, , out = 'shots/shot.png', query = '', drive = '[]', w = '1280', h = '720'] = process.argv;
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: +w, height: +h } });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(`http://localhost:${process.env.PORT ?? 5173}/?${query}`);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 }).catch(() => {});
const steps = JSON.parse(drive);
if (process.env.TOP) await page.evaluate(() => window.__game.topView(true));
for (const s of steps) {
  if (s.js) await page.evaluate(s.js);
  if (s.shot) {
    await page.screenshot({ path: s.shot, timeout: 90000 }).catch((e) => console.log('SHOT FAILED', e.message.split('\n')[0]));
    continue;
  }
  if (s.at !== undefined) await page.evaluate((i) => window.__game.teleport(i), s.at);
  if (s.sim) await page.evaluate(([sec, c]) => window.__game.simAhead(sec, c), [s.sim, s.c ?? null]);
  else {
    await page.evaluate((c) => window.__game.setControls(c), s.c ?? null);
    await page.waitForTimeout(s.ms ?? 500);
  }
}
await page.waitForTimeout(800);
await page.screenshot({ path: out, timeout: 90000 }).catch((e) => console.log("SHOT FAILED", e.message.split("\n")[0]));
const state = await page.evaluate(() => { const g = window.__game; if (!g) return null; const t = g.car.body.translation(); return { x: t.x.toFixed(1), y: t.y.toFixed(1), z: t.z.toFixed(1), speed: g.car.speed.toFixed(1), grounded: g.car.grounded }; });
console.log(JSON.stringify(state));
console.log(logs.slice(0, 30).join('\n'));
await browser.close();
