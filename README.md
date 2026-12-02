# Tumbledown

An original top-down arcade racer for the browser. Four cars share one picture, and the camera pulls back as they
spread out, but only so far: when it can't, the car at the back is out. Tumble off a cliff and you are out too. The
last car left takes the round. Everyone starts on 6 points; a round gives +2 to the winner, +1 to the runner-up, −1 to
the second car out and −2 to the first. First to 12 wins.

Play it at **https://idsija.github.io/tumbledown/** (once GitHub Pages is switched on, see below).

## Playing

- **One player:** W A S D or the arrow keys, Space to drift, E to fire. Gamepads and touch work too.
- **Two players on one keyboard:** player 1 has W A S D, Space and E; player 2 has the arrows, Enter and /.
- **Online:** press Online, then Host a game, and send the link to up to three friends. No accounts. Cars nobody
  drives are the computer's. Whoever opens the link joins; the host presses Start.
- Drive through the orange crates for a weapon: rocket, mortar, mines, oil, ram or magnet. Out of the round? Steer
  the bomb sight and drop bombs on the ones still in.

## How online play works

The host's browser runs the real game (physics, rules, weapons) and sends a snapshot 30 times a second; each guest
draws the game from those, a tenth of a second behind, and sends back its controls. Browsers talk to each other
directly over WebRTC data channels ([Trystero](https://github.com/dmotz/trystero)); public Nostr relays are used
only to introduce them, and the game's own messages never pass through a server. There is no server to run.

Some strict networks (some offices, some mobile carriers) block direct connections between browsers. Those would
need a TURN relay server, which this game does not have.

## Publishing (GitHub Pages)

`.github/workflows/pages.yml` builds the game and publishes it on every push to `main`. It needs Pages switched on
once: in the repository, **Settings → Pages → Build and deployment → Source: GitHub Actions**. Then re-run the
"Publish the game" workflow (or push to `main`).

## Working on it

```sh
npm install
npm run dev            # http://localhost:5173
npm run check          # type check
npm run build          # the site, in dist/
npm run build:single   # one self-contained HTML file, in dist-single/
```

Test tools in `tools/` (they use the Chromium that Playwright installs):

- `npx tsx tools/match.ts 1` plays a whole match headless with four computer drivers and weapons, and counts what
  happened.
- `node tools/shot.mjs out.png "q=high" '[steps]'` takes screenshots of scripted scenes.
- `node tools/online.mjs out/` plays an online game between two pages on one machine (`?net=local` links them
  over BroadcastChannel). With `node tools/relay.mjs` running and `RELAY=ws://localhost:7447`, it tests the real
  WebRTC path through a local relay instead.
- `node tools/bench.mjs` times frames with parts of the scene switched off.
