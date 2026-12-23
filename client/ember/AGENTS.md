# AGENTS.md — EMBER (**E**mbedded **M**irrormere **B**rowser & **E**dge **R**untime)

## Overview
Native Android kiosk wrapper (`ventures.brock.ember`) and ADB deployment controller for **HEARTH** (`azylman/mirrormere`) wall frames.

## Verification & Build Commands
```bash
ruff check tools/ tests/ && pytest tests/test_ember.py && git status -s
```

## Module Map
- `app/src/main/AndroidManifest.xml` — Android manifest declaring `HOME` launcher category, `BOOT_COMPLETED` receiver, and camera/audio/network permissions (never `CHANGE_WIFI_STATE`).
- `app/src/main/java/ventures/brock/ember/MainActivity.kt` — Immersive fullscreen `WebView` host, screen-brightness sleep/wake controller, `VoiceEarEngine` lifecycle integration, and runtime URL/voice configuration via intent extras / `SharedPreferences`.
- `app/src/main/java/ventures/brock/ember/VoiceConfig.kt` — Frozen voice intent extra and `SharedPreferences` contract (`voice_enabled`, `voice_node_id`, `voice_hub_url`, `voice_keywords_b64`, `--ef` float extras `voice_keywords_score` default `1.5` and `voice_keywords_threshold` default `0.25` where valid positive finite floats persist and invalid/non-positive values are ignored, and `--es` string extra `voice_audio_source` default `"auto"` accepting case-insensitive `auto`, `voice_recognition`, `unprocessed`, `mic`, `camcorder`, and `voice_communication` where valid values persist until overridden such as with `auto` and invalid/blank values are ignored and fall back to saved or default order), `start_url` derivation, and Base64 UTF-8 `keywords.txt` decoding.
- `app/src/main/java/ventures/brock/ember/WavEncoder.kt` — Pure-Kotlin 16 kHz 16-bit mono little-endian RIFF/WAV encoder.
- `app/src/main/java/ventures/brock/ember/VoiceHubClient.kt` — Zero-dependency `HttpURLConnection` client for `POST /api/voice/state`, `POST /api/voice/heartbeat`, and `POST /api/voice/interact` multipart upload + SSE streaming.
- `app/src/main/java/ventures/brock/ember/VoiceAudioPlayer.kt` — Lazy-initialized streaming s16le PCM `AudioTrack` player (`USAGE_ASSISTANT`, `CONTENT_TYPE_SPEECH`) with clean draining and release.
- `app/src/main/java/ventures/brock/ember/VoiceEarEngine.kt` — Pure-Kotlin `VoiceTurnStateMachine` (pre-roll, 400 ms trailing silence cutoff, 10 s cap, 3 s false-wake abort, 2.5 s post-playback cooldown, RMS dBFS helper) and native `AudioRecord` (configurable source order defaulting to `VOICE_RECOGNITION` primary, `VOICE_COMMUNICATION` fallback) + Sherpa-ONNX `KeywordSpotter` / Silero `Vad` runtime (`numThreads = 1`) with dedicated 10 s heartbeat executor.
- `app/src/main/assets/sherpa/keywords.txt` — Tracked generic default wake phrases (model `.onnx` files, `tokens.txt`, and `app/libs/*.aar` are gitignored and fetched by Gradle `preBuild`).
- `app/src/main/java/ventures/brock/ember/MotionLumaMonitor.kt` — `Camera2` YUV_420_888 Y-plane motion and ambient luminance analyzer.
- `app/src/main/java/ventures/brock/ember/BootReceiver.kt` — Auto-launches `MainActivity` on `ACTION_BOOT_COMPLETED`.
- `app/src/test/java/ventures/brock/ember/VoiceEarEngineTest.kt` — JVM JUnit 4 tests for `VoiceTurnStateMachine` timing/VAD/cooldown transitions and `VoiceAudioPlayer` pure helpers.
- `app/src/test/java/ventures/brock/ember/VoiceHubClientTest.kt` — JVM JUnit 4 tests for `VoiceConfig`, `WavEncoder`, and `VoiceHubClient`.
- `app/src/test/java/ventures/brock/ember/MainActivityTest.kt` — JVM JUnit 4 tests for `MainActivity` schedule, security, voice lifecycle/config guards, and `MotionLumaMonitor` math.
- `.github/workflows/ci.yml` — GitHub Actions workflow compiling the debug/release APK via Android SDK on `ubuntu-latest` and running `pytest`.
- `tools/ember_deploy.py` — CLI utility to fetch the built APK artifact, install via ADB, configure the start URL, and verify package state.
- `tests/test_ember.py` — Unit test suite validating manifest permissions (strict ban on Wi-Fi state mutation permissions), motion/luma math, and ADB deployment commands.

## Architectural Invariants
1. **Zero Wi-Fi Stack Mutation:** EMBER must NEVER request or invoke `CHANGE_WIFI_STATE`, `ACCESS_FINE_LOCATION` Wi-Fi scans, or `WifiManager` lock mutations that destabilize Rockchip Android 16 Wi-Fi drivers.
2. **Soft Backlight Sleep over Device Doze:** Night/idle sleep must dim `window.attributes.screenBrightness` to `0.01f` and display a black overlay while keeping `FLAG_KEEP_SCREEN_ON` active so the OS never kills Wi-Fi or WebView SSE connections.
3. **Zero Hardcoded Private IPs:** Default fallback URL in source code must use a generic placeholder (`https://hearth.local/display?hide_cursor=true`); custom LAN URLs are injected at runtime via ADB intent extras (`--es start_url ...`) and persisted in `SharedPreferences`.
4. **Zero Committed Model Binaries or Personal Keywords:** Sherpa-ONNX AARs, `.onnx` models, and `tokens.txt` are gitignored and downloaded at build time; runtime custom wake words are injected via `--es voice_keywords_b64 ...`.
