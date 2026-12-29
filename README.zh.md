<p align="right">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

<div align="center">
  <img src="src-tauri/icons/icon.svg" width="88" height="88" alt="Kapok Logo" />
  <h1>Kapok</h1>
  <p>一款极简、轻量的桌面音乐播放器，方便整理本地曲库，支持画廊视图与大图播放。</p>
</div>

## 界面预览

| 画廊视图 | 透明窗口和自定义背景 |
| :---: | :---: |
| <img src="screenshots/gallery-view.png" alt="画廊视图" width="440" /> | <img src="screenshots/transparent-window.png" alt="透明窗口" width="440" /> |

| 拖拽整理 | 播放详情 |
| :---: | :---: |
| <img src="screenshots/demo-drag.gif" alt="拖拽整理" width="440" /> | <img src="screenshots/demo-now-playing.gif" alt="播放详情" width="440" /> |

## 特性

内置 6 种主题色，支持自定义背景图和透明窗口，也可以导入自己制作的主题。
可一键切换到画廊视图，也支持大图详情页播放。
支持以标签整理本地曲库，内置歌曲信息与封面编辑。

## 下载

前往 [Releases](https://github.com/meelo-shi/Kapok/releases) 下载最新版本（Windows / Linux）。

## 开发

**环境要求**：Node.js 20+、Rust (`stable`)；  
Linux 额外需要 `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`libmpv-dev`。

```bash
npm install
npm run tauri dev           # 开发模式
npx tauri build --no-bundle # 构建生产可执行文件
```

## 开源协议

[GNU Affero General Public License v3.0 (AGPL-3.0-or-later)](./LICENSE)
