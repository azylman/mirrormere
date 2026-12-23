# Architectural Decisions & Channel Consensus

This document records key architectural decisions and engineering invariants established for Mirrormere.
Normative API and SSE event payload schemas live in `internal/api/types.go` and `api/schemas/*.json`.

## 1. Hardware Profiles & Deployment Topology
- **Profile A (Interactive Touch Display)**: Intel N100 Mini PC, 15.6" 1080p capacitive touchscreen, Wayland `cage` compositor running Google Chrome (amd64, with Chromium fallback) in `--kiosk` fullscreen mode, UVC HDMI capture card (Elgato Cam Link 4K primary, MS2130/MS2109 fallbacks), hardware-accelerated WebRTC via `go2rtc`. Displays standardize on official Google Chrome deb packages instead of Ubuntu snap Chromium to prevent AppArmor/sandbox hangs and loop mount leaks.
- **Profile B (Ambient E-Ink)**: Raspberry Pi 4 Model B, Waveshare 7.5" black & white e-paper HAT (800x480), Python SPI driver, reSpeaker XVF3800 mic array.
- **Independent Local Instances**: Alex and Mike each run independent local instances on their home LANs. Zero multi-tenant runtime switching.

## 2. Display Adapters & Modality Rules
- **No Video on E-Ink**: Video streaming (`live-view`) and dynamic animation are exclusively scoped to touch displays (`touch-interactive` capability only). E-ink profiles render static monochrome frames via headless capture and Atkinson/Floyd-Steinberg dithering.
- **Appliance Cursor Suppression**: Floating cursor suppression is client-scoped via the `?hide_cursor=true` URL query parameter, with `display.hide_cursor: bool` in `config.yaml` serving as the server fallback (defaulting to `false`, preserving standard interactive mouse cursors on desktop and HDMI monitors). When `hide_cursor=true` is present in the request query or configured on the server, the server attaches `.mm-touch-display` to the HTML `<body>`, scoping `.mm-touch-display, .mm-touch-display * { cursor: none !important; }`. Query parameter overrides (`?hide_cursor=true` / `?hide_cursor=false`) are supported both server-side during SSR and dynamically client-side in `display.js`. Touch displays pass `?hide_cursor=true` automatically via `MIRRORMERE_HIDE_CURSOR=true` in `/etc/default/mirrormere-display` and `session.sh`.

## 3. Configuration & Runtime Lifecycle
- **Declarative YAML & Zero Precedence**: Core and sidecars load declarative YAML configuration (`config.yaml`) as the single source of truth at boot. Command-line flags are prohibited, and legacy environment variable overrides (`HOST`, `PORT`) are removed. Secrets are strictly decoupled and injected via environment variables resolved through explicit `*_env` keys.
- **Host & Port Bindings**: Server network binding is declared via top-level `host` (default: `"0.0.0.0"`) and `port` (default: `8080`) in `config.yaml`.
- **Reload Policy & Restart Warnings**: The server polls `config.yaml` and asset hashes (`custom.css`, widget packages, and runtime web assets) every 5 seconds using SHA-256 content digests (resolving parent directory symlinks fresh on each tick so atomic symlink swaps and direct edits both reload live without restart). `SIGHUP` remains supported for immediate on-demand reloads and syncs the content hash so the next poll tick does not duplicate the reload. Dynamic configuration (widgets, layout, weather, rotation) reloads live. Because open network sockets cannot be rebound at runtime, modifications to `host` or `port` during live reload emit a structured "restart required" warning log and require a server restart to take effect.
- **Last-Known-Good Configuration (LKGC)**: If proposed configuration changes fail validation, the running configuration remains active and untouched.
- **Multi-Stage Container & Baked Widgets**: `ghcr.io/azylman/mirrormere` compiles the React display bundle (`web/ui` -> `/app/web/static/ui`), the Go binary (`/app/server`), `web/templates` + `web/static`, and widgets in a multi-stage `Dockerfile` so generated UI bundles and built-in widget packages (`/app/widgets/`) are baked directly into the image. User configuration (`/config`) and custom widget packages (`/config/widgets`) remain volume-mounted.
- **Photo Carousel Albums Schema**: Photo carousel widget instances require multi-album configuration (`albums: [{name, source, url/url_env}]`). Legacy single-album root keys (`source`, `album_url`, `share_url`) and HTML regex scraping fallbacks have been discontinued in favor of structured album sources and canonical `AF_initDataCallback` extraction.

## 4. Audio & Voice Pipeline
- **Raw PCM Audio**: Edge microphone capture streams raw 16kHz 16-bit mono PCM audio over LAN HTTP/WebSockets to the voice hub.
- **Wyoming STT Protocol**: The voice hub communicates with speech-to-text endpoints strictly over the Wyoming TCP protocol (`tcp://` or `wyoming://`), validated at configuration load time. Legacy HTTP STT endpoints are discontinued.
- **Voice Ingress**: Centralized hub coordination for wake word detection, speech-to-text, and assistant deliberation.
- **Volume Ceiling**: Strict software volume caps to protect domestic audio environments.

## 5. API & Wire Contracts
- **REST Wire Types**: HTTP request/response wire payloads live directly in `internal/api/types.go` alongside domain models (`internal/video/model.go`).
- **Event Contracts**: SSE event shapes and payload schemas are formally defined in `api/schemas/*.json`.
