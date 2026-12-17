---
name: visual-verify
description: Verify visual changes by rendering them and looking at the result before claiming done. Use after any change to visual output (HTML, CSS, JSX/TSX, PDF generation, email templates, one-pagers), or when the user asks "does this look right?", wants a design review, or gives a reference to match. Not for backend, config or other non-rendered changes.
---

# Visual Verify

Reading the code is not verification. Render the change, screenshot it and look at the screenshot. The rendered page is the evidence, not your own account of what you changed. When a check fails, suspect how you captured it before the code.

Fix what you find and check again. Report to the user only what you can't resolve, and keep a routine pass to a line or two.

## Capture with UI Harness

Use UI Harness's `browser_*` tools (server `ui_harness`, called through codemode in Pi; `vibes-computer-use` in Claude Code). Load the `ui-harness` skill for connection problems. If the tools are missing, use the project's own browser tests and tell the user UI Harness is off or not built ([setup](../../docs/existing-setups.md#vibes-removed-the-browser-surf-and-computer-use-tools)).

Work in a tab you open, never the user's active tab, and close it when done:

```text
browser_new_tab({"name": "visual-verify", "url": "<url or file:///absolute/path>"})   → {"targetId": TAB}
browser_cdp({"tab": TAB, "method": "Emulation.setDeviceMetricsOverride", "params": {"width": 1440, "height": 900, "deviceScaleFactor": 2, "mobile": false}})
browser_wait_for_network_idle({"tab": TAB})
browser_screenshot({"tab": TAB, "path": "/tmp/vv.png"})
browser_close_tab({"target": TAB})
```

Then Read the PNG. Screenshot the changed element up close (scroll it into view; crop with `sips` from a box read via `browser_js`) as well as the whole viewport, so you see both the detail and what it did to the page around it.

- **Sizes:** desktop 1440×900 by default. Tables and grids also at 1024×768. When responsive layout matters, tablet 768×1024 and mobile 375×812 with `"mobile": true`, then reload so media queries apply.
- **Signed out:** the tab shares the user's Chrome profile and logins. To see the page as a signed-out visitor, create a throwaway context with `Target.createBrowserContext`, open the page with `Target.createTarget` (`browserContextId`, `background: true`, `newWindow: true`), and remove it afterwards with `Target.disposeBrowserContext`.
- **PDFs:** open the absolute `file://` URL of the PDF in the tab and compare it with the HTML render. Fonts, spacing and page breaks often differ.
- **References:** screenshot the reference at the same size, or use the image the user gave, and list the differences by visual impact.

## Check what screenshots hide

Run this on every pass as `browser_js({"tab": TAB, "expression": "<the script>"})`:

```js
JSON.stringify({
  fonts: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family + ' ' + f.weight).slice(0, 10),
  fontFamily: getComputedStyle(document.body).fontFamily,
  brokenImages: [...document.images].filter(i => i.complete && !i.naturalWidth).map(i => i.src).slice(0, 10),
  hoverRules: [...document.styleSheets].flatMap(s => { try { return [...s.cssRules] } catch { return [] } })
    .filter(r => /:hover|:focus/.test(r.selectorText ?? '')).length,
})
```

No loaded fonts or a generic `fontFamily` means web fonts failed. `brokenImages` lists bad paths. Zero hover and focus rules on a page with buttons or links means interactive states are missing.

If the project has a `.visual-context.md`, read it for project-specific standards.
