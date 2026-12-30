<p align="right">
  <strong>English</strong> | <a href="./README.zh.md">简体中文</a>
</p>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src-tauri/icons/icon.svg" />
    <source media="(prefers-color-scheme: light)" srcset="src-tauri/icons/icon-light.svg" />
    <img src="src-tauri/icons/icon-light.svg" width="88" height="88" alt="Kapok Logo" />
  </picture>
  <h1>Kapok</h1>
  <p>A quiet gallery, made just for music.</p>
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

## Preview

| Gallery View | Transparent Window &amp; Custom Background |
| :---: | :---: |
| <img src="docs/assets/gallery-view.png" alt="Gallery View" width="440" /> | <img src="docs/assets/transparent-window.png" alt="Transparent Window" width="440" /> |

| Drag &amp; Drop | Now Playing |
| :---: | :---: |
| <img src="docs/assets/demo-drag.gif" alt="Drag and Drop" width="440" /> | <img src="docs/assets/demo-now-playing.gif" alt="Now Playing" width="440" /> |

## Features

- **Minimalist Interface**: Frameless window with no bloated settings page—every preference lives in a clean top-right dropdown menu so your music stays front and center.
- **Themes & Deep Customization**: Smooth Light / Dark cross-fade and 6 accent palettes, plus custom background images, adjustable window opacity, and custom CSS themes.
- **Gallery & Immersive Playback**: Switch effortlessly between List and Gallery views, or open the Now Playing view for large-cover art, fluid slide transitions, and synced lyrics—so every track feels worth lingering on.
- **Collections & Tags**: Organize your library like a photo album with collections and tags, intuitive drag-and-drop, and built-in metadata & embedded cover editing.

## Download & Guide

- Download the latest release from [Releases](https://github.com/meelo-shi/Kapok/releases) (Windows / Linux).
- See the [User Manual](https://meelo-shi.github.io/Kapok/#manual) for usage tips and keyboard shortcuts.

## Development

**Prerequisites**: Node.js 20+, Rust (`stable`).  
On Linux, also install `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, and `libmpv-dev`.

```bash
npm install
npm run tauri dev           # Development mode
npx tauri build --no-bundle # Production binary
```

## License

[GNU Affero General Public License v3.0 (AGPL-3.0-or-later)](./LICENSE)
