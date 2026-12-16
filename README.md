# 自动剪辑台 · auto-video-editor

> **方案 A：Linux 独立全自动剪辑**  
> 纯 Node.js（ESM）+ 系统 FFmpeg，**零 npm 依赖**。  
> 时间线拼接使用 FFmpeg **concat demuxer**（`ffmpeg -f concat -safe 0 -i concat_list.txt ...`）。

把带货文案丢进来 → 自动拆镜选素材 → 归一化竖屏 1080×1920@30fps → concat 拼接 → 烧字幕/混音 → 输出 `成片.mp4`。

---

## 项目定位

| 项目 | 说明 |
|------|------|
| 运行环境 | Linux（本工具在 Debian/Ubuntu 类环境验证） |
| 渲染引擎 | FFmpeg `libx264` + **concat demuxer** |
| 语言 | Node.js ≥ 18，`"type": "module"` |
| 依赖 | **无**第三方 npm 包；只需系统安装 `ffmpeg` / `ffprobe` |
| 配音 | 可挂本地配音/BGM 文件；**不含**剪映云端音色 |
| 剪映 | 可选导出 `draft_content.json`（仅草稿，Linux 无法驱动剪映导出） |

本仓库对应「方案 A」：在服务器/容器上独立出片。若必须使用剪映原声音色与曲库，请在 Windows/Mac 打开导出的草稿二次精修（方案 B 联动），见下文。

---

## 核心功能与剪辑规范

1. **素材索引**（`src/indexer.mjs`）  
   递归扫描目录，`ffprobe` 提取分辨率 / fps / 时长 / 音轨；按文件夹名与文件名推断分类（开场/产品/特写/使用/结尾）与标签；写出 `index.json`。

2. **拆镜与选镜**（`src/planner.mjs`）  
   - 按中文逗号/句号/分号等分句，长句可拆成 1–2 镜  
   - 角色：`hook / product / detail / use / close`  
   - 关键词 + 分类打分匹配素材  
   - **同一成片优先不复用同一条素材**  
   - 输出 `cut.json`，并给出缺素材 / 弱匹配告警

3. **FFmpeg concat 渲染**（`src/renderer.mjs`）  
   - 每镜先归一化：`1080×1920`（可改画幅）、恒定 `30fps`、`yuv420p`、`libx264`、AAC 48kHz  
   - 无音轨素材自动补静音  
   - 素材不够长时用 `minterpolate` 光流慢放补足（再 trim 到精确时长）  
   - 可选轻度调色 `eq`  
   - 生成 `concat_list.txt`，用 **concat demuxer** 无损拼接中间段  
   - 生成 SRT + ASS：`Noto Sans CJK SC`、去标点、无黑底框、白字黑边、关键词可标黄、可选底部合规字  
   - 烧录 ASS，混入可选配音/BGM → `成片.mp4`  
   - 附带 `qc_report.json` 技术质检

