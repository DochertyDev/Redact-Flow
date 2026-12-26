# Where text goes in RedactFlow

Use invented text throughout. The table describes the source in this checkout. The checks are verification steps for a build. The historical trace below covers an earlier revision.

## Trust boundary checklist

| Surface | Current behavior and limits | Synthetic check |
| --- | --- | --- |
| Setup and processing | Installation, model downloads and builds may need a connection. Electron loads bundled UI files and normally calls a loopback API. Browser mode defaults to localhost but accepts `VITE_BACKEND_URL`. Compose publishes ports beyond loopback by default ([#22](https://github.com/DochertyDev/Redact-Flow/issues/22)). | Check the actual API destination and listening interfaces for each build. Repeat the offline check below. |
| Import | The UI reads one plain `.txt` file (up to 5 MiB) or accepts pasted text. Both inputs and the Sanitize API allow up to 1,000,000 Unicode code points. It keeps source and filename in state. Pasting supplies `original_text.txt`. These limits do not guarantee analysis will finish. | Select then Remove a file. Paste then Clear text. Check that proceeding is disabled and no analysis ran. Reimport and confirm Sanitize sends text without the filename. |
| Detection | Detection uses English. It can miss identifiers and flag harmless numbers. A successful scan with zero findings returns unchanged text. If the analyzer raises an exception, Sanitize returns a generic HTTP 500 before creating a map. | Compare positive and negative fixtures per type ([#18](https://github.com/DochertyDev/Redact-Flow/issues/18)). Test short, long and boundary inputs. Compare forced failure with genuine zero findings. Require failure to block both exports and preserve input ([#12](https://github.com/DochertyDev/Redact-Flow/issues/12)). |
| Review and map | FastAPI keeps source, original values, token mappings and occurrence spans in process memory. The UI receives proposed text, map ID, values, offsets, types and scores. Manual addition sends selected text, offsets, label and map ID. Revert sends token and ID and may expose the value again. | Compare spans with the original. Cancel a selection and check for no request or text change. Add then revert a mark and recheck every occurrence and the outgoing text. |
| Diagnostics | The review panel no longer prints documents or API responses to the console. The backend logs counts and timing. Packaged startup no longer creates `startup.log`. It attempts to remove only a recognized legacy log beside the backend executable. Other copies may remain. | Use unique synthetic markers on success and failure. Check console, logs, disk and error responses for them. Treat any retained content as sensitive ([#10](https://github.com/DochertyDev/Redact-Flow/issues/10)). |
| Outgoing text | Copy writes the redacted string. Download suggests `sanitized_<source filename>`. Both can reveal missed text, context and links between repeated tokens. No provider call is part of these controls. | Compare clipboard and file contents with the reviewed text and inspect the filename. Check for unexpected requests. Simulate a reply locally. |
| Restore | The UI reads the reply and sends text and map ID. The backend replaces matching strings. Altered or missing tokens may fail to restore and misplaced tokens may reveal values in the wrong context. Changing or clearing the reply or retrying restoration clears the previous preview and disables its exports. Run **Detokenize** again with the intended reply and verify the preview before copying or downloading. | Compare an intact round trip with an edited reply. Inspect the sensitive preview, clipboard and `detokenized_<source filename>` download. Verify that changing or clearing the reply disables both exports until restoration succeeds again. |
| Reset and expiry | Returning to upload, replacing or clearing the document, starting over or abandoning a failed review clears derived UI state and requests deletion of the old map. A late scan with a known map ID also triggers cleanup. Deletion is best effort. A warning indicates unconfirmed deletion. Lost responses or closing the app can leave maps until expiry. This does not securely erase memory, downloads or clipboard contents. Default TTL is 3,600 seconds. Manual addition and revert reset the clock. Reading does not. Expired maps are rejected on lookup and periodically cleaned up. When the UI receives a missing-map response it clears results and returns to the original for a new scan. A new map cannot reliably restore an old reply. | Check that restoration fails after confirmed deletion. Disconnect the backend and verify the warning on reset. Use a short test TTL, restore before and after expiry and check existing previews and files. |
| Quit | Closing a browser tab can lose the map ID while a separate backend keeps running. Electron requests backend termination on last window close and quit. Backend restart loses the map. No secure memory erasure is guaranteed. | Check process exit, relaunch and confirm the previous ID cannot restore. Check which files and logs remain. |

**Outside app control.** Keyboards, extensions, clipboard history or sync, downloads, OS storage and backups may retain text or names. A provider you choose can retain or process whatever you send. Map expiry cannot recall those copies.

## Offline acceptance check for an installed build

After setup, cold-start with external access blocked and loopback available. Observe attempted connections from the app and child processes through import, cancel, review, both exports, restore, failure, expiry and quit. Require no automatic off-device transmission, telemetry, remote assets, model downloads or cloud fallback. Repeat with the model unavailable and require a clear failure. Record build, platform, listeners and results before claiming offline operation. A hosted preview depends on its host for delivery and may use a remote backend. It can demonstrate the workflow with synthetic data only.

## Historical synthetic trace on `f55b035`

Before the diagnostics changes, Playwright drove the Vite UI in Chromium. Requests went to the FastAPI routes through an in-process test client with fixed detector spans. The app's token generation, map service and restoration ran. This did not test live detection, transport, clipboard, the Windows package, process exit or network isolation.

- Removed and reselected `case29.txt` containing `Pilot Zed and Zed`. Remove sent no API request. After Sanitize, cancelling a manual selection sent no additional request.
- Downloaded `sanitized_case29.txt` containing `Pilot [PERSON_1] and [PERSON_1]`. Pasted that text as the reply. The contents of `detokenized_case29.txt` matched the source exactly.
- Start Over left the map in the backend. Moving its deadline into the past made the next restore return HTTP 404 and removed the entry. On this older revision, a simulated analyzer exception returned HTTP 200 with unchanged text and no findings. The current exception path is described under Detection.

## Proposed behavior and wording for [#29](https://github.com/DochertyDev/Redact-Flow/issues/29)

These prompts and checks still need UI integration and tests. Show first use before input and the relevant export message before either Copy or Download. Cancel must leave the review intact without writing a file or clipboard entry. Block incomplete analysis before offering redacted export.

**First use** — “Use synthetic English text for now. Older builds may have left original details in logs. Check that the backend runs on your device. Detection can miss details or flag harmless text. Review every line. Keep your original. Restoration needs the same session map, which normally expires after an hour and is lost on backend restart.”

**Redacted export** — “Check for missed details, identifying context and repeated placeholders that link mentions. Downloads include the source filename. Clipboard history and files may persist. Share only what your recipient or provider may see.”

**Restored export** — “This text may contain original sensitive values. If you changed the reply, run Detokenize again. Check the preview and filename. Copy or save only to a trusted destination.”

[Issue #21](https://github.com/DochertyDev/Redact-Flow/issues/21) proposes visible expiry, renewal on use, explicit clearing and optional passphrase-protected, authenticated map export and import. The current workflow provides no such recovery file. Losing the active map prevents automatic restoration from placeholders alone.
