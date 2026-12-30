<p align="right">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src-tauri/icons/icon.svg" />
    <source media="(prefers-color-scheme: light)" srcset="src-tauri/icons/icon-light.svg" />
    <img src="src-tauri/icons/icon-light.svg" width="88" height="88" alt="Kapok Logo" />
  </picture>
  <h1>Kapok</h1>
  <p>一间安静的画廊，只为音乐而留。</p>
  <p>
    <a href="https://github.com/meelo-shi/Kapok/releases">
      <img src="https://img.shields.io/github/v/release/meelo-shi/Kapok?style=flat-square&color=e88a2e" alt="Release" />
    </a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20Linux-5c6169?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/built%20with-Tauri%202%20%2B%20Rust-4d7ea8?style=flat-square" alt="Tauri 2" />
    <a href="./LICENSE">
      <img src="https://img.shields.io/badge/license-AGPL--3.0-4f8f72?style=flat-square" alt="License" />
    </a>
  </p>
</div>

## 界面预览

| 画廊视图 | 透明窗口和自定义背景 |
| :---: | :---: |
| <img src="docs/assets/gallery-view.png" alt="画廊视图" width="440" /> | <img src="docs/assets/transparent-window.png" alt="透明窗口" width="440" /> |

| 拖拽整理 | 播放详情 |
| :---: | :---: |
| <img src="docs/assets/demo-drag.gif" alt="拖拽整理" width="440" /> | <img src="docs/assets/demo-now-playing.gif" alt="播放详情" width="440" /> |

## 特性

- **极简界面**：无边框窗口设计，摒弃独立设置页，通过右上角下拉菜单即可完成全部配置，专注纯粹的听歌体验。
- **主题高度自定义**：支持浅/深色柔和渐变与 6 套主题色，提供自定义背景图、窗口透明度调节以及自定义界面样式（CSS）。
- **画廊与沉浸播放**：列表与画廊视图一键切换；详情页为封面大图，配合丝滑翻页切歌与同步歌词，每一首歌都值得驻足。
- **收藏集与标签管理**：像整理相册一样用收藏集与标签归类曲库，支持自由拖拽整理，并可直接编辑歌曲信息与内嵌封面。


## 下载与使用

- 前往 [Releases](https://github.com/meelo-shi/Kapok/releases) 下载最新版本（Windows / Linux）。
- 详细操作与快捷键请参阅 [Kapok 使用手册](https://meelo-shi.github.io/Kapok/#manual)。

## 开发

**环境要求**：Node.js 20+、Rust (`stable`)；  
Linux 额外需要 `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`libmpv-dev`。

```bash
npm install
npm run tauri dev           # 开发模式
npx tauri build --no-bundle # 构建生产可执行文件
```

## 许可

[GNU Affero General Public License v3.0 (AGPL-3.0-or-later)](./LICENSE)
