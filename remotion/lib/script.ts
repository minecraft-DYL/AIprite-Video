// Storyboard types + runtime helpers for the Remotion side.
// The friendly, collect-all-errors validation lives in the plugin
// (src/index.ts validateScript); this module only normalizes and throws early
// with a readable message when the props are structurally broken, so Remotion
// surfaces the problem in the render log.
// Keep types/defaults/EASING names in sync with the plugin and docs/design.md.
import { getEasing } from "./easing"

export const COMPOSITION_ID = "AIVideo"

export interface Keyframe {
  frame: number
  x: number
  y: number
  opacity: number
  scale: number
  rotation: number
}

export interface SpriteSheet {
  cols: number
  rows: number
  fps: number
}

export interface Track {
  id: string
  asset: string
  from: number
  length?: number
  keyframes: Keyframe[]
  easing: string
  spriteSheet?: SpriteSheet
}

export interface AudioEntry {
  file: string
  from: number
  volume: number
  startFrom?: number
}

export interface Effect {
  type: "shake" | "flash" | "fade"
  at: number
  dur: number
  amp?: number
  color?: string
  direction?: "in" | "out"
}

export interface Script {
  width: number
  height: number
  fps: number
  durationFrames: number
  background?: string
  tracks: Track[]
  audio: AudioEntry[]
  effects: Effect[]
}

const DEFAULTS = {
  width: 320,
  height: 180,
  fps: 15,
  durationFrames: 1020,
}

const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback)
const int = (v: unknown, fallback: number): number => {
  const n = num(v, fallback)
  return Number.isInteger(n) ? n : Math.floor(n)
}

function requireArray(v: unknown, name: string): unknown[] {
  if (v === undefined) return []
  if (!Array.isArray(v)) throw new Error(`script.${name} must be an array`)
  return v
}

export function resolveScript(raw: unknown): Script {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("script must be a JSON object (pass it via --props=script.json)")
  }
  const s = raw as Record<string, any>

  const script: Script = {
    width: Math.max(1, int(s.width, DEFAULTS.width)),
    height: Math.max(1, int(s.height, DEFAULTS.height)),
    fps: Math.max(1, int(s.fps, DEFAULTS.fps)),
    durationFrames: Math.max(1, int(s.durationFrames, DEFAULTS.durationFrames)),
    background: typeof s.background === "string" ? s.background : undefined,
    tracks: [],
    audio: [],
    effects: [],
  }

  const tracks = requireArray(s.tracks, "tracks")
  if (tracks.length === 0) throw new Error("script.tracks must be a non-empty array")
  for (const t of tracks) {
    if (!t || typeof t !== "object") throw new Error("each track must be an object")
    const tr = t as Record<string, any>
    if (typeof tr.id !== "string" || !tr.id) throw new Error("each track needs a string id")
    if (typeof tr.asset !== "string" || !tr.asset) throw new Error(`track "${tr.id}" needs an asset path (relative to public/)`)
    const keyframes: Keyframe[] = requireArray(tr.keyframes, "keyframes").map((k, i) => {
      if (!k || typeof k !== "object") throw new Error(`track "${tr.id}" keyframes[${i}] must be an object`)
      const kf = k as Record<string, any>
      return {
        frame: Math.max(0, int(kf.frame, 0)),
        x: num(kf.x, 0),
        y: num(kf.y, 0),
        opacity: Math.min(1, Math.max(0, num(kf.opacity, 1))),
        scale: Math.max(0.001, num(kf.scale, 1)),
        rotation: num(kf.rotation, 0),
      }
    })
    keyframes.sort((a, b) => a.frame - b.frame)

    let spriteSheet: SpriteSheet | undefined
    if (tr.spriteSheet !== undefined) {
      if (!tr.spriteSheet || typeof tr.spriteSheet !== "object") throw new Error(`track "${tr.id}" spriteSheet must be an object`)
      const sh = tr.spriteSheet as Record<string, any>
      spriteSheet = {
        cols: Math.max(1, int(sh.cols, 1)),
        rows: Math.max(1, int(sh.rows, 1)),
        fps: Math.max(1, int(sh.fps, 1)),
      }
    }

    script.tracks.push({
      id: tr.id,
      asset: tr.asset,
      from: Math.max(0, int(tr.from, 0)),
      length: tr.length === undefined ? undefined : Math.max(1, int(tr.length, 1)),
      keyframes,
      easing: typeof tr.easing === "string" ? tr.easing : "linear",
      spriteSheet,
    })
  }

  for (const a of requireArray(s.audio, "audio")) {
    if (!a || typeof a !== "object") throw new Error("each audio entry must be an object")
    const au = a as Record<string, any>
    if (typeof au.file !== "string" || !au.file) throw new Error("each audio entry needs a file path (relative to public/)")
    script.audio.push({
      file: au.file,
      from: Math.max(0, int(au.from, 0)),
      volume: Math.min(1, Math.max(0, num(au.volume, 1))),
      startFrom: au.startFrom === undefined ? undefined : Math.max(0, int(au.startFrom, 0)),
    })
  }

  for (const e of requireArray(s.effects, "effects")) {
    if (!e || typeof e !== "object") throw new Error("each effect must be an object")
    const ef = e as Record<string, any>
    if (ef.type !== "shake" && ef.type !== "flash" && ef.type !== "fade") {
      throw new Error(`unsupported effect type "${ef.type}" (implemented: shake, flash, fade)`)
    }
    const defDur = ef.type === "shake" ? 5 : ef.type === "flash" ? 4 : 12
    const eff: Effect = {
      type: ef.type,
      at: Math.max(0, int(ef.at, 0)),
      dur: Math.max(1, int(ef.dur, defDur)),
    }
    if (ef.type === "shake") eff.amp = Math.max(0, num(ef.amp, 4))
    if (ef.type === "flash" || ef.type === "fade") {
      eff.color = typeof ef.color === "string" ? ef.color : ef.type === "flash" ? "#ffffff" : "#000000"
    }
    if (ef.type === "fade") eff.direction = ef.direction === "in" ? "in" : "out"
    script.effects.push(eff)
  }

  return script
}

