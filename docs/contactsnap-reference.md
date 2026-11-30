# ContactSnap — Functionality & Edge-Case Reference

> Scope: describes the app as implemented in this repository (commit `7295a28`).
> Sources of truth: `index.html` (all UI + client logic), `netlify/functions/scan.js` (the only backend), `netlify.toml`, `package.json`.
> There is no build step, no test suite, and no client-side router. This document is the behavioural spec; when code and document disagree, the code wins.

---

## 1. What ContactSnap is

A single-page, install-free tool that turns a photo of a business card (or a web page URL) into an editable contact and a downloadable `.vcf` vCard.

- **Inputs:** 1–5 photos (camera or gallery) or one `http(s)` URL.
- **Processing:** browser downscales photos → Netlify Function → Google Gemini (`gemini-3.1-flash-lite` by default) → JSON contact fields.
- **Outputs:** editable result modal, `.vcf` download, Web Share text, and (optionally) a donation prompt.
- **Limits:** 50 successful scans per client IP per UTC day, enforced with Netlify Blobs.
- **Accounts:** none. No login, no server-side contact storage, no database of extracted contacts.

### Component map

| Component | File | Responsibility |
|---|---|---|
| Marketing page + scanner UI | `index.html` | Header/nav, hero scanner, How it works, Features, Donate, footer, all modals |
| Client logic (inline `<script>`) | `index.html` | Input handling, compression, camera, progress, result editing, vCard, share, donation, GA4 |
| Scan API | `netlify/functions/scan.js` | Validation, URL fetch guard, quota, Gemini call, normalisation |
| Function wiring | `netlify.toml` | `[functions] directory = "netlify/functions"` |
| Dependencies | `package.json` | Only `@netlify/blobs` (`^8.1.0`) |
| Env template | `.env.example` | `GEMINI_API_KEY` |
| PWA metadata | `site.webmanifest`, favicon set, `sitemap.xml` | Install icon, theme colour, search listing |

---

## 2. End-to-end flows

### 2.1 Photo scan (gallery)

1. User picks files via **Upload from gallery** (`#galleryInput`, `multiple`).
2. `handleImageUpload()` resets the input value, fires `photos_added`, and calls `addSelectedFiles()`.
3. `addSelectedFiles()` filters to `image/*`, rejects files > 25 MB, caps the selection at 5, appends `{ file, previewUrl }` to `selectedPhotos`, and renders thumbnails.
4. **Scan N photos** (`scanSelectedImages()`):
   - Shows `#loadingOverlay`, stage **Prepare**.
   - `compressPhoto()` decodes each image, scales the long edge to ≤ 1600 px, paints it on a white canvas, and exports JPEG at quality 0.8 (base64 only).
   - Aborts locally if the combined base64 length exceeds 5,000,000 characters.
   - `POST /.netlify/functions/scan` with `{ images: [{ imageBase64, mimeType: "image/jpeg" }] }`.
   - Progress stages: Prepare 4→35 %, Upload 38→72 %, Extract 76→94 %; jumps to 100 % when the response arrives (+350 ms pause).
5. `handleScanResponse()`:
   - 429 / `limitReached` → daily-limit error, badge forced to 50.
   - Other non-2xx or `error` → "Scan Failed" with the server message.
   - `found !== true` or no name **and** no phone **and** no email → "No Contact Information Found".
   - Success → updates count/badge, stores `showDonationPrompt`, fires `scan_completed`, opens the result modal.
6. On success only, `clearSelectedFiles()` empties the selection. On any failure the photos stay selected for a retry.

### 2.2 Camera scan

1. **Scan** button calls `openCamera()`.
2. If `navigator.mediaDevices.getUserMedia` is missing (e.g. plain-HTTP LAN URL) → native `<input capture multiple>` (`#cameraInput`) is opened instead.
3. Otherwise `getUserMedia({ video: { facingMode: { ideal } }, audio: false })` starts, `#cameraModal` opens, and a `history.pushState` entry is added so the phone back button closes the camera instead of leaving the site.
4. Each shutter press draws the current video frame to a canvas, encodes JPEG 0.92, and appends it through `addSelectedFiles()` (same 5-photo / 25 MB rules).
5. **Done**, **×**, **Escape**, hardware back, or tab hidden (`visibilitychange`) closes the modal, stops all tracks, and removes the history entry when appropriate.
6. The scan itself is identical to 2.1 — the user closes the camera, then taps **Scan N photos**.

### 2.3 URL scan

1. Input is trimmed. Empty → "Enter a Link".
2. Missing scheme → `https://` is prefixed. Client-side check: `new URL(url)` must succeed and the hostname must contain a dot.
3. `POST /.netlify/functions/scan` with `{ url }`; overlay shows "Checking link…".
4. Server validates, fetches (12 s timeout, redirects followed), re-checks the final host, requires an HTML/XML/text content type, caps the page at 2 MB, converts it to text, and sends the text + URL to Gemini.
5. Response handling is shared with photos. The URL field is cleared only on success.

### 2.4 Review, save, share

- Result modal fields: name, title, company, up to five mobiles, up to five emails, up to five websites, address, notes (prefilled with a promo note).
- Rows can be added/removed; empty rows are ignored on save; labels renumber (`Mobile 1`, `Mobile 2`, …).
- **Save to Phone** (handheld) / **Download Contact** (desktop) builds a vCard 3.0 and triggers a `.vcf` download.
- **Share Contact** is rendered only when `navigator.share` exists; it shares formatted plain text (not a vCard file).
- Closing the modal with **×** or saving the vCard can trigger a pending milestone donation prompt.

### 2.5 Donation

