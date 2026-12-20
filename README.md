# Shawn 的小站

[打开导航页](https://shawnhe1024.github.io/demo_site/) · [竹笛指法练习](https://shawnhe1024.github.io/demo_site/dizi.html)

这里放自己做的小网站。首页是静态 HTML，每个小站有独立地址，可以直接收藏或分享。修改首页和普通 HTML 页面无需安装依赖。

## 新增一个小站

1. 单文件页面可以像 [dizi.html](./dizi.html) 一样放在根目录。带脚本、样式或图片的小站放在 `sites/<名称>/`，入口为 `index.html`。目录名建议用小写英文和短横线。
2. 在 [index.html](./index.html) 的 `<nav class="sites">` 内加一个链接。下面以计时器为例，封面图可省略。带封面的入口独占一行，普通入口会根据屏幕宽度自动分栏。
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

项目发布在 `/demo_site/` 下。导航和本地资源都用相对路径，例如 `./dizi.html`。写成 `/dizi.html` 会跳到域名根目录，丢掉项目名。

## 加入 React 小站

React 可以和普通 HTML 共用这个导航。以 Vite 项目为例，可以把源码放在 `apps/timer/`，把构建结果放在 `sites/timer/`。

1. 在 React 项目目录执行 `npm run build -- --base=./`。也可以在已有 Vite 配置中设置 [`base: './'`](https://vite.dev/guide/build.html#relative-base)，以后直接执行 `npm run build`。
2. 把 `dist/` **里面的内容**复制到 `sites/timer/`，确保入口是 `sites/timer/index.html`。将该目录下的 HTML、JS、CSS 等一起提交。每次修改源码后，重新构建并同步产物。
3. 首页仍链接到 `./sites/timer/`。应用内需要多个视图时，推荐 [HashRouter](https://reactrouter.com/api/declarative-routers/HashRouter)。例如刷新 `/demo_site/sites/timer/#/history` 时，Pages 仍然请求计时器的入口。直接使用 `/demo_site/sites/timer/history` 这样的路径且没有对应静态文件时，刷新会返回 404。

## 预览和发布

在仓库根目录运行 `python3 -m http.server 8000 --bind 127.0.0.1`，打开 [本地首页](http://127.0.0.1:8000/)。要复现线上子路径，可以把要发布的文件放到单独的 `demo_site/` 目录，在它的上一级启动服务，访问 `/demo_site/`。

[GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site) 当前从 `main` 分支的根目录发布。`.nojekyll` 让 Pages 直接提供静态文件。推送后可在 [Actions](https://github.com/ShawnHe1024/demo_site/actions) 查看部署结果。这个配置不会自动构建 React，也不运行后端服务。

仓库和站点均公开。请勿提交密钥、个人录音或其他私密数据。即使源码目录没有导航入口，文件仍可被直接访问。

[MIT License](./LICENSE)
