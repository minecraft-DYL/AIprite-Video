// aiprite-video - OpenCode plugin that turns AIprite-drawn pixel assets into videos.
// Division of labor (see docs/design.md):
//   1. AIprite (the "aseprite.*" tools) draws every sprite/background and exports
//      PNG frames / sprite sheets into <project>/public/asset/
//   2. Remotion (React) animates those assets: tracks, keyframes, transitions,
//      sprite-sheet playback, audio and effects - all driven by a JSON storyboard
//   3. ffmpeg encodes the render to mp4 and (two-pass palette) GIF
//
// This plugin never touches Aseprite itself; pair it with the "aseprite" plugin.
// It also has zero runtime npm dependencies - templates live in ../remotion and
// are copied into the project directory by video.init.
//
// Configuration (opencode.json):
//   {
//     "plugins": [{
//       "package": "./项目/AIprite-Video",
//       "options": {
//         "output_dir": "D:/art/video",            // Remotion project root (video.init target)
//         "ffmpeg_path": "D:/tools/ffmpeg.exe",    // optional, else looked up on PATH
//         "ffprobe_path": "D:/tools/ffprobe.exe",  // optional, else looked up on PATH
//         "timeout_ms": 600000,                    // render/encode timeout, default 10 min
//         "max_output_chars": 4000                 // cap tool output so huge logs don't burn tokens
//       }
//     }]
//   }
import { execFile } from "node:child_process"
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

// ---------------------------------------------------------------- config ----

const APPDATA = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming")
const CFG_DIR = path.join(APPDATA, "AIprite-Video")
const CFG_FILE = path.join(CFG_DIR, "opencode.json")
const DEFAULT_OUTPUT = path.join(CFG_DIR, "workspace")
const COMPOSITION_ID = "AIVideo"

interface ResolvedConfig {
  outputDir: string
  ffmpegPath?: string
  ffprobePath?: string
  timeoutMs: number
  maxOutputChars: number
  source: string
}

let config: ResolvedConfig = {
  outputDir: DEFAULT_OUTPUT,
  timeoutMs: 600000,
  maxOutputChars: 4000,
  source: "default",
}

function expandPath(p: string): string {
  let s = String(p || "").trim()
  if (!s) return ""
  if (s === "~" || s.startsWith("~/") || s.startsWith("~\\")) {
    s = path.join(os.homedir(), s.slice(1).replace(/^[\\/]/, ""))
  }
  s = s.replace(/%([^%]+)%/g, (_, name: string) => process.env[name] ?? `%${name}%`)
  return path.isAbsolute(s) ? s : path.resolve(CFG_DIR, s)
}

async function loadConfig(options: any): Promise<ResolvedConfig> {
  let outputDir = DEFAULT_OUTPUT
  let ffmpegPath: string | undefined
  let ffprobePath: string | undefined
  let timeoutMs = 600000
  let maxOutputChars = 4000
  let source = "default"

  // 1) file config (works even when the plugin has no options block)
  try {
    const cfg = JSON.parse(await fs.readFile(CFG_FILE, "utf8"))
    if (typeof cfg.output_dir === "string" && cfg.output_dir.trim()) {
      outputDir = expandPath(cfg.output_dir)
      source = CFG_FILE
    }
    if (typeof cfg.ffmpeg_path === "string" && cfg.ffmpeg_path.trim()) ffmpegPath = expandPath(cfg.ffmpeg_path)
    if (typeof cfg.ffprobe_path === "string" && cfg.ffprobe_path.trim()) ffprobePath = expandPath(cfg.ffprobe_path)
    if (Number(cfg.timeout_ms) > 0) timeoutMs = Math.floor(Number(cfg.timeout_ms))
    if (Number(cfg.max_output_chars) > 0) maxOutputChars = Math.floor(Number(cfg.max_output_chars))
  } catch {}

  // 2) plugin options from opencode.json (highest priority)
  if (options && typeof options === "object") {
    if (typeof options.output_dir === "string" && options.output_dir.trim()) {
      outputDir = expandPath(options.output_dir)
      source = "opencode.json plugins[].options"
    }
    if (typeof options.ffmpeg_path === "string" && options.ffmpeg_path.trim()) ffmpegPath = expandPath(options.ffmpeg_path)
    if (typeof options.ffprobe_path === "string" && options.ffprobe_path.trim()) ffprobePath = expandPath(options.ffprobe_path)
    if (Number(options.timeout_ms) > 0) timeoutMs = Math.floor(Number(options.timeout_ms))
    if (Number(options.max_output_chars) > 0) maxOutputChars = Math.floor(Number(options.max_output_chars))
  }

  return { outputDir, ffmpegPath, ffprobePath, timeoutMs, maxOutputChars, source }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

async function statSize(p: string): Promise<number | null> {
  try {
    const st = await fs.stat(p)
    return st.isFile() ? st.size : null
  } catch {
    return null
  }
}

function humanSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " MB"
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + " KB"
  return bytes + " B"
}

// ---------------------------------------------------------------- process ----

interface RunResult {
  code: number
  stdout: string
  stderr: string
}

