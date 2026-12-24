<p align="center"><img src="icon128.png" width="96" alt="Hard Refresh icon"></p>

<h1 align="center">Hard Refresh</h1>

<p align="center"><strong>Click the icon: the current tab reloads without the cache. Clearing cookies is a setting, not a prompt.</strong></p>

<p align="center">
<img alt="Manifest V3" src="https://img.shields.io/badge/Manifest-V3-4285F4?logo=googlechrome&logoColor=white">
<img alt="Chromium" src="https://img.shields.io/badge/Chromium-Chrome%20%C2%B7%20Edge%20%C2%B7%20Brave%20%C2%B7%20Vivaldi-blue">
<img alt="License" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-blue">
</p>

## License

[PolyForm Noncommercial 1.0.0](LICENSE) — free to read, learn from, and use for **noncommercial** purposes. **Commercial use is not permitted** without a separate license from the author.

## What it does

- **One-click hard refresh** — reloads the current tab bypassing the cache entirely
- **Optional cookie clearing** — a setting you can switch on; never a nagging prompt
- **Context menu action** — refresh without reaching for the toolbar
- **Settings page** — flip the cookie option and any other preferences once

## Permissions — and why

| Permission | Why it's needed |
|---|---|
| `activeTab` | Reload the tab you are on when you click the icon |
| `contextMenus` | The right-click "hard refresh" action |
| `storage` | Remember your settings (like the cookie-clearing toggle) |

## Layout

```
hard-refresh/
├── manifest.json       MV3, minimal permissions
├── background.js       service worker — the reload action
├── options.html/.css/.js  the settings page
├── icon16.png · icon48.png · icon128.png
├── lib/
│   └── browser-api.js  cross-browser API shim
└── tools/              test-regressions.mjs · load-test.mjs · make-icons.sh
```

## Install

No build step — it's plain files:

1. Open `chrome://extensions` (or `vivaldi://extensions`, `edge://extensions`)
2. Enable **Developer mode** (top right)
3. **Load unpacked** → select this folder

Works in Chrome, Edge, Brave and Vivaldi. After editing code, press the ↻ reload icon on the extensions page.

## Notes

Hard refresh by keyboard exists in every browser (`Ctrl+Shift+R`) — this extension is for when the icon click or the context menu is the faster path, and for the optional cookie-clearing behaviour built into the same action.
