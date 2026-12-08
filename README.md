# Sketch to Plan

A Windows desktop app that turns phone photos of hand sketches into dimensioned drawings. Each photo can be a floor plan, an enlarged plan, a site plan or an elevation/detail. The output includes:

- **Plans:** walls with real thickness (wall types and layers), doors and windows with tags, kitchen cabinets laid out automatically, plumbing fixtures and appliances, and stairs computed to the 2024 IRC.
- **Elevations and schedules:** exterior elevations, interior/cabinet elevations, and door, window, room, stair, cabinet and fixture schedules.
- **3D and export:** a 3D model, a PDF sheet set (ARCH D/C, tabloid or letter) with a configurable title block, and DXF files for CAD.

## How it works

1. **Import.** Pick the photos. The AI finds the paper edges and the rotation, and guesses what kind of sketch each one is. You can adjust any of this before it reads the sketch.
2. **Read.** Each sketch is read twice, independently, by Claude, and the two readings are compared. Handwritten dimensions and labels are then re-read from zoomed crops.
3. **Solve.** Written dimensions (to finish faces) drive the geometry. Dimensions that conflict are flagged. Anything without a dimension is estimated from the sketch scale and flagged.
4. **Review and fix.** Every flag lists its fixes. Clicking any wall, door, dimension, room, cabinet or stair lets you edit it. **Read check** shows each uncertain piece of handwriting next to the value it produced. In automatic mode (Settings), the review step is skipped.
5. **Sheets and 3D.** The sheet set builds itself. You can capture 3D views onto sheet A4.0, then export to PDF or DXF.

Code checks (stair geometry, egress, fixture clearances) are advisory only.

## Setup

Requires Node 24.

```bash
npm install
```

The app needs Anthropic API access to read sketches. Either:

- sign in once in a terminal with `ant auth login` (the app picks this up), **or**
- paste an API key in **Settings → AI reading**. It is stored encrypted with your Windows account (DPAPI) and is never written to project files.

Run in development:

```bash
npm run dev
```

## Build the Windows app

```bash
npm run dist:win
```

This produces `dist/Sketch to Plan-Setup-<version>.exe` (installer) and `dist/Sketch to Plan-Portable-<version>.exe`. The builds are unsigned, so Windows SmartScreen shows a warning the first time; choose **More info → Run anyway**. The GitHub Actions workflow in `.github/workflows/windows.yml` builds both on `windows-latest`.

## Files

- `*.s2p` project files are zip archives. Each holds `project.json` plus its images (sketches, 3D captures, logo), and the installer associates the extension with the app.
- Headless export:

  ```bash
  "Sketch to Plan.exe" --export-pdf out.pdf project.s2p
  ```

  Without a project, it exports the demo. `--write-demo demo.s2p` saves the demo project.

## Demo

**File → Open Demo Project** (or the button on the start screen) loads two of the sample sketches (`samples/1.jpg`, the second-floor plan, and `samples/8.jpg`, the powder room sink). Their recognition results were transcribed by hand, so you can explore the editor, sheets and 3D without an API key.

## Development

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run preview:web
```

`preview:web` runs the UI in a browser with AI disabled.

| Folder | Contents |
|---|---|
| `src/core` | Pure TypeScript: types, units, plan solver, detail solver, rules (cabinets, stairs, code checks), renderers (SVG/DXF painter, plans, elevations, sheets), AI schemas and prompts |
| `src/main` | Electron main process: Claude API calls, project files, PDF export, menu |
| `src/preload` | The `window.s2p` bridge |
| `src/renderer` | React UI: editor canvas, inspector, review list, import, read check, sheets, 3D (three.js), settings |
