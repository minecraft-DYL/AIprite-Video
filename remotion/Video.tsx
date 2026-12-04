// Main Remotion component: renders one frame of the storyboard.
// Supported by design (see docs/design.md):
//   - image tracks with keyframed x/y/opacity/scale/rotation
//   - sprite-sheet playback (cols x rows grid, fixed sheet fps)
//   - audio entries mounted as Sequences
//   - effects: shake / flash / fade (unknown types throw in resolveScript)
// Determinism matters: never use Math.random() here, use rand2() which is a
// pure function of the frame number.
import {
  AbsoluteFill,
  Audio,
  Img,
  Sequence,
  continueRender,
  delayRender,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion"
import React from "react"
import { type Effect, type Script, type SpriteSheet, type Track, evaluateTrack, resolveScript } from "./lib/script"

const PIXELATED = { imageRendering: "pixelated" as const }

// Deterministic pseudo-random in [0, 1) from a number (frame index).
const rand2 = (n: number): number => {
  const v = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return v - Math.floor(v)
}

// ---------------------------------------------------------------- sprites ----

interface Size {
  w: number
  h: number
}

// Measure the natural size of the sheet so cells can be cut precisely.
// delayRender keeps Remotion waiting until the image is decoded.
const useImageSize = (src: string): Size | null => {
  const [size, setSize] = React.useState<Size | null>(null)
  React.useEffect(() => {
    const id = delayRender(`measure:${src}`)
    let done = false
    const finish = (s: Size | null) => {
      if (done) return
      done = true
      if (s) setSize(s)
      continueRender(id)
    }
    const img = new Image()
    img.onload = () => finish({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = () => finish(null)
    img.src = staticFile(src)
    return () => {
      finish(size)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src])
  return size
}

// One cell of a sprite-sheet PNG, positioned via background-offset so the
// pixel-perfect grid stays intact.
const SpriteSheetCell: React.FC<{ src: string; sheet: SpriteSheet; index: number }> = ({ src, sheet, index }) => {
  const size = useImageSize(src)
  if (!size) return null
  const cellW = size.w / sheet.cols
  const cellH = size.h / sheet.rows
  const col = index % sheet.cols
  const row = Math.floor(index / sheet.cols) % sheet.rows
  return (
    <div
      style={{
        width: cellW,
        height: cellH,
        backgroundImage: `url(${staticFile(src)})`,
        backgroundSize: `${size.w}px ${size.h}px`,
        backgroundPosition: `-${col * cellW}px -${row * cellH}px`,
        imageRendering: "pixelated",
      }}
    />
  )
}

// ----------------------------------------------------------------- tracks ----

// One asset track: positioned div at natural size, (0,0) = top-left of the
// canvas, so pixel coordinates match the storyboard exactly.
const TrackView: React.FC<{ track: Track }> = ({ track }) => {
  const frame = useCurrentFrame() // relative to the Sequence (= track.from)
  const { fps } = useVideoConfig()
  const st = evaluateTrack(track, frame, fps)
  return (
    <AbsoluteFill>
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          transformOrigin: "top left",
          transform: `translate(${st.x}px, ${st.y}px) scale(${st.scale}) rotate(${st.rotation}deg)`,
          opacity: st.opacity,
        }}
      >
        {track.spriteSheet ? (
          <SpriteSheetCell src={track.asset} sheet={track.spriteSheet} index={st.spriteIndex} />
        ) : (
          <Img src={staticFile(track.asset)} style={PIXELATED} />
        )}
      </div>
    </AbsoluteFill>
  )
}

// ---------------------------------------------------------------- effects ----

// Sum of all active shake offsets, rounded to keep pixels crisp.
const shakeOf = (effects: Effect[], frame: number): { x: number; y: number } => {
  let x = 0
  let y = 0
  for (const e of effects) {
    if (e.type !== "shake") continue
    const rel = frame - e.at
    if (rel < 0 || rel >= e.dur) continue
    const decay = 1 - rel / e.dur
    const amp = e.amp ?? 4
    x += (rand2(frame * 1.7 + e.at) * 2 - 1) * amp * decay
    y += (rand2(frame * 2.3 + e.at + 91) * 2 - 1) * amp * decay * 0.7
  }
  return { x: Math.round(x), y: Math.round(y) }
}

// Full-screen overlays: flash (spike of color, decaying) and fade (to/from color).
const Overlays: React.FC<{ effects: Effect[] }> = ({ effects }) => {
  const frame = useCurrentFrame()
  return (
    <>
      {effects.map((e, i) => {
        if (e.type === "shake") return null
        const rel = frame - e.at
        if (rel < 0 || rel >= e.dur) return null
        const p = rel / Math.max(1, e.dur)
        if (e.type === "flash") {
          return <AbsoluteFill key={i} style={{ backgroundColor: e.color ?? "#ffffff", opacity: Math.pow(1 - p, 2) }} />
        }
        const opacity = e.direction === "in" ? 1 - p : p
        return <AbsoluteFill key={i} style={{ backgroundColor: e.color ?? "#000000", opacity }} />
      })}
    </>
  )
}

// ------------------------------------------------------------------ video ----

export const Video: React.FC<Script> = (props) => {
  const s = resolveScript(props)
  const frame = useCurrentFrame()
  const { durationInFrames } = useVideoConfig()
  const shake = shakeOf(s.effects, frame)
  return (
    <AbsoluteFill style={{ backgroundColor: s.background ?? "#08090e" }}>
      {/* everything that shakes lives under this transform */}
      <AbsoluteFill style={{ transform: `translate(${shake.x}px, ${shake.y}px)` }}>
        {s.tracks.map((t) => {
          const from = Math.min(t.from, Math.max(0, durationInFrames - 1))
          const maxLen = Math.max(1, durationInFrames - from)
          const len = Math.min(t.length ?? maxLen, maxLen)
          return (
            <Sequence key={t.id} name={t.id} from={from} durationInFrames={len}>
              <TrackView track={t} />
            </Sequence>
          )
        })}
      </AbsoluteFill>
      <Overlays effects={s.effects} />
      {s.audio.map((a, i) => (
        <Sequence key={`audio-${i}`} name={`audio:${a.file}`} from={Math.min(a.from, Math.max(0, durationInFrames - 1))}>
          <Audio src={staticFile(a.file)} volume={a.volume} {...(a.startFrom ? { startFrom: a.startFrom } : {})} />
        </Sequence>
      ))}
    </AbsoluteFill>
  )
}
