# VideoTagger — Video Tagging Studio

A fast, local-first desktop application for turning videoes into cropped, tagged image datasets.

Load a YouTube video, move through video timeilne, draw one or more crop regions on any frame, assign comma-separated tags with autocomplete, save portable project files, and export numbered PNG/TXT pairs. Built with React, TypeScript, FastAPI, FFmpeg, and yt-dlp.

Fully vibe coded. Shared open tool.

(Also contains some other tools. Also image tagging tool. Online version at: https://liuyuer67.github.io/VideoTagger/tagboard/.)

![Example](./GitImages/Example%20frame%20tagging.png)

---

## Features

- **YouTube loading** — URL validation, stable video-ID caching, yt-dlp downloads, and download progress.
- **Local cache** — videos are downloaded once and reused. Corrupt caches are moved aside instead of being silently reused.
- **Filmstrip timeline** — video timeline showing frame previews, zoom with `Ctrl` + wheel, drag-pan, click-to-seek, draggable playhead, and one cyan marker per tagged frame.
- **Frame-accurate navigation** — previous/next frame, previous/next tagged frame, start/end, and play/pause.
- **Bounding boxes** — draw, select, move, resize, and delete multiple normalized regions per frame. Boxes stay aligned through resizes and letterboxing. Optional **Use last tags** inheritance fills each new box with the tags from the nearest tagged region.
- **Tagging** — chips, comma/Enter entry, duplicate prevention, case-insensitive global dictionary, prefix-first autocomplete, `Tab` acceptance, and inline chip editing.
- **Full tag library** — a searchable cloud of tag buttons for every saved tag, ordered by how many regions in the project use it.
- **Portable projects** — JSON project files with schema/version validation, local draft autosave, recovery prompts, import/export, and missing-video re-download.
- **Accurate export** — every annotation becomes a full-resolution PNG crop plus a UTF-8 comma-separated TXT file, numbered from `1`. Frame extraction and cropping are done with FFmpeg.
- **Progress and reliability** — long-running downloads and exports run in background jobs with progress reporting and clear error messages. Partial exports are removed if anything fails.

---

## Requirements

| Tool | Version |
|---|---|
| Node.js | 18 or newer |
| Python | 3.11+ |
| FFmpeg / FFprobe | Any recent build on `PATH` |
| yt-dlp | Installed into the project virtualenv by setup |

FFmpeg is required for metadata probing, thumbnails, frame extraction, and export. yt-dlp is required for YouTube downloads. An internet connection is only needed to download videos.

---

## Quick start

```bash
npm run setup
npm run dev
```

Then open **http://127.0.0.1:5173**.

`npm run setup` will:

1. Create `.venv` if needed.
2. Install `backend/requirements.txt` (FastAPI, Uvicorn, yt-dlp).
3. Install the frontend dependencies in `frontend/`.

If FFmpeg is not on `PATH`, set `VIDEOTAGGER_FFMPEG` and `VIDEOTAGGER_FFPROBE` before starting the backend.

### Production-style start

```bash
npm run build
npm start
```

Open **http://127.0.0.1:8000**. FastAPI serves the built frontend and the API from one process.

### Manual setup

```powershell
# Windows
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm install --prefix frontend
npm run dev
```

```bash
# macOS / Linux
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
npm install --prefix frontend
npm run dev
```

---

## Browser-only build (GitHub Pages)

The same code can run with **no backend at all**, for example on GitHub Pages. At startup the app
probes `/api/health` (retrying briefly while a local backend starts): if a server answers it behaves
exactly as documented above; if not, it switches to a reduced mode that keeps the video, the projects
and the export in the tab.

| | Local (`npm run dev` / `npm start`) | Browser-only |
|---|---|---|
| Video source | YouTube URL, downloaded and cached | A video file you pick, or a direct video link |
| Video storage | `data/cache/` | Never stored — pick the file or paste the link again |
| Filmstrip | FFmpeg thumbnails | Canvas thumbnails generated in the tab |
| Projects | JSON files in `data/projects/` | IndexedDB in this browser, plus a download-JSON action |
| Drafts / autosave | `localStorage` | `localStorage` (unchanged) |
| Export | PNG + TXT folder written by FFmpeg | PNG + TXT files packed into one ZIP download |
| Tag dictionary | `data/tags.json` | IndexedDB in this browser |

Nothing about the local workflow changes: the mode is detected at runtime, and the server build
keeps its data folder, cache, drafts and exports exactly as before. Frame rate is measured from
the first frames the browser presents; correct it in the video overlay if frame stepping looks
off (existing regions follow their timestamps).

**Links in the browser build.** A link must point at a video file (`MP4`/`WebM`/…) on a host that
allows cross-origin requests, because the filmstrip and every crop are canvas reads. Hosts without
CORS are refused with an explanation rather than producing blank or tainted images. YouTube and
similar pages are not video files — only the local server can resolve them with yt-dlp, so they stay
local-only. A project saved from a link reopens through its original link.

### Build and preview

```bash
npm run build:pages     # builds _site/ (VideoTagger + Tagboard)
npm run preview:pages   # serves _site/ on http://127.0.0.1:4180
```

```text
_site/
├── index.html          # VideoTagger (browser-only)
├── assets/
└── tagboard/           # Tagboard (browser-only)
```

### Deploying

`.github/workflows/pages.yml` builds and publishes `_site/` on every push to `main`.

> **The Pages source must be "GitHub Actions".** In **Settings → Pages → Build and deployment →
> Source**, choose **GitHub Actions** — not *Deploy from a branch*. A branch deployment runs the
> repository through Jekyll, which renders `README.md` as the index page, so the site looks like
> this document instead of the app, and `/tagboard/` returns 404. After changing the source, re-run
> the workflow (**Actions → Deploy static site to GitHub Pages → Run workflow**).

The workflow's **Verify the artifact** step prints the three things that are published
(`_site/index.html`, `_site/assets`, `_site/tagboard`) and fails if the folder is not the built site,
so a misconfigured deployment fails loudly instead of publishing the repository.

Built assets use relative paths, so a repository subpath and a custom domain both work without a
rebuild. Set `VITE_APP_MODE=browser` (or `server`) before `npm run build` to skip the runtime probe
and force a mode.

---

## Tagboard (second app)

```bash
npm run tagboard
```

Open **http://127.0.0.1:5183**. This is a separate, deliberately small app for adding one tag to many existing images quickly. It has no build step and no dependencies of its own — one Node script plus a static page — and it never touches the VideoTagger backend, data folder, or Python environment.

Pick a folder of `*.png` images; the app lists every image plus the tags already used in that folder's `*.txt` files (the same comma-separated format exports produce, so folders can move between the two apps). The picker opens in the project folder and remembers the last one you used.

1. **Choose a tag** by clicking a chip; clicking the active chip again (or `Esc`) turns it off. To **create one**, either click the trailing `+` chip or type a name that does not exist yet and press `Enter` — the new tag becomes the active one, outlined with a dashed border until something uses it, and a toast confirms it.
2. **Click images** to toggle that tag. Tagged images get an orange outline; images without the active tag dim so the gap is obvious. Focus returns to the tag box after every click, so you can tag a batch and then type the next tag without touching the mouse.
3. **Press Update** (`Ctrl` + `S`) to write the changed `.txt` files. Until then nothing touches the disk — a blue dot marks each unsaved image, and **Discard** drops the pending edits.

Changes live in the page until you reload, so restart the server (`Ctrl` + `C`, then `npm run tagboard`) after updating the code — the page and its server have to be from the same version.

Every tile keeps its image's original aspect ratio: rows share one height and each tile is as wide as its picture needs, so nothing is cropped and no tile leaves a gap beside it (roughly 8–10 across a 1280px window, fewer on narrow ones). Tiles are 384px JPEG thumbnails generated on demand with FFmpeg and cached in your temp folder, so a folder of full-resolution PNGs stays quick to scroll. Without FFmpeg on `PATH` it falls back to the original PNGs.

| Shortcut | Action |
|---|---|
| `/` | Focus the tag box |
| `Enter` | Select the typed tag, or create it |
| `Escape` | Clear the active tag |
| `Ctrl` + `S` | Write pending changes |

Existing tag files keep their own comma style, and only the images you changed are rewritten. Set `TAGBOARD_PORT` to run it somewhere other than `5183`, or link straight to a folder with `http://127.0.0.1:5183/?dir=D:\path\to\folder`.

### Tagboard on GitHub Pages

The published site also serves this page at `/tagboard/`. With no Node process it asks the browser
for the folder instead of listing paths: Chrome and Edge write the `.txt` files in place through the
File System Access API, while other browsers take a read-only folder pick and download the changed
files as a ZIP. `?dir=` links and the folder path field only apply to the local server, and tiles are
shown at full size rather than as FFmpeg thumbnails.

---

### Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Space` | Play / pause |
| `←` / `→` | Previous / next frame |
| `Shift` + `←` / `→` | Jump 10 frames |
| `[` / `]` | Previous / next tagged frame |
| `Home` / `End` | Start / end of video |
| `Ctrl` + wheel | Zoom timeline under cursor |
| `Delete` | Delete selected region |
| `Escape` | Cancel drawing / deselect (in tag input: close suggestions, then release focus) |
| `Tab` | Accept the highlighted tag suggestion |
| `Enter` | Add typed tag, or accept a suggestion after arrow-key navigation |
| `Ctrl` + `S` | Save project |
| `Ctrl` + `E` | Open export |
| `Ctrl` + `O` | Open project browser |
| `?` | Keyboard shortcut reference |

Keyboard shortcuts are suppressed while typing in an input, except for project-level shortcuts such as `Ctrl` + `S`.

---

## Data layout

```text
data/
├── cache/          # downloaded videos + <video-id>.meta.json
├── thumbnails/     # cached filmstrip JPEGs per video
├── projects/       # portable project JSON files
├── exports/        # exported PNG/TXT folders
├── logs/           # backend log files
└── tags.json       # global tag dictionary
```

The data directory can be moved with `VIDEOTAGGER_DATA_DIR`. It is the only state the application owns; back it up to keep your projects and videos.

### Project format

```json
{
  "version": 1,
  "project_id": "unique-project-id",
  "video": {
    "source_url": "https://www.youtube.com/watch?v=example",
    "video_id": "example",
    "filename": "example.mp4",
    "title": "Example",
    "duration": 120.5,
    "width": 1920,
    "height": 1080,
    "fps": 30
  },
  "annotations": [
    {
      "id": "ann-1",
      "timestamp": 12.5,
      "frame_index": 375,
      "bbox": { "x": 0.1, "y": 0.2, "width": 0.3, "height": 0.4 },
      "tags": ["person", "outdoor", "walking"]
    }
  ],
  "created_at": "2026-01-01T12:00:00Z",
  "updated_at": "2026-01-01T12:05:00Z"
}
```

Bounding boxes are always normalized to the displayed video content, not the player container. Multiple annotations may share a timestamp. Exports sort by `(timestamp, frame_index, id)`.

### Export format

```text
data/exports/<title>_export_<timestamp>/
├── 1.png
├── 1.txt
├── 2.png
├── 2.txt
└── ...
```

- PNG files are cropped at source resolution.
- TXT files contain only the comma-separated tags in their original order, encoded as UTF-8.
- Untagged regions still produce an empty TXT file.
- A failed export leaves no partial folder behind.

## Architecture

```text
frontend/                 React + TypeScript + Vite + Tailwind + Zustand
backend/app/
├── api/                  FastAPI routers (videos, projects, tags, exports)
├── core/                 errors, background jobs
├── services/             video/cache, thumbnails, projects, tags, export
├── config.py             paths and runtime settings
├── models.py             Pydantic schemas
└── main.py               app, logging, static frontend serving
scripts/                  setup/dev/start launchers
data/                     local cache, projects, exports, thumbnails
```

### Backend API

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/videos/load` | Start a video load/download job |
| `GET` | `/api/videos/jobs/{job_id}` | Poll video-load progress |
| `GET` | `/api/videos/{id}` | Video metadata + thumbnail index |
| `GET` | `/api/videos/{id}/stream` | Range-enabled video stream |
| `GET` | `/api/videos/{id}/thumbnail/{file}` | Cached thumbnail |
| `GET` | `/api/videos/{id}/frame?time=` | JPEG frame at a timestamp |
| `GET` | `/api/projects` | List saved projects |
| `POST` | `/api/projects` | Create a project |
| `POST` | `/api/projects/import` | Import project JSON |
| `GET` | `/api/projects/{id}` | Load a project |
| `PUT` | `/api/projects/{id}` | Update a project |
| `DELETE` | `/api/projects/{id}` | Delete a project (keeps cached video) |
| `POST` | `/api/projects/{id}/export` | Start an export job |
| `GET` | `/api/exports/jobs/{job_id}` | Poll export progress |
| `POST` | `/api/exports/open` | Open an export folder locally |
| `GET` | `/api/tags` | Global tag dictionary |
| `POST` | `/api/tags` | Add tags to the dictionary |
| `GET` | `/api/health` | Tool and service status |

Interactive OpenAPI docs are available at **http://127.0.0.1:8000/api/docs**.

### Configuration

| Environment variable | Default | Description |
|---|---|---|
| `VIDEOTAGGER_DATA_DIR` | `./data` | Data root |
| `VIDEOTAGGER_FFMPEG` | `ffmpeg` on PATH | FFmpeg executable |
| `VIDEOTAGGER_FFPROBE` | `ffprobe` on PATH | FFprobe executable |
| `VIDEOTAGGER_MAX_DOWNLOAD_BYTES` | `8589934592` (8 GiB) | Download size cap |
| `VIDEOTAGGER_DOWNLOAD_TIMEOUT` | `1800` | Download timeout (seconds) |
| `VIDEOTAGGER_FFMPEG_TIMEOUT` | `120` | Per-frame FFmpeg timeout (seconds) |
| `PORT` / `HOST` | `8000` / `127.0.0.1` | Production server binding |

## Troubleshooting

**“FFmpeg is not installed…”**  
Install FFmpeg, make sure both `ffmpeg` and `ffprobe` are on `PATH`, then restart the backend. Alternatively set `VIDEOTAGGER_FFMPEG` / `VIDEOTAGGER_FFPROBE` to absolute paths.

**YouTube download fails**  
YouTube sometimes requires sign-in verification or blocks requests from a network. Try another public video. Ensure `yt-dlp` is up to date: `.venv/Scripts/python.exe -m pip install -U yt-dlp` (Windows) or `.venv/bin/python -m pip install -U yt-dlp`.

**The video is cached but the project says it is missing**  
The source file was moved or deleted from `data/cache`. Open the project and use the “Download video” action to restore it; annotations are preserved.

**Reset local data**  
Stop the server, back up anything you need from `data/`, and remove `data/cache`, `data/thumbnails`, `data/projects`, `data/exports`, and `data/tags.json`. The backend recreates the directories on startup.

