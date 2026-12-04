# AIprite-Video 设计说明

## 与 AIprite 的分工

| | AIprite(aseprite.*) | AIprite-Video(video.*) |
| --- | --- | --- |
| 职责 | 画:素材、背景、精灵表、导出 PNG | 动:轨道、关键帧、转场、音轨、特效 |
| 引擎 | `aseprite.exe -b --script`(headless Lua) | Remotion(React 逐帧)+ ffmpeg |
| 产物 | `public/asset/*.png`、`*.wav` 放置 | `out/*.mp4`、`out/*.gif` |

硬边界:本插件**不调用 Aseprite、不装扩展、不改 AIprite 插件**。两插件通过文件系统衔接——AIprite 把 PNG/精灵表导出到视频项目的 `public/asset/`,剧本按相对路径引用(`asset/sea.png`)。

目录约定:Remotion 的静态根目录是 `public/`,所以素材放在 `public/asset/`,`staticFile("asset/xxx.png")` 才能解析;`out/` 是渲染输出。

## 管线

```
剧本 JSON ──video.plan(校验+落盘)──▶ script.json
                                          │ --props=script.json
                                          ▼
        remotion render remotion/index.ts AIVideo out/*.mp4
                                          │
        public/asset/*(AIprite 素材)+ 剧本轨道/关键帧/特效
                                          ▼
        video.gif:ffmpeg palettegen → paletteuse ──▶ out/*.gif
```

一个 Composition(`AIVideo`)服务所有剧本:`calculateMetadata` 从剧本读 width/height/fps/durationFrames,`--props=script.json` 传入剧本作为组件 props。

## 剧本 schema

顶层字段:

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `width` / `height` | int > 0 | 320 / 180 | 画布尺寸(合成像素) |
| `fps` | int > 0 | 15 | 帧率 |
| `durationFrames` | int > 0 | 1020 | 总帧数(时长 = durationFrames / fps) |
| `background` | `#rrggbb` | `#08090e` | 最底层底色 |
| `tracks` | Track[],必填非空 | — | 图片轨道,数组顺序 = 叠放顺序(先低后高) |
| `audio` | AudioEntry[] | `[]` | 音轨 |
| `effects` | Effect[] | `[]` | 全屏特效 |

**Track**(图片轨道):

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `id` | string,必填,唯一 | — | 轨道名(Sequence name) |
| `asset` | string,必填 | — | 相对 `public/` 的路径,如 `asset/sea.png`;禁止绝对路径与 `..` |
| `from` | int ≥ 0 | 0 | 轨道出现帧(合成帧) |
| `length` | int ≥ 1 | 到片尾 | 轨道持续帧数 |
| `keyframes` | Keyframe[] | `[]` | **帧号相对 track.from**;帧间线性插值 + track 级缓动 |
| `easing` | string | `linear` | 整条轨道的缓动函数名 |
| `spriteSheet` | `{cols,rows,fps}` | 无 | 精灵表:按 `fps` 换格,序号 = floor(relFrame × fps / 合成fps) % (cols×rows) |

**Keyframe**:`{ frame(必填,int ≥0), x=0, y=0, opacity=1(0..1), scale=1(>0), rotation=0(度) }`。坐标系:素材左上角对齐画布左上角,(0,0) 不动;x/y 单位是合成像素;scale/rotate 以素材左上角为原点。首帧前取首个关键帧,末帧后保持最后值。缺的字段用默认值补齐。

**AudioEntry**:`{ file(必填,相对 public/), from=0(合成帧,绝对), volume=1(0..1), startFrom?≥0(跳过音源前 N 帧) }`。

**Effect**(帧号均为合成帧,绝对):

| type | 字段 | 行为 |
| --- | --- | --- |
| `shake` | `at`, `dur=5`, `amp=4`(像素) | 整个画面(所有轨道)随机抖动,幅度线性衰减,取整保像素感 |
| `flash` | `at`, `dur=4`, `color=#ffffff` | 全屏颜色覆盖,opacity = (1-p)² 快闪衰减 |
| `fade` | `at`, `dur=12`, `color=#000000`, `direction=out\|in` | 淡出到 color(out)或从 color 淡入(in) |

**未实现的特效类型在校验时报错**(`unsupported effect type "..."`),不会静默忽略。特效叠加生效:shake 改整体 transform,flash/fade 是叠在上面的全屏层(flash 不跟着抖)。

缓动函数(easing.ts,与插件侧 EASING_NAMES 保持同步):`linear` `easeInQuad` `easeOutQuad` `easeInOutQuad` `easeInCubic` `easeOutCubic` `easeInOutCubic` `easeOutBack`(回弹) `spring`(简版阻尼弹簧)。

## 为什么选 Remotion

1. **素材复用**:AIprite 只画一次素材;Lua 逐帧方案里每个分镜都是代码,改分镜 = 重画。
2. **React 组合性**:轨道 = `<Sequence>`,精灵表 = 一个 div 的 background 偏移,音轨 = `<Audio>`,特效 = 全屏层;新增特效就是加一个组件。
3. **确定性渲染**:逐帧纯函数,禁用 Math.random(用 frame 哈希),同一剧本重渲结果一致。
4. **像素友好**:`image-rendering: pixelated` + `--scale` 整数放大,320×180 素材出 1280×720 不糊。
5. **calculateMetadata**:分辨率/时长由剧本驱动,模板零改动适配任意剧本。

## 实现要点

- **模板单一来源**:插件目录的 `remotion/` 是唯一模板,`video.init` 拷贝到项目目录(已存在则跳过,`force: true` 覆盖)。插件通过 `import.meta.url` 定位自身,失败则回退到已知项目路径。
- **校验双份、职责不同**:插件 `src/index.ts` 的 `validateScript` 做全量友好校验(收集全部错误 + 检查素材存在);Remotion 侧 `lib/script.ts` 的 `resolveScript` 只做运行时兜底(结构错误直接 throw,Remotion 会把错误打进渲染日志)。两侧的类型/默认值/缓动表/特效表必须同步——这是唯一的维护约定。
- **`video.plan` 的 `check_files`**(默认开)会检查每个 asset/audio 文件是否真的存在于 `public/`,缺失时直接给出绝对路径,提示"先用 aseprite.* 画出来"。
- **渲染前快失败**:`video.render` 先确认模板、`node_modules/remotion`、剧本合法性,再起进程;报错都带"下一步该做什么"。
- **Windows 上的 npx**:`npx.cmd` 不能被 execFile 直接拉起,统一走 `cmd.exe /d /s /c`,参数预加引号、路径转正斜杠。
- **输出截断**:所有外部命令输出按 `max_output_chars`(默认 4000)截断;render/ffmpeg 取**尾部**(错误在最后),与 aiprite 取头部的策略不同,原因即在此。
- **覆盖分辨率/fps**:Remotion CLI 没有宽高覆盖参数,`video.render` 的 width/height/fps 覆盖通过写临时 props 文件实现,渲染后即删。

## 已知限制

- Remotion 新版本的 `startFrom` prop 可能打印弃用警告(建议用 `trimBefore`),不影响渲染;剧本里不写 `startFrom` 就不会触发。
- `video.gif` 固定 `dither=bayer:bayer_scale=5`;纯色像素风想要无抖动可手跑 `paletteuse=dither=none`。
- 渲染依赖项目目录里 `npm install` 过的 remotion,本插件自身永远不联网装包。
