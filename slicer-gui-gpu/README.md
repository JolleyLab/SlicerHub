# Full Slicer (3D Slicer desktop on a GPU, in the browser)

Full desktop 3D Slicer in Docker with NVIDIA GPU acceleration, shown in the browser through noVNC. Each user opens their own seat from a case. Based on [lassoan/SlicerCloudContainers/slicer-gui-gpu](https://github.com/lassoan/SlicerCloudContainers/tree/main/slicer-gui-gpu).

**Requirements:** an NVIDIA GPU, the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html), and about 15 GB of disk for the base image build. Licensing of the CUDA base image: [licenses/README.md](../licenses/README.md#nvidia-full-slicer-gpu-image).

## Images and updates

| Layer | Dockerfile | Holds | Updates |
|---|---|---|---|
| Base `slicer-web-slicer-gui-base:local` | `Dockerfile.base` | CUDA, Slicer, noVNC, VirtualGL, TurboVNC, `start.sh` | Rarely (Slicer/CUDA upgrade); replace with a published Hub/GHCR image when upstream has one |
| Adapter `slicer-web-slicer-gui:local` | `Dockerfile` | Open-request poller, `launch-slicer.sh`, add-ons baked from `slicer-addons.json` | Rarely (product wiring changes) |
| Add-ons | `slicer-addons.json` | Extensions (Sandbox, SlicerHeart) and scripted modules (SimplifiedViewer) | Daily, by host sync into `data/slicer-addons/`; no image push |

```bash
./build.sh            # Linux/macOS: base, then adapter
./build.ps1           # Windows
# or: docker compose --profile slicer-gui build slicer-gui-base slicer-gui
```

The backend starts seats from `SLICER_GUI_IMAGE` (the adapter). To build on a published base instead:

```bash
# .env
SLICER_GUI_BASE_IMAGE=ghcr.io/example/slicer-gui-gpu:5.10
SLICER_GUI_BUILD_BASE=false        # skip Dockerfile.base; build.ps1 builds only the adapter
SLICER_GUI_IMAGE=slicer-web-slicer-gui:local
```

Upstream ask (optional): publish a versioned image and keep calling `/usr/local/bin/launch-slicer.sh` (or honour `SLICER_STARTUP_SCRIPT`), so we can keep overlaying one file.

## Seats

- The backend starts `slicer-gui-{userId}-seat{n}` (`SLICER_GUI_MAX_SEATS_PER_USER`, default 2), each on its own network (`…-net`, a /28 from `SLICER_GUI_SEAT_SUBNET_POOL`) shared only with nginx and the backend: a seat's Python console can't reach other seats, the databases or other services. The watchdog removes networks left behind and reconnects nginx/backend if either is recreated. Needs Docker Engine 28 or later: older versions ignore the gateway priority that keeps nginx's and the backend's own default route off seat networks. On Docker Desktop (development), a seat can also reach ports published on the host's loopback through `host.docker.internal` (Mailpit and the Payload admin, for example), so don't give other people seats there; a Linux host doesn't have this path.
- Each seat gets a random VNC password at start (`SLICER_GUI_MANAGED_SEAT=1`): the backend returns it with the open response, the browser passes it to noVNC in a URL fragment (never sent to a server), and the seat's VNC port listens on loopback only. The image's `slicer-gui.seat-contract` label (Dockerfile.base) says it supports this; the backend refuses an older image with a rebuild message, unless `SLICER_GUI_MOUNT_DEV_SCRIPTS` mounts this checkout's `start.sh` and `slicer-vnc.html`.
- Browser path `/slicer-gui/user-{userId}-seat{n}/…` via nginx, checked per request against the signed-in user.
- Files are staged into `data/slicer-gui/users/{userId}/seat{n}/`, mounted at `/home/slicer/data`; `slicer_session.py` polls `.open-request.json` and loads the file without restarting Slicer. A seat stops if its user loses access to the case of a file it holds, or that file is deleted; a file replaced by a newer save stays open, showing the older version until it's opened again. Save and Save as new in the viewer header add the scene to the case (`.save-request.json`, see [docs/files-and-uploads.md](../docs/files-and-uploads.md#saving-from-full-slicer)). When a seat stops, its folder is emptied: copies of case files, and anything Slicer exported there. Closing the viewer asks first if the scene has unsaved changes or the folder holds files that aren't in the case. Discard & Close empties the folder and clears the scene (`.reset-request.json`) but keeps the seat warm. Signing out stops the person's seats once no other browser is signed in. Slicer's Save Data (`FileSaveSceneAction`) is taken over: it bumps `saveAsks` in `.scene-state.json` and the page saves to the case. Reopening a file keeps a copy changed in Slicer as `pl-<id>-<name> (changed in Slicer)` rather than overwrite it; the prefix keeps it covered by the access guard.
- The page sends heartbeats. Closing the viewer parks the seat for a quick reopen (`SLICER_GUI_WARM_IDLE_SECONDS`, 30 min); a seat without heartbeats stops after `SLICER_GUI_SESSION_TTL_SECONDS`. Sign out everywhere stops the user's seats. Lease and watchdog: `backend/src/sessions/`.
- On Windows Docker Desktop set `HOST_WORKSPACE_ROOT` so the backend can bind host folders into seats.
- Settings → Viewer → **Use Full Slicer** (and **Use simplified viewer**) makes cases open in a seat by default.

**Shared debug desktop** (optional, admins only at `/slicer-gui/`): `docker compose --profile slicer-gui up -d slicer-gui`, with `docker-compose.slicer-gui-dev.yml` for dev script mounts. It uses `data/slicer-gui/` directly. VNC authentication is off by default (`VNC_ALLOW_NO_PASSWORD=true`); set it to `false` with `VNC_PASSWORD` to require one. Direct debug access: `http://127.0.0.1:6080/`.

## Add-ons

Keep Sandbox, SlicerHeart, SimplifiedViewer and future modules up to date without a new image for every change. All seats share one daily snapshot.

```
data/slicer-addons/          # host tree, not in any image
  .last-sync                 # seats use the sync only once this exists
  slicer-addons.json         # manifest copy from the last sync
  modules/<Name>/            # scripted modules (git)
  slicer.org/                # Extension Index packages
```

New seats mount that tree read-only with `SLICER_ADDONS_SYNC=1` (no Extension Index call at seat start). Until the first sync they use the add-ons baked into the adapter.

**Set up**

1. Build the images (above) and set in `.env`: `SLICER_GUI_IMAGE`, `HOST_WORKSPACE_ROOT` if on Docker Desktop, and for SimplifiedViewer `SLICER_HEART_VIEWER_REPO` / `SLICER_HEART_VIEWER_REF` (pin a tag or SHA in production). `SLICER_ADDONS_HOST_DIR` if the tree lives elsewhere.
2. Sync: `./sync-slicer-addons.sh` (or `python3 sync-slicer-addons.py`, or `.\sync-slicer-addons.ps1`). Needs Docker, git and Python 3; extensions are fetched in a one-shot container from `SLICER_GUI_IMAGE`.
3. Schedule it daily, e.g. cron `0 4 * * * cd /path/to/slicer-web/slicer-gui-gpu && python3 sync-slicer-addons.py >> /var/log/slicer-addons-sync.log 2>&1`, or Windows Task Scheduler. A module repo can also trigger it on merge (SSH, Azure Run Command); don't rebuild the image for routine module commits.
4. Check: `data/slicer-addons/.last-sync` lists the extensions and modules. Running seats keep their snapshot; new seats get the new one.

**Add a scripted module:** add it under `modules` in `slicer-addons.json` (`name`, `subdir`, `entry_py`, `repo_env`, `ref_env`), set the repo/ref variables on the GPU host, and sync. Rebuild the adapter only to bake it in for hosts that never synced. **Add an extension:** its Extension Index name under `extensions`, then sync.

Local development: `SLICER_HEART_VIEWER_LOCAL_PATH` mounts your `SimplifiedViewer` folder; `SLICER_GUI_MOUNT_DEV_SCRIPTS` mounts host launch scripts (off in production).

## GPU hosts (Azure and similar)

The app can run on managed containers; Full Slicer needs a GPU host that runs Docker with the backend ([docs/hosting.md](../docs/hosting.md)). On Azure: an NVIDIA VM (NCasT4_v3, NC or NV series) with Docker and the NVIDIA Container Toolkit, premium SSD for `data/slicer-addons` and `data/slicer-gui`, Azure Container Registry for the (rarely rebuilt) images, secrets in Key Vault or the VM environment, and the daily sync from cron or Azure Automation. `cloud-setup.sh` at the repo root prepares an Ubuntu GPU VM.

The GPU host needs outbound HTTPS to the Extension Index and your git host during sync only; seats don't.

## Troubleshooting

| Symptom | Check |
|---|---|
| Seats ignore the sync | `data/slicer-addons/.last-sync` missing; the backend's `./data/slicer-addons` mount |
| SimplifiedViewer missing after a sync | `SLICER_HEART_VIEWER_REPO` unset, so `modules/` is empty |
| Extension sync fails | Image name, network from the host, `docker run` logs; seats keep the previous `slicer.org` |
| Want the baked add-ons only | Delete `.last-sync` |
| GPU not used | `docker exec <seat> nvidia-smi`; `docker compose --profile slicer-gui logs slicer-gui \| grep -A5 "GPU Diagnostics"` |
