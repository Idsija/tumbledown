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
  private chips: { box: HTMLElement; pips: HTMLElement[]; name: HTMLElement; arm: HTMLElement; armKey: string }[] = [];
  private held: { box: HTMLElement; key: string }[] = [];
  private banner: HTMLElement;
  private edge: HTMLElement;
  private sub: HTMLElement;
  readonly menu: HTMLElement;
  readonly perf: HTMLElement;
  readonly qualityBtn: HTMLButtonElement;
  readonly fpsEl: HTMLElement;
  private lastBanner = '';
  /** the line under the winner's name when a match is over */
  rematchHint = 'Press Enter or tap for a rematch';

  constructor(
    match: Match,
    onStart: (humans: number) => void,
    onQuality: () => void,
    onOnline: () => void,
  ) {
    this.root = el('div', 'game-hud', document.body);
    this.board = el('div', 'board', this.root);
    for (const r of match.racers) {
      const box = el('div', 'chip', this.board);
      box.style.setProperty('--c', r.colour);
      const name = el('span', 'name', box, r.name);
      const pipsBox = el('span', 'pips', box);
      const pips: HTMLElement[] = [];
      if (RULES.toWin > 6) pipsBox.classList.add('many');
      for (let i = 0; i < RULES.toWin; i++) pips.push(el('i', '', pipsBox));
      const arm = el('span', 'arm gone', box);
      this.chips.push({ box, pips, name, arm, armKey: '' });
    }
    // what each person carries, big along the bottom
    for (let i = 0; i < 2; i++) this.held.push({ box: el('div', `held gone p${i}`, this.root), key: '' });
    // a red glow along the edges when your car is the one about to drop out
    this.edge = el('div', 'danger-edge', this.root);
    this.banner = el('div', 'banner', this.root);
    this.sub = el('div', 'banner-sub', this.root);

    // the start menu
    this.menu = el('div', 'menu', document.body);
    const card = el('div', 'menu-card', this.menu);
    el('h1', '', card, 'Tumbledown');
    el(
      'p',
      'rule',
      card,
      RULES.scoring === 'tug'
        ? 'Keep up. The camera pulls back as the cars spread out, but only so far: when it can\'t, the car at the back is out. Fall off the land and you are out too. The last car rolling takes the round.'
        : 'Keep up. The camera pulls back as the cars spread out, but only so far: when it can\'t, the car at the back is out. Fall off the land and you are out too. The last car rolling takes the round. First to five wins.',
    );
    if (RULES.scoring === 'tug')
      el('p', 'rule', card, 'Everyone starts on 6 points. Win a round +2, second +1, second out −1, first out −2. First to 12 wins.');
    const row = el('div', 'menu-row', card);
    const b1 = el('button', 'go', row, '1 player') as HTMLButtonElement;
    const b2 = el('button', 'go alt', row, '2 players') as HTMLButtonElement;
    const b3 = el('button', 'go online', row, 'Online') as HTMLButtonElement;
    b1.onclick = () => onStart(1);
    b2.onclick = () => onStart(2);
    b3.onclick = () => onOnline();
    el('p', 'rule', card, 'Drive through the orange crates for a weapon. Out of the round? Drop bombs on the ones still in.');
    el('p', 'keys', card, 'Player 1: W A S D, Space to drift, E to fire.  Player 2: arrow keys, Enter to drift, / to fire.  One player can use either.  Gamepads work too.');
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

  /** the weapon each car carries, on its chip: [label, colour] or null */
  setArms(match: Match, arm: (r: Racer) => [string, string] | null) {
    match.racers.forEach((r, i) => {
      const c = this.chips[i];
      const a = arm(r);
      const key = a ? a[0] + a[1] : '';
      if (key === c.armKey) return;
      c.armKey = key;
      c.arm.classList.toggle('gone', !a);
      if (a) {
        c.arm.textContent = a[0];
        c.arm.style.background = a[1];
      }
    });
  }

  /** what person i carries and how to use it, along the bottom; null hides it */
  setHeld(i: number, text: string | null, colour = '') {
    const h = this.held[i];
    const key = text ? text + colour : '';
    if (key === h.key) return;
    h.key = key;
    h.box.classList.toggle('gone', !text);
    if (text) {
      h.box.textContent = text;
      h.box.style.setProperty('--c', colour);
      h.box.classList.remove('pop');
      void h.box.offsetWidth;
      h.box.classList.add('pop');
    }
  }

  update(match: Match, humanNames: (r: Racer) => string, isMine: (r: Racer) => boolean = () => false) {
    this.root.classList.toggle('two', match.humans >= 2);
    const racing = match.state === 'race';
    const dangerCar = racing && match.dangerId >= 0 ? match.racers[match.dangerId] : null;
    const mine = !!dangerCar && dangerCar.alive && isMine(dangerCar);
    this.edge.classList.toggle('on', mine);
    this.edge.style.opacity = mine ? String(0.35 + 0.65 * match.danger) : '';
    match.racers.forEach((r, i) => {
      const c = this.chips[i];
      c.box.classList.toggle('danger', dangerCar === r && r.alive);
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
      if (RULES.scoring === 'tug') {
        const ch = match.racers
          .map((r) => ({ r, a: match.awards[r.id] }))
          .filter((x) => x.a !== 0)
          .sort((x, y) => y.a - x.a)
          .map((x) => `${x.r.name} ${x.a > 0 ? '+' : '−'}${Math.abs(x.a)}`);
        if (ch.length) small += ` · ${ch.join('  ')}`;
      }
    } else if (match.state === 'matchOver') {
      const w = match.matchWinner!;
      big = `${w.name} wins!`;
      small = match.humans > 0 ? this.rematchHint : '';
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