function runProcess(
  exe: string,
  args: string[],
  cwd: string | undefined,
  timeoutMs: number,
): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      exe,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        cwd,
        env: {
          ...process.env,
          AIPRITE_VIDEO_PROJECT: config.outputDir,
        },
      },
      (err, stdout, stderr) => {
        const code = err && typeof (err as any).code === "number" ? (err as any).code : err ? 1 : 0
        resolve({ code: code as number, stdout: String(stdout || ""), stderr: String(stderr || "") })
      },
    )
  })
}

function quoteArg(s: string): string {
  return /[\s"&|<>^()%!]/.test(s) ? '"' + s + '"' : s
}

// `npx remotion ...` on Windows: cmd.exe is required to resolve npx.cmd, and the
// whole command line goes through as one pre-quoted string.
async function runNpx(args: string[], cwd: string, timeoutMs: number): Promise<RunResult> {
  if (process.platform === "win32") {
    const cmdline = "npx " + args.map((a) => quoteArg(a.replace(/\\/g, "/"))).join(" ")
    return runProcess("cmd.exe", ["/d", "/s", "/c", cmdline], cwd, timeoutMs)
  }
  return runProcess("npx", args, cwd, timeoutMs)
}

async function findFfmpeg(): Promise<string> {
  if (config.ffmpegPath) {
    if (await exists(config.ffmpegPath)) return config.ffmpegPath
    throw new Error(`ffmpeg_path is set but the file does not exist: ${config.ffmpegPath}`)
  }
  return "ffmpeg" // resolved via PATH by CreateProcess
}

async function findFfprobe(): Promise<string> {
  if (config.ffprobePath) {
    if (await exists(config.ffprobePath)) return config.ffprobePath
    throw new Error(`ffprobe_path is set but the file does not exist: ${config.ffprobePath}`)
  }
  return "ffprobe"
}

// Keep only the TAIL of huge tool output: render/encode errors appear at the end.
function capOutput(text: string): string {
  const s = text.trim() || "(no output)"
  if (s.length <= config.maxOutputChars) return s
  return (
    "... [truncated " + (s.length - config.maxOutputChars) + " chars — showing the tail]\n" +
    s.slice(s.length - config.maxOutputChars)
  )
}

function resolveInProject(p: string, base?: string): string {
  const root = base || config.outputDir
  const s = String(p || "").trim()
  if (!s) return root
  return path.isAbsolute(s) ? s : path.resolve(root, s)
}

// ------------------------------------------------------------ templates ----

// The Remotion templates shipped next to this plugin (../remotion). The plugin
// folder is the single source of truth; video.init copies them into the project.
async function findTemplateDir(): Promise<string | null> {
  const candidates: string[] = []
  try {
    candidates.push(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "remotion"))
  } catch {}
  candidates.push("D:\\claw\\项目\\AIprite-Video\\remotion")
  for (const c of candidates) {
    if (await exists(path.join(c, "index.ts"))) return c
  }
  return null
}

async function copyDirRecur(srcDir: string, dstDir: string, force: boolean, results: string[]): Promise<void> {
  await fs.mkdir(dstDir, { recursive: true })
  for (const entry of await fs.readdir(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name)
    const dst = path.join(dstDir, entry.name)
    if (entry.isDirectory()) {
      await copyDirRecur(src, dst, force, results)
    } else {
      if (!force && (await exists(dst))) {
        results.push("skip (exists): " + path.relative(config.outputDir, dst))
      } else {
        await fs.copyFile(src, dst)
        results.push("write: " + path.relative(config.outputDir, dst))
      }
    }
  }
}

const PROJECT_PACKAGE_JSON = `{
  "name": "aiprite-video-project",
  "private": true,
  "version": "0.1.0",
  "scripts": {
    "studio": "remotion studio",
    "render": "remotion render remotion/index.ts ${COMPOSITION_ID} out/movie.mp4 --props=script.json"
  },
  "dependencies": {
    "@remotion/cli": "^4.0.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "remotion": "^4.0.0"
  }
}
`

const PROJECT_TSCONFIG = `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["remotion/**/*"]
}
`

const PROJECT_README = `# AIprite-Video 渲染项目

由 \`video.init\` 生成,用 Remotion 把 AIprite 画好的像素素材组装成视频。

## 目录
- \`public/asset/\` — 素材(用 aseprite.* 工具画好后导出到这里;剧本里写 \`asset/xxx.png\`)
- \`out/\` — 渲染输出(mp4 / gif)
- \`remotion/\` — 模板(Root.tsx / Video.tsx / lib),一般不用改
- \`script.json\` — 剧本(用 video.plan 写入/校验)

## 使用
1. \`npm install\`(安装 remotion / react,只需一次)
2. \`video.plan\` 写剧本 → \`video.render\` 渲染 mp4 → \`video.gif\` 转 GIF
3. 手动预览:\`npx remotion studio\`
4. 手动渲染:\`npx remotion render remotion/index.ts AIVideo out/movie.mp4 --props=script.json --scale=4\`

高清输出:320x180 剧本加 \`--scale=4\` 得到 1280x720(整数倍放大保持像素锐利)。
`

// ------------------------------------------------------------- storyboard ----
// Mirrors remotion/lib/script.ts + remotion/lib/easing.ts. Keep the types,
// defaults and the EASING_NAMES / effect list in sync with those files.

