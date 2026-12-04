// Easing functions used by storyboard tracks.
// Keep this list in sync with EASING_NAMES in the plugin (src/index.ts) and
// the table in docs/design.md.
export type EasingFn = (t: number) => number

const clamp01 = (t: number): number => Math.min(1, Math.max(0, t))

export const EASINGS: Record<string, EasingFn> = {
  linear: (t) => clamp01(t),
  easeInQuad: (t) => {
    t = clamp01(t)
    return t * t
  },
  easeOutQuad: (t) => {
    t = clamp01(t)
    return 1 - (1 - t) * (1 - t)
  },
  easeInOutQuad: (t) => {
    t = clamp01(t)
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
  },
  easeInCubic: (t) => {
    t = clamp01(t)
    return t * t * t
  },
  easeOutCubic: (t) => {
    t = clamp01(t)
    return 1 - Math.pow(1 - t, 3)
  },
  easeInOutCubic: (t) => {
    t = clamp01(t)
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
  },
  // Overshoots slightly then settles - nice for pop-in moves.
  easeOutBack: (t) => {
    t = clamp01(t)
    const c1 = 1.70158
    const c3 = c1 + 1
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
  },
  // Cheap damped spring: overshoots and wobbles once before settling.
  spring: (t) => {
    t = clamp01(t)
    return 1 - Math.exp(-6 * t) * Math.cos(t * Math.PI * 2.5)
  },
}

export const EASING_NAMES: string[] = Object.keys(EASINGS)

export function getEasing(name: string | undefined): EasingFn {
  return (name && EASINGS[name]) || EASINGS.linear
}
