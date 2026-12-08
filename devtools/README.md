# Devtools

本目录存放项目开发、构建、数据维护和部署辅助工具，不包含应用运行时代码。

- `build-assets.mjs`：构建后资源整理、版本文件、内置库清单和预下载包。
- `build-photo.mjs`：准备拍照摆子 CNN 模型资源。
- `build-cli.sh`：打包 CLI 单文件可执行程序。
- `generate-joseki-tree.mjs`、`generate-sgf-library.mjs`：生成定式与内置棋谱数据。
- `update-rankings.js`：更新月度榜单数据。
- `upgrade-katago-android.sh` 与两个 `patch_*.py`：升级 Android KataGo 及应用补丁。
- `restart-dev.sh`：重启本地 Vite 开发服务器。
- `help.mjs`：列出根目录 package.json 中的 npm 命令。
- `deployment/cloudflare/`：下载服务 Worker 与 Wrangler 部署配置。

从仓库根目录执行常用命令：

```bash
npm run build:web
npm run build:cli
npm run upgrade:katago -- 1.18.0
npm run deploy:login
npm run deploy
```

也可直接执行脚本，例如：

```bash
node devtools/build-photo.mjs
bash devtools/upgrade-katago-android.sh 1.18.0
```
