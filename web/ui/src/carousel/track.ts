import { beginAnimation, endAnimation } from '../perf/animating';

/** Minimum settle animation duration in ms. */
const MIN_SETTLE_MS = 80;
/** Upper bound / default settle animation duration in ms (used for non-drag goTo calls). */
export const SETTLE_MS = 150;
const SETTLE_EASING = 'cubic-bezier(.2,.8,.2,1)';
/**
 * Backstop only. The settle ends on animation finish / transitionend, which fires after the
 * animation actually runs. It covers a transform that did not change and a page that was
 * hidden mid-settle.
 */
export const SETTLE_FALLBACK_MS = 1000;

export type SettleTarget = 'next' | 'prev' | 'rest';

export interface SettleOptions {
  /** Signed release velocity in px/ms. */
  velocity?: number;
}

interface SettleMeta {
  fromPx: number;
  toPx: number;
  duration: number;
  startTime: number;
}

/**
 * Scales settle duration from remaining distance (`abs(remainingPx) / width`) and speed
 * toward the target, clamped to [MIN_SETTLE_MS, SETTLE_MS].
 */
export function settleDurationMs(
  remainingPx: number,
  width: number,
  towardSpeedPxPerMs = 0,
): number {
  if (width <= 0) return SETTLE_MS;
  const distanceRatio = Math.min(1, Math.abs(remainingPx) / width);
  if (distanceRatio === 0) return MIN_SETTLE_MS;
  let duration = SETTLE_MS * distanceRatio;
  const speed = Math.abs(towardSpeedPxPerMs);
  if (speed > 0) {
    duration = Math.min(duration, Math.abs(remainingPx) / speed);
  }
  return Math.round(Math.max(MIN_SETTLE_MS, Math.min(SETTLE_MS, duration)));
}

