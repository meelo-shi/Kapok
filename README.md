<p align="right">
  <strong>English</strong> | <a href="./README.zh.md">简体中文</a>
</p>

<div align="center">
  <img src="src-tauri/icons/icon.svg" width="88" height="88" alt="Kapok Logo" />
  <h1>Kapok</h1>
  <p>A minimalist, lightweight desktop music player for local library management, featuring a gallery view and large-cover playback.</p>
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
| <img src="screenshots/gallery-view.png" alt="Gallery View" width="440" /> | <img src="screenshots/transparent-window.png" alt="Transparent Window" width="440" /> |

| Drag &amp; Drop | Now Playing |
| :---: | :---: |
| <img src="screenshots/demo-drag.gif" alt="Drag and Drop" width="440" /> | <img src="screenshots/demo-now-playing.gif" alt="Now Playing" width="440" /> |

## Features

- **Minimalist Aesthetics**: Frameless window with smooth Light / Dark cross-fade, 6 accent palettes, custom background image, adjustable window opacity, and `custom.css` support.
- **Gallery View & Large-Cover Playback**: Switch seamlessly between Gallery and List views, paired with a large-cover Now Playing view, horizontal cover slide, and synced bilingual lyrics.
- **Collections & Tags**: Organize local music with nested collections (with custom covers) and custom tags, cross-pane drag-and-drop, and built-in metadata & cover editing.
- **Lightweight & Ready Out of the Box**: Automatic multi-folder watching, two-state waveform seekbar, and ergonomic keyboard shortcuts—extract and play immediately.

## Download

Download the latest release from [Releases](https://github.com/meelo-shi/Kapok/releases) (Windows / Linux).

## Usage

- **Import Music**: Drag and drop folders or audio files directly into the window, or import via the sidebar blank-area menu / `⚙ → Library`. Manage watched source folders anytime under `⚙ → Library → Library Sources` (never deletes files on disk).
- **Collections & Tags**: Click `+` next to **Collections** or **Tags** in the sidebar to create new ones. Drag any track onto a collection, tag, Favorites, or another playlist tab to organize instantly (up to 5 tags per track). Right-click a collection to set a custom cover.
- **Now Playing & Lyrics**: Click the bottom-left cover—or **click the currently playing track again**—to open the large-cover Now Playing view. Use the mouse wheel or `←` / `→` to switch tracks; right-click the lyrics panel to import `.lrc` / `.txt` files.
- **Editing & Customization**: Right-click any track → **Edit...** to edit metadata, embedded cover/lyrics, and tags. Under `⚙ → Appearance`, customize accent palettes, background image, window opacity, or enable `custom.css`.
### Shortcuts

| Shortcut | Action |
| :--- | :--- |
| <kbd>Space</kbd> | Play / Pause |
| <kbd>Tab</kbd> | Toggle Sidebar |
| <kbd>Ctrl</kbd> + <kbd>S</kbd> | Search Library |
| <kbd>Ctrl</kbd> + <kbd>T</kbd> | New Playlist |
| <kbd>Ctrl</kbd> + <kbd>Tab</kbd> / <kbd>Shift</kbd> + <kbd>Tab</kbd> | Next / Previous Playlist |
| <kbd>Ctrl</kbd> + <kbd>W</kbd> | Minimize to Tray |
| <kbd>←</kbd> / <kbd>→</kbd> | Previous / Next Track |
| <kbd>↓</kbd> | Close Now Playing |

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
