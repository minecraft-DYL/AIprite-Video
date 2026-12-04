# 手把手:海底一幕(AIprite 画素材 → 剧本 → 渲染)

目标:320×180 @ 15fps、4.8 秒(72 帧)——海底背景横移,一条两帧精灵表的鱼游进来,闪白开场、落点抖动、淡出收尾。完整剧本见 [scene.example.json](scene.example.json)。

## 0. 前置
- 已装 Node ≥ 20 和 ffmpeg
- opencode.json 已注册本插件(`plugins[].options.output_dir` 指向视频项目目录)

## 1. 初始化项目
```text
video.init {}
```
生成 `remotion/` 模板、`package.json`、`public/asset/`、`out/`。然后**手动**到项目目录执行一次:
```bash
npm install
```

## 2. 用 aseprite.run 画素材(导出到 <项目>/public/asset/)
把下面的 Lua 喂给 `aseprite.run`(把 `OUT` 换成你的项目 `public/asset` 绝对路径,用正斜杠):

```lua
local OUT = "D:/art/video/public/asset"
-- 海底背景 320x180:渐变 + 沙地
local s = Sprite(320, 180, ColorMode.RGB)
local img = s.layers[1]:cel(1).image
for y = 0, 179 do
  local p = y / 179
  local r, g, b = 22 + (4-22)*p, 74 + (16-74)*p, 108 + (30-108)*p
  for x = 0, 319 do img:drawPixel(x, y, app.pixelColor.rgba(r, g, b)) end
end
for y = 164, 179 do for x = 0, 319 do img:drawPixel(x, y, app.pixelColor.rgba(120, 104, 72)) end end
img:saveAs(OUT .. "/sea.png")
s:close()

-- 鱼:64x16 精灵表,两帧并排(cols=2, rows=1)
local f = Sprite(64, 16, ColorMode.RGB)
local layer = f.layers[1]
for frame = 1, 2 do
  local im = Image(32, 16, ColorMode.RGB)
  local dy = (frame == 2) and 1 or 0  -- 第二帧尾巴下沉一格
  for x = 4, 27 do
    im:drawPixel(x, 7 + dy % 2, app.pixelColor.rgba(242, 140, 66))
  end
  im:drawPixel(28, 7, app.pixelColor.rgba(255, 255, 255))
  im:drawPixel(1, 7 + dy, app.pixelColor.rgba(190, 92, 40))
  im:drawPixel(2, 6 + dy, app.pixelColor.rgba(190, 92, 40))
  if frame == 1 then layer:cel(1).image:drawImage(im, 0, 0)
  else f:newEmptyFrame(2); layer:cel(2).image:drawImage(im, 32, 0) end
end
f:saveCopyAs(OUT .. "/fish.png")
f:close()
print("assets exported to " .. OUT)
```

音乐 `music.wav` 任意来源(WAV/MP3 都行),直接放进 `public/asset/`。

## 3. 写剧本并校验
```text
video.plan { "script": "<examples/scene.example.json 的内容>" }
```
- 校验通过 → 写入 `<项目>/script.json`
- 校验失败 → 返回**全部**错误(缺素材会给出绝对路径),改完重跑

也可以先手写文件再 `video.plan { "file": "my_scene.json" }`。

## 4. 渲染 mp4(320×180 → 1280×720)
```text
video.render { "script": "script.json", "scale": 4 }
```
输出 `out/scene.mp4`。`scale` 是 Remotion 的整数放大,像素保持锐利;不传则输出原始 320×180。

## 5. 转 GIF + 检查
```text
video.gif   { "mp4": "out/scene.mp4", "fps": 12, "width": 420, "max_colors": 128 }
video.probe { "file": "out/scene.mp4" }
video.status {}
```

## 6. 质量循环(必做,双审,别跳过)
1. **画面子代理**:把 `out/scene.mp4`(或关键帧 PNG)连同这段**意图**交给零上下文子代理,挑构图、配色、节奏、素材、特效。不给实现代码和自我评价。
2. **音频子代理(看频谱)**:先生成图再交给零上下文子代理挑刺:
   ```bash
   ffmpeg -i out/scene.mp4 -lavfi "showspectrumpic=s=1280x480:legend=1" spec.png
   ffmpeg -i out/scene.mp4 -filter_complex "showwavespic=s=1280x240:split_channels=1" wave.png
   ffmpeg -i out/scene.mp4 -af ebur128 -f null - 2>&1 | tail -12
   ```
   挑:频段失衡、削波、该响没响、音量与分镜不对齐、多余静音、爆音。
3. **修**:每条意见要么改剧本/素材重跑 `video.render`,要么写明不修理由。修完回第 1 步。
4. **交用户**:两个子代理都挑不出新问题了,再把成片给用户定稿。

## 常见问题
- **渲染报 asset not found**:素材必须在 `<项目>/public/asset/` 下,剧本里写 `asset/xxx.png`(相对 public/)
- **remotion not installed**:项目目录漏了 `npm install`
- **想手动预览**:项目目录里 `npx remotion studio`
- **改分镜不动素材**:只改 script.json 重跑 video.render
