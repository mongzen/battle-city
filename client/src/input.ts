/* =====================================================================
 *  Keyboard and touch, merged into one input: { dir, fire }.
 *  Keyboard: arrows / WASD move (the last one held wins), Space / J fire, M mute.
 *  Touch: a direction pad on the left, a fire button on the right.
 *  onChange fires only when the input actually changes, so the network sees few messages.
 * ===================================================================== */
type Dir = -1 | 0 | 1 | 2 | 3;

const KEYS: Record<string, Dir | 'fire'> = {
  ArrowUp: 0, KeyW: 0, ArrowRight: 1, KeyD: 1, ArrowDown: 2, KeyS: 2, ArrowLeft: 3, KeyA: 3,
  Space: 'fire', KeyJ: 'fire',
};

export class Input {
  private held = new Set<string>();
  private dirStack: Dir[] = [];
  private touchDir: Dir = -1;
  private touchFire = false;
  private last = { dir: -2 as number, fire: false };
  enabled = false;
  onChange: (dir: Dir, fire: boolean) => void = () => {};
  onAnyKey: () => void = () => {};
  onKey: (code: string) => void = () => {};

  constructor() {
    window.addEventListener('keydown', (e) => {
      this.onAnyKey();
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      this.onKey(e.code);
      const a = KEYS[e.code];
      if (a === undefined || !this.enabled) return;
      e.preventDefault();
      if (this.held.has(e.code)) return;
      this.held.add(e.code);
      if (a !== 'fire') { this.dirStack = this.dirStack.filter((d) => d !== a); this.dirStack.push(a); }
      this.emit();
    });
    window.addEventListener('keyup', (e) => {
      const a = KEYS[e.code];
      if (a === undefined) return;
      this.held.delete(e.code);
      if (a !== 'fire' && ![...this.held].some((c) => KEYS[c] === a)) this.dirStack = this.dirStack.filter((d) => d !== a);
      this.emit();
    });
    window.addEventListener('blur', () => this.reset());
  }

  get dir(): Dir {
    if (this.touchDir !== -1) return this.touchDir;
    return this.dirStack.length ? this.dirStack[this.dirStack.length - 1] : -1;
  }
  get fire() { return this.touchFire || [...this.held].some((c) => KEYS[c] === 'fire'); }

  reset() {
    this.held.clear();
    this.dirStack = [];
    this.touchDir = -1;
    this.touchFire = false;
    this.emit();
  }

  /** Sends the current input again (after a reconnect). */
  resend() {
    this.last.dir = -2;
    this.emit();
  }

  private emit() {
    const d = this.enabled ? this.dir : -1, f = this.enabled && this.fire;
    if (d === this.last.dir && f === this.last.fire) return;
    this.last = { dir: d, fire: f };
    this.onChange(d, f);
  }

  /** Wires the on-screen pad and fire button. */
  bindTouch(pad: HTMLElement, fireBtn: HTMLElement) {
    const padTouches = new Map<number, true>();
    const fromPoint = (e: PointerEvent) => {
      const r = pad.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      if (Math.hypot(dx, dy) < r.width * 0.12) return -1 as Dir;
      return (Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0) as Dir;
    };
    const setPad = (d: Dir) => {
      this.touchDir = d;
      pad.dataset.dir = String(d);
      this.emit();
    };
    pad.addEventListener('pointerdown', (e) => {
      this.onAnyKey();
      pad.setPointerCapture(e.pointerId);
      padTouches.set(e.pointerId, true);
      setPad(fromPoint(e));
      e.preventDefault();
    });
    pad.addEventListener('pointermove', (e) => { if (padTouches.has(e.pointerId)) setPad(fromPoint(e)); });
    const padUp = (e: PointerEvent) => { padTouches.delete(e.pointerId); if (!padTouches.size) setPad(-1); };
    pad.addEventListener('pointerup', padUp);
    pad.addEventListener('pointercancel', padUp);

    const fire = (v: boolean) => (e: PointerEvent) => {
      this.onAnyKey();
      this.touchFire = v;
      fireBtn.classList.toggle('down', v);
      this.emit();
      e.preventDefault();
    };
    fireBtn.addEventListener('pointerdown', fire(true));
    fireBtn.addEventListener('pointerup', fire(false));
    fireBtn.addEventListener('pointercancel', fire(false));
    fireBtn.addEventListener('pointerleave', fire(false));
  }
}
