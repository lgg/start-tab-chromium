# Voice dictation — v3.2.0 (Issue #316)

Voice is opt-in in the full and Google-enabled Start Tab profiles. Existing text search remains independent. The feature is available in [v3.2.0](https://github.com/lgg/start-tab-chromium/releases/tag/v3.2.0). Automated CI and release packaging passed; real microphone and local Whisper acceptance remain open.

## Enable and use

1. Open Options → General → Voice dictation. Enable it and save settings. The default engine is Chrome Web Speech, browser language, manual stop, ChatGPT review and no automatic action.
2. Open Start Tab and click the microphone next to a Search widget. Grant browser microphone permission only if you intend to dictate.
3. Speak, stop, review or edit the final transcript, then choose the action. Continue adds another recording to the editable transcript. Cancel discards it. Ordinary dashboard redraws cancel any active recording and retain already-final text in page memory; disabling, changing voice settings or closing the page clears it. An in-progress dispatch is never repeated on redraw.
4. To disable a specific Search widget, open its block settings and set voice to Disabled. Inherit uses the global preference. Engine, language, destination, mic visibility, shortcut, completion, silence, automatic action, navigation and fallback order can all be overridden independently. The master switch always takes precedence. Blocker-only editing hides these voice controls and preserves saved values.
5. Turn off the master switch and save to disable recording and automatic actions without discarding the configured preferences. Reset voice preferences in General; separately forget device credentials/endpoint authorization or revoke ChatGPT auto-send consent.

A visible mic or the optional Alt+Shift+V shortcut (within the focused Search widget) provides access. If the shortcut is off, the microphone remains visible to prevent locking yourself out. Voice capture is unavailable while editing the dashboard layout. Live interim text is shown only by native recognition. Batch engines show recording and processing states. Manual completion is the default; optional silence detection (1–15 seconds) stops recognition, and optional automatic action runs only after final text. Native silence timing is based on recognition activity; batch timing uses microphone signal level. Audio capture is bounded to two minutes and 25 MB; network transcription has a 60-second timeout.

### Provider matrix

| Engine | Setup | Audio processing | Interim | Language |
| --- | --- | --- | --- | --- |
| Chrome Web Speech | Browser microphone permission, no key | Browser speech service; may send audio to Google | Yes | Browser language or explicit BCP 47 tag |
| Local Whisper | Authorized loopback whisper.cpp server or compatible local API | Your local server | No | Automatic or explicit language |
| OpenAI-compatible | Authorized HTTPS transcription endpoint, model, optional key | Remote service | No | Automatic or explicit language |
| Groq preset | Same compatible adapter with Groq endpoint/model, own key | Remote service | No | Automatic or explicit language |

Availability detection is not proof of recognition. Use Check configuration in Options to validate the selected API, local setup and endpoint authorization without microphone capture or network requests. Then use the test recording after saving preferences to check actual service behavior. Native support differs across Chrome, Chromium derivatives, OS, enterprise policies and internet availability. Explicit language tags such as ru-RU and en-US are accepted; native uses the browser language instead of unsupported automatic detection. Batch providers use the primary language subtag.

OpenAI and Groq use a reusable multipart audio transcription adapter, not chat completion APIs. Remote providers may charge per request; consult their own account, model, limits and pricing information. OpenAI-compatible custom servers must implement the documented multipart request and JSON text response. Other proprietary APIs (Deepgram streaming, Azure Speech, Google Cloud Speech) need different authentication and/or transport; no unsupported adapter is exposed. Groq and paid endpoints are compatible candidates, not claimed live-tested in this branch.

Optional in-browser Whisper would require a separately vetted and packaged WASM/WebGPU runtime, MV3 CSP review, model distribution/cache, memory and hardware benchmarks, and real browser acceptance. This branch does not bundle inference or models and does not claim browser-local inference. The alternative is a localhost server; no additional server or model is required for native dictation.

## Local Whisper on Windows

Use a trusted whisper.cpp build from [upstream releases](https://github.com/ggml-org/whisper.cpp/releases). Select a Windows build with whisper-server.exe and a multilingual model, for example ggml-base.bin (not base.en for Russian). See the [server documentation](https://github.com/ggml-org/whisper.cpp/tree/master/examples/server) for supported formats/build flags. Install FFmpeg from a trusted source and make ffmpeg.exe available on PATH if using the server's conversion option for MediaRecorder WebM/Opus.

From the extracted whisper.cpp folder in PowerShell, with the model in models:

```powershell
.\whisper-server.exe -m .\models\ggml-base.bin --host 127.0.0.1 --port 8081 --convert
```

Choose an unused port. Do not bind to all interfaces. 8081 is an example, not a required port. The available browser host already had a different service at 8080 during development; do not send recordings to an unknown service.

Use a non-sensitive local speech sample to verify the server directly:

```powershell
curl.exe -F "file=@sample.wav" -F "language=ru" -F "response_format=json" http://127.0.0.1:8081/inference
```

Expect a JSON response with nonempty text. Confirm the selected build accepts the browser's negotiated WebM/Opus, Ogg or MP4 audio (conversion support depends on the build and FFmpeg). Linux/macOS users can build whisper.cpp and run whisper-server with the same arguments; paths and executable names differ.

In Start Tab Options choose Local Whisper, save global settings, then under device provider setup choose whisper.cpp protocol, enter the exact URL http://127.0.0.1:8081/inference and authorize it. Model is loaded by the server, not by the extension. For a compatible local API use OpenAI protocol, the server's full /v1/audio/transcriptions endpoint and model name, and optional bearer key if the server requires it. Test with a short recording. No recordings should leave the loopback server unless that server itself has been configured to forward requests. Local service setup and physical microphone acceptance remain to be verified against a real running Whisper instance.

## Remote compatible setup

Use your own authorized API credentials. OpenAI example endpoint: https://api.openai.com/v1/audio/transcriptions; model whisper-1 or another supported transcription model. See [OpenAI speech-to-text](https://platform.openai.com/docs/guides/speech-to-text). Groq preset: https://api.groq.com/openai/v1/audio/transcriptions, whisper-large-v3-turbo; see [Groq speech-to-text](https://console.groq.com/docs/speech-to-text). Set the endpoint, model and optional key in the device editor and explicitly save/authorize. A successful authorization does not imply the server is reachable or credentials are valid. Test separately. No background health/transcription requests are made on page load.

Fallback order is opt-in and empty by default. After a provider error, the widget displays the next configured provider and reason. Retry starts a fresh recording, not an automatic resend of the previous audio; remote/browser-service fallback requires explicit confirmation. No fallback changes the selected destination. A cancelled recording is not forwarded.

## Destinations and privacy

- **Search:** uses the Search widget's configured provider template and navigation preference.
- **ChatGPT review (default):** copies final text and opens the clean ChatGPT site; paste and edit before sending yourself. If clipboard access fails, the text remains available for manual copying. Never uses the q parameter.
- **ChatGPT auto-send:** separately authorize the optional scripting permission in Options. Opens one new intended tab with encoded final text in q, observes only the expected user message, and never presses Send or retries automatically. Long queries or absent authorization fall back to review. If login, a block, or site changes prevent confirmation, inspect the opened tab manually. Unconfirmed does not mean unsent. This is website navigation, not an API integration. No bypass of the blocker.
- **Copy:** copies the final text only.

Real browser probe on 2026-12-13: opening chatgpt.com/?q= with the harmless test phrase "Reply with OK for Start Tab dictation QA." initially populated the composer, then submitted it automatically in a new conversation and returned OK. The exact user message and assistant reply were observed. No Send button was clicked. Thus q is unsafe for review; the clipboard + blank URL path avoids it. Actual extension dispatch and signed-in/account-specific behavior still require acceptance testing.

A query URL may appear in browser history, network logs or synced browser history; clipboard contents can be visible to other applications. Review avoids a prompt in the URL but still uses the clipboard. Remote transcription sends audio to the chosen service and is subject to that service's retention policy. The browser native service may use Google. Device-local keys are not encrypted by Start Tab beyond browser/OS storage safeguards; never paste credentials in backups, issues or logs. Audio and transcripts are kept in page/session memory only and are not intentionally written to extension storage, analytics or logs.

## Architecture and verification

Portable settings are optional additions to existing Start Page schema 4 and per-Search-widget configuration. Missing voice fields preserve legacy behavior. Backup/sync use the existing settings serialization; device provider keys and auto-send consent use separate local storage keys outside the backup allowlist. On other devices configure endpoint authorization and credentials again. Existing mandatory host access for the blocker is not expanded; explicit exact endpoint approval is required in addition to browser permission, and only HTTP(S) loopback is accepted for local or HTTPS for remote. No URL userinfo, query or fragment; no redirects; credentials bound to exact endpoint. Optional scripting is for ChatGPT observation and is omitted from blocker-only.

The adapter contract and transport are in src/lib/voice-providers.ts; native recognition in voice-native.ts; batch microphone capture in voice-batch-capture.ts; portable/device settings in voice-settings.ts and voice-device-settings.ts; UI and routing in src/newtab/voice-widget.ts and voice-destinations.ts. Device testing and configuration live in src/options/voice-options.ts. The feature does not use remotely hosted executable code.

Acceptance: run the existing local npm test, typecheck, coverage and all build profiles on the exact branch. Run real new-tab mic permission/grant/deny, native and localhost transcription, cancellation, all destinations, permission removal, disabled equivalence, multi-widget and restore/sync checks. Validate no audio or secret in backups and blocker-only does not expose voice. Keep the existing coverage gates (100% executable lines/statements/functions, ≥99.2% branches). Do not mark Issue #316 complete until the remaining live acceptance checks pass. The published v3.2.0 has passed the approved runner CI and release packaging; publication does not establish real microphone or Whisper acceptance.

## Быстрый старт

Настройки → General → голосовая диктовка → включить и сохранить. По умолчанию используется Web Speech, ключ не требуется, язык берётся из браузера. Нажмите микрофон у поиска, остановите запись, проверьте текст. Режим ChatGPT Review копирует текст и открывает чистый чат: вставьте его вручную. Автоотправка отдельно разрешается и может оставить запрос в истории браузера. Для локального Whisper запустите whisper-server на свободном loopback-порту по инструкции выше, сохраните точный адрес в настройках устройства и выполните тест записи. Выключение общего переключателя отключает диктовку; забыть адрес/ключ и отозвать разрешение автоотправки можно отдельно.

### Historical development verification checkpoint (before CI)

On 2026-12-13, four isolated Node.js 22 fixture suites passed: provider transport and endpoint security, settings normalization, native/batch capture lifecycle, and device authorization. The copied TypeScript source and fixture Git blob hashes were compared against the branch (device fixture hash verified separately). Strict TypeScript compilation of the four core non-Chrome modules also passed. These tests use mock recognition, capture, network or browser storage, and are not the complete project test/coverage run. Full checkout was unavailable in the local execution sandbox (GitHub DNS resolution failed); GitHub connector editing remained available. No intermediate remote CI was launched. Actual extension microphone testing, a genuine Whisper server, UI/backup/build regression, full project typecheck and coverage, and final CI are still pending. The 3.2.0 metadata is staged only on the feature branch; master and the published release remain 3.1.1.

### Historical integration checkpoint (second pass, before CI, 2026-12-13)

- Fixed recorder stop/deadline races, stale Options capture after settings/permission changes, pagehide and render cleanup, independent fallback arrays, final transcript retention across ordinary rerenders, and at-most-once ChatGPT observation. Completed per-widget inheritance/overrides, explicit non-recording configuration checks, and blocker-only editing parity.
- Seven isolated Node 22 fixture suites passed (provider, settings, device, capture, capture boundaries, destination routing, dispatch boundaries). The copied source/fixture blob hashes were checked against this branch. Raw V8 instrumentation of six isolated transpiled voice modules exercised 81/81 functions; this is NOT the full source-mapped c8 coverage gate. The four core non-Chrome modules passed strict TypeScript compilation. Destination fixtures used the verbatim search URL helper implementations; full-project dependency integration remains unverified.
- A real loopback HTTP transport check sent exactly one synthetic WAV multipart request (Russian language, no authorization header) to a controlled test server. Its response was a mock, not Whisper transcription. The available browser host's ports 8080 and 8081 did not expose a verified Whisper server. Select a genuinely unused port; do not send audio to unrelated services.
- Added and registered a dedicated jsdom integration suite for widget/Options lifecycle, settings, backup privacy, provider fallback, blocker-only editing and destination observation. Its execution, full project typecheck/build/test and full coverage remain pending: GitHub DNS and source archive access failed in the local sandbox, and jsdom/esbuild/c8/Chrome typings were unavailable. The local Chromium policy blocked extension/loopback acceptance; no policy bypass was attempted.
- English/Russian merged message catalogs contain the same 90 voice-related keys. Package and manifest version are both 3.2.0 on this branch. No intermediate remote CI, merge or publication. The release gate is unchanged: full local suite and actual Chromium microphone and Whisper acceptance before the final approved runner CI. No claim of complete acceptance or released 3.2.0.

### Final automated release checkpoint (2026-12-13)

- [PR #317](https://github.com/lgg/start-tab-chromium/pull/317) merged to master at `bf9c9555697b061f438990eaf61059e917937c77` after [CI 49105690774](https://github.com/lgg/start-tab-chromium/actions/runs/49105690774) passed all 110 steps on head `de96cc1cc50606481acfdc88e4a2880eda9e9884`.
- Full executable coverage: 15,725/15,725 lines and statements (100%), 1,119/1,119 functions (100%), 7,652/7,707 branches (99.28%). Typecheck, integration fixtures and all three build profiles passed. No coverage thresholds were relaxed.
- [Release workflow 49106091804](https://github.com/lgg/start-tab-chromium/actions/runs/49106091804) passed; tag v3.2.0 points to the merge commit. Full and blocker-only ZIPs and SHA256SUMS.txt are uploaded. Archive integrity and manifest version were checked in the release workflow.
- Still required: install the released full extension on a permitted Chromium profile, verify native microphone recognition, run a genuine local Whisper server on an unused loopback port and verify transcription of actual speech; exercise actual extension destinations and disable/cancel. No real paid provider was tested. #316 remains open until live acceptance. The historical checkpoints above describe earlier states, not the current release status.
