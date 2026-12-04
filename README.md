# 字体字形查看器 · Font Glyph Viewer

一个不依赖后端、不依赖构建工具的纯前端字体工具：把 TTF / OTF / WOFF 拖进浏览器，就能看到这个字体到底包含哪些字符、每个字长什么样、有哪些写法变体，以及有多少字形根本没有编码。

**在线演示：<https://github.cary.fun/>**

- 纯静态，无框架、无打包，一个 `index.html` 加一个 JS 文件就能跑
- 字体文件全程留在本机，不上传、不落盘，断网可用
- 依托 [opentype.js](https://opentype.js.org/) 1.3.4 解析，库文件本地托管，页面零外部请求

---

## 为什么需要它

做字体、做排版、做字库核对时，最常踩的坑是同一个：**「这个字体里到底有没有这个字」**。

系统字体面板只会给你一句「字体已安装」，设计软件里打出来是豆腐块，也说不出到底缺的是哪个字。而字体文件本身的 `glyf` 表里可能塞了几千个没有任何编码的备用字形——它们既不能通过输入法打出来，也不在 `cmap` 里，等于「存在但不可用」。

这个工具把这两件事分开展示：**能打出来的字符**，和**画得出来但打不出来的字形**。

## 功能

| 能力 | 说明 |
| --- | --- |
| 拖拽 / 选择上传 | 支持 `.ttf` `.otf` `.woff`，拖到虚线区即解析 |
| 内置字体库 | 收在一个下拉框里，34 款按篆书 / 楷书 / 行草 / 金石甲骨 / 美术创意分组 |
| 本机字体 | 读这台电脑已装的字体（Chrome / Edge 103+），显示字体自带的中文名，可按中英文类型过滤、按名字搜索挑选 |
| 按需下载 | 只拉取当前选中的那一款字体，几十 MB 的书体也不会一次性加载 |
| 字体概况 | 字形总数、有字形 / 空占位（按轮廓有无判定）、写法组数、汉字数、unitsPerEm |
| 按字符浏览 | 每个 cmap 字符一格，显示字形轮廓 + 字符 + 码点 |
| 按字形浏览 | 按轮廓去重，多个字共用一个轮廓时合并成一组 |
| 共用标注 | 「共用 2」角标，直接看出「万 / 萬」「与 / 與」这类同形字 |
| 写法变体 | 点开任意字格，铺开该字的全部写法（如「天」147 种） |
| 字典释义 | 弹窗里给出拼音、部首、笔画与释义；繁体字形指回正字释义 |
| 批量校验 | 一次输入多个汉字或码点，逐字告诉你收录 / 未收录 |
| 分类筛选 | 全部 / 汉字 / 字母数字 / 符号 |
| 空字形过滤 | 一键隐藏「有映射没轮廓」的占位格，只看画得出来的字 |
| 字形缩放 | 字符列表标题后的 − / +，40–120px 共 11 档 |
| 清单导出 | 按当前筛选与搜索结果导出 txt，一行一个字符 + 码点 |
| 深链分享 | `?font=字体&char=字&view=glyph` 直接把「哪款字体、哪个字」发给别人；打开弹窗时地址栏自动同步 |
| 键盘导航 | `← → ↑ ↓` 按网格移动、`Home / End` 跳到首尾、`Enter` 打开详情、`/` 聚焦搜索、`Esc` 关闭；弹窗内左右键逐个翻字 |
| 拼音反查 | 搜索框直接打 `xin`、`zhang`，列出该音节收录的字，点一下就能看写法 |
| 选字导出 | 进「选择导出」勾若干字，导出 SVG（全部字形拼一张）或 TTF 子集（只保留选中的字） |
| 形近字检测 | 逐字比对轮廓指纹，列出「互为最像」的字对，顺手抓异字共用轮廓的重复字形 |
| 字帖导出 | 按选中字生成 A4 田字格字帖（1 个范字 + 5 个描红格），可直接打印或存 PDF |
| 分享图 | 单字生成 1080×1350 竖版卡片，纸底 + 田字格 + 字 + 拼音 / 部首 / 笔画 |
| 细节处理 | 空字形格子淡灰底 + 虚线框 + 「空」角标，和真字形一眼分得开 |

## 快速开始

**方式一：直接打开**

双击 `index.html`，把字体文件拖进页面即可。所有解析都在浏览器内完成，不需要服务器。

**方式二：本地起服务（推荐）**

```bash
cd font-glyph
python -m http.server 8080
# 打开 http://127.0.0.1:8080
```

用 `http.server` 而不是 `file://` 的好处是：同目录的 `fonts/fonts.json` 清单可以被页面取用（`file://` 下 `fetch` 会被浏览器拦掉，字体库区块会自动隐藏），也避免个别浏览器对 `file://` 下脚本的限制。

## 项目结构

```
font-glyph/
├── index.html                      # 页面入口：结构 + 样式 + 初始化
├── src/
│   ├── font-viewer.js              # FontViewer 类：解析、索引、渲染、交互
│   ├── style.css                   # 页面样式
│   └── vendor/
│       └── opentype.min.js         # opentype.js 1.3.4，本地托管
├── data/dict/                      # 字典释义分片，按码点高字节切（60.json = U+6000~U+60FF）
│   └── pinyin.json                 # 拼音音节 → 码点索引（474 个音节，约 52 KB）
├── fonts/
│   └── fonts.json                  # 内置字体清单：名称、分类、字数、体积、远端地址
├── scripts/
│   ├── convert_to_woff.py          # TTF → WOFF 批量转换，并同步清单
│   └── verify_woff.js              # 逐款解析校验：字形数 / cmap 是否与源文件一致
├── tools/
│   └── build-dict.py               # 由 chinese-xinhua 原始数据生成 data/dict 分片
├── .github/workflows/
│   └── pages-deploy.yml            # GitHub Pages 自动部署
├── LICENSE
└── README.md
```

字体二进制**不在本仓库**，统一放在公共资源仓库 `Demon1110/common-assets`，经 GitHub Pages（已绑自定义域名 `assets.cary.fun`）发布：

```
https://assets.cary.fun/glyph-fonts/<文件名>.woff     # 页面实际加载的 WOFF
https://assets.cary.fun/glyph-fonts/ttf/<文件名>      # 原始 TTF/OTF 备份
```

Pages 响应带 `Access-Control-Allow-Origin: *`，页面可以跨域 `fetch`；而 GitHub Release 附件不发这个头，所以不能直接把 `path` 指向 release 直链。

`glyph-fonts/ttf/` 里是 35 个原始字体（33 TTF + 2 OTF，共 302.37 MB），只作备份与二次转换的源文件，页面不会请求它。

`index.html` 只负责 DOM 与样式，逻辑全在 `src/font-viewer.js` 的 `FontViewer` 类里，构造函数接收一组元素 id，因此可以整体嵌到别的页面里复用。

### 内置字体清单

`fonts/fonts.json` 是字体库的唯一数据源，页面启动时只读这个几 KB 的清单，**不会下载任何字体文件**；用户点到某一款时，才按 `path` 去取对应文件，并用 `Content-Length` 驱动下拉框右侧的进度文本。

```json
{
  "baseUrl": "https://assets.cary.fun/glyph-fonts/",
  "categories": [
    { "key": "zhuanshu", "label": "篆书" },
    { "key": "kaishu", "label": "楷书" },
    { "key": "xingcao", "label": "行草" }
  ],
  "fonts": [
    {
      "file": "方正小篆体.woff",
      "path": "https://assets.cary.fun/glyph-fonts/方正小篆体.woff",
      "name": "方正小篆体",
      "cat": "zhuanshu",
      "glyphs": 8105,
      "chars": 8097,
      "size": 2621440,
      "format": "woff"
    }
  ]
}
```

加新字体分两步：

1. 把字体放进 `common-assets/glyph-fonts/`，推送后等 Pages 重建完成（`gh api repos/Demon1110/common-assets/pages/builds/latest --jq .status` 返回 `built`）
2. 在 `fonts.json` 补一条记录，`path` 用上面那个远端地址

`glyphs` / `chars` 可以用 `len(TTFont(p).getGlyphOrder())` 与 `len(getBestCmap())` 取。清单为空或读取失败时，字体库区块会自动隐藏，上传功能不受影响。

### 换成 WOFF 的原因

中文字体动辄二三十 MB，直接传 TTF 会让首屏等待变长。`scripts/convert_to_woff.py` 用 zlib 重打包成 WOFF，34 款合计从 **295.43 MB 降到 168.37 MB（−43%）**，且是无损的：字形、cmap、post 表里的字形名一个都不少，`opentype.js` 直接能解析。

```bash
python scripts/convert_to_woff.py --update-manifest   # 转换并回写 fonts.json
node scripts/verify_woff.js --strict                 # 校验字形数与源文件一致
```

两款例外：`QingNiaoHuaGuangFanWeiTi-2.ttf` 的 `maxp.numGlyphs` 比 `loca` 多算了一个字形，转成 WOFF 后 `opentype.js` 会在读表时越界，所以清单里它仍指向原 TTF。

### 字典释义数据

点开任何一个字，弹窗里会给拼音、部首、笔画与释义。数据结构是「按码点高字节切片」：

```
data/dict/4e.json      # U+4E00 ~ U+4EFF，256 个字
data/dict/60.json      # U+6000 ~ U+60FF
data/dict/alias.json   # 2392 条繁体 / 异体 → 正字的别名表
```

查一个字只请求它所在的那一片（几十 KB），同片再查直接走内存；繁体字形（如「總」）在《新华字典》里没有独立条目，会顺着 `alias.json` 指回正字「总」的释义，并在弹窗里标出「释义取自」。

源数据来自 [chinese-xinhua](https://github.com/pwxcoo/chinese-xinhua)（MIT），`word.json` 27.3 MB、16,141 个单字条目。`tools/build-dict.py` 做四件事：压平网页抓取留下的碎空格和空行、去掉首段的标题行、按码点切分片、顺手把拼音去声调后聚成音节索引。产出 **83 个分片 + 1 个拼音索引 / 5.39 MB**。

```bash
python tools/build-dict.py            # 默认从 GitHub 拉 word.json
python tools/build-dict.py word.json  # 也可以用本地下载好的文件
```

数据重新生成后，把 `index.html` 里 `new FontViewer({ ... dictVer: '1' })` 的版本号加一，即可顶掉浏览器里的旧分片缓存。

## 使用说明

### 批量查字

搜索框不再只接受单个字符，以下写法都合法，可以混着用：

```
天地人                 连续多个汉字，逐字拆开查
天 地 人              空格 / 逗号 / 顿号 / 分号分隔
U+4E00 0x4E01         标准码点写法
4E00                  四位以上十六进制，直接识别为码点
天 U+5730             汉字与码点混合
```

匹配到的字会筛到列表里，未收录的单独点名。提示分四档，例如：

- `✓ 已收录「天」，码点 U+5929，共 147 种写法`
- `✓ 共查询 3 个字符，全部已收录`
- `查到 2 个已收录字符，另有 1 个未收录：龘`
- `✕ 查询的 3 个字符都未收录：a、b、c`

### 按字符 / 按字形

「按字符」以 cmap 为准，一个码点一格，最接近「这个字能不能打出来」的真实情况。

「按字形」按轮廓指纹去重，多个码点映射到同一个字形时合并为一格，并标出「共用 2」。核对字体里到底有多少个**不同的图形**时用这个视图。

### 查看写法变体

点任意字格打开详情：左侧大图与码点、字形名，下方铺开该字的全部写法。变体按字形名归组（`uni5929` 与 `uni5929.v01` 同属「天」），不依赖 GSUB 解析，所以即使替换表残缺也能列全。

### 读取本机已安装的字体

内置字体库之外，页面也能直接读这台电脑已安装的字体：点字体库右侧的「本机字体」，浏览器弹出一次授权，允许后即可按家族名 / PostScript 名搜索并挑选，加载方式和内置字体完全一样（走同一套 opentype 解析，字形、空占位、写法变体、导出全都可用）。

实现用的是 Chromium 的 [Local Font Access API](https://developer.chrome.com/docs/capabilities/web-apis/local-fonts)：`queryLocalFonts()` 返回字体清单，选中后 `blob()` 拿到字节流，再包成 `File` 交给 `loadFile()`。限制有两条：

- **只有 Chrome / Edge 103+ 支持**，Safari 与 Firefox 没有这个 API，页面会明确提示改用拖拽 / 选择文件
- 必须由用户点击触发，且是安全上下文（https 或 localhost）；授权被拒后刷新页面可再问一次

清单里的名字分两种：浏览器只给一个 `family`（Windows 上多半是英文名，如 `Microsoft YaHei`），中文名得自己从字体里挖。所以列表打开后会在后台按批（每批 12 个）读每个字体的 `name` 表，挑语言标记为 `0x804 / 0x404 / 0x1004` 的家族名（`nameID` 1 / 16），中文名当主标题、英文名作副标题。没有中文名的字体保持原名，不做猜测。

`.ttc` 字体集合（`msyh.ttc` 这类装了多个字面的文件）也能读：先解析 `ttcf` 头拿到每个字面的表目录偏移，再选和 `family` 对得上的那个字面。整个过程只 `slice()` 出头部几百字节，不会把几十 MB 的字体搬进内存。

选中集合里的字体时，页面会把这个字面单独拆出来再解析——opentype.js 不认 `ttcf` 签名，直接丢给它只会报 `Unsupported OpenType signature ttcf`。拆的时候表数据原样搬运，只重算表目录偏移和 `head.checkSumAdjustment`，拆出来的就是一份标准的 ttf / otf（微软雅黑 2 万字面拆完 19.5 MB，校验和通过，浏览器与 FontTools 都能直接吃）。把 `.ttc` 拖进页面也一样，会按文件名挑字面，挑不中就取第一个，并在提示里告诉你取的是第几个。

类型过滤按 `OS/2` 表 `ulUnicodeRange2` 的 CJK Unified Ideographs 位判断——真收了汉字才算中文字体，比看名字靠谱（`SimSun`、`DengXian` 这类英文名照样归到中文）。没有 `OS/2` 的罕见字体退回看名字里有没有汉字。

### 深链与键盘

打开某个字的弹窗时，地址栏会自动写成：

```
https://github.cary.fun/?font=方正小篆体.woff&char=心&view=glyph
```

`font` 认路径、文件名、字体名，带不带扩展名都行；`char` 认汉字、`U+5FC3`、`5FC3`。把这条链接发给别人，对方打开就是同一个字、同一款字体。点弹窗里的「复制」拿到的也是它。

`font` 只写内置字库里的字体——那才是有稳定地址、别人打得开的东西。本机字体和被拖进来的临时文件没有可分享的地址，链接里只保留 `char` / `view`，复制时会额外提示一句「字体是本机字体，不会随链接分享」。反过来，打开一条 `?font=KaiTi.ttf` 这种指不到内置库的链接，页面不报错，静默回落到上次用的字体，地址栏里那段无效的 `font` 也会被清掉。

键盘操作（不用鼠标也能翻完一款字体）：

| 按键 | 作用 |
| --- | --- |
| `← →` | 上一个 / 下一个字 |
| `↑ ↓` | 上一行 / 下一行 |
| `Home / End` | 跳到首 / 尾 |
| `Enter` | 打开选中字的详情 |
| `/` | 聚焦搜索框 |
| `Esc` | 关闭弹窗（弹窗内 `← →` 逐个翻字） |

### 拼音反查

搜索框除了字和码点，也能打拼音：`xin`、`zhang`、`lv`。面板会列出「完全匹配 N 字 · 同前缀音节 M 个 · 本字体收录 K 字」，下面是可以直接点的字块。索引来自字典数据的拼音字段，去声调后按音节聚合，共 474 个音节。只在汉字数 ≥ 200 的字体上启用，避免拉丁字库输入 `abc` 被误判成拼音。

### 选择导出

点工具栏的「选择导出」进入多选模式，勾中的字格右下角会出现 ✓，底部固定栏实时显示已选数量：

- **导出 SVG**：所有选中的字形拼成一张图，每字一组 `<path>`，带 `U+xxxx` 标题，可直接丢进 AI / Figma
- **导出 TTF 子集**：只保留选中的字，重新生成一个能直接安装的 TrueType 字体

TTF 子集不是拿 opentype.js 的 `font.toArrayBuffer()` 敷衍的——那个版本只会写 CFF，sfnt 头固定 `OTTO`，存成 `.ttf` 后 Windows 会判定「不是有效的字体」。项目里自带一个最小 TrueType 写出器（`_buildTtf`）：把字形转成二次曲线后自己拼 `glyf`/`loca` 与 `head`/`hhea`/`maxp`/`hmtx`/`cmap`（format 4 + 12）/`name`/`OS/2`/`post`，校验和与 `checkSumAdjustment` 按规范计算。

### 形近字检测

每个字形缩成 24×24 灰度指纹，取哈希分块做候选对，再只收「互为最近邻」的结果——这样不会出现「甲像乙、乙像丙」把一整片同偏旁的字串成几十个成员的大组。输出按三档排：

1. **相似 x%**：不同字但轮廓接近（白舟篆書里的「玉 / 王」98.3%、「閑 / 閒」93.6%、「單 / 車」92.7%）
2. **完全同形**：不同码点共用同一套轮廓，通常是字体把简繁或异体映射到同一个图形
3. **同字重复**：同一个字的多个码点画得一模一样

雅苑古印体（20,997 个有轮廓汉字）实测约 3.5 秒、201 对，白舟篆書 0.3 秒、16 对。

### 字帖与分享图

- 弹窗右上角「单字字帖」，或选中多个字后「生成字帖」：A4 竖版，每字一行（1 个范字 + 5 个描红格），新窗口里点「打印 / 存为 PDF」
- 弹窗右上角「存为分享图」：1080×1350 竖版卡片，纸底、田字格、字形、拼音 / 部首 / 笔画与字体名，适合直接发社交平台

## 几个容易混淆的概念

以仓库自带的 `YunZhuanDuRen-Unmerged.ttf` 为例：

| 指标 | 数值 | 含义 |
| --- | --- | --- |
| 字形总数（numGlyphs） | 4618 | `glyf` 表里画了多少个图形 |
| 可显示字符（cmap） | 1211 | 有多少个码点能映射到图形 |
| cmap 实际引用的字形 | 908 | 1211 个码点里有 303 个是共用的 |
| 写法组 | 909 | 按字形基名归组后的字数 |
| 未被任何码点引用的字形 | 3710 | 打不出来，但画得出来 |

结论很简单：**4618 是笔画数，1211 是能打出来的字数**。判断字体是否包含某个字，永远看 cmap，不要看字形总数。

再往深处一层：这个字体里「天」有 147 个字形，全部轮廓互不相同，但只有 1 个带编码，11 个出现在 GSUB 替换表里，剩下 135 个既无编码也不可替换——文件里确实有，只是打不出来。这也是很多云篆、异体字库的常态。

## 支持的格式与已知限制

- **支持**：TTF、OTF、WOFF（含 CFF 轮廓的 OTF）
- **不支持 woff2**：需要 brotli 解压，opentype.js 未内置，页面会明确提示而不是静默失败
- **变体归组依赖 `post` 表字形名**：post 格式 2.0 有名字，能归组；格式 3.0（常见于商业字体，字形名全是 `glyph00042`）只能退化为「一种写法」
- **不解析 GSUB 替换链**：变体靠字形名归组，不做 OpenType 特性模拟，因此看不到「输入 A 得到 B」的效果，只能看到「B 存在」
- **大字体渲染**：列表按「块」虚拟化，DOM 里只保留视口附近的几屏字格（约 200 个），其余用等高占位撑开滚动条。实测 45,892 字的「雅苑古印体」首屏 1.1 秒、页面节点约 1,700 个，滚动时每帧 17 ms 上下，不出现长任务

## 部署

仓库自带 GitHub Actions 工作流，推送到 `main` 即自动发布到 GitHub Pages：

```
push main → checkout → configure-pages → upload-pages-artifact(path: .) → deploy-pages
```

首次启用：仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**，之后每次 push 都会覆盖发布。工作流支持 `workflow_dispatch` 手动触发。

### 自定义域名

当前演示地址 `https://github.cary.fun/` 是绑定在 GitHub Pages 上的自定义域名，配置分两步：

1. **仓库侧**：Settings → Pages → Custom domain 填入 `github.cary.fun`，勾选 Enforce HTTPS
2. **DNS 侧**：在域名服务商添加一条 CNAME 记录

```
主机记录  github
记录类型  CNAME
记录值    demon1110.github.io
```

生效后 GitHub 会自动签发 HTTPS 证书，把仓库根目录的 `CNAME` 文件一并纳入发布产物即可保持域名不回退。DNS 解析与证书签发通常需要几分钟到几十分钟，期间出现 404 属正常现象。

## 开发

没有构建步骤，改完刷新页面即可。改动 `src/font-viewer.js` 后建议同步提升 `index.html` 里脚本引用的版本号：

```html
<script src="./src/font-viewer.js?v=5"></script>
```

`:v=` 参数用于规避浏览器与 Pages CDN 的旧缓存——这一点很关键，曾经出现过「本地已修复、线上仍报旧错」的情况，根因就是缓存。

## 许可

代码以仓库内 [LICENSE](LICENSE) 为准。示例字体 `YunZhuanDuRen-Unmerged.ttf` 采用 SIL Open Font License 1.1，字形取自正统道藏本《元始无量度人上品妙经》云篆，逐字矢量化整理。
