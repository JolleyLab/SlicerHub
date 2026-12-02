If server reboots, it should restart. However if it doesn't:
cd /SlicerWeb/
docker compose up -d

Optional full 3D Slicer GUI (local GPU; Settings → Viewer → **Use Full Slicer**):

```bash
# Build base + thin adapter once (required). Per-user sessions start on demand.
docker compose --profile slicer-gui build slicer-gui-base slicer-gui
# or: ./slicer-gui-gpu/build.ps1

# Optional shared debug container only:
docker compose --profile slicer-gui up -d --force-recreate slicer-gui
```

Local multi-user Full Slicer (opened from a case):
- Each user gets `slicer-gui-{userId}` (one per seat) on `slicer-seat-net`
- Browser path: `/slicer-gui/user-{userId}/vnc.html` (via nginx)
- Staging dir: `data/slicer-gui/users/{userId}/`
- Requires `HOST_WORKSPACE_ROOT` (set in `.env` for Windows Docker Desktop)
- Runtime image: `SLICER_GUI_IMAGE` (default `slicer-web-slicer-gui:local`, derived FROM `SLICER_GUI_BASE_IMAGE`)
- Viewer tab sends heartbeats; closing the tab parks the seat for a quick reopen. Seats without heartbeats expire after `VIEWER_SESSION_TTL_SECONDS` (default 120s); the lease/watchdog is in `backend/src/sessions/`.
- **Sign out everywhere** stops that user's Full Slicer seats.

Optional Simplified Viewer / Full Slicer addons:
- **Setup (daily sync, Hub base, Azure GPU VM):** [docs/slicer-gui-addons.md](./slicer-gui-addons.md)
- **Adapter image build** (rare): set `SLICER_HEART_VIEWER_REPO` (+ optional `REF`), then `docker compose --profile slicer-gui build slicer-gui`
- **Daily addons sync** (no image push): `cd slicer-gui-gpu && .\sync-slicer-addons.ps1` → `data/slicer-addons/`
- **Local dev mount** (no rebuild): `SLICER_HEART_VIEWER_LOCAL_PATH` to your `SimplifiedViewer` folder
- For the shared debug container only, also use `docker-compose.slicer-gui-dev.yml`
- In Settings → Viewer, enable **Use Full Slicer** + **Use Simplified Viewer**

Can run alongside legacy `slicer-app-1` on host `:6080` — `slicer-gui` does not publish 6080/5901 on the host.
Manual legacy viewer (if still running): `http://<host>:6080/vnc.html`

What works on ssh02 server today:
- light mode, dark mode (under user preferences)
- opening a case file in the in-browser viewer or in a per-user Full Slicer seat
