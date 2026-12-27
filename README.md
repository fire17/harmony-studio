# Harmony Studio

[Open the studio](https://harmony.akeyo.io/) · [Desktop downloads](https://github.com/fire17/harmony-studio/releases/latest) · [Offline model files](https://github.com/fire17/harmony-studio/releases/tag/models-v1)

Open a recording or a .hsong pack on your device. The full separator produces vocals, drums, bass, guitar, piano and other. Follow lyrics, mix parts, record, practice and export locally. Online lyrics lookup sends the title, artist and duration to LRCLIB when enabled. Optional Whisper transcription runs on your device.

## Install

Open **Get the app** on a phone. On iOS use Safari → Share → Add to Home Screen. On Android use Chrome → Install app. On a computer install the web app or extract a desktop download and keep the site folder next to the launcher. The desktop builds can use local TYT and FFmpeg for search.

## First download

A first split normally transfers about 1.08 GB including the runtime. Compressed model blocks restore the original weights exactly. If a block is unavailable, the browser may download a larger original range for that block. Keep about 1.3 GB free for the cached models plus space for your projects. Under Storage choose **Download full offline models** before going offline.

To reuse a download on another device, copy both .hmodel files there and use **Storage → Import models**. Open the studio online once to install the player and runtime. Existing recordings, mixes and lyrics are local to their browser profile and origin. Back them up before clearing site data or moving to another host.

## Delivery

The Pages workflow verifies the release files and publishes the player and main model blocks. Supplemental blocks are read from a pinned commit on the model-data-v1 branch. SHA-256 is checked before and after each block is decoded. The app retains its full-precision model cache between releases. Model notices are in [licenses/model-pack.txt](licenses/model-pack.txt). Natan's original player notices are in [session/LICENSES.txt](session/LICENSES.txt).
