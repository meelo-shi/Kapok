<p align="right">
  <strong>English</strong> | <a href="./README.zh.md">简体中文</a>
</p>

<div align="center">
  <img src="src-tauri/icons/icon.svg" width="88" height="88" alt="Kapok Logo" />
  <h1>Kapok</h1>
  <p>A minimalist, lightweight desktop music player for local library management, featuring a gallery view and large-cover playback.</p>
</div>

## Preview

| Gallery View | Transparent Window &amp; Custom Background |
| :---: | :---: |
| <img src="screenshots/gallery-view.png" alt="Gallery View" width="440" /> | <img src="screenshots/transparent-window.png" alt="Transparent Window" width="440" /> |

| Drag &amp; Drop | Now Playing |
| :---: | :---: |
| <img src="screenshots/demo-drag.gif" alt="Drag and Drop" width="440" /> | <img src="screenshots/demo-now-playing.gif" alt="Now Playing" width="440" /> |

## Features

- **Minimalist Interface**: Frameless window with a 1.5s smooth Light / Dark cross-fade, 6 accent palettes, custom background image, and adjustable window opacity.
- **Gallery View & Large-Cover Playback**: One-click switch between detailed list and gallery view, paired with an immersive large-cover Now Playing view and synced bilingual lyrics.
- **Two-State Waveform Seekbar**: Slim resting line that smoothly expands into an upward rounded waveform with a cursor-tracking time capsule on hover.
- **Library Organization**: Organize your local library around custom tags and tag groups (up to 5 tags per track), with automatic multi-folder watching and built-in tag & embedded cover editing.

## Download

Download the latest release from [Releases](https://github.com/meelo-shi/Kapok/releases) (Windows / Linux).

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
