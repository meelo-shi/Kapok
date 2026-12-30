<p align="right">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

<div align="center">
  <img src="src-tauri/icons/icon.svg" width="88" height="88" alt="Kapok Logo" />
  <h1>Kapok</h1>
  <p>为音乐留一间安静的画廊。</p>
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


## 下载

前往 [Releases](https://github.com/meelo-shi/Kapok/releases) 下载最新版本（Windows / Linux）。

## 使用说明

- **导入音乐**：直接将文件夹或音频文件拖入窗口，或在左侧栏空白处 / `⚙ → 曲库` 中导入（之后会自动检测曲库的更改）；已导入的目录可在 `⚙ → 曲库 → 曲库来源` 中查看或移除（不删磁盘文件）。
- **收藏集与标签**：点击左侧栏「收藏集」和「标签」右侧的 `+` 即可新建；拖拽任意歌曲到收藏集、标签、「我喜欢的」即可快速归类（每首歌最多 5 个标签）；右键收藏集可自定义封面。
- **大图播放与歌词**：点击左下角封面或**再次点击正在播放的歌曲**即可打开大图播放详情页；详情页内支持滚轮或 `←` / `→` 切歌，右键歌词区可手动导入 `.lrc` / `.txt` 歌词。
- **编辑与自定义**：右键任意歌曲 → **「编辑...」** 可修改歌名/歌手/专辑、更换内嵌封面、嵌入歌词及管理标签；在 `⚙ → 外观` 中可切换 6 套主题色、自定义背景图、调节窗口透明度或开启 `custom.css` 自定义样式。
### 快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| <kbd>Space</kbd> | 播放 / 暂停 |
| <kbd>Tab</kbd> | 展开 / 收起侧栏 |
| <kbd>Ctrl</kbd> + <kbd>S</kbd> | 打开搜索 |
| <kbd>Ctrl</kbd> + <kbd>T</kbd> | 新建播放列表 |
| <kbd>Ctrl</kbd> + <kbd>Tab</kbd> / <kbd>Shift</kbd> + <kbd>Tab</kbd> | 切换下一个 / 上一个播放列表 |
| <kbd>Ctrl</kbd> + <kbd>W</kbd> | 最小化到托盘 |
| <kbd>←</kbd> / <kbd>→</kbd> | 上一曲 / 下一曲 |
| <kbd>↓</kbd> | 关闭详情页 |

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
