// Remotion root: registers the storyboard-driven composition.
// The component props ARE the storyboard JSON passed via --props=script.json;
// calculateMetadata derives width/height/fps/duration from that script, so one
// composition serves every storyboard.
import { Composition } from "remotion"
import { Video } from "./Video"
import { COMPOSITION_ID, type Script } from "./lib/script"

// Fallback only: rendering without --props. The real script always comes from
// the CLI (--props=script.json), written and validated by video.plan.
const demoScript: Script = {
  width: 320,
  height: 180,
  fps: 15,
  durationFrames: 30,
  background: "#08090e",
  tracks: [
    {
      id: "demo",
      asset: "asset/demo.png",
      from: 0,
      keyframes: [
        { frame: 0, x: 0, y: 0, opacity: 1, scale: 1, rotation: 0 },
        { frame: 30, x: -30, y: 0, opacity: 1, scale: 1, rotation: 0 },
      ],
      easing: "easeInOutQuad",
    },
  ],
  audio: [],
  effects: [],
}

export const RemotionRoot = () => {
  return (
    <Composition
      id={COMPOSITION_ID}
      component={Video}
      width={demoScript.width}
      height={demoScript.height}
      fps={demoScript.fps}
      durationInFrames={demoScript.durationFrames}
      defaultProps={demoScript}
      calculateMetadata={({ props }: { props: Script }) => ({
        width: props.width ?? demoScript.width,
        height: props.height ?? demoScript.height,
        fps: props.fps ?? demoScript.fps,
        durationInFrames: props.durationFrames ?? demoScript.durationFrames,
      })}
    />
  )
}
