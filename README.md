# Shawn 的小站

[打开导航页](https://tools.hexiangup.com/) · [竹笛指法练习](https://tools.hexiangup.com/dizi.html) · [内容处理](https://tools.hexiangup.com/sites/tools/) · [文件处理](https://tools.hexiangup.com/sites/files/) · [网络工具](https://tools.hexiangup.com/sites/network/)

这里放自己做的小网站。首页是静态 HTML，每个小站有独立地址，可以直接收藏或分享。修改首页和普通 HTML 页面无需安装依赖。

## 内容处理

| 工具 | 用法 |
| --- | --- |
| [文本处理](https://tools.hexiangup.com/sites/tools/#text) | 拖入 TXT 或粘贴文本。支持行去重、去空行、去除每行首尾空格、排序、大小写转换、大文件友好搜索替换，以及一键发送到内容对比。 |
| [JSON / JSONL](https://tools.hexiangup.com/sites/tools/#json) | 拖入文件自动识别后缀并校验，粘贴时用下拉框选格式。支持 JSON 格式化、压缩、数组与 JSONL 互转、内置搜索和一键对比。JSONL 每行一个值，空行会提示行号。 |
| [Markdown 预览](https://tools.hexiangup.com/sites/tools/#markdown) | 支持直接粘贴（包括在仅预览模式下 `Ctrl+V`）或拖入 `.md` / `.markdown` / `.txt` 文件实时渲染。支持完整 GFM（表格、任务列表、提示块、脚注）、安全内嵌 HTML 标签（如 `<details>`/`<summary>`、`<table>`、`<kbd>`、`<mark>`、`<u>`、`<sub>`/`<sup>` 等）、LaTeX 数学公式（`$...$`、`$$...$$`、`\(...\)`、`\[...\]`、```` ```math ```` 及化学式 `\ce{...}`）、按需渲染 Mermaid 图表（支持切换源码与下载 SVG）、38 种语言代码高亮、YAML Frontmatter、`[TOC]`、目录大纲、行号锚点同步滚动、全屏阅读、复制/导出 HTML 及打印另存为 PDF。外链图片默认转为隐私占位卡片，可勾选「外链图片」按需加载。 |
| [内容对比](https://tools.hexiangup.com/sites/tools/#diff) | 支持文本、JSON、JSONL 和 Markdown 的两份一致性校验与差异对比。可勾选/取消「高亮不同点」、切换并排/合并视图和「仅看差异」。JSON 支持无损大整数语义对比与字段路径差异列表；JSONL 支持按行语义或按顶层字段（如 `id`）匹配对比；Markdown 支持源码对比与渲染预览对比（同样渲染 HTML、公式与 Mermaid 图表）。超过 20 MiB 自动启用后台流式逐行比对。 |
| [强密码](https://tools.hexiangup.com/sites/tools/#password) | 默认 24 位，可调至 16–64 位。使用浏览器的 `crypto.getRandomValues`，可选字符类型和排除易混淆字符。 |

所有文本、JSON / JSONL、Markdown 及对比双侧输入框均内置对大文件友好的搜索栏（`Ctrl+F` / `⌘+F` 打开），支持区分大小写、全词匹配与正则表达式；超过 200 KB 自动转入后台线程并使用紧凑偏移数组与分页匹配列表定位，避免渲染大量高亮节点卡顿。

每次拖入或选择一个 UTF-8 文件。所有处理都在浏览器内完成，文件内容不会上传。普通编辑器可以撤销上一步、复制或下载，刷新前请保存结果。Markdown 渲染依赖已静态打包在 [sites/tools/vendor](./sites/tools/vendor/)（含 `markdown-it`、`DOMPurify`、`highlight.js`、`KaTeX` 与按需加载的 `Mermaid`，[许可说明](./sites/tools/vendor/markdown.LICENSE.txt)），升级依赖时在 [scripts/tools](./scripts/tools/) 执行 `npm ci --ignore-scripts && npm run build`。

### 大文件模式

在[文本处理](https://tools.hexiangup.com/sites/tools/#text)中打开 TXT、在 [JSON / JSONL](https://tools.hexiangup.com/sites/tools/#json) 中打开 JSONL 和 JSON 数组，或在 [Markdown 预览](https://tools.hexiangup.com/sites/tools/#markdown) 中打开 Markdown。超过 20 MiB 的文件自动启用大文件模式。小文件也可以先勾选“大文件模式”再导入。大文件请直接拖入文件，粘贴全文仍会占用普通编辑器的内存。

1. **浏览与校验**。后台线程分块读取，每页显示 50 条，点开一条最多预览 4096 个字符。JSONL 保留原行号，空行和格式错误会计入错误总数，可用“仅错误行”定位。大 JSON 文件要求最外层是数组，按数组元素编号，结构有误时停止。Markdown 大文件支持切换「预览当前页 Markdown」。
2. **筛选**。输入关键词（支持忽略大小写、区分大小写和正则表达式，当前页高亮匹配项），或选择“字段等于”并填写顶层字段名和完整值。点击“筛选”重新扫描。切换到其他工具不会中断，点击“取消”停止，点击“返回编辑器”释放文件并恢复原先的编辑内容。
3. **导出**。在支持本地文件写入的桌面浏览器（如 Chrome、Edge）中展开“导出筛选结果与拆分”。导出包括所有匹配项，预览截断不影响输出。TXT 导出为 TXT，Markdown 导出为 MD，JSON 数组和 JSONL 导出为 JSONL。原行导出保留错误行，如只需要正确记录，请先筛选“仅有效行”。
4. **提取与拆分**。对 JSON 对象可填写用半角逗号分隔的顶层字段名，例如 `id,name`，缺少的字段会省略。填写每份行数会在所选目录下新建独立文件夹，按原顺序分片写入。中途取消会终止当前写入，已完成的分片保留。

读取以 2 MiB 为一块，遇到跨块记录会扩大读取范围。单行或单个数组元素连同分隔符最多读取 16 MiB。支持 LF 和 CRLF，导出统一使用 UTF-8 无 BOM 和 LF。大文件模式只读预览，不支持全文直接编辑、排序或去重。

## 文件处理

[打开文件处理](https://tools.hexiangup.com/sites/files/)。选择左侧工具（手机在顶部），拖入文件或点击选择。图片、视频、Word 和 PDF 都在本机浏览器处理。页面按需从本站加载程序、字体和 PDF 字符映射，不需要转换服务。请先保存结果再切换工具。切换会取消当前处理并清空预览。

| 工具 | 使用说明 |
| --- | --- |
| [Word 转 PDF](https://tools.hexiangup.com/sites/files/#word-pdf) | 导入未加密的 `.docx`，生成预览后点击「打印 / 另存为 PDF」，在浏览器打印窗口选择「另存为 PDF」。不支持旧版 `.doc`。请检查分页、字体、复杂表格和中文复制效果，外部链接不激活。 |
| [PDF 转 Word](https://tools.hexiangup.com/sites/files/#pdf-word) | 输出 DOCX。「可编辑文字」按行提取文字，图文混排页不保留插图和复杂排版，无文字层的页转为图片。「保留版面」每页保存为整张图。两种方式均不做 OCR。 |
| [PDF 提取图片](https://tools.hexiangup.com/sites/files/#pdf-images) | 导入后按需渲染每页缩略图并标注每页内嵌图数量，支持点击缩略图点选/Shift 连选页码、反选或放大查看高清页，并与页码范围（如 `2`、`1, 3-5, 8`）双向联动。支持提取内嵌位图或整页转为图片，自定义导出格式（WebP、JPEG 白底、PNG 无损）与输出质量，多图自动打包 ZIP 也可逐张下载。 |
| [图片压缩](https://tools.hexiangup.com/sites/files/#image) | 可限制长边并选择 WebP、JPEG 或 PNG。JPEG 透明区域填白，PNG 可用缩小尺寸来减小体积。 |
| [视频压缩](https://tools.hexiangup.com/sites/files/#video) | 读取浏览器能解码的 MP4、M4V、MOV、WebM、MKV，输出 MP4（H.264 / AAC）。可选 480p、720p、1080p 高度上限。超过 500 MiB 自动启用分块写盘，详见下方说明。字幕等附加轨道可能丢失。 |
| [PDF 压缩](https://tools.hexiangup.com/sites/files/#pdf) | 优先压缩支持的内嵌 RGB 图片并保留文字。若压缩效果不佳，可用整页图片模式，代价是丢失文字层、链接和表单等交互功能。重新保存可能使数字签名失效，请保留原件。 |
| [旋转翻转](https://tools.hexiangup.com/sites/files/#rotate) | 支持 90° 左/右转、180°、水平/垂直镜像翻转及 ±45° 自由角度倾斜纠偏（带构图辅助线，可选自动计算最大内接矩形裁边或保留完整外框填充白底/透明/黑底）。支持单张实时预览与多图批量打包 ZIP。 |
| [图片裁剪](https://tools.hexiangup.com/sites/files/#crop) | 在原图上拖选，或输入像素位置和尺寸。 |
| [图片拼接](https://tools.hexiangup.com/sites/files/#join) | 多选图片，调整顺序，纵向等宽或横向等高拼接，可设置白色间距。 |
| [添加水印](https://tools.hexiangup.com/sites/files/#watermark) | 支持多行文字水印（颜色、字体、暗影/描边）与透明 Logo 图片水印，可选满屏斜向交错平铺或单处定位（9 宫格预设及直接在预览图上按住拖动），支持按比例自适应多图批量加水印。 |
| [去除水印](https://tools.hexiangup.com/sites/files/#dewatermark) | 提供两种纯本地模式：「涂抹 / 框选消除」基于快速行进等照度线图像修复算法擦除角落 Logo、日期与贴纸，支持连续多次精修、撤销与按住对比原图；「文档浅色底纹去除」支持点击画面吸管取样水印色与底色，消除白底/浅底文档满屏浅色平铺水印并保护深色正文。 |
| [图片转 PDF](https://tools.hexiangup.com/sites/files/#images-pdf) | 调整页序后按图片大小或 A4 导出，一图一页。图片使用白底 JPEG。 |
| [元信息处理](https://tools.hexiangup.com/sites/files/#metadata) | 拖入一个或多个文件自动提取，支持导出原始 JSON、统一设置或清除元信息，多文件打包下载 ZIP。旧的 `#clean` 链接会跳转到这里。 |

图片压缩、拼接、裁剪和转 PDF 支持静态 JPG、PNG、WebP 和浏览器可解码的 AVIF，动画只会保留静态画面。压缩请比较实际体积和质量，已经高度压缩的文件可能不会变小。

为降低内存耗尽风险，页面限制 DOCX 30 MiB、PDF 100 MiB、单图操作 50 MiB，拼接和图片转 PDF 每批共 100 MiB。图片输出画布限制为长边 16384 像素、总计 3200 万像素。实际可处理大小还受设备、页数和图片解码尺寸影响。

### 元信息处理

拖入文件或点击多选，也可用「继续添加」补充文件。展开「查看原始元信息」可逐个检查，点击「编辑」跳到相应输入框。文件系统修改时间、像素尺寸、音视频编码等技术属性仅供查看。「导出 JSON」保存原文件的属性，多文件时导出一个数组，可能包含作者、时间和定位，分享前请检查。

图片和视频的「地址与 GPS」显示文件内已有的文字地址、经纬度和海拔。只有坐标时可以手动补充地址，浏览器不会把坐标发送到地图服务。经纬度请成对填写十进制度数，南纬和西经用负数。勾选「写入时移除地址和 GPS」再点击写入，可单独移除常见定位标签，也支持批量操作。地点写在标题、备注或画面里时仍需自行处理。

- **单个文件**可修改字段后点击「写入元信息」，或点击「清除元信息」生成不带原文件名的副本。
- **批量写入**只显示可处理文件共同支持的字段。例如只填写作者，标题等留空的字段沿用各自的值。点击「批量写入并打包」，副本带有序号，同名文件可以一起下载。
- **批量清除**会忽略表单内容。点击「批量清除并打包」，副本按列表顺序命名为 `clean-001.jpg` 等。

批量处理完成后点击「下载 ZIP」。压缩包只含成功处理的副本。只读文件、损坏文件和单个超过 500 MiB 的视频会被跳过，页面会列出原因。大视频请单独处理。每次操作均从原件开始。

| 文件 | 可设置的字段 | 清除范围及限制 |
| --- | --- | --- |
| JPG / JPEG、PNG、WebP | EXIF 经纬度、海拔、拍摄时间、设备和镜头型号、序列号、ISO、光圈、快门、焦距、署名等。XMP 地点、城市、省州、国家、标题、作者、描述、关键词、版权、评分、来源等。 | 改写同名地址时移除对应的旧 IPTC 字段。全部清除会移除常见 EXIF、GPS、IPTC、XMP 和文字注释，保留必要的方向、色彩信息及原始画面。部分旧查看器可能无法显示 EXIF 中文。 |
| AVIF | 与上方图片相同 | 按显示方向转换为静态 PNG，写入时只带入表单支持的字段。 |
| MP4、M4V、MOV、WebM、MKV | 地址、经纬度、海拔、创建时间、厂商、型号、软件、标题、作者、描述、备注、专辑、类型和版权 | 重新封装并复制音视频流，清除针对容器标签和轨道名称。语言、编码器等技术信息可能保留。两种操作都可能丢失字幕、章节、附件和自定义标签。超过 500 MiB 需用桌面 Chrome 或 Edge 另选新文件分块写入。 |
| PDF | 标题、作者、主题、关键词、创建程序、PDF 生成程序、创建与修改时间 | 清除文档级 Info、XMP 和文档 ID。设置时写入 Info 并移除旧 XMP。 |
| DOCX、XLSX、PPTX | 标题、作者、主题、描述、关键词、分类、内容状态、最后修改人、创建与修改时间、公司、经理、应用程序 | 设置核心和扩展属性。清除核心、扩展和自定义属性及文档缩略图。 |

图片 EXIF 时间按 `YYYY-MM-DD HH:mm:ss` 原样记录。文档与视频也接受带时区的 ISO 8601 时间，无时区的日期时间按浏览器本地时区解析，写入时转换为 UTC。

图片上限 50 MiB，PDF 100 MiB，Office 文档 30 MiB。超出相应限制的文件及其他格式只提取文件名、类型、大小和修改时间。请使用未加密文档，检测到数字签名时仅可提取。清除不会移除画面或正文中的信息，也不会清理批注、修订、内嵌对象或媒体流中的内容。

### 大视频压缩

在桌面版 Chrome 或 Edge 打开 [视频压缩](https://tools.hexiangup.com/sites/files/#video)，拖入文件，调整高度和质量。浏览器需要支持输入格式和输出所需的 WebCodecs 编解码器。

- **不超过 500 MiB** 的视频仍可先预览，确认后点击下载。
- **超过 500 MiB** 的视频点击「选择保存位置并压缩」，选择新的本地 MP4 文件。浏览器需支持 [本地保存选择器](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker)。在不支持的浏览器中会提示更换浏览器。完成后文件已保存，可以直接预览。
- 后台线程按需读取原文件。大视频通过 [Mediabunny](https://mediabunny.dev/guide/writing-media-files) 以 2 MiB 为目标块大小写入磁盘，不在内存拼接整个输出。保留足够的可用空间，处理期间请勿关闭页面或切换工具。进度条下方显示已处理的时长、耗时和预计剩余时间。
- 取消或转换失败时中止写入。若在选择器中指定了新文件名，浏览器可能留下空文件。请勿选择原文件作为输出。

已用实际写入磁盘的 3.46 GiB 1080p 和 5.17 GiB 4K H.264 / AAC 测试视频在 Chrome 中验证 720p 输出。样片分别为 6 分 24 秒、5 分 12 秒。另用 20 分钟的 3.35 GiB 样片验证 1080p 输出，生成约 583 MiB 的 MP4。测试采用合成动态画面和连续音轨，用 Chrome 的站点私有文件系统提供真实磁盘句柄，代替手动选择保存位置。文件大小不能单独预测耗时和内存，视频时长、分辨率、帧率、编码、设备和磁盘速度都会影响结果。

### 更新文件处理依赖

仓库已包含 [静态依赖](./sites/files/vendor/)，普通开发和发布无需安装 Node.js。只有升级依赖时才需要在 [scripts/files](./scripts/files/) 中用 Node.js 24 执行 `npm ci --ignore-scripts` 和 `npm run build`。依赖变更后一起提交锁文件、静态文件和许可证。不要提交 `node_modules/`。

- [docx-preview](https://github.com/VolodymyrBaydalka/docxjs)、[docx](https://github.com/dolanmiu/docx)、[JSZip](https://github.com/Stuk/jszip)、[fflate](https://github.com/101arrowz/fflate) 和 [pdf-lib](https://github.com/Hopding/pdf-lib) 使用浏览器构建。[许可说明](./sites/files/vendor/documents.LICENSE.txt)
- [ExifReader 4.58.0 源码包](https://registry.npmjs.org/exifreader/-/exifreader-4.58.0.tgz) 用于读取图片元信息。[MPL 2.0](./sites/files/vendor/exifreader.LICENSE.txt)
- [PDF.js](https://github.com/mozilla/pdf.js) 的脚本、Worker、字符映射、标准字体和解码器来自 `pdfjs-dist`。[许可证及资源](./sites/files/vendor/pdfjs/)
- [Mediabunny 1.66.8 源码包](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz) 包含原始源码，本站采用其中的浏览器发行版。[MPL 2.0](./sites/files/vendor/mediabunny.LICENSE.txt)

## 网络工具

[打开网络工具](https://tools.hexiangup.com/sites/network/)。顶部标签可在 [HTTP 调试](https://tools.hexiangup.com/sites/network/#http)、[IP 查询](https://tools.hexiangup.com/sites/network/#ip) 和 [域名查询](https://tools.hexiangup.com/sites/network/#domain) 之间切换。旧的 `/sites/http/` 地址会自动跳转到这里的 HTTP 调试，原有本地数据保持不变。

| 工具 | 使用说明 |
| --- | --- |
| [HTTP 调试](https://tools.hexiangup.com/sites/network/#http) | 调试接口，管理请求集合、环境变量、cURL 互导、Postman/Bruno 迁移和本地历史。 |
| [IP 查询](https://tools.hexiangup.com/sites/network/#ip) | 查询任意公网 IPv4 / IPv6 或一键检测本机公网 IP，显示国家/省市地址、经纬度地图、时区、ASN 运营商、反向解析 (PTR) 与 RDAP 网段分配。私网与保留地址在本地直接识别。 |
| [域名查询](https://tools.hexiangup.com/sites/network/#domain) | 支持粘贴完整网址、子域名或国际化域名（IDN）。同步查询 WHOIS / RDAP 注册信息（注册商、时间、剩余天数、EPP 状态、NS、DNSSEC）、DNS 记录（A/AAAA/CNAME/NS/MX/TXT/SOA）以及每个解析 IP 的归属地址和运营商。 |

打开页面和切换标签不会自动发出外部查询请求。点击查询后由浏览器直连公开接口（GeoIP、DoH、RDAP / WHOIS），不经过本站服务器。

### HTTP 调试

第一次使用可直接点「发送」，示例会读取[本站的 JSON 文件](./sites/network/example.json)。也可以用 `Ctrl + Enter` 或 `⌘ + Enter` 发送。打开页面、切换请求和查看历史都不会自动发出接口请求。

- **管理请求**。在集合里新建、重命名、移动、复制或删除请求。支持 GET、POST、PUT、PATCH、DELETE、HEAD 和 OPTIONS。参数会追加到地址已有的查询串，取消勾选可暂时停用某一行。
- **配置环境**。在「环境变量」中添加 `baseUrl` 和 `token`，地址填 `{{baseUrl}}/users`，认证选择 Bearer Token 并填 `{{token}}`。变量在发送时按当前环境替换，也能用于请求头和请求体。另支持 Basic Auth、JSON、纯文本和 URL 编码表单。
- **导入 cURL**。粘贴一条 Bash 或 Zsh 的 HTTP(S) 命令，保存为当前集合中的新请求。支持多行命令、请求头、Basic / Bearer、JSON、表单和纯文本。只解析文字，不执行命令或读取文件。浏览器控制的请求头会默认取消勾选。不会沿用跟随重定向等终端行为。
- **复制 cURL**。按当前环境展开变量，包含已启用的参数、请求头、凭据和正文。命令可在 Bash 或 Zsh 执行。请保护剪贴板和终端历史中的敏感信息。跨域报错时，先确认原请求有没有生效，再决定是否执行。
- **查看结果**。显示状态码、耗时、响应体大小、JSON 格式化、UTF-8 原文和浏览器可见的响应头。超过 30 秒会超时，也可以手动取消。每次最多读取并保存响应体的前 1 MiB，超出会标明截断。历史保留最近 30 次收到响应的请求，可查看、另存为新请求或清空。另存后使用当前环境变量。
- **本地保存**。请求草稿、集合、环境、历史和上次选中的请求自动保存在当前浏览器的 [IndexedDB](https://developer.mozilla.org/zh-CN/docs/Web/API/IndexedDB_API)。请使用同一浏览器配置和本站 HTTPS 地址。数据不会跨设备同步，清除站点数据或结束隐私浏览会话可能丢失记录。若其他标签页先保存了修改，当前页会提示复制改动后刷新。
- **敏感数据**。令牌、密码和响应以明文保留在本机，避免在共享设备上使用。删除请求不会删除历史。清理敏感数据时，请同时移除相关请求、变量并清空历史。

网页请求受 [CORS](https://developer.mozilla.org/zh-CN/docs/Web/HTTP/Guides/CORS) 限制。跨域调试请求仍在隔离沙盒页发送（隐藏本站域名），不携带浏览器 Cookie，不自动跟随重定向，请填写最终地址。HTTPS 页面访问 HTTP 接口也可能被拦截。

### 换浏览器或电脑

1. 在原浏览器打开 [HTTP 调试](https://tools.hexiangup.com/sites/network/#http)，点「导入 / 导出」→「导出」。勾选需要的请求集合和环境。迁移全部集合和环境时保持全选即可。
2. 默认使用 [Postman Collection v2.1 和环境 JSON](https://learning.postman.com/docs/getting-started/importing-and-exporting/exporting-data/)，也可以选择 [Bruno JSON](https://docs.usebruno.com/get-started/import-export-data/export-collections)。选一项下载一个 JSON，选多项下载 ZIP。ZIP 只包含单独的 JSON 文件，给其他客户端使用时先解压。
3. 在新浏览器打开同一工具，点「导入 / 导出」→「导入」。拖入 ZIP 或多选 JSON。预览新增的名称和数量后，点「确认导入」。同名集合和环境追加编号，原有数据保留。检查当前环境、请求地址和认证信息再发送。

日常编辑仍使用本站的 IndexedDB 结构。导入、导出在浏览器内完成，无需账号。**文件未加密，可能含有密码、令牌、请求头和变量值。** 请求中的 `{{变量名}}` 保持原样。导出不含历史、响应、未选用的认证方式和 GET / HEAD 隐藏的请求体。迁移前请确认另行勾选了所需的环境。

- 支持本站的七种 HTTP 方法、查询参数、请求头、Basic / Bearer、纯文本、JSON 和 URL 编码表单。支持 Bruno 单文件集合 JSON v1 和环境 JSON。Bruno 项目目录、单个 `.bru` 文件和 OpenCollection YAML 不在本次支持范围内。
- 导入时，嵌套文件夹路径并入请求名，Postman 集合变量成为独立环境。工具一次使用一个环境，如需叠加变量请手动合并。原客户端未导出的秘密值需要重新填写。
- 不导入或执行脚本、测试。遇到不支持的请求体（如文件上传）或认证方式（如 OAuth 2.0）会提示并停止该批导入。每批 JSON 合计最多 20 MiB，按解压后大小计算。导入后最多 1,000 个集合、1,000 个环境和 5,000 个请求。

### IP 查询与域名查询

- **IP 查询**内置多源自动切换（`ipwho.is` → `freeipapi.com` → `ip.sb` → `geojs.io`），并并行补充 DoH 反向解析 (PTR) 与 `rdap.org` 网段分配信息。私有地址、回环地址和保留网段在本地直接识别，不发出外部请求。
- **域名查询**按完整主机名通过 DoH（`Cloudflare` → `Google` → `AliDNS` 自动回退）解析 DNS 记录，自动识别主域名并通过 IANA RDAP 引导、注册局 RDAP 与回退接口获取 WHOIS 注册信息，同时为解析出的 IP 批量查询归属地址与运营商。部分未开放公开 RDAP 的国家后缀（如 `.cn`、`.jp`）会提示本地 `whois` 命令，同时保留完整的 DNS 与 IP 地址展示。
- 支持通过 URL 哈希分享查询，例如 `#ip?q=1.1.1.1` 或 `#domain?q=github.com`。在域名查询中可一键跳转到任意解析 IP 的详情页，或在 HTTP 调试中创建对应请求草稿。

<details>
<summary>本地测试与 ZIP 依赖</summary>

在仓库根目录用 Node.js 执行 `node --test scripts/http-*.test.mjs scripts/network-*.test.mjs`。静态站点无需构建。ZIP 使用本地打包的 [fflate 0.8.4](./sites/network/vendor/fflate.LICENSE.txt)。如需重新打包，在空目录执行以下命令，再将两个文件放入 `sites/network/vendor/`。

```sh
npm install --no-save --no-package-lock --ignore-scripts --no-audit --no-fund fflate@0.8.4 esbuild@0.28.2
echo "export { zipSync, Unzip, UnzipInflate } from 'fflate'" | node_modules/.bin/esbuild --bundle --platform=browser --format=esm --minify --outfile=fflate.mjs
cp node_modules/fflate/LICENSE fflate.LICENSE.txt
```

</details>

## 新增一个小站

1. 单文件页面可以像 [dizi.html](./dizi.html) 一样放在根目录。带脚本、样式或图片的小站放在 `sites/<名称>/`，入口为 `index.html`。目录名建议用小写英文和短横线。
2. 在 [index.html](./index.html) 的 `<nav class="sites">` 内加一个链接。下面以计时器为例，封面图可省略。入口会根据屏幕宽度自动分栏。
3. 在子站加上返回导航的普通链接。从根目录的单文件页用 `href="./"`，从 `sites/timer/index.html` 用 `href="../../"`。

```html
<a class="site" href="./sites/timer/">
  <div class="info">
    <span class="category">日常工具</span>
    <h2>计时器</h2>
    <p>倒计时和秒表。</p>
    <span class="action">打开计时器</span>
  </div>
</a>
```

分享时请使用 [正式 HTTPS 地址](https://tools.hexiangup.com/)。GitHub Pages 默认项目地址带有 `/tools_site/` 前缀，当前会跳转到自定义域名的 HTTP 地址。导航和资源都用相对路径，例如 `./dizi.html`，兼容根目录和项目子路径。

## 加入 React 小站

React 可以和普通 HTML 共用这个导航。以 Vite 项目为例，可以把源码放在 `apps/timer/`，把构建结果放在 `sites/timer/`。

1. 在 React 项目目录执行 `npm run build -- --base=./`。也可以在已有 Vite 配置中设置 [`base: './'`](https://vite.dev/guide/build.html#relative-base)，以后直接执行 `npm run build`。
2. 把 `dist/` **里面的内容**复制到 `sites/timer/`，确保入口是 `sites/timer/index.html`。将该目录下的 HTML、JS、CSS 等一起提交。每次修改源码后，重新构建并同步产物。
3. 首页仍链接到 `./sites/timer/`。应用内需要多个视图时，推荐 [HashRouter](https://reactrouter.com/api/declarative-routers/HashRouter)。例如刷新 `/tools_site/sites/timer/#/history` 时，Pages 仍然请求计时器的入口。直接使用 `/tools_site/sites/timer/history` 这样的路径且没有对应静态文件时，刷新会返回 404。

## 预览和发布

在仓库根目录运行 `python3 -m http.server 8000 --bind 127.0.0.1`，打开 [本地首页](http://127.0.0.1:8000/)。要复现线上子路径，可以把要发布的文件放到单独的 `tools_site/` 目录，在它的上一级启动服务，访问 `/tools_site/`。

[GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site) 当前从 `main` 分支的根目录发布。`.nojekyll` 让 Pages 直接提供静态文件。推送后可在 [Actions](https://github.com/ShawnHe1024/tools_site/actions) 查看部署结果。这个配置不会自动构建 React，也不运行后端服务。

仓库和站点均公开。请勿提交密钥、个人录音或其他私密数据。即使源码目录没有导航入口，文件仍可被直接访问。

[MIT License](./LICENSE)
