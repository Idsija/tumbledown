// What's drawn over the picture: the score for each car, the big words in the middle (3, 2, 1, Go, who won), the
// start menu, and the frame-rate and quality chip in the corner.

import { RULES, type Match, type Racer } from './match';

const el = (tag: string, cls: string, parent: HTMLElement, text = '') => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  parent.appendChild(e);
  return e;
};

export class Hud {
  private root: HTMLElement;
  private board: HTMLElement;
  private chips: { box: HTMLElement; pips: HTMLElement[]; name: HTMLElement }[] = [];
  private banner: HTMLElement;
  private sub: HTMLElement;
  readonly menu: HTMLElement;
  readonly perf: HTMLElement;
  readonly qualityBtn: HTMLButtonElement;
  readonly fpsEl: HTMLElement;
  private lastBanner = '';

  constructor(
    match: Match,
    onStart: (humans: number) => void,
    onQuality: () => void,
  ) {
    this.root = el('div', 'game-hud', document.body);
    this.board = el('div', 'board', this.root);
    for (const r of match.racers) {
      const box = el('div', 'chip', this.board);
      box.style.setProperty('--c', r.colour);
      const name = el('span', 'name', box, r.name);
      const pipsBox = el('span', 'pips', box);
      const pips: HTMLElement[] = [];
      for (let i = 0; i < RULES.toWin; i++) pips.push(el('i', '', pipsBox));
      this.chips.push({ box, pips, name });
    }
    this.banner = el('div', 'banner', this.root);
    this.sub = el('div', 'banner-sub', this.root);

    // the start menu
    this.menu = el('div', 'menu', document.body);
    const card = el('div', 'menu-card', this.menu);
    el('h1', '', card, 'Tumbledown');
    el('p', 'rule', card, 'Stay in the picture. Fall behind the camera or off the edge and you are out. The last car still rolling takes the round. First to five wins.');
    const row = el('div', 'menu-row', card);
    const b1 = el('button', 'go', row, '1 player') as HTMLButtonElement;
    const b2 = el('button', 'go alt', row, '2 players') as HTMLButtonElement;
    b1.onclick = () => onStart(1);
    b2.onclick = () => onStart(2);
    el('p', 'keys', card, 'Player 1: W A S D, Space to drift.  Player 2: arrow keys, Enter to drift.  One player can use either.  Gamepads work too.');
    el('p', 'keys touch-only', card, 'On a phone: drag on the left to steer, buttons on the right.');

    // frame rate and quality
    this.perf = el('div', 'perf', document.body);
    this.fpsEl = el('span', 'fps', this.perf, '');
    this.qualityBtn = el('button', 'quality', this.perf, '') as HTMLButtonElement;
    this.qualityBtn.onclick = (e) => {
      e.stopPropagation();
      onQuality();
    };
  }

  showMenu(on: boolean) {
    this.menu.classList.toggle('gone', !on);
    this.board.classList.toggle('gone', on);
    this.root.classList.toggle('menu-open', on);
    document.body.classList.toggle('menu-open', on);
  }

  private toastEl: HTMLElement | null = null;
  private toastTimer = 0;
  /** a short line under the score: "Blue is out" */
  toast(text: string, colour: string) {
    if (!this.toastEl) this.toastEl = el('div', 'toast', this.root);
    this.toastEl.textContent = text;
    this.toastEl.style.setProperty('--c', colour);
    this.toastEl.classList.remove('show');
    void this.toastEl.offsetWidth;
    this.toastEl.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl?.classList.remove('show'), 1400);
  }

  setQuality(label: string) {
    this.qualityBtn.textContent = `Quality: ${label}`;
  }

  setFps(fps: number, scale: number) {
    this.fpsEl.textContent = `${Math.round(fps)} fps${scale < 0.99 ? ` · ${Math.round(scale * 100)}% res` : ''}`;
  }

  update(match: Match, humanNames: (r: Racer) => string) {
    match.racers.forEach((r, i) => {
      const c = this.chips[i];
      c.box.classList.toggle('out', !r.alive && match.state !== 'attract');
      c.box.classList.toggle('lead', match.leader() === r && match.state === 'race');
      c.name.textContent = humanNames(r);
      c.pips.forEach((p, k) => p.classList.toggle('on', k < r.points));
    });
    let big = '',
      small = '';
    if (match.state === 'countdown') {
      const n = Math.ceil(3 - match.t);
      big = n > 0 ? String(n) : 'Go!';
      small = match.round === 1 ? '' : `Round ${match.round}`;
    } else if (match.state === 'race' && match.t < 0.8) big = 'Go!';
    else if (match.state === 'roundOver') {
      const w = match.roundWinner;
      big = w ? `${w.name} takes it` : 'Nobody left';
      small = `Round ${match.round}`;
    } else if (match.state === 'matchOver') {
      const w = match.matchWinner!;
      big = `${w.name} wins!`;
      small = match.humans > 0 ? 'Press Enter or tap for a rematch' : '';
    }
    const key = big + '|' + small;
    if (key !== this.lastBanner) {
      this.lastBanner = key;
      this.banner.textContent = big;
      this.sub.textContent = small;
      const w = match.state === 'roundOver' ? match.roundWinner : match.state === 'matchOver' ? match.matchWinner : null;
      this.banner.style.color = w ? w.colour : '';
      // restart the pop animation
      this.banner.classList.remove('pop');
      void this.banner.offsetWidth;
      if (big) this.banner.classList.add('pop');
    }
  }
}