export interface TrackState {
  x: number
  y: number
  opacity: number
  scale: number
  rotation: number
  spriteIndex: number
}

const lerp = (a: number, b: number, p: number): number => a + (b - a) * p

// Evaluate a track at `relFrame` (frames since the track's `from`).
// Before the first / after the last keyframe the values hold steady.
export function evaluateTrack(track: Track, relFrame: number, fps: number): TrackState {
  const state: TrackState = { x: 0, y: 0, opacity: 1, scale: 1, rotation: 0, spriteIndex: 0 }
  const kfs = track.keyframes
  if (kfs.length > 0) {
    let a = kfs[0]
    let b = kfs[0]
    if (relFrame <= kfs[0].frame) {
      a = b = kfs[0]
    } else if (relFrame >= kfs[kfs.length - 1].frame) {
      a = b = kfs[kfs.length - 1]
    } else {
      for (let i = 0; i < kfs.length - 1; i++) {
        if (relFrame >= kfs[i].frame && relFrame < kfs[i + 1].frame) {
          a = kfs[i]
          b = kfs[i + 1]
          break
        }
      }
    }
    const span = b.frame - a.frame
    const p = span > 0 ? (relFrame - a.frame) / span : 0
    const e = getEasing(track.easing)(p)
    state.x = lerp(a.x, b.x, e)
    state.y = lerp(a.y, b.y, e)
    state.opacity = Math.min(1, Math.max(0, lerp(a.opacity, b.opacity, e)))
    state.scale = Math.max(0.001, lerp(a.scale, b.scale, e))
    state.rotation = lerp(a.rotation, b.rotation, e)
  }
  if (track.spriteSheet) {
    const total = track.spriteSheet.cols * track.spriteSheet.rows
    state.spriteIndex = total > 0 ? Math.floor((relFrame * track.spriteSheet.fps) / fps) % total : 0
  }
  return state
}
