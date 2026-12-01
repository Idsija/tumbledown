// Two players on one machine: a host page and a guest page in one headless browser, linked over BroadcastChannel
// (?net=local). The guest joins by the host's link, the host starts, the guest drives, and both take a picture.
// node tools/online.mjs <out-dir>
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright'); }
const { chromium } = pw;
const out = process.argv[2] ?? 'shots';
// RELAY=ws://localhost:7447 tests the real browser-to-browser path through a local relay (tools/relay.mjs)
const base = `http://localhost:${process.env.PORT ?? 5173}/?${process.env.RELAY ? 'relay=' + process.env.RELAY : 'net=local'}&q=low`;
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
const ctx = await browser.newContext({ viewport: { width: 960, height: 540 } });
const logs = [];
const open = async (name, url) => {
  const p = await ctx.newPage();
  p.on('console', (m) => m.type() !== 'warning' && logs.push(`${name} [${m.type()}] ${m.text()}`));
  p.on('pageerror', (e) => logs.push(`${name} [pageerror] ${e.message}`));
  await p.goto(url);
  await p.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
  return p;
};
const host = await open('host', base);
// the way a person does it: Online, then Host a game
await host.click('button.go.online');
await host.getByRole('button', { name: 'Host a game' }).click();
await host.waitForFunction(() => !!window.__game.online.session(), null, { timeout: 30000 });
const link = await host.evaluate(() => document.querySelector('.lobby input.link')?.value);
console.log('link', link);
const guest = await open('guest', link);
await host.waitForFunction(() => window.__game.online.session().seats.length === 2, null, { timeout: 60000 });
await host.screenshot({ path: `${out}/lobby-host.png` });
await guest.screenshot({ path: `${out}/lobby-guest.png` });
console.log('seats', await host.evaluate(() => JSON.stringify(window.__game.online.session().seats.map((s) => s.slot))));
await host.getByRole('button', { name: 'Start' }).click();
await guest.waitForFunction(() => window.__game.online.guest(), null, { timeout: 20000 });
// the guest holds the throttle and steers a little; wait through the countdown
await guest.evaluate(() => window.__game.setControls({ throttle: 1, steer: 0.1 }));
const t0 = Date.now();
await host.waitForFunction(() => window.__game.match.state === 'race', null, { timeout: 120000 });
console.log('race after', ((Date.now() - t0) / 1000).toFixed(1), 's');
await host.waitForTimeout(4000);
const hs = await host.evaluate(() => { const m = window.__game.match; return JSON.stringify(m.racers.map((r) => ({ id: r.id, human: r.human, alive: r.alive, speed: +r.car.speed.toFixed(1), progress: Math.round(r.progress) }))); });
console.log('host sees', hs);
const gs = await guest.evaluate(() => { const m = window.__game.match; return JSON.stringify({ state: m.state, round: m.round, racers: m.racers.map((r) => ({ id: r.id, human: r.human, alive: r.alive, speed: +r.car.speed.toFixed(1), x: +r.view.root.position.x.toFixed(1), z: +r.view.root.position.z.toFixed(1) })) }); });
console.log('guest sees', gs);
// the guest fires whatever it has, and both take a picture
await guest.evaluate(() => { const g = window.__game; g.setControls({ throttle: 1, fire: true }); });
await guest.waitForTimeout(400);
await guest.evaluate(() => window.__game.setControls({ throttle: 1 }));
await host.screenshot({ path: `${out}/race-host.png` });
await guest.screenshot({ path: `${out}/race-guest.png` });
// the host goes back to the lobby: the guest follows
await host.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' })));
await host.keyboard.press('Escape');
await guest.waitForFunction(() => !window.__game.online.guest(), null, { timeout: 20000 }).then(() => console.log('guest back in lobby'), () => console.log('guest did NOT return to lobby'));
// then the host leaves altogether: the guest is told
await host.evaluate(() => window.__game.online.leave());
await guest.waitForFunction(() => document.querySelector('.lobby .rule')?.textContent?.includes('host has left'), null, { timeout: 20000 }).then(() => console.log('guest told the host left'), () => console.log('guest NOT told'));
await guest.screenshot({ path: `${out}/after-guest.png` });
console.log(logs.filter((l) => !l.includes('GL Driver')).slice(0, 40).join('\n'));
await browser.close();
