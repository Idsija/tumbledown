// The online panel: host a game and send the link, or wait in a game a friend sent you, with the four cars and who
// is driving each.

const el = (tag: string, cls: string, parent: HTMLElement, text = '') => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  parent.appendChild(e);
  return e;
};

export interface LobbyView {
  mode: 'choose' | 'connecting' | 'host' | 'guest' | 'error';
  code?: string;
  link?: string;
  /** the four cars: colour, name and who drives it */
  cars?: { colour: string; name: string; who: string; you: boolean }[];
  message?: string;
}

export class Lobby {
  readonly root: HTMLElement;
  private card: HTMLElement;

  constructor(private on: { host: () => void; join: (code: string) => void; start: () => void; back: () => void }) {
    this.root = el('div', 'menu lobby gone', document.body);
    this.card = el('div', 'menu-card', this.root);
  }

  show(on: boolean) {
    this.root.classList.toggle('gone', !on);
  }

  get open() {
    return !this.root.classList.contains('gone');
  }

  render(v: LobbyView) {
    const c = this.card;
    c.textContent = '';
    el('h1', '', c, 'Play online');
    if (v.mode === 'choose') {
      el('p', 'rule', c, 'Host a game and send the link to up to three friends. No accounts: whoever opens the link joins your game. Empty cars are driven by the computer.');
      const row = el('div', 'menu-row', c);
      const h = el('button', 'go', row, 'Host a game') as HTMLButtonElement;
      h.onclick = () => this.on.host();
      const join = el('div', 'join-row', c);
      el('span', 'keys', join, 'Got a code?');
      const input = el('input', 'code', join) as HTMLInputElement;
      input.placeholder = 'ABCDE';
      input.maxLength = 5;
      input.autocomplete = 'off';
      input.spellcheck = false;
      const j = el('button', 'go alt small', join, 'Join') as HTMLButtonElement;
      j.onclick = () => input.value.trim() && this.on.join(input.value);
      input.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && input.value.trim()) this.on.join(input.value);
      };
    } else if (v.mode === 'connecting') {
      el('p', 'rule', c, v.message ?? 'Connecting…');
    } else if (v.mode === 'error') {
      el('p', 'rule', c, v.message ?? 'Something went wrong.');
    } else {
      if (v.mode === 'host') {
        el('p', 'rule', c, 'Send this link to up to three friends. Start when everyone is in.');
        const box = el('div', 'link-row', c);
        const input = el('input', 'link', box) as HTMLInputElement;
        input.readOnly = true;
        input.value = v.link ?? '';
        input.onfocus = () => input.select();
        const copy = el('button', 'go alt small', box, 'Copy link') as HTMLButtonElement;
        copy.onclick = () => {
          input.select();
          const done = () => (copy.textContent = 'Copied');
          navigator.clipboard?.writeText(input.value).then(done, () => document.execCommand?.('copy') && done());
        };
      } else {
        el('p', 'rule', c, `Game ${v.code}. Waiting for the host to start.`);
      }
      const list = el('div', 'seats', c);
      for (const car of v.cars ?? []) {
        const row = el('div', 'seat' + (car.you ? ' you' : ''), list);
        row.style.setProperty('--c', car.colour);
        el('span', 'dot', row);
        el('span', 'nm', row, car.name);
        el('span', 'who', row, car.who);
      }
      if (v.message) el('p', 'keys', c, v.message);
      if (v.mode === 'host') {
        const row = el('div', 'menu-row', c);
        const s = el('button', 'go', row, 'Start') as HTMLButtonElement;
        s.onclick = () => this.on.start();
      }
    }
    const back = el('button', 'back', c, v.mode === 'host' || v.mode === 'guest' ? 'Leave' : 'Back') as HTMLButtonElement;
    back.onclick = () => this.on.back();
  }
}
