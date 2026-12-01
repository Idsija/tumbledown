// A tiny Nostr relay for testing online play on one machine, where the public relays can't be reached: it passes
// events between subscribers and keeps nothing. node tools/relay.mjs [port]  (then open the game with ?relay=ws://localhost:7447)
import { WebSocketServer } from 'ws';
const port = Number(process.argv[2] ?? 7447);
const wss = new WebSocketServer({ port });
const subs = new Map(); // socket -> Map(subId -> filters)
const match = (f, ev) => {
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  const x = ev.tags.find((t) => t[0] === 'x')?.[1];
  if (f['#x'] && !f['#x'].includes(x)) return false;
  return true;
};
wss.on('connection', (ws) => {
  subs.set(ws, new Map());
  ws.on('message', (raw) => {
    let m;
    try {
      m = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (m[0] === 'REQ') {
      subs.get(ws).set(m[1], m.slice(2));
      ws.send(JSON.stringify(['EOSE', m[1]]));
    } else if (m[0] === 'CLOSE') subs.get(ws).delete(m[1]);
    else if (m[0] === 'EVENT') {
      const ev = m[1];
      ws.send(JSON.stringify(['OK', ev.id, true, '']));
      for (const [s, list] of subs) for (const [id, filters] of list) if (filters.some((f) => match(f, ev))) s.send(JSON.stringify(['EVENT', id, ev]));
    }
  });
  ws.on('close', () => subs.delete(ws));
});
console.log(`relay on ws://localhost:${port}`);