const EASING_NAMES = [
  "linear",
  "easeInQuad",
  "easeOutQuad",
  "easeInOutQuad",
  "easeInCubic",
  "easeOutCubic",
  "easeInOutCubic",
  "easeOutBack",
  "spring",
] as const

const EFFECT_TYPES = ["shake", "flash", "fade"] as const

interface Keyframe {
  frame: number
  x: number
  y: number
  opacity: number
  scale: number
  rotation: number
}

interface SpriteSheet {
  cols: number
  rows: number
  fps: number
}

interface Track {
  id: string
  asset: string
  from: number
  length?: number
  keyframes: Keyframe[]
  easing: string
  spriteSheet?: SpriteSheet
}

interface AudioEntry {
  file: string
  from: number
  volume: number
  startFrom?: number
}

interface Effect {
  type: (typeof EFFECT_TYPES)[number]
  at: number
  dur: number
  amp?: number
  color?: string
  direction?: "in" | "out"
}

interface Script {
  width: number
  height: number
  fps: number
  durationFrames: number
  background?: string
  tracks: Track[]
  audio: AudioEntry[]
  effects: Effect[]
}

interface ValidationResult {
  script?: Script
  errors: string[]
  warnings: string[]
}

const isRecord = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v)
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Number.isInteger(v)

function checkAssetPath(rel: string, where: string, errors: string[]): void {
  if (path.isAbsolute(rel) || rel.startsWith("/") || rel.startsWith("\\") || rel.split(/[\\/]/).includes("..")) {
    errors.push(`${where}: asset paths must be relative to public/ without ".." (got "${rel}")`)
  }
}

