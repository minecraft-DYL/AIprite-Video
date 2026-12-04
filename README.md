# AIprite-Video - OpenCode 插件:把 AIprite 素材组装成视频

AIprite-Video 是 AIprite(像素画插件)的视频衍生插件。**AIprite 负责"画",本插件负责"动"**:AIprite 用 Aseprite 画出素材与背景,Remotion(React 视频)把素材动起来,ffmpeg 输出 mp4 和 GIF。

## 原理

```
aseprite.* 工具                    video.* 工具
──────────────                    ─────────────────────────────────────
画素材/背景 ──PNG──▶ public/asset/ ▶ video.plan 写剧本 JSON
精灵表(逐帧图)                    ▶ video.render:Remotion 按剧本逐帧渲染 → out/*.mp4
音乐/音效 ──wav──▶ public/asset/   ▶ video.gif:ffmpeg 两段式 → *.gif
```

旧路子(`AI画图插件/examples/make_promo_canvas.lua`)是纯 Lua 逐帧画每一帧,改一个分镜要重画全部;新路子是**素材 + 剧本**:素材画一次,分镜全在 JSON 里,改剧本即可重排。

## 功能
- `video.init / plan / render / gif / probe / status` 六个工具,风格与 aseprite.* 一致
- 剧本 JSON 驱动:轨道、关键帧插值(x/y/opacity/scale/rotation)、精灵表逐帧、音轨、特效(shake/flash/fade)
- Remotion 模板自带 `image-rendering: pixelated`,像素放大不糊;`--scale=4` 一键 320×180 → 1280×720
- 校验器返回**全部**错误(不挤牙膏),并检查素材文件是否存在
- 插件零运行时依赖,不装任何 Aseprite 扩展,不改现有 AIprite 插件

## 安装
1. 确认已装 [Node.js ≥ 20](https://nodejs.org) 与 ffmpeg(在 PATH 上,或在配置里给 `ffmpeg_path`)
2. 在 opencode.json 里注册插件:
   ```json
   {
     "plugins": [
       { "package": "./项目/AIprite-Video",
         "options": { "output_dir": "D:/art/video" } }
     ]
   }
   ```
3. `video.init` 后,到输出目录执行 `npm install`(装 remotion / react,只需一次;本插件运行时本身零依赖)
4. `package.json` 的 `devDependencies`(remotion、@remotion/cli、react、react-dom、typescript)用于本地开发 `remotion/` 模板与 `npx tsc --noEmit` 校验

### 配置项(`plugins[].options` 或 `%APPDATA%\AIprite-Video\opencode.json`)
| 键 | 说明 | 默认 |
| --- | --- | --- |
| `output_dir` | 视频项目根目录 | `%APPDATA%\AIprite-Video\workspace` |
| `ffmpeg_path` / `ffprobe_path` | 可执行文件路径 | 从 PATH 查找 |
| `timeout_ms` | 渲染/转码超时 | 600000(10 分钟) |
| `max_output_chars` | 工具输出截断上限 | 4000 字符 |

## 工具清单
| 工具 | 作用 |
| --- | --- |
| `video.init` | 初始化项目:拷贝 Remotion 模板、写 package.json、建 `public/asset/` 与 `out/` |
| `video.plan` | 写入并校验剧本 JSON(scene/track/keyframe/audio/effects),返回全部校验错误 |
| `video.render` | `npx remotion render` 渲染 mp4;可覆盖 width/height/fps、`--scale` 整数放大、crf |
| `video.gif` | ffmpeg palettegen/paletteuse 两段式转 GIF(参数 fps/width/max_colors) |
| `video.probe` | ffprobe 读时长/分辨率/编码,一行结论 |
| `video.status` | 列出 asset/ 与 out/ 清单、模板与依赖是否就绪 |

## 使用示例
```text
# 1. 初始化项目
video.init {}

# 2. 用 aseprite.run 画素材,导出到 <项目>/public/asset/sea.png、fish.png(精灵表)
#    (示例 Lua 见 examples/README.md)

# 3. 写剧本(examples/scene.example.json 是完整样例)
video.plan { "script": "{ ... 剧本 JSON ... }" }

# 4. 渲染 mp4(320x180 → 1280x720)
video.render { "script": "script.json", "scale": 4 }

# 5. 转 GIF + 检查
video.gif { "mp4": "out/scene.mp4", "fps": 12, "width": 420 }
video.probe { "file": "out/scene.mp4" }
```

剧本 schema、特效定义、与 AIprite 的分工见 [docs/design.md](docs/design.md);手把手教程见 [examples/README.md](examples/README.md)。

## 质量循环(做完一版必走,双审)

AI 出片**不允许自审通过就交差**,每版固定过**两道子代理闸**,最后才给用户:

1. **画面子代理**:开零上下文子代理看成片/关键帧 PNG,挑构图与对齐、配色与可读性、节奏与时长、素材糊不糊、特效是否喧宾夺主。只给它产物路径 + 分镜意图,**不给**实现细节和自我评价,避免它顺着作者的意思夸。
2. **音频子代理(看频谱,不听)**:用 ffmpeg 把音轨转成图和数值,交给零上下文子代理挑刺:
   - 全曲频谱:`ffmpeg -i out/scene.mp4 -lavfi "showspectrumpic=s=1280x480:legend=1" spec.png`
   - 波形:`ffmpeg -i out/scene.mp4 -filter_complex "showwavespic=s=1280x240:split_channels=1" wave.png`
   - 响度:`ffmpeg -i out/scene.mp4 -af ebur128 -f null - 2>&1 | tail -12`(LUFS/峰值)
   从频谱挑:频段是否失衡(糊成一片/高音缺失)、有没有削波(波形触顶)、该响的段落没响、分段音量与分镜不对齐、不必要的静音段、爆音杂波。
3. **修完重渲染**:两份意见每条要么修掉,要么写明不修理由,回到第 1/2 步。
4. **升级给用户**:两个子代理连续一整轮都**挑不出新问题**时,才把成片交给用户目检/试听定稿。用户反馈修完,同样重走循环。

一句话:画面闸 + 频谱闸是前两道,用户是终审;没过双闸的成片不要直接拿给用户。

## 开源
- 前置插件:AIprite(https://github.com/minecraft-DYL/AIprite)