- Two copy variants: `direct` (Donate buttons) and `milestone` (every 5th successful scan, shown after the result modal closes or the vCard saves).
- Amount picker (₹20/40/60/100) rewrites the `upi://pay` link; an "I have already donated" action switches to a thank-you state without verifying payment.
- No payment gateway, no server record of donations, no gating of features.

---

## 3. Frontend function reference (`index.html`)

| Function | Purpose |
|---|---|
| `trackEvent(name, params)` | Safe `gtag()` wrapper; never throws |
| `initDemoAnimation()` | Starts the How-it-works CSS demo when 25 % visible |
| `isHandheldDevice()` | UA + iPadOS detection for the save-button label and `contact_saved.device` |
| `configureContactActions()` | Sets save label; hides Share when `navigator.share` is unavailable |
| `updateBadge(count)` | Writes `n / 50 today` to header + mobile badges |
| `showError(title, html)` | Fills and opens the error modal (message is injected as HTML) |
| `renderContactFields` / `addContactField` / `removeContactField` | Multi-value phone/email/website editor (max 5 each) |
| `showResultModal` / `handleCloseResultModal` | Populate result fields; close and maybe open milestone donation |
| `openDonationModal` / `selectAmount` / `confirmDonation` / `triggerHappyState` | Donation state machine |
| `handleImageUpload` / `addSelectedFiles` / `removeSelectedFile` / `clearSelectedFiles` / `renderPreview` / `renderCameraThumbs` | Photo selection and previews |
| `openCamera` / `startCameraStream` / `stopCameraStream` / `closeCamera` / `flipCamera` / `captureCameraPhoto` | In-app camera + history handling |
| `setProgress` / `setStage` / `startProgressCrawl` / `showLoading` / `hideLoading` | Simulated progress UI |
| `compressPhoto(file)` | Decode → scale ≤1600 px → white matte → JPEG 0.8 → base64 |
| `handleScanResponse(response, context)` | Single decision point for success/failure UI |
| `scanSelectedImages()` / `handleUrlCheck()` | The two scan entry points |
| `escapeVCardText` / `downloadVCard` / `buildContactShareText` / `shareContact` | Output generation |

### Client constants

| Constant | Value | Effect |
|---|---|---|
| `MAX_PHOTOS` | 5 | Selection and camera cap |
| `MAX_PHOTO_BYTES` | 25 MB | Per-file rejection threshold |
| `MAX_TOTAL_BASE64_CHARS` | 5,000,000 | ~3.75 MB binary; local "Photos Too Large" guard |
| `maxDimension` | 1600 px | Long-edge cap before upload |
| JPEG quality | 0.8 (scan), 0.92 (camera capture) | Size vs. legibility trade-off |
| `CONTACT_NOTE` | promo sentence with `http://contactsnapai.netlify.app/` | Prefilled Notes on every result |

---

## 4. Backend API contract

### 4.1 Endpoint

`POST /.netlify/functions/scan` — Web API signature (`export default async (req) => Response`), JSON in/out, no auth, no CORS headers (same-origin only).

**Request bodies**

```json
{ "images": [{ "imageBase64": "<base64, no data: prefix>", "mimeType": "image/jpeg" }] }
{ "url": "https://example.com/contact" }
```

Legacy single-image shape is also accepted (`{ "imageBase64", "mimeType" }`) and is appended to `images`. Sending both `images` and `url` processes both (photos plus page text), although the prompt then describes the source as a web page.

### 4.2 Successful response

```json
{
  "found": true,
  "name": "…", "title": "…", "company": "…", "address": "…",
  "phones": ["…"], "emails": ["…"], "websites": ["…"],
  "phone": "…", "email": "…", "website": "…",
  "count": 7,
  "showDonationPrompt": false
}
```

- `phones`/`emails`/`websites` are always arrays (max 5 each).
- `phone`/`email`/`website` mirror the first array value (or `""`) for older clients.
- `count` is the caller's successful-scan count for the UTC day.
- `showDonationPrompt` is `count > 0 && count % 5 === 0`.
- Unknown keys emitted by the model are passed through.

### 4.3 Status / error matrix

| Status | Condition | Body `error` |
|---|---|---|
| 200 | Handled scan (even `found: false`) | — |
| 400 | Body is not valid JSON | "Invalid request body. Send JSON with images or a url." |
| 400 | No usable image and no URL | "No image or URL provided." |
| 405 | Any method other than `POST` | "Method not allowed" |
| 422 | Invalid URL / non-http(s) scheme / blocked host / fetch failure / non-2xx page / redirect to private host / unsupported content type / page > 2 MB | Specific `UserError` message |
| 429 | Daily quota exhausted (`>= 50`) | "…maximum daily limit of 50 scans…" + `limitReached: true`, `count` |
| 500 | `GEMINI_API_KEY` missing | "Scanning is not configured on the server yet…" |
| 500 | Unexpected exception | "Failed to process scan. Please try again." |
| 502 | Gemini 400/401/403 | "The AI service rejected the request. Check that GEMINI_API_KEY is valid." |
| 502 | Other Gemini non-2xx (incl. 404 model missing) | "The AI service is unavailable right now…" |
| 502 | No candidate text (e.g. safety block) | "The AI service returned an empty response…" |
| 502 | Response is not valid JSON | "The AI service returned an unexpected response…" |
| 503 | Gemini 429 | "The AI service is busy right now…" |
| 504 | Gemini call aborted after 20 s | "The AI service took too long to respond…" |

### 4.4 URL fetch guard (`fetchPage`)

