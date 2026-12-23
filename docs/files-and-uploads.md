# Case files, uploads and the in-browser viewer

## Storage

Payload's `attachments` collection holds each file's metadata; the bytes are stored under an **object key**, never a host path:

```
caseFiles/{uploadId}
```

| `STORAGE_BACKEND` | Status | Where |
|---|---|---|
| `local` (default) | In use | `backend/caseFiles/` on disk (kept out of git and out of the backend image) |
| `object` | Planned; today it warns and uses local disk | Azure Blob Storage, or an S3-API store (AWS S3, MinIO, R2, B2) |

The contract is `backend/src/storage/contract.js`. For object storage: implement the contract in an adapter, wire it in `storage/index.js`, and return signed URLs from `getPresignedReadUrl()` so browsers download directly. Azure Blob has no S3 endpoint, so it needs its own adapter (Azure's SDK, signed in with a managed identity); one S3 adapter covers the rest. Planned settings for the S3 adapter: `OBJECT_STORAGE_ENDPOINT`, `_BUCKET`, `_ACCESS_KEY`, `_SECRET_KEY`, `_PREFIX`, `_FORCE_PATH_STYLE`, `_REGION`.

With object storage, uploads would keep using `@tus/file-store`, on a staging disk that survives restarts. A file would move to object storage once it has finished uploading and passed any checks. Opening a file in Full Slicer reads it from local disk today, so it would need to fetch it from object storage first. The plan, including cheaper tiers for archived cases: [hosting.md](./hosting.md#file-storage-and-tiers).

## Uploads

Files are uploaded with the resumable **TUS** protocol in 8 MB chunks (`dev/services/tusUpload.js`, a small in-house client), so large files show real progress, survive dropped connections and stay under proxy body limits.

- Route: `/api/cases/:caseId/files/tus` (`backend/src/routes/caseTus.js`). Case admins and collaborators can upload; read-only members can't.
- When the last chunk arrives, the backend creates the `attachments` record (owner = the uploader's Keycloak sub) with `storage_key = caseFiles/{uploadId}`.
- A 401 mid-upload opens the "session ended" dialog and resumes after sign-in ([auth.md](./auth.md)). Signing out with uploads running asks first.

## Downloads

`GET /api/cases/:id/attachments/:attachmentId` streams the file to any case member (a redirect to a signed URL once object storage exists). Deleting is for the uploader or a case admin. If a file can't be removed from disk, its record stays (and so does its case, when deleting one) and the person sees an error, so nothing is left on disk unseen. Viewers load files through the same route; nothing here is DRM: a file loaded into a viewer is in the browser's memory.

## Saving from Full Slicer

Save and Save as new in the viewer header call `POST /api/cases/:id/attachments/:attachmentId/full-slicer-save` (`backend/src/routes/caseFullSlicerSave.js`). The seat writes its scene as an `.mrb` in its folder (`slicerGui/seatRequests.js`, `slicer_session.py`), and the backend streams it into storage as a new file of the case (`storage.writeStream`, never held in memory). An overwrite then deletes the file that was open. Who may do what is the same as for SlicerWeb: collaborators add files, and only a file's uploader or a case admin replaces it. Only the file the seat is showing can be saved.

Slicer's own Save Data (File menu, Ctrl+S, the toolbar's Save) does the same as the header's Save: the seat counts each use in `.scene-state.json` (`saveAsks`), and the page saves when the count goes up. So does Ctrl/Cmd+S anywhere else on the page while a viewer is open, rather than the browser's Save page. A save inside the seat would be lost, and can't be downloaded. Slicer's other ways of writing files (Data module export, Segmentations export, module exports) still write inside the seat: a file that appears in the seat's folder gets a notice that it isn't kept.

The seat's folder is emptied when the seat stops, so nothing from a case stays on the GPU host; that includes anything Slicer exported there. Closing the viewer asks first if the scene has changes not saved to the case, or the folder holds files that aren't in the case. Discard & Close empties the folder and clears the scene but keeps the seat running, so the next open is quick (`POST /api/cases/full-slicer-discard`). Signing out stops the person's seats, unless they're still signed in elsewhere.

The other ways out ask too. The browser's Back asks the same question as Close. Leaving the cases page (side menu, a notification, signing out) and closing or reloading the tab ask a plain "leave anyway?", from the seat state the page last fetched (every heartbeat, and shortly after input). The idle timeout (two minutes before the session's own idle sign-out, so the save is made while still signed in) can't ask anyone: if the scene has changes, it saves them to the case as a new file, `<name> (unsaved changes <date time>).mrb`, closes, and says so in a dialog that stays until dismissed. Files saved only in the seat's folder are not saved by the idle timeout.

## SlicerWeb (in-browser viewer)

"Open with… → SlicerWeb" runs 3D Slicer compiled to WebAssembly in the browser ([lassoan/SlicerWeb](https://github.com/lassoan/SlicerWeb)). No server session or GPU is used. A case's workflow chooses the extensions and start module.

- **Builds aren't in this repo.** Prebuilt sites live in a private deploy repo, one force-pushed branch per channel: `deploy/stable` and `deploy/latest` of [JolleyLab/SlicerHeartWebViewer-app](https://github.com/JolleyLab/SlicerHeartWebViewer-app) (`SLICERWEB_REPO_URL` to change it).
- **Updates.** With a deploy key, GitHub App or token (`.env.example`; a repo admin grants it), the backend (`services/slicerWebUpdater.js`) keeps `data/slicerweb-stable/` and `data/slicerweb-latest/` current (about 640 MB each): stable every 4 hours, latest every 5 minutes, and on demand from Settings. People pick Default, Latest or Stable in Settings; until a latest build is present, latest opens stable and Settings says so.
- **By hand:** `scripts/fetch-slicerweb.sh --channel stable|latest` (or `.ps1`) with your own GitHub access. Run it **before** `docker compose up -d`; if compose ran first, Docker created the folder empty and root-owned, and nginx answers 403. Fix: `docker compose stop nginx && rmdir <folder>`, fetch again, `docker compose up -d nginx`. If `data/` isn't writable by you, set `SLICERWEB_STABLE_DIR` / `SLICERWEB_LATEST_DIR` (for the script and in `.env`).
- **Permissions.** nginx's workers run as uid 101, so the folder and every directory above it must be traversable: e.g. `chmod o+x "$HOME"` and `chmod -R a+rX <folder>`. Check with `docker exec -u nginx nginx ls /usr/share/slicerweb-stable`.
- **Serving.** nginx serves the channels at `/slicerweb/stable/` and `/slicerweb/latest/` on the app's origin, which lets the cases page reach the frame's `slicerWeb` bridge. `nginx/default.conf` declares the `.mjs` MIME type (missing from stock `mime.types`; browsers refuse modules served as octet-stream).
- **First start** downloads the runtime and is slow; SlicerWeb's service worker caches it. A bad cached response survives a normal reload: clear site data.
- **Saving** a scene uploads it back to the case: overwrite, or save as a new file. Scenes are always `.mrb`, so saving from any other file (a scan, a model, a `.mcs`) asks whether to keep the original beside the scene or replace it. An overwrite uploads a new attachment and deletes the old one, so the file's id changes; the open viewer moves on to the new id. Someone else's file can only be replaced by a case admin, so a collaborator's save of one asks for a name and becomes their own copy. Read-only members can open files but not save.

## `.mcs` files (Materialise Mimics)

A `.mcs` file is a SQLite database (magic bytes `SQLite format 3`). The cases page loads it with SlicerHeart's `MimicsProject` reader by name (its confidence is 0 in the WASM build); if that fails (no SlicerHeart) Slicer picks a reader, so a missing extension shows in its messages.

Slicer saves scenes as `.mrb` (a ZIP of `scene.mrml` and data files), not as Mimics projects, and Mimics-only data (masks, measurements, object properties) isn't carried over. Saving asks whether to keep the `.mcs`, as for any file that isn't a scene. Exporting back to Mimics isn't supported by SlicerHeart.

## Accessibility (WCAG 2.0 AA, desktop)

Checked with axe-core (light and dark), hand-measured contrast, keyboard only and 200% zoom. Keep when this code changes:

- **No timers on messages:** nothing disappears by itself (2.2.1).
- **Screen readers** hear status changes (e.g. a download's progress) through polite `role="status"` live regions.
- **Keyboard:** drag-and-drop always has the Add file button as its equivalent. The "Open with" menu takes focus and supports arrows, Home, End, Escape and Tab. The viewer overlay is a modal dialog: focus moves in, the page behind is `inert`, and focus returns to the opener.
- **Colours** come from theme tokens (`--color-text-primary`, `--color-focus`, `--color-status-error-fg`); the primary colour is too dark for text in dark mode.
- Not covered: phone layouts, real screen-reader testing, and SlicerWeb itself.