// Full storyboard validation: collects ALL problems instead of failing fast, so
// video.plan can hand the model a complete fix list in one round trip.
async function validateScript(raw: unknown, projectDir: string, checkFiles: boolean): Promise<ValidationResult> {
  const errors: string[] = []
  const warnings: string[] = []

  if (!isRecord(raw)) {
    return { errors: ["script must be a JSON object"], warnings }
  }
  const s = raw

  const width = s.width === undefined ? 320 : s.width
  const height = s.height === undefined ? 180 : s.height
  const fps = s.fps === undefined ? 15 : s.fps
  const durationFrames = s.durationFrames === undefined ? 1020 : s.durationFrames
  for (const [name, v] of [["width", width], ["height", height], ["fps", fps], ["durationFrames", durationFrames]] as const) {
    if (!isInt(v) || v <= 0) errors.push(`${name}: must be a positive integer (got ${JSON.stringify(v)})`)
  }
  if (isInt(fps) && fps > 60) warnings.push(`fps=${fps} is unusually high for pixel art (15 is the house style)`)

  let background: string | undefined
  if (s.background !== undefined) {
    if (typeof s.background === "string" && /^#[0-9a-fA-F]{3,8}$/.test(s.background)) background = s.background
    else errors.push(`background: must be a hex color like "#08090e" (got ${JSON.stringify(s.background)})`)
  }

  const tracks: Track[] = []
  if (!Array.isArray(s.tracks) || s.tracks.length === 0) {
    errors.push("tracks: must be a non-empty array")
  } else {
    const ids = new Set<string>()
    s.tracks.forEach((t: unknown, ti: number) => {
      const where = `tracks[${ti}]`
      if (!isRecord(t)) {
        errors.push(`${where}: must be an object`)
        return
      }
      if (typeof t.id !== "string" || !t.id.trim()) {
        errors.push(`${where}.id: required non-empty string`)
        return
      }
      if (ids.has(t.id)) errors.push(`${where}.id: duplicate track id "${t.id}"`)
      ids.add(t.id)

      if (typeof t.asset !== "string" || !t.asset.trim()) {
        errors.push(`${where}.asset: required, e.g. "asset/sea.png" (relative to public/)`)
        return
      }
      const asset = t.asset.replace(/\\/g, "/")
      checkAssetPath(asset, `${where}.asset`, errors)

      let from = 0
      if (t.from !== undefined) {
        if (!isInt(t.from) || t.from < 0) errors.push(`${where}.from: must be an integer >= 0`)
        else from = t.from
      }
      let length: number | undefined
      if (t.length !== undefined) {
        if (!isInt(t.length) || t.length < 1) errors.push(`${where}.length: must be an integer >= 1`)
        else length = t.length
      }

      let easing = "linear"
      if (t.easing !== undefined) {
        if (typeof t.easing === "string" && (EASING_NAMES as readonly string[]).includes(t.easing)) easing = t.easing
        else errors.push(`${where}.easing: unknown easing "${t.easing}" (supported: ${EASING_NAMES.join(", ")})`)
      }

      const keyframes: Keyframe[] = []
      if (t.keyframes !== undefined) {
        if (!Array.isArray(t.keyframes)) {
          errors.push(`${where}.keyframes: must be an array`)
        } else {
          t.keyframes.forEach((k: unknown, ki: number) => {
            const kw = `${where}.keyframes[${ki}]`
            if (!isRecord(k)) {
              errors.push(`${kw}: must be an object`)
              return
            }
            if (!isInt(k.frame) || k.frame < 0) {
              errors.push(`${kw}.frame: required integer >= 0`)
              return
            }
            const kf: Keyframe = {
              frame: k.frame,
              x: typeof k.x === "number" ? k.x : 0,
              y: typeof k.y === "number" ? k.y : 0,
              opacity: k.opacity === undefined ? 1 : k.opacity,
              scale: k.scale === undefined ? 1 : k.scale,
              rotation: typeof k.rotation === "number" ? k.rotation : 0,
            }
            if (typeof kf.opacity !== "number" || kf.opacity < 0 || kf.opacity > 1) errors.push(`${kw}.opacity: must be within 0..1`)
            if (typeof kf.scale !== "number" || kf.scale <= 0) errors.push(`${kw}.scale: must be > 0`)
            if (isInt(durationFrames) && kf.frame >= durationFrames) {
              warnings.push(`${kw}.frame=${kf.frame} is beyond durationFrames=${durationFrames} (never visible)`)
            }
            keyframes.push(kf)
          })
        }
      }
      keyframes.sort((a, b) => a.frame - b.frame)

      let spriteSheet: SpriteSheet | undefined
      if (t.spriteSheet !== undefined) {
        if (!isRecord(t.spriteSheet)) {
          errors.push(`${where}.spriteSheet: must be an object {cols, rows, fps}`)
        } else {
          const { cols, rows, fps: sfps } = t.spriteSheet
          let ok = true
          if (!isInt(cols) || cols < 1) { errors.push(`${where}.spriteSheet.cols: must be an integer >= 1`); ok = false }
          if (!isInt(rows) || rows < 1) { errors.push(`${where}.spriteSheet.rows: must be an integer >= 1`); ok = false }
          if (!isInt(sfps) || sfps < 1) { errors.push(`${where}.spriteSheet.fps: must be an integer >= 1`); ok = false }
          if (ok) spriteSheet = { cols: cols as number, rows: rows as number, fps: sfps as number }
        }
      }

      if (isInt(durationFrames) && from >= durationFrames) {
        warnings.push(`${where}.from=${from} is at/after durationFrames=${durationFrames} (track never visible)`)
      }

      tracks.push({ id: t.id, asset, from, length, keyframes, easing, spriteSheet })
    })
  }

  const audio: AudioEntry[] = []
  if (s.audio !== undefined) {
    if (!Array.isArray(s.audio)) {
      errors.push("audio: must be an array")
    } else {
      s.audio.forEach((a: unknown, ai: number) => {
        const where = `audio[${ai}]`
        if (!isRecord(a)) {
          errors.push(`${where}: must be an object`)
          return
        }
        if (typeof a.file !== "string" || !a.file.trim()) {
          errors.push(`${where}.file: required, e.g. "asset/music.wav" (relative to public/)`)
          return
        }
        const file = a.file.replace(/\\/g, "/")
        checkAssetPath(file, `${where}.file`, errors)
        let from = 0
        if (a.from !== undefined) {
          if (!isInt(a.from) || a.from < 0) errors.push(`${where}.from: must be an integer >= 0`)
          else from = a.from
        }
        let volume = 1
        if (a.volume !== undefined) {
          if (typeof a.volume !== "number" || a.volume < 0 || a.volume > 1) errors.push(`${where}.volume: must be within 0..1`)
          else volume = a.volume
        }
        let startFrom: number | undefined
        if (a.startFrom !== undefined) {
          if (!isInt(a.startFrom) || a.startFrom < 0) errors.push(`${where}.startFrom: must be an integer >= 0`)
          else startFrom = a.startFrom
        }
        audio.push({ file, from, volume, startFrom })
      })
    }
  }

  const effects: Effect[] = []
  if (s.effects !== undefined) {
    if (!Array.isArray(s.effects)) {
      errors.push("effects: must be an array")
    } else {
      s.effects.forEach((e: unknown, ei: number) => {
        const where = `effects[${ei}]`
        if (!isRecord(e)) {
          errors.push(`${where}: must be an object`)
          return
        }
        if (typeof e.type !== "string" || !(EFFECT_TYPES as readonly string[]).includes(e.type)) {
          errors.push(`${where}.type: unsupported effect "${e.type}" (implemented: ${EFFECT_TYPES.join(", ")})`)
          return
        }
        let at = 0
        if (e.at !== undefined) {
          if (!isInt(e.at) || e.at < 0) errors.push(`${where}.at: must be an integer >= 0`)
          else at = e.at
        }
        const defDur = e.type === "shake" ? 5 : e.type === "flash" ? 4 : 12
        let dur = defDur
        if (e.dur !== undefined) {
          if (!isInt(e.dur) || e.dur < 1) errors.push(`${where}.dur: must be an integer >= 1`)
          else dur = e.dur
        }
        const eff: Effect = { type: e.type as Effect["type"], at, dur }
        if (e.type === "shake") {
          let amp = 4
          if (e.amp !== undefined) {
            if (typeof e.amp !== "number" || e.amp <= 0) errors.push(`${where}.amp: must be > 0`)
            else amp = e.amp
          }
          eff.amp = amp
        }
        if (e.type === "flash" || e.type === "fade") {
          if (e.color !== undefined) {
            if (typeof e.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(e.color)) eff.color = e.color
            else errors.push(`${where}.color: must be a hex color (got ${JSON.stringify(e.color)})`)
          } else if (e.type === "flash") {
            eff.color = "#ffffff"
          } else {
            eff.color = "#000000"
          }
        }
        if (e.type === "fade") {
          if (e.direction !== undefined) {
            if (e.direction === "in" || e.direction === "out") eff.direction = e.direction
            else errors.push(`${where}.direction: must be "in" or "out"`)
          } else {
            eff.direction = "out"
          }
        }
        if (isInt(durationFrames) && at + dur > durationFrames) {
          warnings.push(`${where} runs past the end (at=${at} + dur=${dur} > ${durationFrames})`)
        }
        effects.push(eff)
      })
    }
  }

  if (checkFiles) {
    const pub = path.join(projectDir, "public")
    for (const t of tracks) {
      const p = path.join(pub, t.asset)
      if (!(await exists(p))) {
        errors.push(`tracks[${t.id}].asset: file not found: ${p} — draw/export it with the aseprite.* tools first`)
      }
    }
    for (const a of audio) {
      const p = path.join(pub, a.file)
      if (!(await exists(p))) {
        errors.push(`audio.file: file not found: ${p} — put the wav/mp3 there first`)
      }
    }
  }

  if (errors.length > 0) return { errors, warnings }
  return {
    script: {
      width: width as number,
      height: height as number,
      fps: fps as number,
      durationFrames: durationFrames as number,
      background,
      tracks,
      audio,
      effects,
    },
    errors,
    warnings,
  }
}

// ---------------------------------------------------------------- plugin ----

export default {
  id: "aiprite-video",
  async setup(ctx: any) {
    config = await loadConfig(ctx.options)

    ctx.tool.transform((editor: any) => {
      editor.namespace({
        name: "video",
        description:
          "Assemble AIprite-drawn pixel assets into videos: JSON storyboard -> Remotion (React) -> mp4/GIF. " +
          "Draw the assets with the aseprite.* tools, then init/plan/render here.",
      })

      // -- init: scaffold the Remotion project in the output directory -------
      editor.add({
        name: "init",
        description:
          "在输出目录初始化 Remotion 视频项目:拷贝模板、写 package.json/tsconfig、创建 public/asset 与 out 目录",
        input: {
          type: "object",
          properties: {
            dir: { type: "string", description: "项目目录,默认 output_dir 配置项" },
            force: { type: "boolean", description: "覆盖已存在的模板文件(默认只补缺失的)" },
          },
          additionalProperties: false,
        },
        options: { namespace: "video", codemode: true },
        execute: async (input: any) => {
          const projectDir = input.dir ? expandPath(String(input.dir)) : config.outputDir
          const force = input.force === true
          const tpl = await findTemplateDir()
          if (!tpl) {
            return {
              content:
                "ERROR: Remotion templates not found. The plugin folder must contain remotion/index.ts " +
                "(expected next to the plugin's src/ directory).",
            }
          }
          const results: string[] = []
          await fs.mkdir(path.join(projectDir, "public", "asset"), { recursive: true })
          await fs.mkdir(path.join(projectDir, "out"), { recursive: true })
          results.push("dir: public/asset (AIprite exports go here)")
          results.push("dir: out (renders go here)")
          await copyDirRecur(tpl, path.join(projectDir, "remotion"), force, results)
          for (const [name, body] of [
            ["package.json", PROJECT_PACKAGE_JSON],
            ["tsconfig.json", PROJECT_TSCONFIG],
            ["README.md", PROJECT_README],
          ] as const) {
            const p = path.join(projectDir, name)
            if (!force && (await exists(p))) {
              results.push(`skip (exists): ${name}`)
            } else {
              await fs.writeFile(p, body, "utf8")
              results.push(`write: ${name}`)
            }
          }
          return {
            content:
              `OK: project ready → ${projectDir}\n` +
              "next: cd 到该目录执行 npm install(装 remotion),然后 video.plan 写剧本\n" +
              results.join("\n"),
          }
        },
      })

      // -- plan: validate + write the storyboard JSON ------------------------
      editor.add({
        name: "plan",
        description:
          "写入并校验剧本 JSON(tracks/keyframes/audio/effects),返回全部校验错误;校验通过才落盘",
        input: {
          type: "object",
          properties: {
            script: { type: "string", description: "剧本 JSON(字符串形式),字段见 docs/design.md" },
            file: { type: "string", description: "改校验已有剧本文件(与 script 二选一)" },
            out: { type: "string", description: "写入路径,默认 <项目>/script.json" },
            check_files: { type: "boolean", description: "同时检查 asset/audio 文件是否存在(默认 true)" },
          },
          additionalProperties: false,
        },
        options: { namespace: "video", codemode: true },
        execute: async (input: any) => {
          const projectDir = config.outputDir
          let raw: unknown
          if (typeof input.script === "string" && input.script.trim()) {
            try {
              raw = JSON.parse(input.script)
            } catch (e: any) {
              return { content: "ERROR: script is not valid JSON: " + String(e?.message || e) }
            }
          } else if (input.script && typeof input.script === "object") {
            raw = input.script
          } else if (typeof input.file === "string" && input.file.trim()) {
            const fp = resolveInProject(String(input.file), projectDir)
            if (!(await exists(fp))) return { content: "ERROR: file not found: " + fp }
            try {
              raw = JSON.parse(await fs.readFile(fp, "utf8"))
            } catch (e: any) {
              return { content: "ERROR: file is not valid JSON: " + String(e?.message || e) }
            }
          } else {
            return { content: "ERROR: provide either script (JSON string) or file (path to an existing script)" }
          }

          const checkFiles = input.check_files !== false
          const { script, errors, warnings } = await validateScript(raw, projectDir, checkFiles)
          const lines: string[] = []
          for (const w of warnings) lines.push("warning: " + w)
          if (!script) {
            lines.unshift(`INVALID: ${errors.length} error(s) — fix these, nothing was written:`)
            errors.forEach((e, i) => lines.push(`${i + 1}. ${e}`))
            return { content: lines.join("\n") }
          }
          const outPath = input.out ? resolveInProject(String(input.out), projectDir) : path.join(projectDir, "script.json")
          await fs.mkdir(path.dirname(outPath), { recursive: true })
          await fs.writeFile(outPath, JSON.stringify(script, null, 2) + "\n", "utf8")
          const seconds = (script.durationFrames / script.fps).toFixed(1)
          lines.unshift(
            `OK: script valid → ${outPath}`,
            `${script.width}x${script.height} @ ${script.fps}fps, ${script.durationFrames} frames (${seconds}s), ` +
              `${script.tracks.length} track(s), ${script.audio.length} audio, ${script.effects.length} effects`,
            `next: video.render { "script": "${path.relative(projectDir, outPath).replace(/\\/g, "/")}" }`,
          )
          if (errors.length > 0) lines.push("(errors ignored due to check_files=false: " + errors.length + ")")
          return { content: lines.join("\n") }
        },
      })

      // -- render: npx remotion render -> mp4 --------------------------------
      editor.add({
        name: "render",
        description: "用 Remotion 渲染剧本为 mp4(可覆盖 width/height/fps;需要先 npm install)",
        input: {
          type: "object",
          properties: {
            script: { type: "string", description: "剧本 JSON 路径(相对项目目录,默认 script.json)" },
            out: { type: "string", description: "输出 mp4 路径,默认 out/<剧本名>.mp4" },
            width: { type: "integer", description: "覆盖剧本 width" },
            height: { type: "integer", description: "覆盖剧本 height" },
            fps: { type: "integer", description: "覆盖剧本 fps" },
            scale: { type: "integer", description: "Remotion --scale 整数放大,如 4 = 320x180 → 1280x720" },
            crf: { type: "integer", description: "x264 质量 0-51,越小越清晰(默认 Remotion 内置 18)" },
            timeout_ms: { type: "integer", description: "默认 600000(10 分钟)" },
          },
          required: ["script"],
          additionalProperties: false,
        },
        options: { namespace: "video", codemode: true },
        execute: async (input: any) => {
          const projectDir = config.outputDir
          const entry = path.join(projectDir, "remotion", "index.ts")
          if (!(await exists(entry))) {
            return { content: `ERROR: ${entry} not found — run video.init first` }
          }
          if (!(await exists(path.join(projectDir, "node_modules", "remotion", "package.json")))) {
            return {
              content:
                `ERROR: remotion is not installed in ${projectDir}\n` +
                "fix: cd 到项目目录执行 npm install(见项目 README.md),然后重试",
            }
          }
          const scriptPath = resolveInProject(String(input.script || "script.json"), projectDir)
          if (!(await exists(scriptPath))) {
            return { content: `ERROR: script not found: ${scriptPath} — write it with video.plan first` }
          }
          let raw: unknown
          try {
            raw = JSON.parse(await fs.readFile(scriptPath, "utf8"))
          } catch (e: any) {
            return { content: "ERROR: script is not valid JSON: " + String(e?.message || e) }
          }
          const { script, errors } = await validateScript(raw, projectDir, false)
          if (!script) {
            return {
              content:
                `INVALID: ${errors.length} error(s) in ${scriptPath} — run video.plan for the full list:\n` +
                errors.slice(0, 10).map((e, i) => `${i + 1}. ${e}`).join("\n"),
            }
          }

          // Optional resolution/fps overrides: write a patched props file.
          let propsPath = scriptPath
          const overrides: string[] = []
          const patched: Record<string, unknown> = { ...script }
          for (const key of ["width", "height", "fps"] as const) {
            const v = Number(input[key])
            if (Number.isInteger(v) && v > 0) {
              patched[key] = v
              overrides.push(`${key}=${v}`)
            }
          }
          if (overrides.length > 0) {
            propsPath = path.join(projectDir, "out", `.props_${Date.now()}.json`)
            await fs.mkdir(path.dirname(propsPath), { recursive: true })
            await fs.writeFile(propsPath, JSON.stringify(patched), "utf8")
          }

          const baseName = path.basename(scriptPath).replace(/\.json$/i, "") || "movie"
          const outRaw = input.out ? resolveInProject(String(input.out), projectDir) : path.join(projectDir, "out", baseName + ".mp4")
          const outPath = /\.mp4$/i.test(outRaw) ? outRaw : outRaw + ".mp4"
          await fs.mkdir(path.dirname(outPath), { recursive: true })

          const args = [
            "remotion", "render", "remotion/index.ts", COMPOSITION_ID, outPath,
            `--props=${propsPath}`,
            "--log=error",
          ]
          const scale = Number(input.scale)
          if (Number.isInteger(scale) && scale > 0) args.push(`--scale=${scale}`)
          const crf = Number(input.crf)
          if (Number.isInteger(crf) && crf >= 0 && crf <= 51) args.push(`--crf=${crf}`)

          const timeoutMs = Number(input.timeout_ms) > 0 ? Number(input.timeout_ms) : config.timeoutMs
          const r = await runNpx(args, projectDir, timeoutMs)
          if (propsPath !== scriptPath) fs.unlink(propsPath).catch(() => {})

          const raw2 = [r.stdout, r.stderr].filter((s) => s.trim()).join("\n")
          if (r.code !== 0 || !(await exists(outPath))) {
            return {
              content:
                `ERROR: remotion render failed (exit=${r.code}). Last output lines:\n` +
                capOutput(raw2) +
                `\nhint: read ${path.join(projectDir, "remotion", "Video.tsx")} errors carefully; ` +
                "missing asset files are the usual cause",
            }
          }
          const size = (await statSize(outPath)) ?? 0
          return {
            content:
              `OK: rendered ${outPath} (${humanSize(size)})` +
              (overrides.length ? ` | overrides: ${overrides.join(", ")}` : "") +
              `\nnext: video.probe { "file": "..." } 或 video.gif { "mp4": "..." }` +
              (raw2.trim() ? "\n--- remotion tail ---\n" + capOutput(raw2) : ""),
          }
        },
      })

      // -- gif: two-pass ffmpeg palette encode -------------------------------
      editor.add({
        name: "gif",
        description: "ffmpeg 两段式把 mp4 转成高质量 GIF(palettegen/paletteuse)",
        input: {
          type: "object",
          properties: {
            mp4: { type: "string", description: "输入 mp4 路径" },
            out: { type: "string", description: "输出 gif 路径,默认同目录同名 .gif" },
            fps: { type: "integer", description: "GIF 帧率,默认 12" },
            width: { type: "integer", description: "GIF 宽度像素,默认 420(高度按比例)" },
            max_colors: { type: "integer", description: "调色板颜色数 2-256,默认 128" },
            timeout_ms: { type: "integer", description: "默认 300000" },
          },
          required: ["mp4"],
          additionalProperties: false,
        },
        options: { namespace: "video", codemode: true },
        execute: async (input: any) => {
          const projectDir = config.outputDir
          const mp4 = resolveInProject(String(input.mp4), projectDir)
          if (!(await exists(mp4))) return { content: "ERROR: file not found: " + mp4 }
          let outPath = input.out
            ? resolveInProject(String(input.out), projectDir)
            : mp4.replace(/\.[^.]+$/, "") + ".gif"
          if (!/\.gif$/i.test(outPath)) outPath += ".gif"
          await fs.mkdir(path.dirname(outPath), { recursive: true })

          const fps = Number.isInteger(Number(input.fps)) && Number(input.fps) > 0 ? Number(input.fps) : 12
          const width = Number.isInteger(Number(input.width)) && Number(input.width) > 0 ? Number(input.width) : 420
          const colors = Number.isInteger(Number(input.max_colors)) && Number(input.max_colors) >= 2 && Number(input.max_colors) <= 256
            ? Number(input.max_colors)
            : 128
          const scale = `scale=${width}:-2:flags=lanczos`
          const palette = path.join(path.dirname(outPath), `.palette_${Date.now()}.png`)

          let ffmpeg: string
          try {
            ffmpeg = await findFfmpeg()
          } catch (e: any) {
            return { content: "ERROR: " + String(e?.message || e) }
          }
          const timeoutMs = Number(input.timeout_ms) > 0 ? Number(input.timeout_ms) : Math.min(config.timeoutMs, 300000)
          try {
            const p1 = await runProcess(
              ffmpeg,
              ["-y", "-i", mp4, "-vf", `${scale},palettegen=max_colors=${colors}`, palette],
              undefined,
              timeoutMs,
            )
            if (p1.code !== 0) {
              return { content: "ERROR: ffmpeg palettegen failed (exit=" + p1.code + ")\n" + capOutput(p1.stderr + "\n" + p1.stdout) }
            }
            const p2 = await runProcess(
              ffmpeg,
              ["-y", "-i", mp4, "-i", palette, "-lavfi", `[0:v]${scale}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5`, outPath],
              undefined,
              timeoutMs,
            )
            if (p2.code !== 0) {
              return { content: "ERROR: ffmpeg paletteuse failed (exit=" + p2.code + ")\n" + capOutput(p2.stderr + "\n" + p2.stdout) }
            }
            const size = (await statSize(outPath)) ?? 0
            return { content: `OK: GIF ${outPath} (${humanSize(size)}, ${fps}fps, ${width}px wide, ${colors} colors)` }
          } finally {
            fs.unlink(palette).catch(() => {})
          }
        },
      })

      // -- probe: ffprobe one-liner ------------------------------------------
      editor.add({
        name: "probe",
        description: "ffprobe 读取视频时长/分辨率/编码,返回一行结论",
        input: {
          type: "object",
          properties: { file: { type: "string", description: "视频文件路径" } },
          required: ["file"],
          additionalProperties: false,
        },
        options: { namespace: "video", codemode: true },
        execute: async (input: any) => {
          const file = resolveInProject(String(input.file), config.outputDir)
          if (!(await exists(file))) return { content: "ERROR: file not found: " + file }
          let ffprobe: string
          try {
            ffprobe = await findFfprobe()
          } catch (e: any) {
            return { content: "ERROR: " + String(e?.message || e) }
          }
          const r = await runProcess(
            ffprobe,
            ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
            undefined,
            60000,
          )
          if (r.code !== 0) {
            return { content: "ERROR: ffprobe failed (exit=" + r.code + ")\n" + capOutput(r.stderr + "\n" + r.stdout) }
          }
          try {
            const j = JSON.parse(r.stdout)
            const v = (j.streams || []).find((s: any) => s.codec_type === "video")
            const a = (j.streams || []).filter((s: any) => s.codec_type === "audio")
            const size = Number(j.format?.size || 0)
            const dur = Number(j.format?.duration || v?.duration || 0)
            if (!v) return { content: `ERROR: no video stream in ${file}` }
            const rate = String(v.r_frame_rate || "0/1").split("/")
            const fpsv = Number(rate[0]) / (Number(rate[1]) || 1)
            return {
              content:
                `OK: ${file} | ${dur.toFixed(1)}s | ${v.width}x${v.height} @ ${fpsv.toFixed(1)}fps | ` +
                `${v.codec_name}${a.length ? " + " + a.map((s: any) => s.codec_name).join("+") : " (no audio)"} | ` +
                humanSize(size),
            }
          } catch (e: any) {
            return { content: "ERROR: cannot parse ffprobe output\n" + capOutput(r.stdout) }
          }
        },
      })

      // -- status: project overview ------------------------------------------
      editor.add({
        name: "status",
        description: "查看视频项目状态:asset 与 out 文件清单、模板/依赖/ffmpeg 是否就绪",
        input: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        options: { namespace: "video", codemode: true },
        execute: async () => {
          const projectDir = config.outputDir
          const lines: string[] = [`project: ${projectDir}`, `settings from: ${config.source}`]

          const tpl = await findTemplateDir()
          lines.push(
            `remotion templates: ${tpl ? "source OK (" + tpl + ")" : "MISSING — reinstall the plugin folder"}`,
            `remotion/index.ts in project: ${await exists(path.join(projectDir, "remotion", "index.ts")) ? "OK" : "missing — run video.init"}`,
          )
          const remPkg = path.join(projectDir, "node_modules", "remotion", "package.json")
          if (await exists(remPkg)) {
            try {
              const v = JSON.parse(await fs.readFile(remPkg, "utf8")).version
              lines.push(`node_modules/remotion: installed (v${v})`)
            } catch {
              lines.push("node_modules/remotion: installed")
            }
          } else {
            lines.push("node_modules/remotion: NOT installed — run npm install in the project dir")
          }

          let ffmpegOk = false
          try {
            const ff = await findFfmpeg()
            const r = await runProcess(ff, ["-version"], undefined, 15000)
            ffmpegOk = r.code === 0
            lines.push(`ffmpeg: ${ffmpegOk ? "OK (" + String(r.stdout).split("\n")[0].trim() + ")" : "found but broken: " + ff}`)
          } catch (e: any) {
            lines.push(`ffmpeg: NOT found — set ffmpeg_path (${String(e?.message || e)})`)
          }

          const scriptPath = path.join(projectDir, "script.json")
          if (await exists(scriptPath)) {
            try {
              const { script, errors } = await validateScript(JSON.parse(await fs.readFile(scriptPath, "utf8")), projectDir, false)
              lines.push(
                script
                  ? `script.json: OK (${script.width}x${script.height} @${script.fps}fps, ${script.durationFrames} frames, ${script.tracks.length} tracks)`
                  : `script.json: INVALID (${errors.length} errors) — run video.plan`,
              )
            } catch {
              lines.push("script.json: not valid JSON")
            }
          } else {
            lines.push("script.json: missing — run video.plan")
          }

          for (const [label, rel] of [["asset (public/asset)", path.join(projectDir, "public", "asset")], ["out", path.join(projectDir, "out")]] as const) {
            try {
              const names: string[] = []
              for (const entry of await fs.readdir(rel, { withFileTypes: true })) {
                if (!entry.isFile() || entry.name.startsWith(".")) continue
                const size = (await statSize(path.join(rel, entry.name))) ?? 0
                names.push(`  ${entry.name} (${humanSize(size)})`)
              }
              names.sort()
              lines.push(`${label}/: ${names.length} file(s)`)
              lines.push(...names.slice(0, 20))
              if (names.length > 20) lines.push(`  ... +${names.length - 20} more`)
            } catch {
              lines.push(`${label}/: missing — run video.init`)
            }
          }
          return { content: lines.join("\n") }
        },
      })
    })
  },
}
