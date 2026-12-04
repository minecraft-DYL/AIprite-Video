// Remotion CLI entry point. Render with:
//   npx remotion render remotion/index.ts AIVideo out/movie.mp4 --props=script.json
import { registerRoot } from "remotion"
import { RemotionRoot } from "./Root"

registerRoot(RemotionRoot)
