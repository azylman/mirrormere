# EMBER (**E**mbedded **M**irrormere **B**rowser & **E**dge **R**untime)

**EMBER** is a lightweight, native Android kiosk wrapper and edge hardware runtime purpose-built for **HEARTH** (`azylman/mirrormere`) wall displays (such as the batteryless 21.5" **ApoloSign** Android 16 frame).

Unlike heavy legacy MDM kiosk browsers that hook low-level Wi-Fi roaming APIs and crash Rockchip Android 16 network stacks, **EMBER** uses clean, standard Android platform APIs (`WebView`, `Camera2`, `WindowInsetsController`, and `AudioRecord`) to deliver a zero-chrome wall appliance.

## Core Features

- **Edge-to-Edge Immersive WebView:** Loads the live **HEARTH** display (`/display?hide_cursor=true`) with hardware acceleration, persistent DOM storage, automatic network-drop recovery, and system bar suppression (`WindowInsetsCompat.Type.systemBars()`).
- **Declarative Display Power & Ambient Dimming (`Sensor.TYPE_LIGHT`):** Ships with **no hard-coded sleep schedule or idle timeout** (`mode = "none"`, empty `night_start`/`night_end`, `idle_timeout_seconds = 0`, `ambient_light.enabled = false`) and always keeps `FLAG_KEEP_SCREEN_ON` active so Android never suspends Wi-Fi or WebView SSE. Policy is pushed live via `window.EmberBridge.setDisplayPolicy(policyJson)` and persisted in `ember_prefs` (`display_policy`):
  - **Dim Mode (`mode: "dim"`):** Lowers `window.attributes.screenBrightness` to `dim_brightness` (`0.01..1.0`, default `0.15`), keeps the WebView running (no `webView.onPause()`), and renders `sleepOverlay` as a non-blocking touch-passthrough tint at `overlay_opacity` (`0.0..1.0`, default `0.0` / hidden `View.GONE`).
  - **Sleep Mode (`mode: "sleep"`):** Lowers brightness to `0.01f`, displays the opaque touch-to-wake `sleepOverlay` (`overlay_opacity` default `1.0`), and pauses the WebView until woken.
  - **Ambient Light Sensor (`AmbientLightMonitor`):** Uses Android `Sensor.TYPE_LIGHT` (on-change, zero extra permissions) with hysteresis (`dark_lux < bright_lux`) and continuous dwell debouncing (`debounce_seconds`) to prevent strobing on coarse stepped light sensors (e.g., 10 vs 160 lux flicker within 200 ms). Falls back to `Camera2` luma (`MotionLumaMonitor`, `160x120` Y-plane) only when `ambient_light.enabled` is true and no hardware `TYPE_LIGHT` sensor is present.
  - **Night Schedule & Legacy Extras:** Optional `night_schedule` (`{ "start": "HH:MM", "end": "HH:MM" }`, disabled when empty or `start == end`) is evaluated every 60 seconds (`NIGHT_CHECK_INTERVAL_MS = 60_000L`). Legacy `night_start` / `night_end` intent extras and `setNightSchedule(start, end)` remain supported for backward compatibility.
- **Guarded JavaScript Hardware Bridge & OTA Installer:** Exposes `window.EmberBridge` for display policy (`setDisplayPolicy(policyJson)`), sleep (`sleep()`), wake (`wake()`), brightness adjustments (`setBrightness(level)`), night schedule updates (`setNightSchedule(start, end)`), and silent over-the-air APK upgrades (`installOta(apkUrl)`). All methods are origin-guarded:
  - **Configurable Origin Allowlist:** Auto-trusts the origin of the configured `start_url` (e.g., `https://hearth.local` or `http://kiosk.local:8080`). External users can configure additional trusted origins via `bridge_origins` intent extras or `--bridge-origins` CLI flags without modifying code.
  - **OTA Enablement Guard:** Over-the-air APK installation is toggled via `ota_enabled` intent extra / CLI flag (default `true`). Untrusted domains or non-APK payloads are rejected. Switching APK signing keys (including between ephemeral CI debug keystores or from debug to a release keystore) breaks in-place Android OTA upgrades and requires uninstalling and reinstalling the app; configure `EMBER_KEYSTORE_B64` (plus password/alias secrets) in GitHub Actions to produce consistent release-signed OTA builds.
  - **Mixed Content Security:** Web mixed content mode is controlled via `allow_mixed_content` intent extra / CLI flag (defaults to strict `MIXED_CONTENT_NEVER_ALLOW` unless explicitly enabled).
- **Native Home Launcher & Boot Receiver:** Declares `CATEGORY_HOME` and `BOOT_COMPLETED` intent filters so the display boots straight into **HEARTH** after power outages without manual interaction.
- **On-Device Sherpa-ONNX Voice Runtime:** Captures 16 kHz mono PCM16 audio via `AudioRecord` (configurable source order defaulting to `VOICE_RECOGNITION` with fallback to `VOICE_COMMUNICATION`, plus optional `AcousticEchoCanceler`), runs single-thread INT8 Zipformer keyword spotting (`KeywordSpotter`) and Silero VAD (`silero_vad.onnx`, 0.5 threshold) locally, wakes the display on wake-word detection, streams utterances (`POST /api/voice/interact`), lifecycle states (`POST /api/voice/state`), and 10 s heartbeats (`POST /api/voice/heartbeat`) to **mirrormere-core** over `HttpURLConnection`, and plays streamed s16le PCM TTS replies through `AudioTrack`. Keeps listening during soft backlight sleep while pausing/releasing cleanly across activity `onPause`/`onDestroy`.
  - **Voice Intent Extras (persisted in `ember_prefs`):** `voice_enabled` (`--ez` boolean, default `true`), `voice_node_id` (`--es` string, derived from `start_url` `?node=` or `"ember"`), `voice_hub_url` (`--es` string, derived from `start_url` origin), `voice_keywords_b64` (`--es` Base64-encoded UTF-8 `keywords.txt` so SentencePiece tokens survive ADB shell quoting), `voice_keywords_score` (`--ef` float, default `1.5`), `voice_keywords_threshold` (`--ef` float, default `0.25`), and `voice_audio_source` (`--es` string, default `"auto"`; accepts case-insensitive `auto`, `voice_recognition`, `unprocessed`, `mic`, `camcorder`, and `voice_communication`). The score and threshold extras are read with `getFloatExtra` (so `--es` string values are silently ignored); valid finite positive values persist in `ember_prefs`, and invalid or non-positive values are ignored—returning to a default requires passing the default value explicitly via `--ef`. Valid `voice_audio_source` values persist in `ember_prefs` until another valid value (such as `auto`) is passed explicitly; invalid or blank values are ignored and fall back to the saved value or default `VOICE_RECOGNITION` → `VOICE_COMMUNICATION` order.
  - **Default Generic Keywords:** Tracked `app/src/main/assets/sherpa/keywords.txt` contains generic wake phrases only; model binaries and the Sherpa-ONNX AAR are downloaded at build time into gitignored paths.
- **Persistent Quad-Mic Voice Bridge:** Pre-grants and bridges WebView `onPermissionRequest` (`RESOURCE_AUDIO_CAPTURE` / `RESOURCE_VIDEO_CAPTURE`) so HEARTH voice interactions work without recurring browser popups.

## Quickstart & Deployment

```bash
# Run local manifest, config, and motion-algorithm verification
pytest tests/test_ember.py

# Deploy the latest CI-built APK to a connected Android frame over ADB
python3 tools/ember_deploy.py --device 198.51.100.10:5555 --url "https://hearth.local/display?hide_cursor=true"

# Deploy with custom start URL, extra bridge/OTA origins, and OTA enabled
python3 tools/ember_deploy.py \
  --device 198.51.100.10:5555 \
  --url "https://frame.example.com:8080/dashboard" \
  --bridge-origins "https://updates.example.com" \
  --ota-enabled \
  --no-allow-mixed-content

# Configure start_url, voice extras, bridge_origins, ota_enabled, allow_mixed_content, and quiet hours via ADB intent extras:
adb shell am start -n ventures.brock.ember/.MainActivity \
  --es start_url "https://frame.example.com:8080/dashboard?node=kitchen" \
  --ez voice_enabled true \
  --es voice_node_id "kitchen" \
  --es voice_hub_url "https://frame.example.com:8080" \
  --es voice_keywords_b64 "<base64-utf8-keywords-txt>" \
  --ef voice_keywords_score 1.5 \
  --ef voice_keywords_threshold 0.25 \
  --es voice_audio_source "auto" \
  --es bridge_origins "https://updates.example.com" \
  --ez ota_enabled true \
  --ez allow_mixed_content false \
  --es night_start "23:00" \
  --es night_end "07:00"
```

### `setDisplayPolicy(policyJson)` Contract

```json
{
  "mode": "dim",
  "dim_brightness": 0.15,
  "overlay_opacity": 0.0,
  "idle_timeout_seconds": 0,
  "night_schedule": { "start": "23:00", "end": "07:00" },
  "ambient_light": {
    "enabled": true,
    "dark_lux": 15.0,
    "bright_lux": 50.0,
    "debounce_seconds": 5
  }
}
```

### Hands-Off ADB Disconnect & Operational Safety
- **Immediate Post-Deploy Disconnect:** `tools/ember_deploy.py` executes `disconnect_device` (`adb disconnect <device>`) immediately after APK installation, permission grants, and kiosk launch. This guarantees that wireless ADB sessions never remain attached to the frame.
- **Zero Legacy TCP/IP Mode Switching:** Never executes `adb tcpip 5555` or forces socket re-binds that destabilize Rockchip Android 16 network stacks.
- **Zero Power-Service Polling:** Eliminates all recurring ADB shell battery/power service queries in favor of autonomous on-device schedule management in `MainActivity`.
