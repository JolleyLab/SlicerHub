# Third-Party Runtime Notes

This project is open source, but some deployment/runtime dependencies have separate licenses.

## NVIDIA GPU Runtime Dependency

The GPU-enabled deployment path uses NVIDIA container/runtime components (the CUDA base image of the Full Slicer image, `slicer-gui-gpu/Dockerfile.base`).

- These components are **not** covered by this repository's source code license.
- They are provided under NVIDIA terms.
- Review the NVIDIA container/runtime license terms before redistribution or commercial deployment of GPU images.

**Repository notice (links, base image, no vendored license text):** [`licenses/NVIDIA-NOTICE.md`](licenses/NVIDIA-NOTICE.md)

> This image is derived from NVIDIA CUDA container images. NVIDIA software contained in this image remains subject to NVIDIA's Deep Learning Container License and other applicable NVIDIA license terms.

The Full Slicer image does not yet include a copy of this notice.

### Base image

| Item | Value |
|------|--------|
| Dockerfile | `slicer-gui-gpu/Dockerfile.base` |
| Base image | `nvidia/cuda:12.2.2-cudnn8-devel-ubuntu22.04` |
| Default build tag | `slicer-web-slicer-gui-base:local` (`docker compose --profile slicer-gui build slicer-gui-base`) |

### Official NVIDIA license links

- [NVIDIA Deep Learning Container License](https://developer.nvidia.com/ngc/nvidia-deep-learning-container-license) — NGC / container images derived from `nvidia/cuda`
- [CUDA Toolkit EULA](https://docs.nvidia.com/cuda/eula/index.html) — includes [Attachment A](https://docs.nvidia.com/cuda/eula/index.html#attachment-a) (redistributable library files)
- [nvidia/cuda on Docker Hub](https://hub.docker.com/r/nvidia/cuda) — image-specific terms and documentation
- CUDA licensing questions (per EULA): `nvidia-compute-license-questions@nvidia.com`

## Current Distribution Intent

At this time, the project intent is:

- publish source code and build instructions
- avoid publishing prebuilt GPU images until license/compliance review is complete

## Disclaimer

This document is technical guidance only and not legal advice.
