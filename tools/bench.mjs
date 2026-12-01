// Rough frame-cost breakdown: node tools/bench.mjs [query]
// Times a few frames with parts of the scene switched off. In headless Chromium this is software rendering
// (SwiftShader), so the numbers only show which parts cost most relative to each other, not real frame rates.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright'); }
const { chromium } = pw;
const [, , query = ''] = process.argv;
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(`http://localhost:${process.env.PORT ?? 5173}/?${query}`);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
await page.evaluate(() => window.__game.teleport(516));
const sets = (process.env.SETS ? JSON.parse(process.env.SETS) : [[], ['grass'], ['flowers'], ['trees'], ['bushes'], ['ground'], ['water'], ['shadows'], ['post'], ['grass', 'flowers', 'trees', 'bushes', 'shadows', 'post']]);
const N = Number(process.env.FRAMES ?? 4);
for (const off of sets) {
  const ms = await page.evaluate(async ([o, n]) => {
    window.__game.toggle(o, true);
    const raf = () => new Promise((r) => requestAnimationFrame(r));
    await raf();
    await raf();
    const t0 = performance.now();
    for (let i = 0; i < n; i++) await raf();
    const ms = (performance.now() - t0) / n;
    window.__game.toggle(o, false);
    return ms;
  }, [off, N]);
  console.log(`${(off.length ? 'without ' + off.join(', ') : 'everything').padEnd(60)} ${ms.toFixed(0)} ms`);
}
await browser.close();