- **Scheme:** only `http:` / `https:`.
- **Blocked hostnames:** `localhost`, `*.localhost`, `*.local`, `*.internal`.
- **Blocked IPv6 prefixes (intended):** `::1`, `fe80:`, `fc*`, `fd*`.
- **Blocked IPv4 ranges:** `0/8`, `10/8`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`, `100.64/10`.
- **Redirects:** followed; the final `response.url` hostname is re-checked.
- **Timeout:** 12 s via `AbortController`.
- **Content type:** must match `text/html`, `application/xhtml+xml`, `text/plain`, or `application/xml`.
- **Size:** reject if `Content-Length > 2 MB`; otherwise read the whole body, then slice to 2 MB before conversion and 30,000 characters after.
- **Text conversion:** strips `<script>`, `<style>`, `<noscript>`; unwraps `mailto:`/`tel:` anchors; strips tags; decodes a handful of entities; collapses whitespace. Separately harvests up to 10 emails and 15 phone-like strings from the *raw* HTML and appends them as hints.

---

## 5. Extraction and normalisation rules

- **Prompt contract:** return only JSON with `found`, `name`, `title`, `company`, `phones[]`, `emails[]`, `websites[]`, `address`. Combine multiple images of the same person/card; if images show different people, return the most complete one. Never invent missing fields; `found: false` for non-contact material.
- **Gemini config:** `responseMimeType: application/json`, `temperature: 0.1`, `thinkingConfig.thinkingBudget: 0`, 20 s timeout. Model from `GEMINI_MODEL` or `gemini-3.1-flash-lite`.
- **Array preference:** if `phones`/`emails`/`websites` is a non-empty array it wins; otherwise the legacy singular key is used.
- **Splitting:** values are split on newlines, `;`, `|`, `,` (and whitespace for emails/websites; also `" / "` and `" or "` for phones).
- **Clean-up:** trim, strip leading bullets (`• * - – —`), drop empties, case-insensitive de-duplication, cap at 5 per field.
- **Singles mirrored:** `phone`/`email`/`website` become the first normalised value or `""`.
- **Address:** non-string values are coerced; arrays are joined with newlines.
- **Counting:** a scan counts only when `found` is truthy **and** at least one of `name`, `phones`, or `emails` is non-empty. Address/website-only results are free and are rejected by the UI anyway.

---

## 6. State, storage, and limits

| State | Where | Lifetime | Notes |
|---|---|---|---|
| `selectedPhotos` | In-memory array of `{ file, previewUrl }` | Until success, Clear all, or reload | Object URLs revoked on remove/clear, not on unload |
| `cameraStream` / `cameraFacing` / `cameraHistoryPushed` / `cameraBackSuppress` | In-memory | Page session | Guards camera back-button handling |
| `latestScanCount` | `localStorage["contactsnap_daily_count"]` | Persists indefinitely | Never reset by day; display only |
| `pendingDonationPrompt` | In-memory | Until consumed or reload | Can survive across scans |
| Scan quota | Netlify Blobs store `contactsnap-limits`, key `<UTC-date>_<client-IP>` | 50 per UTC day | Raw IP used as key; failures swallowed |
| Donations | Not stored | — | Fully trust-based |

**IP resolution order:** `x-nf-client-connection-ip` → first value of `x-forwarded-for` → literal `"unknown-ip"`.

---

## 7. Analytics (GA4)

- Measurement ID `G-TMCGV9ZZ07`; loads only on `contactsnapai.netlify.app` / `www.contactsnapai.netlify.app`, or any host with `?ga_debug=1` (DebugView).
- `trackEvent()` wraps `gtag` in a `typeof` check and try/catch, so an ad-blocked tag never breaks the app.
- **Never** sends names, emails, phones, companies, addresses, URLs, or image content.

| Event | Parameters |
|---|---|
| `nav_click` | `section` |
| `photos_added` | `source` (`camera`/`gallery`), `count` |
| `scan_started` | `method` (`camera`/`picker`) |
| `scan_submitted` | `source` (`photos`/`url`), `photo_count` |
| `scan_completed` | `source`, `photo_count`, `has_address`, `has_website`, `phone_count`, `email_count` |
| `scan_failed` | `source`, `reason` (`daily_limit`, `server_error`, `no_contact`, `empty_link`, `invalid_link`, `network`, `payload_too_large`, `decode_failed`) |
| `contact_saved` | `device`, `has_address`, `has_notes`, `has_email`, `has_phone` |
| `contact_shared` | `method: "web_share"` |
| `donate_modal_opened` | `mode` (`direct`/`milestone`) |
| `donate_clicked` | `method` (`UPI`/`card`), `amount`, `mode` |
| `donate_confirmed` | `amount`, `mode` |

---

## 8. Edge cases

Each row is a concrete scenario and the behaviour the current code produces. Severity: **High** = security/cost/data-loss, **Med** = user-visible breakage or wrong data, **Low** = minor/misleading, **Info** = expected behaviour.

### 8.1 File selection

| Scenario | Behaviour | Sev |
|---|---|---|
| Picker cancelled / no files | No event or empty list; nothing happens | Info |
| Non-image file only (PDF, DOCX) | "Unsupported File" error | Info |
| Mixed images + non-images | Non-images silently dropped; **no** error because at least one image exists; `photos_added` still counts all files | Low |
| Image file with empty MIME type (some Android camera/gallery paths) | Rejected as unsupported even though decodable | Med |
| HEIC/HEIF | Passes the `image/*` filter; decode may fail → "Could Not Read Photo" (iOS usually transcodes to JPEG first) | Med |
| File > 25 MB | "Photo Too Large"; other valid files in the same batch are still added | Info |
| All files > 25 MB | Error only; selection unchanged | Info |
| Oversized **and** at 5-photo limit | Oversized error is immediately replaced by the limit error | Low |
| Selecting more than remaining slots | Adds only the free slots, then "Photo Limit Reached" | Info |
| 6th camera shot | Error modal appears over the still-running camera; every further shot repeats it | Low |
| Duplicate photos | Both accepted and sent; no dedupe | Info |
| Same file re-picked | Works because input value is reset after every change | Info |
| Remove last photo | Preview block hides (scan button included) | Info |
| Clear all | All preview object URLs revoked | Info |
| Page unload with selections | Object URLs are not revoked (minor memory only) | Low |
| SVG with external references | Canvas may be tainted → export throws → "Could Not Read Photo" | Low |
| Animated GIF | Only the first frame is used | Info |
| Transparent PNG | Flattened onto white before JPEG export | Info |
| Huge pixel dimensions (e.g. 20k × 20k) | Five concurrent decodes can exhaust mobile memory / crash the tab | Med |
| Portrait phone photo | Modern browsers auto-apply EXIF orientation; older ones may upload sideways | Low |
| Image already ≤ 1600 px | Uploaded at native size (never upscaled) | Info |
| Low-resolution / blurry photo | Sent as-is; Gemini usually returns `found: false` | Info |
| Ultra-wide panorama | Downscaled to 1600 px long edge; text may become unreadable | Low |
| Two different people in one multi-photo scan | Prompt returns only the "most complete" contact; the other is silently lost | Med |
| Front and back of the same card | Sent together and merged by the model | Info |

### 8.2 Camera

| Scenario | Behaviour | Sev |
|---|---|---|
| Plain-HTTP LAN URL (not localhost) | `mediaDevices` unavailable → native camera/file picker fallback | Info |
| Permission denied / dismissed | Caught → same native picker fallback | Info |
| No camera hardware | Caught → native picker | Info |
| `video.play()` rejected | Swallowed; modal opens with a black frame; shutter silently does nothing (`videoWidth === 0`) | Med |
| Flip to a nonexistent camera | Facing toggles, stream restarts; if both attempts fail the video stays black with no message | Low |
| Camera opened but back button pressed | `popstate` closes modal + stops tracks (by design) | Info |
| Close via Done/×/Escape | Stops tracks and calls `history.back()` with a suppression counter | Info |
| `history.pushState` blocked | Warning logged; back button may navigate away from the app | Low |
| Rapid open/close cycles | `cameraBackSuppress` can swallow one subsequent legitimate Back press | Low |
| App backgrounded / tab hidden | `visibilitychange` closes the camera and releases the device | Info |
| Native fallback input | Has both `capture="environment"` and `multiple`; some browsers honour only one, so multi-shot may be limited | Low |
| Front camera capture | Not mirrored (matches what the rear view shows) | Info |
| Photos captured then camera closed without scanning | Selection persists on the page | Info |

### 8.3 Compression and upload

| Scenario | Behaviour | Sev |
|---|---|---|
| EXIF orientation | Applied by the browser during decode (modern browsers) | Info |
| EXIF/GPS/ICC metadata | Dropped by canvas re-encode (privacy win; colours may shift) | Info |
| Transparency | White fill behind the image | Info |
| Decode failure / corrupt file | "Could Not Read Photo" | Info |
| One of five images fails to decode | `Promise.all` rejects; whole scan fails, photos remain selected | Info |
| Combined base64 > 5,000,000 chars | "Photos Too Large"; nothing sent | Info |
| Request body above Netlify's ~6 MB cap | Platform rejects before the function; response is not JSON → generic "Scan Failed" | Med |
| PNG/WebP source | Always re-encoded to JPEG | Info |
| Upload stalls | No client timeout or cancel button; overlay stays until the browser gives up | Med |
| Offline / DNS failure | Fetch rejects → "Check your connection and try again" | Info |
| App opened from `file://` or a non-Netlify static host | Function path 404s; HTML body → JSON parse fails → generic "Scan Failed" | Med |
| Double-submit (Enter twice, rapid taps) | No in-flight guard; two scans, two Gemini calls, two quota increments | Med |
| Function killed by platform timeout | Non-JSON 5xx → generic "Scan Failed" | Med |
| Success response but `localStorage.setItem` throws (blocked storage/quota) | Exception escapes `handleScanResponse`; the result modal never opens and the flow's error modal is shown even though the scan counted server-side | Med |
| Blocked `localStorage` at page load (`getItem` throws) | Top-level execution aborts: the badge/share setup never runs, and later `const`/`let` state (`MAX_PHOTOS`, `selectedPhotos`, `latestScanCount`, …) stays uninitialised, so handlers throw `ReferenceError` — scanning is unusable | High |
| Very slow response | Simulated progress plateaus at 94 % until the fetch resolves | Info |

### 8.4 URL scanning

| Scenario | Behaviour | Sev |
|---|---|---|
| Empty input | "Enter a Link", no request | Info |
| `example.com` (no scheme) | `https://` prefixed automatically | Info |
| Uppercase `HTTPS://…` | Accepted; `URL` normalises it | Info |
| `ftp://`, `mailto:`, `file:` | Prefixed/parsed into an invalid host → "Invalid Link" client-side | Info |
| Hostname without a dot (`localhost`, `intranet`, `http://[::1]`) | Client blocks with "Invalid Link" because it requires a dot **in the hostname string** | Info |
| `http://192.168.1.1/…` | Passes the client check (has dots), blocked server-side as a private address | Info |
| Public hostname that resolves to a private IP | Not blocked (no DNS resolution check) | High |
| Hostname starting with `fc` or `fd` (e.g. `fcbarcelona.com`, `fdic.gov`) | Falsely blocked as a "private network address": the IPv6 `fc`/`fd` prefix tests run against every hostname, not only IPv6 literals | Med |
| IPv6 literals (`http://[::1]/`, `[fd00::1]`, `[fe80::1]`, `[::ffff:127.0.0.1]`) | UI's dot check rejects bracketed hosts, but a **direct call to the public function** bypasses it; there the server's blocklist misses them: WHATWG `URL.hostname` returns the brackets (`"[::1]"`), so `host === "::1"` and the `fe80:`/`fc`/`fd` prefixes never match → the server fetches loopback/private IPv6 | **High** |
| Redirect to a private IPv6 address from an allowed hostname | Same bracket defect in the post-redirect re-check | **High** |
| Redirect to a private IPv4 or `*.local` host | Blocked after redirect | Info |
| Redirect chain > fetch limit | Fetch throws → "Could not load that link" | Info |
| 4xx/5xx page | "That link returned an error (<status>)" | Info |
| DNS failure, TLS error, 12 s timeout | "Could not load that link" | Info |
| PDF/image/JSON/ZIP URL | "That link is not a webpage that can be scanned…" | Info |
| Page > 2 MB with `Content-Length` | Rejected up front | Info |
| Page > 2 MB without `Content-Length` | Whole body is read into memory, then sliced (memory risk on huge files) | Med |
| JS-rendered SPA / login wall | Little or no text → "No Contact Information Found" | Info |
| Bot challenge / Cloudflare 403 | Error status shown as a load failure | Info |
| Contact details only inside images | Not OCR'd (page mode is text-only) | Info |
| Obfuscated email (`name [at] domain`, Cloudflare email protection) | Usually missed | Info |
| `mailto:` / `tel:` links | Unwrapped into visible text before tag stripping | Info |
| Emails/phones in scripts, comments, hidden elements | Harvested from the raw HTML and appended as hints → possible false positives (tracking/third-party addresses) | Med |
| HTML entities beyond `nbsp, amp, lt, gt, quot, #39` | Left as literal entity text | Low |
| Contact info beyond 30,000 characters | Truncated away | Info |
| Non-HTML XML feed | Accepted as text; usually no contact details | Info |
| URL with credentials (`https://user:pass@host`) | `fetch` rejects credential-bearing URLs → "Could not load that link" | Info |
| Same URL scanned repeatedly | Each successful extraction increments quota | Info |
| Page URL itself | Sent to Gemini inside the prompt (privacy) | Info |

### 8.5 Backend validation and quota

| Scenario | Behaviour | Sev |
|---|---|---|
| `GET`/`PUT`/`OPTIONS` | 405 JSON (no CORS preflight support) | Info |
| Malformed JSON body | 400 | Info |
| `{}` / empty images + empty url | 400 | Info |
| `images: []` with no url | 400 | Info |
| Legacy `imageBase64` + `images` | Appended, then capped at 5 total | Info |
| Non-string or empty base64 entries | Silently filtered; 400 if nothing usable remains | Info |
| `mimeType` not starting with `image/` | Coerced to `image/jpeg` even if bytes are PNG/WebP (Gemini usually still decodes by magic bytes) | Low |
| Base64 including a `data:image/...;base64,` prefix | Sent verbatim → Gemini 400 → user told to "check GEMINI_API_KEY" | Med |
| More than 5 images | Extra images silently dropped server-side | Info |
| Per-image size beyond Gemini inline limits | Gemini 400 → misleading key-error message | Med |
| Both `images` and `url` supplied | Both are processed, but the prompt calls the source "the provided web page text" | Low |
| Quota read fails (Blobs error) | Logged and swallowed; count starts at 0 | Med |
| Quota write fails | Logged and swallowed; response still shows an incremented count | Med |
| Two concurrent scans at count 49 | Both read 49 → both proceed → count can exceed 50 (lost update) | Med |
| Blobs eventual consistency | Cross-region reads may undercount | Low |
| All clients without IP headers | Share the single `unknown-ip` bucket (local/self-hosted runs) | Low |
| NAT / office / carrier-grade NAT | Many real users share one quota | Info |
| VPN or IP rotation | New quota bucket | Info |
| User clears `localStorage` | UI badge resets; server quota does not | Info |
| Quota exhausted | 429 before the API-key check and before any fetch; `count` = 50 | Info |
| Scan that finds nothing | Not counted; quota stays, but the Gemini call still costs money | Med |
| Address/website-only result | Not counted (`name`/phone/email required) | Info |
| `found: true` with whitespace-only `name` | Counted (truthy string) and shown with a blank name | Low |
| Client keeps retrying failures | Unlimited Gemini calls per IP per day (only successes count) | **High** (cost abuse) |
| Blob key | Contains the raw client IP, not a hash | Low |

### 8.6 Gemini / extraction output

| Scenario | Behaviour | Sev |
|---|---|---|
| Gemini takes > 20 s | Abort → 504 message | Info |
| Platform function timeout fires first | Non-JSON 5xx → generic "Scan Failed" | Med |
| Invalid/expired key | Gemini 400/401/403 → 502 "check GEMINI_API_KEY" | Info |
| Retired/unknown model (`GEMINI_MODEL`) | Usually 404 → generic 502 "unavailable", not a model-name hint | Low |
| Model rejects `thinkingConfig` | 400 → user is told the **key** is invalid | Med |
| Gemini 429 | 503 "busy" | Info |
| Safety block / no candidates | 502 "empty response" | Info |
| JSON wrapped in markdown fences | `JSON.parse` fails → 502 "unexpected response" (no fence stripping) | Med |
| Non-JSON text | 502; the raw model text (first 2,000 chars) is logged | Med |
| JSON root is `null` | 200 with only `count`/`showDonationPrompt` → UI says "No Contact" | Low |
| JSON root is an array | Properties are attached, response contains numeric keys, no `found` → "No Contact" | Low |
| JSON root is a string/number/boolean | Strict-mode property assignment throws → 500 "Failed to process scan" | Low |
| `found` returned as the string `"false"` | Truthy → treated as found | Low |
| Model returns singular `phone`/`email`/`website` | Normalised into arrays | Info |
| Model returns comma-separated values in one string | Split into multiple entries | Info |
| Phone like `555-1234, ext 12` | Split on the comma into two "numbers" | Low |
| Email with a quoted local part containing spaces | Split on whitespace → corrupted address | Low |
| Two emails differing only by case | Collapsed by case-insensitive dedupe | Low |
| More than 5 values in one field | Extra values silently dropped | Info |
| Address returned as an array | Joined with newlines | Info |
| Address returned as an object/number | `String(...)` → `[object Object]` or digits | Low |
| Model hallucinates details | No verification pass; user must review | Info |
| Prompt injection from scanned page text | Model output is only used as field values (no code execution); could still fabricate fields | Low |
| Model adds extra keys | Passed through to the client | Info |
| `found: true` but only address/website | Server 200, client rejects as "No Contact" | Low |
| Non-Latin names / emoji | Work in the UI; vCard 3.0 importers vary (see 8.8) | Low |

### 8.7 Result modal and editing

| Scenario | Behaviour | Sev |
|---|---|---|
| Notes field | Prefilled with the ContactSnap promo note; the prompt does not request `notes`, so this is effectively always the default (a stray `notes` key from the model would be passed through) | Info |
| Add another at 5 rows | Button silently no-ops | Low |
| Remove the only row | Remove button is hidden; the value can still be cleared | Info |
| Empty rows | Ignored on save/share; not sent anywhere | Info |
| Duplicate rows | Preserved and emitted twice in the vCard | Low |
| Deleting one of two rows | Remaining row relabels from `Mobile 2` to `Mobile` | Info |
| Enter key in phone/email/website rows | Prevented (no accidental form submit) | Info |
| Enter in the URL field | Starts a scan | Info |
| Closing the result modal | Only **×** works (no backdrop click, Escape only targets the camera) | Low |
| All fields cleared | vCard still saves with `FN:New Contact` | Info |
| Very long values | No vCard line folding (RFC recommends ≤ 75 octets); some importers truncate | Low |
| Modal on short screens | `max-h-[90vh]` + internal scroll | Info |
| Milestone pending, user scans again before closing | Prompt stays pending and later shows the newer count | Low |
| Milestone copy | Uses the **daily** count ("N contacts you didn't have to type"), not lifetime | Low |

### 8.8 vCard generation

| Scenario | Behaviour | Sev |
|---|---|---|
| Name with one word | `N:;Name;;;` (family name empty) | Info |
| Multi-word name | First word → given name, remainder → family name; wrong for many naming conventions | Low |
| No name | `FN:New Contact`, file `New_Contact.vcf` | Info |
| Comma/semicolon/backslash in name, company, title, phone, email, or website | **Not escaped** → structured fields can be split or malformed on import | Med |
| Comma/semicolon/backslash/newline in address or notes | Escaped (`\\`, `\,`, `\;`, `\n`) | Info |
| Address structure | Entire address placed in the street component (`ADR;TYPE=WORK:;;<address>`); city/state/postcode not parsed | Low |
| Multiple phones | All `TEL;TYPE=CELL`; first also `TYPE=PREF` (no WORK/FAX distinction) | Info |
| Multiple emails | All `EMAIL;TYPE=INTERNET`; first also `TYPE=PREF` | Info |
| Multiple websites | One `URL:` line each, verbatim (no scheme added) | Info |
| Phone formatting | Preserved exactly as extracted/edited (`+1 (555) 010-2030`) | Info |
| Empty optional fields | Lines omitted | Info |
| Non-ASCII text without `CHARSET` | vCard 3.0 default UTF-8 usually works; legacy importers may garble | Low |
| Filename | `<name with whitespace→_>.vcf`; slashes, quotes, control characters, emoji not sanitised | Low |
| Immediate `revokeObjectURL` | Can cancel the download in some browsers/Safari | Low |
| iOS Safari | May preview/import instead of silently saving; button label says "Save to Phone" | Info |
| Download blocked (policy) | No callback or error; `contact_saved` still fires | Low |
| Save twice | Two downloads; browser may suffix `(1)` | Info |
| Saving while milestone pending | Modal closes after 600 ms and the donation prompt opens | Info |
| Saving does not reset the form | Modal stays open until close | Info |
| Contact shared as text | Plain text, not a `.vcf`; Notes promo included | Info |

### 8.9 Sharing

| Scenario | Behaviour | Sev |
|---|---|---|
| `navigator.share` missing (many desktops, insecure contexts) | Share button hidden at load | Info |
| Share sheet dismissed (`AbortError`) | Silently ignored; no analytics | Info |
| Share rejected for another reason | "Could Not Share" | Info |
| Share target truncates long text | No length guard | Low |
| Name blank | Title becomes "Contact from ContactSnap" | Info |
| Address with newlines | Collapsed to commas in share text | Info |
| Sharing from an installed PWA | Uses the OS share sheet where supported | Info |

### 8.10 Daily counter and limit UX

| Scenario | Behaviour | Sev |
|---|---|---|
| Badge after midnight | Still shows yesterday's count (localStorage never reset) | Med |
| Server resets at UTC midnight, user is in another timezone | Badge and server disagree for part of the day | Low |
| Corrupt/negative localStorage value | `updateBadge` coerces non-finite to 0, but `latestScanCount` can stay `NaN` | Low |
| Multiple tabs | Tabs do not sync; each shows the value from its own last response, and `localStorage` itself is last-writer-wins. The server count is authoritative | Low |
| 429 response | Badge forced to `50 / 50` | Info |
| Failed scan | Count unchanged; badge unchanged | Info |
| Milestone prompt | Server sends it every 5th success; UI can show it later with a different count | Low |
| Count `showDonationPrompt` on page load | Never restored; only set by a fresh scan response | Info |

### 8.11 Donation modal

| Scenario | Behaviour | Sev |
|---|---|---|
| Direct vs milestone mode | Different pill/title/subtitle/skip text; unknown mode falls back to `direct` | Info |
| Amount selection | Rewrites `upi://pay` href and button label; resets to ₹20 on each open | Info |
| No UPI app / non-India device | `upi://` may do nothing; no fallback message | Med |
| **International card link** | `#globalDonateBtn` and the footer "International card / tip" both carry `hidden` and nothing ever removes it; Tailwind emits `.hidden` after `.flex`, so the international option is **unreachable** | Med |
| "I have already donated" | No verification; immediately shows the thank-you state | Info |
| Thank-you state | Hides amount/impact/skip/trust note; shows "Thank you! Continue Scanning →" | Info |
| Closing | Only "Maybe later"/skip/continue; no ×, no backdrop click, Escape does not close it | Low |
| Milestone trigger timing | Result modal close (×) or vCard save; not on share | Info |
| Reload before the prompt is shown | Pending flag lost | Low |
| Donation clicks | GA events fire before UPI navigation; repeat clicks count multiple times | Low |
| `target="_blank"` on the hidden card link | Missing `rel="noopener"` (reverse-tabnabbing surface, currently unreachable) | Low |

### 8.12 UI, accessibility, and static-hosting

| Scenario | Behaviour | Sev |
|---|---|---|
| JavaScript disabled | Marketing page renders; every action is inert (no `<noscript>` notice) | Low |
| Tailwind CDN blocked / offline | Unstyled but functional HTML (CDN script has no pin/SRI) | Med |
| Google Fonts blocked | Falls back to `sans-serif` | Info |
| Pinch-zoom | Disabled by `maximum-scale=1, user-scalable=no` (WCAG 1.4.4 concern) | Med |
| Modals | No `role="dialog"`, `aria-modal`, focus trap, focus restore, or body scroll lock | Low |
| Keyboard | Escape closes only the camera; result/donation/error modals ignore it | Low |
| Error message rendering | `showError()` injects the message as HTML (currently only fixed server strings) | Low |
| Very small text | 10–11 px labels throughout | Low |
| Short viewport (< 730 px tall) | Donation mascots are hidden via CSS `!important` | Info |
| Reduced motion | Demo animation becomes a static card; pulse/phone animations still run | Low |
| Offline after "install" | No service worker, so the app cannot load offline despite the manifest | Info |
| Deep links / refresh | All sections are same-page anchors; no server routes or 404 page | Info |
| Browser autofill | May fill contact fields unexpectedly | Info |
| Screen-reader navigation of the demo | Marked `aria-hidden="true"` | Info |
| `sitemap.xml` before deploy | 404s in production until the deploy that contains it | Info |

### 8.13 Security and privacy

| Scenario | Behaviour | Sev |
|---|---|---|
| Photos | Base64-sent to Google Gemini; not stored by ContactSnap | Info |
| URL scans | Page text **and** the URL are sent to Gemini | Info |
| Model output logged | Non-JSON output (first 2,000 chars) is `console.error`-ed, potentially including extracted PII | Med |
| Gemini error detail | Logged server-side (first 2,000 chars); may include request metadata | Low |
| API key | Passed in the `?key=` query string to Google (may appear in proxy logs) | Low |
| Endpoint abuse | Public, unauthenticated; failed scans are free quota-wise, so requests can burn API credits | **High** |
| SSRF | IPv6 literals bypass `isBlockedHost` (bracketed hostnames); DNS rebinding and unlisted ranges (e.g. `198.18/15`, `192.0.0/24`, `240/4`) are not covered | **High** |
| XSS via model output | Values go into `input.value`, `textContent`, and a downloaded file, not `innerHTML` | Info |
| HTML injection via error message | `showError` uses `innerHTML`; server messages are fixed today, but any reflected text would be injected | Low |
| CSRF | No cookies or authenticated actions; worst case is quota use | Info |
| CORS | No CORS headers → other origins cannot read responses from a browser | Info |
| Reverse tabnabbing | Hidden international link lacks `rel="noopener"` | Low |
| Contact data at rest | None beyond the IP-keyed quota counter | Info |

### 8.14 Runtime and deployment

| Scenario | Behaviour | Sev |
|---|---|---|
| `npm install` skipped | Function cannot resolve `@netlify/blobs` | Info |
| `GEMINI_API_KEY` missing | 500 with setup instructions; still gated behind the quota check | Info |
| Env var changed while dev server runs | Old process keeps the old value; restart required | Info |
| Node 20 + Netlify CLI 26+ | CLI fails; project pins `npx netlify@25 dev` | Info |
| `netlify.toml` missing | UI serves but the function 404s | Info |
| `GET` health check | 405 proves routing, not that the key works | Info |
| Function executed outside Netlify (plain `node`) | Blobs has no runtime context; quota read/write fail (swallowed) | Info |
| Netlify function timeout vs. 20 s Gemini abort | The platform may kill the invocation first | Med |
| Push to `main` | Triggers a production deploy / consumes Netlify credits — never push without explicit approval | Info |
| Deploy previews / localhost | GA4 stays off unless `?ga_debug=1` | Info |
| Search Console | `sitemap.xml` must be submitted after the deploy that includes it | Info |

---

## 9. Known defects worth fixing (prioritised)

1. **IPv6 SSRF bypass (High).** `isBlockedHost()` compares `hostname` to `"::1"` and prefixes, but `URL.hostname` returns `"[::1]"`, `"[fe80::1]"`, etc. Strip brackets (and evaluate `::ffff:` mapped addresses) before matching, or resolve DNS and block private results.
2. **Failed scans are unquota'd (High).** Only successful extractions increment the counter, so a caller can drive unlimited Gemini requests by sending unscannable input. Count attempts, or add a separate per-IP attempt budget.
3. **Blocked `localStorage` bricks the app (High).** The top-level `localStorage.getItem` can throw, aborting initialisation and leaving later `const`/`let` state uninitialised, so scan actions fail with `ReferenceError`. Wrap storage access in try/catch with an in-memory fallback.
4. **International donation link is unreachable (Med).** Remove `hidden` from `#globalDonateBtn` / the footer link (or reveal it when UPI is unsupported) and add `rel="noopener"`.
5. **Quota read-modify-write race (Med).** Concurrent scans can exceed 50; use an atomic increment or accept the soft limit and document it.
6. **vCard escaping gaps (Med).** Escape `FN`, `N`, `ORG`, `TITLE`, `TEL`, `EMAIL`, and `URL` values, and sanitise the filename.
7. **No in-flight scan guard (Med).** Ignore submits while a scan is running to avoid duplicate Gemini calls and quota increments.
8. **`fc`/`fd` hostname false positives (Med).** Scope the IPv6 prefix checks to IPv6 literals so legitimate domains such as `fcbarcelona.com` are scannable.
9. **PII in function logs (Med).** Avoid logging raw model text; log a length/flag instead.
10. **Misleading error mapping (Med).** A retired model, unsupported `thinkingConfig`, or a `data:` base64 prefix all surface as "check GEMINI_API_KEY".
11. **Uncapped body read for pages without `Content-Length` (Med).** Stream and abort at 2 MB.
12. **Daily badge never resets (Low).** Store the date alongside the count and reset it on load, or label the badge as "this device".

---

## 10. Manual test checklist

Run against `npx netlify@25 dev` on `http://localhost:8888` with `GEMINI_API_KEY` set.

**Photos**
- [ ] 1 clear card → all fields populated, save downloads a vCard that imports.
- [ ] Front + back of one card → merged into one contact.
- [ ] 5 photos → all sent; 6th selection → limit error.
- [ ] 30 MB JPEG → "Photo Too Large"; valid sibling files still added.
- [ ] PDF in a mixed selection → silently ignored, images added.
- [ ] Corrupt `.jpg` → "Could Not Read Photo".
- [ ] Transparent PNG → white background, readable text.
- [ ] Rotated phone photo → upright in the result.
- [ ] Two different people in one batch → only the most complete contact returned.

**Camera**
- [ ] HTTPS/localhost → in-app camera opens; shutter adds thumbnails.
- [ ] Deny permission → native picker opens.
- [ ] Phone back button → camera closes, stream stops, page stays.
- [ ] Escape / Done / × → camera closes, back entry balanced.
- [ ] Switch apps mid-camera → stream released.

**URL**
- [ ] `example.com` → prefixed and scanned.
- [ ] Empty → "Enter a Link".
- [ ] `http://localhost:8888` → client rejects (no dot) or server blocks.
- [ ] `http://127.0.0.1:8888` → server blocks with the private-network message.
- [ ] `curl -X POST .../scan -d '{"url":"http://[::1]:8888"}'` → **currently fetched (known bug); the browser UI blocks it earlier**.
- [ ] PDF URL → "not a webpage".
- [ ] JS-only SPA → "No Contact Information Found" (not a crash).
- [ ] 404 URL → "returned an error (404)".

**Result, save, share**
- [ ] Add/remove rows; labels renumber; empty rows dropped.
- [ ] Clear Notes → no `NOTE:` line in the vCard.
- [ ] Company with a comma → check import (known escaping bug).
- [ ] Share button hidden on browsers without `navigator.share`.
- [ ] Share cancel → no error modal.

**Quota and donation**
- [ ] Badge updates after each success; 5th success sets `showDonationPrompt`.
- [ ] Closing the result modal shows the milestone prompt.
- [ ] Saving the vCard also shows it (once).
- [ ] Direct donate from the footer opens `direct` copy.
- [ ] Amount buttons update the UPI link and label.
- [ ] "I have already donated" shows the thank-you state.
- [ ] Force a 429 (env stub or 50 scans) → limit modal + badge 50.

**Resilience**
- [ ] Disable network → photo/URL scans show the connection message, not "No Contact".
- [ ] Ad-block GA → no console errors, app works.
- [ ] Block site storage → app should still scan (currently fails; see defect 3).
- [ ] `GET /.netlify/functions/scan` → 405 JSON.

---

## 11. Configuration quick reference

| Variable / file | Default | Notes |
|---|---|---|
| `GEMINI_API_KEY` | — | Required; server returns 500 without it |
| `GEMINI_MODEL` | `gemini-3.1-flash-lite` | Must accept `thinkingConfig`; `gemini-2.5-flash` 404s for new users |
| Blobs store | `contactsnap-limits` | Auto-provisioned by Netlify runtime |
| Quota | 50 successes / IP / UTC day | Soft limit; see race above |
| Dev server | `npx netlify@25 dev` | Port 8888; Node 20.17 |
| GA4 | `G-TMCGV9ZZ07` | Prod hosts only, or `?ga_debug=1` |
| Support email | `contactsnapsupport@productaccel.com` | Shown in limit + footer |
| UPI | `ivasudevankumar@axl` | Amount injected client-side |
| Contact note | Promo sentence with `http://contactsnapai.netlify.app/` | Sent as `NOTE:` unless cleared |