4. **可选剪映草稿**（`src/jianying_draft.mjs`）  
   写出简化版 `draft_content.json`（字段风格参考 [pyJianYingDraft](https://github.com/GuanYixuan/pyJianYingDraft) Apache-2.0）。**Linux 上仅草稿，不能自动导出成片。**

5. **双入口**  
   - CLI：聊天/脚本里一条命令出片  
   - 网页工作台：`127.0.0.1:17643` 轻量本地 UI

---

## 架构与 concat 工作流

```
文案 + 素材目录
        │
        ▼
   indexer ──► index.json
        │
        ▼
   planner ──► cut.json（镜头表 + 告警）
        │
        ▼
   renderer
     ├─ 每镜 → seg_001.mp4 … seg_N.mp4   （统一编码）
     ├─ 写 concat_list.txt
     ├─ ffmpeg -f concat -safe 0 -i concat_list.txt -c copy  → concat_raw.mp4
     ├─ 生成 subtitles.srt / subtitles.ass
     └─ 烧字幕 + 混音 → 成片.mp4 + qc_report.json
```

**为什么用 concat demuxer？**  
各镜头已统一到相同编码参数后，用 `concat` 列表拼接可避免复杂 filter 图、便于排查单镜问题，并明确留下 `concat_list.txt` 作为可审计时间线。

---

## 环境要求

- Node.js ≥ 18  
- FFmpeg / ffprobe（需含 `libx264`、`aac`；字幕建议带 `libass`；慢放建议支持 `minterpolate`）  
- 中文字体：推荐 `Noto Sans CJK SC`（Debian: `fonts-noto-cjk`）

检查：

```bash
node -v
ffmpeg -version | head -2
ffprobe -version | head -1
fc-list :lang=zh | head
```

---

## 快速开始

```bash
git clone <本仓库地址>
cd auto-video-editor
# 无需 npm install（零依赖）

# 一键端到端测试（合成测试素材 + concat 出片 + 抽帧）
npm test
```

测试默认写入：

| 路径 | 内容 |
|------|------|
| `/tmp/auto-editor-test-footage/` | 合成测试素材（不在仓库内） |
| `/tmp/auto-editor-test-out/` | `成片.mp4`、`concat_list.txt`、`cut.json`、`qc_report.json`… |
| `/workspace/auto-video-editor-test-preview/` | 预览帧 `frame_1/2/3.png`（本机验证用；仓库外） |

### CLI

```bash
# 只建索引
node src/cli.mjs index --library /path/to/footage

# 拆镜 + concat 出片
node src/cli.mjs run \
  --library /path/to/footage \
  --script samples/sample-script.txt \
  --output /tmp/my-edit-out \
  --duration 20 \
  --ratio 9:16 \
  --style douyin \
  --highlight '包邮,分层' \
  --footer '效果因人而异 请以实物为准' \
  --product '收纳盒' \
  --title '收纳盒带货'

# 可选：同时导出剪映草稿 JSON
node src/cli.mjs run ... --export-draft
```

也可用 `npm run cli -- run ...`。

### 网页工作台

```bash
npm start
# 浏览器打开 http://127.0.0.1:17643
```

仅监听本机回环地址，不对外网开放。

---

## 输出目录结构

一次 `run` 典型输出：

```
output/<时间戳>/
  成片.mp4           # 终片
  concat_list.txt    # concat demuxer 列表（审计用）
  cut.json           # 分镜与选镜结果
  subtitles.srt
  subtitles.ass
  qc_report.json     # 分辨率/帧率/时长/编码质检
  index.json         # 若索引写在输出目录
  jianying_draft/    # 仅当 --export-draft
    draft_content.json
    README_DRAFT.txt
```

---

## 素材目录建议

按语义分子文件夹，文件名带中文关键词，匹配会更稳：

```
footage/
  hook/开场_痛点对比.mp4
  product/产品_外观展示.mp4
  detail/特写_材质细节.mp4
  use/使用_通勤场景.mp4
  close/结尾_行动引导.mp4
```

支持常见视频/图片/音频后缀；索引阶段会跳过无法识别的文件。

---

## 与剪映专业版的差异

| 能力 | 本工具（方案 A） | 剪映专业版 |
|------|------------------|------------|
| 自动拆镜选素材 | ✅ | 需人工或插件 |
| 竖屏恒定帧率出片 | ✅ FFmpeg | ✅ |
| 剪映音色 / 曲库 | ❌ | ✅ |
| 剪映工程可再编辑 | 可选草稿 JSON（需自行适配版本） | ✅ 原生 |
| Linux 服务器跑批 | ✅ | ❌ 无官方 Linux 版 |
| 网络共享盘 / 内网路径 | 由你挂载后传入绝对路径 | 常见于工作室 Windows |

**可选联动**：`--export-draft` 生成草稿 → 拷到 Windows/Mac 剪映精修配音与曲库 → 再导出。字段兼容性因剪映版本而异，不保证一键导入。

---

## 目录说明

```
auto-video-editor/
  package.json
  README.md
  .gitignore
  samples/sample-script.txt
  scripts/e2e-test.mjs
  src/
    utils.mjs
    indexer.mjs
    planner.mjs
    renderer.mjs
    jianying_draft.mjs
    cli.mjs
    server.mjs
  ui/
    index.html
    app.js
    style.css
```

---

## License & Credits

- 本仓库代码默认以 **MIT** 许可发布（见 `package.json`）。  
- 剪映草稿字段布局参考 [pyJianYingDraft](https://github.com/GuanYixuan/pyJianYingDraft)（**Apache-2.0**）。  
- 媒体处理依赖系统安装的 [FFmpeg](https://ffmpeg.org/)。  
- 中文字幕默认优先使用 Noto CJK 字体。

---

## 免责声明

请自行确保素材与配乐版权合规；广告合规字、功效表述由使用者负责。本工具不做云端上传，数据留在你指定的本地路径。
