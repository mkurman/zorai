# Zorai Writing Assistant (Chrome extension)

Grammar and spelling underlines plus AI rewrites in any text field, backed by your local Zorai app.
All text goes only to Zorai on `127.0.0.1`; nothing is sent to third-party servers by the extension.

## Load unpacked

1. Open `chrome://extensions` and enable **Developer mode** (top right).
2. Click **Load unpacked** and pick this `frontend/browser-extension/` directory.
3. Pin "Zorai Writing Assistant" from the puzzle-piece menu if you want quick access to the popup.

No build step: the directory is the extension.

## Pair with Zorai

1. In Zorai, open **Settings → Writing Assistant** and turn it on.
2. Copy the **port** (default `39217`) and the **pairing token**.
3. In Chrome, open the extension popup → **Connection settings** (or right-click the icon → Options).
4. Paste both values, click **Save**, then **Test connection**. It should say *Connected*.

The popup shows the connection state (Connected / Zorai not reachable / Bad pairing token / Paused in Zorai /
Turned off in Zorai / Not paired yet) and lets you switch the assistant off for the current site. Zorai's own
site allow/block list is applied as well.

## What gets checked

Textareas, `<input type="text|search">` and contenteditable editors. Never: password fields, fields with
`autocomplete` set to `cc-*`, `one-time-code`, `current-password` or `new-password`, read-only/disabled/hidden
fields, code editors (Monaco, CodeMirror, Ace, xterm), or text longer than 20 000 characters.

## Floating button

A small button sits near the focused field and shows the state: spinner (checking), check (no issues),
a coloured count (issues), grey info (spelling engine unavailable, rewrites still work), pause, power (off)
or red alert (error). Hover for details. Drag it anywhere; the position is remembered per site. Click it for
an icon menu: show issues, Rewrite (Fix / Shorten / Formal / Friendly), Improve, and Turn off.

Underline colours, style and thickness come from Zorai's Writing Assistant settings.

## Files

| File | Role |
| --- | --- |
| `core-logic.js`, `core-dom.js`, `core-ui.js`, `core-button.js`, `core-actions.js`, `core.js` | Shared overlay (`globalThis.ZoraiWritingCore`), also injected by Zorai's Electron window, in this order |
| `content.js` | Wires the overlay to the service worker |
| `background.js` | Service worker: settings, per-site toggle, all HTTP calls to Zorai |
| `popup.*`, `options.*`, `status-text.js`, `ui.css` | Toolbar popup and options page |

## Tests

```
node --test frontend/browser-extension/*.test.cjs
```
