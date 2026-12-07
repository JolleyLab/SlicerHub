# Third-party license notices

Source code in this repository is under **BSD-3-Clause** (`LICENSE` at the repo root). Some runtime components have their own terms. Technical notes only, **not legal advice**.

## NVIDIA (Full Slicer GPU image)

> This image is derived from NVIDIA CUDA container images. NVIDIA software contained in this image remains subject to NVIDIA's Deep Learning Container License and other applicable NVIDIA license terms.

| Item | Value |
|------|--------|
| Dockerfile | `slicer-gui-gpu/Dockerfile.base` |
| Base image | `nvidia/cuda:12.2.2-cudnn8-devel-ubuntu22.04` |
| Built tag (default) | `slicer-web-slicer-gui-base:local` (`docker compose --profile slicer-gui build slicer-gui-base`) |

- CUDA and cuDNN libraries come from the base image layers; the Dockerfile installs none itself. The host GPU driver (`libcuda.so`) comes from the host through the NVIDIA Container Toolkit, not from the image.
- The Full Slicer image doesn't carry a copy of this notice yet (the removed Trame image did, at `/usr/share/doc/slicer-web/NOTICE-NVIDIA`).
- **Distribution intent:** source and build instructions are published; **prebuilt GPU images are not published** until a license review is done. Building and running the image yourself is the intended use. Anyone redistributing a derived image is responsible for the terms below (notices, permitted components, bundling rules). The `-devel` and `cudnn` parts may go beyond what the EULA lets you redistribute, so check them first; a `-runtime` base may well be enough for Slicer.

This repository doesn't copy NVIDIA's agreements (they change and are long). The canonical texts:

1. [NVIDIA Deep Learning Container License](https://developer.nvidia.com/ngc/nvidia-deep-learning-container-license): images derived from NVIDIA-published images such as `nvidia/cuda`.
2. [CUDA Toolkit EULA](https://docs.nvidia.com/cuda/eula/index.html), including [Attachment A](https://docs.nvidia.com/cuda/eula/index.html#attachment-a) (redistributable CUDA files).
3. [nvidia/cuda on Docker Hub](https://hub.docker.com/r/nvidia/cuda): registry terms and image documentation.
4. CUDA redistribution questions (per the EULA): nvidia-compute-license-questions@nvidia.com

Consult qualified counsel before commercial distribution, medical use, or publishing images to a public registry.

## Icons

- **UI icons** in `dev/utils/icons.js` (pencil, info, eye, eye-off) are from [Material Icons](https://github.com/google/material-design-icons) by Google, [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).
- **SlicerWeb extension icons** shown on the Workflows pages belong to each extension's project, under its license. The backend fetches the icon each SlicerWeb build lists and serves it unchanged to signed-in users (`backend/src/services/extensionIcons.js`), as Slicer's Extension Manager displays them.

## Everything else

Application libraries (3D Slicer, VTK, npm packages) are under their own licenses; `npm run licenses:check` in `dev/` checks the frontend's. Notes on specific dependencies (sharp, libheif, TurboVNC, …) are in [docs/cleanup-follow-ups.md](../docs/cleanup-follow-ups.md).