function parseTranslateX(transform: string): number | null {
  if (!transform || transform === 'none') return null;
  const t3d = /translate3d\(\s*([+-]?\d*\.?\d+)px/.exec(transform);
  if (t3d?.[1] !== undefined) {
    const val = Number(t3d[1]);
    return Number.isFinite(val) ? val : null;
  }
  const mat = /matrix\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*([+-]?\d*\.?\d+)/.exec(transform);
  if (mat?.[1] !== undefined) {
    const val = Number(mat[1]);
    return Number.isFinite(val) ? val : null;
  }
  return null;
}

/**
 * Moves the carousel track. The finger offset is written in a rAF, never through React.
 * Settles run via the Web Animations API on transform (with a CSS-transition fallback
 * where `animate` is unavailable, e.g. jsdom) with zero synchronous forced reflows.
 * Keeps `will-change: transform` warm between swipes and balances beginAnimation()/endAnimation().
 */
export class TrackAnimator {
  private gestureActive = false;
  private isSettling = false;
  private frame: number | null = null;
  private dragPx = 0;
  private cancelSettle: (() => void) | null = null;
  private activeAnimation: Animation | null = null;
  private settleMeta: SettleMeta | null = null;

  constructor(private readonly track: HTMLElement) {}

  /** A gesture or a settle is running. */
  get busy(): boolean {
    return this.gestureActive || this.isSettling;
  }

  get gesturing(): boolean {
    return this.gestureActive;
  }

  get settling(): boolean {
    return this.isSettling;
  }

  beginGesture(): void {
    this.gestureActive = true;
    this.track.style.willChange = 'transform';
    this.track.style.transition = 'none';
  }

  /** Schedules the finger offset for the next frame. Only the latest value is written. */
  drag(px: number): void {
    this.dragPx = px;
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.track.style.transform = `translate3d(${this.dragPx}px, 0px, 0px)`;
    });
  }

  endGesture(): void {
    this.gestureActive = false;
  }

  /**
   * Cancels an in-flight settle without invoking its completion callback, freezing
   * the track at its current interpolated offset (in px).
   */
  interrupt(): number {
    this.cancelFrame();
    const frozenPx = this.readCurrentOffsetPx();
    if (this.cancelSettle !== null) {
      const cancel = this.cancelSettle;
      this.cancelSettle = null;
      cancel();
    }
    this.dragPx = frozenPx;
    this.track.style.transition = 'none';
    this.track.style.transform = `translate3d(${frozenPx}px, 0px, 0px)`;
    return frozenPx;
  }

  /**
   * Animates the track to one screen width left (next), right (prev) or back to rest.
   * `done` runs once, when the animation finishes or the fallback timer fires.
   */
  settle(target: SettleTarget, done: () => void, options?: SettleOptions): void {
    this.cancelFrame();
    this.gestureActive = false;
    const width = this.track.clientWidth;
    const toPx = target === 'next' ? -width : target === 'prev' ? width : 0;
    const fromPx = this.dragPx;
    const delta = toPx - fromPx;
    const velocity = options?.velocity ?? 0;
    const towardSpeed =
      velocity !== 0 && Math.sign(velocity) === Math.sign(delta) ? Math.abs(velocity) : 0;
    const prefersReducedMotion =
      (typeof document !== 'undefined' &&
        (document.documentElement.dataset.motion === 'reduced' ||
          document.body.dataset.motion === 'reduced' ||
          (typeof this.track.closest === 'function' &&
            this.track.closest('[data-motion="reduced"]') !== null))) ||
      (typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const duration = prefersReducedMotion ? 0 : settleDurationMs(delta, width, towardSpeed);
    const fromTransform = `translate3d(${fromPx}px, 0px, 0px)`;
    const toTransform = `translate3d(${toPx}px, 0px, 0px)`;

    this.isSettling = true;
    this.settleMeta = { fromPx, toPx, duration, startTime: performance.now() };
    beginAnimation();
    this.track.style.willChange = 'transform';

    let timer: ReturnType<typeof setTimeout> | null = null;
    let anim: Animation | null = null;
    const onEnd = (event: TransitionEvent): void => {
      if (event.target === this.track && event.propertyName === 'transform') complete();
    };
    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      this.track.removeEventListener('transitionend', onEnd);
      if (anim !== null) {
        anim.onfinish = null;
        anim.oncancel = null;
        anim.cancel();
        anim = null;
      }
      this.activeAnimation = null;
      this.settleMeta = null;
      this.isSettling = false;
      endAnimation();
    };
    const complete = (): void => {
      if (this.cancelSettle === null) return;
      this.cancelSettle = null;
      this.dragPx = toPx;
      this.track.style.transition = 'none';
      this.track.style.transform = toTransform;
      cleanup();
      done();
    };
    this.cancelSettle = () => {
      cleanup();
    };

    if (typeof this.track.animate === 'function') {
      this.track.style.transition = 'none';
      this.track.style.transform = fromTransform;
      anim = this.track.animate(
        [{ transform: fromTransform }, { transform: toTransform }],
        { duration, easing: SETTLE_EASING, fill: 'forwards' },
      );
      this.activeAnimation = anim;
      anim.onfinish = () => { complete(); };
      anim.oncancel = () => { complete(); };
    } else {
      // Fallback for environments without Web Animations API (e.g. jsdom).
      this.track.style.transition = `transform ${duration}ms ${SETTLE_EASING}`;
      this.track.style.transform = toTransform;
      this.track.addEventListener('transitionend', onEnd);
      if (prefersReducedMotion) {
        timer = setTimeout(complete, 0);
        return;
      }
    }
    timer = setTimeout(complete, SETTLE_FALLBACK_MS);
  }

  /** Clears the inline transform so the track sits at rest while keeping the GPU layer warm. */
  reset(): void {
    this.cancelFrame();
    this.dragPx = 0;
    this.track.style.transition = 'none';
    this.track.style.transform = '';
  }

  dispose(): void {
    this.cancelFrame();
    if (this.cancelSettle !== null) {
      const cancel = this.cancelSettle;
      this.cancelSettle = null;
      cancel();
    }
    this.gestureActive = false;
  }

  private readCurrentOffsetPx(): number {
    if (this.activeAnimation !== null && this.settleMeta !== null) {
      const progress = this.activeAnimation.effect?.getComputedTiming().progress;
      if (typeof progress === 'number' && Number.isFinite(progress)) {
        return this.settleMeta.fromPx + (this.settleMeta.toPx - this.settleMeta.fromPx) * progress;
      }
    }
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const parsed = parseTranslateX(window.getComputedStyle(this.track).transform);
      if (parsed !== null) return parsed;
    }
    if (this.settleMeta !== null && this.settleMeta.duration > 0) {
      const elapsed = Math.max(0, performance.now() - this.settleMeta.startTime);
      const t = Math.min(1, elapsed / this.settleMeta.duration);
      return this.settleMeta.fromPx + (this.settleMeta.toPx - this.settleMeta.fromPx) * t;
    }
    return this.dragPx;
  }

  private cancelFrame(): void {
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
  }
}
