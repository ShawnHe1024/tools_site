# Shawn 的小站

[打开导航页](https://tools.hexiangup.com/) · [竹笛指法练习](https://tools.hexiangup.com/dizi.html) · [本地工具箱](https://tools.hexiangup.com/sites/tools/)

这里放自己做的小网站。首页是静态 HTML，每个小站有独立地址，可以直接收藏或分享。修改首页和普通 HTML 页面无需安装依赖。

## 本地工具箱

| 工具 | 用法 |
| --- | --- |
| [文本处理](https://tools.hexiangup.com/sites/tools/#text) | 拖入 TXT 或粘贴文本。支持行去重、去空行、去除每行首尾空格、排序、大小写转换和查找替换。 |
| [JSON / JSONL](https://tools.hexiangup.com/sites/tools/#json) | 拖入文件自动识别后缀并校验，粘贴时用下拉框选格式。支持 JSON 格式化、压缩、数组与 JSONL 互转。JSONL 每行一个值，空行会提示行号。 |
| [强密码](https://tools.hexiangup.com/sites/tools/#password) | 默认 24 位，可调至 16–64 位。使用浏览器的 `crypto.getRandomValues`，可选字符类型和排除易混淆字符。 |

每次拖入或选择一个 UTF-8 文件。所有处理都在浏览器内完成，文件内容不会上传。普通编辑器可以撤销上一步、复制或下载，刷新前请保存结果。

### 大文件模式

在[文本处理](https://tools.hexiangup.com/sites/tools/#text)中打开 TXT，或在 [JSON / JSONL](https://tools.hexiangup.com/sites/tools/#json) 中打开 JSONL 和 JSON 数组。超过 20 MiB 的文件自动启用大文件模式。小文件也可以先勾选“大文件模式”再导入。大文件请直接拖入文件，粘贴全文仍会占用普通编辑器的内存。

1. **浏览与校验**。后台线程分块读取，每页显示 50 条，点开一条最多预览 4096 个字符。JSONL 保留原行号，空行和格式错误会计入错误总数，可用“仅错误行”定位。大 JSON 文件要求最外层是数组，按数组元素编号，结构有误时停止。
2. **筛选**。输入区分大小写的关键词，或选择“字段等于”并填写顶层字段名和完整值。点击“筛选”重新扫描。切换到其他工具不会中断，点击“取消”停止，点击“返回编辑器”释放文件并恢复原先的编辑内容。
3. **导出**。在支持本地文件写入的桌面浏览器（如 Chrome、Edge）中展开“导出筛选结果与拆分”。导出包括所有匹配项，预览截断不影响输出。TXT 导出为 TXT，JSON 数组和 JSONL 导出为 JSONL。原行导出保留错误行，如只需要正确记录，请先筛选“仅有效行”。
4. **提取与拆分**。对 JSON 对象可填写用半角逗号分隔的顶层字段名，例如 `id,name`，缺少的字段会省略。填写每份行数会在所选目录下新建独立文件夹，按原顺序分片写入。中途取消会终止当前写入，已完成的分片保留。

读取以 2 MiB 为一块，遇到跨块记录会扩大读取范围。单行或单个数组元素连同分隔符最多读取 16 MiB。支持 LF 和 CRLF，导出统一使用 UTF-8 无 BOM 和 LF。大文件模式只读预览，不支持全文直接编辑、排序或去重。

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
