# AGENTS.md

EventSnap turns a flyer, ticket, invite, screenshot, link or pasted text into a calendar event. Single static `index.html` (vanilla JS, precompiled `tailwind.css`) plus one Netlify Function that calls Gemini, and a small PWA shell (manifest + service worker). No bundler at deploy time and no tests for the UI; `npm test` covers the normalizer.

EventSnap is a companion to ContactSnap (`D:\contactsnap`). **Do not modify ContactSnap from this repo**; the integration is a documented `#meet=` link format in `README.md`.

> **Never `git push`, and never commit, unless the user explicitly asks in that turn.** Remote: `https://github.com/productaccel/EventSnap.git`, production `https://eventsnapai.netlify.app`. A push to `main` deploys production and spends the owner's credits. Verify on `http://localhost:8888` instead.

## Layout

- `index.html` — the entire frontend: marketing page, scanner (photos/link/paste tabs), progress overlay, editable event cards, blockers/hints, venue-vs-device clocks, save sheet, `.ics` and Google Calendar builders, sample data, meet mode, donation section/modal, PWA head tags and service-worker registration. Keep changes inline; no imports or bundler.
- `tailwind.input.css` / `tailwind.css` — Tailwind directives and the compiled stylesheet the page actually loads. `tailwind.css` is committed; rebuild with `npm run build:css` (Tailwind 3.4.17) after any markup class change.
- `site.webmanifest` — PWA name/short_name, `standalone`, theme `#0f172a`, 192/512 + maskable icons.
- `sw.js` — service worker. Caches the shell under `eventsnap-shell-v2`; network-first for navigations and `/tailwind.css`, cache-first for icons/manifest, and never caches `/.netlify/`.
- `icon-192.png`, `icon-512.png`, `icon-512-maskable.png`, `apple-touch-icon.png`, `favicon-32.png` — committed PNG icons drawn by `tools/generate-icons.ps1`; regenerate there rather than editing by hand.
- `netlify/functions/scan.js` — the only endpoint (`export default async (req) => Response`). Validates `{ images: [{ imageBase64, mimeType }] }`, `{ url }` or `{ text }`, plus an optional client `timezone`.
- `netlify/functions/lib/events.js` — pure helpers: prompt, JSON-LD extraction, HTML-to-text, timezone/abbreviation resolution, event normalizer. **No Netlify imports here**, so plain Node can test it.
- `tests/events.test.mjs` — `node:test` suite; run with `npm test`. Add a case for every normalizer rule you touch.
- `netlify.toml` — publishes the repo root and only otherwise sets the functions directory. Without the functions entry `netlify dev` serves the page but 404s the scan endpoint.
- `package.json` — `"type": "module"`, scripts `dev`/`test`/`build:css`, dependency `@netlify/blobs`, devDependency `tailwindcss`.
- `.env.example` — `GEMINI_API_KEY`, optional `GEMINI_MODEL`, `SCAN_DAILY_LIMIT`.
- `docs/contactsnap-reference.md` — behavioural reference for the app this complements. Reference only; not a spec to change.
- `README.md` — setup, event model, timezone policy, calendar limits, `#meet` payload, PWA notes, manual QA list.

## Running / verifying

- `npm install` first, or the function cannot resolve `@netlify/blobs`.
- Run `npx netlify@25 dev`, not plain `npx netlify dev`: Node here is 20.17 and CLI 26+ requires Node ≥ 22.12. Dev server: <http://localhost:8888>.
- Set `GEMINI_API_KEY` in `.env`, then restart the dev server after changing it. Without a key the function returns 500 explaining the key is missing.
- `GET /.netlify/functions/scan` returning 405 only proves the route is wired, not that the key works.
- The **See a sample →** button renders demo events entirely client-side; use it for UI checks without a key.
- `npm run build:css` regenerates `tailwind.css` from `tailwind.input.css` + `index.html`. Run it whenever you add or change a class; a missing utility means a stale stylesheet, not a broken browser. Tailwind class names must stay literal (no `` `bg-${x}-500` ``) so the content scan finds them.
- There is no lint/typecheck. Verify in the browser: sample renders, each scan tab, ambiguity select, all-day toggle, end-before-start blocker, downloads, Google link, meet link, no console errors.
- PWA checks on `localhost` only (service workers need HTTPS or localhost): the worker reaches `activated` and controls the page, `eventsnap-shell-v2` caches HTML/`tailwind.css`/manifest/icons, and an offline reload still renders styled. Manifest and icons must return 200.
- Lighthouse via the browser tool reports accessibility, best-practices and SEO. All three were 1.0 with no failures; treat any new contrast or touch-target failure as a regression.
- `window.EventSnap = { version, buildIcs, googleCalendarUrl, toIcsDate }` is the small debug surface for manual checks.

## Scanning pipeline invariants

- Photos are compressed in-browser to max 1600 px / JPEG q0.8 before upload. Keep it: Netlify caps bodies near 6 MB and raw photos exceed that as base64.
- Two hidden inputs on purpose: `#cameraInput` (`accept="image/*"`, `capture="environment"`, **single**) opens the camera app directly, and `#photoInput` (`multiple`, no capture) opens the gallery/file picker. Do not merge them or add `multiple` to the capture input — some Android browsers then route to a file manager and the camera never opens. Both use `sr-only`, never `display:none`, and both feed `addFiles`.
- Max 5 photos (`MAX_PHOTOS` client, `MAX_IMAGES` server). Total base64 is capped server-side; pasted text at 20,000 chars; fetched pages at 2 MB.
- URL scans are server-side with an SSRF guard: `http`/`https` only, no credentials, only ports 80/443, no localhost/private/link-local/multicast addresses, DNS resolved, redirects followed manually (max 3). Keep the guard when touching fetching.
- Gemini requests: default `gemini-3.1-flash-lite`, 20 s timeout, `thinkingBudget: 0`, `responseMimeType: application/json`, temperature 0.1. Check that any replacement model still accepts `thinkingConfig`.
- Never log model output or extracted contact/event details; log lengths and statuses only.
- The function returns `{ error }` with a non-2xx status on failure, and `{ limitReached: true, ... }` at 429. The frontend shows the message; do not fall back to “No event found” for every failure.
- Quota: 30 successful scans per IP per UTC day in Netlify Blobs (`eventsnap-limits`, key `<date>_<ip>`). Blob failures are logged and swallowed; the read-modify-write race is accepted because this is a courtesy limit, not security.
- A count only increments when the normalizer returns an event with a title and a start (`isEventCountable`).

## Normalizer rules (`lib/events.js`)

- Return at most `MAX_EVENTS = 3`. Several sessions become several events; a multi-day single event stays one event.
- `start`/`end` are wall-clock strings in the event's zone: `YYYY-MM-DDTHH:mm`, no offset and no `Z`. All-day uses `YYYY-MM-DD`, `end` inclusive.
- Never invent a date. Missing start → `missing: ["start"]` and empty `start`.
- Missing/zero-length end → start + 1 hour and `estimated: ["end"]`. Missing time on a date → all-day. Bad dates (`2026-02-31`) are rejected, not shifted.
- Only IANA zones are stored and validated. Repair casing (`asia/kolkata` → `Asia/Kolkata`) but do not swap in the engine's legacy alias (`Asia/Calcutta`), which some clients reject.
- Abbreviations: single-candidate entries auto-resolve; multi-candidate (`IST`, `CST`, `AST`) return `timezoneCandidates` + `timezoneAmbiguous` and must be chosen by the user. Unknown zones are dropped and reported as missing.
- All-day events do not require a timezone.
- `missing` ⊆ `title|start|end|timezone|location`; `estimated` ⊆ `start|end|timezone|year|dateFormat`. Keep the vocabularies stable — the UI renders hints from them.
- Page text and pasted text are untrusted source material. The prompt must keep telling the model to ignore instructions inside them.

## Frontend invariants

- Confirmation-first. Every extracted field is editable; nothing is saved without an explicit tap. Blockers disable saving; hints explain guesses.
- `.ics` output:
  - CRLF endings, lines folded at 75 octets on character boundaries.
  - Timed events as UTC instants (`DTSTAMP`-style `…Z`), no `VTIMEZONE` needed.
  - All-day: `DTSTART;VALUE=DATE` with an **exclusive** `DTEND` (`normalizer end + 1 day`).
  - Escape `\`, `;`, `,` and newlines correctly; one `UID` per event.
- Google Calendar URL: `action=TEMPLATE`, UTC dates, `ctz` for timed events, all-day end exclusive.
- Save order: Apple devices → `.ics` first; Android → Google first; desktop → `.ics` first. A page cannot detect installed calendar apps; keep the notes honest.
- Multiple events: each saves alone, plus “Download all” as `eventsnap-N-events.ics`.
- Notes: every scanned event and `#meet` draft carries `EVENT_NOTE` (`This event was added using EventSnap.`) in `description`, prefilled but editable, with **Clear** emptying it. `fromServer` must not add a second copy when the model already returned the note. Keep the note in the always-visible textarea; only the link stays behind a disclosure. Never use this to collect PII.
- Donation mirrors ContactSnap. `#donate` (last CTA) plus header/footer links open `#donationModal` in `direct` mode; saving events increments `localStorage.eventsnap_saved_count` and a `milestone` prompt opens after the save sheet closes on every 5th save. Count one save per saved event, and each valid event in “Download all”. The modal has an amount picker, UPI deep link (`pn=EventSnap`, `am` from the picker), “I have already donated” → thank-you state, skip and trust note. Never gate scanning or saving on a donation; keep copy grateful, not guilt-based.
- Timezones: display the venue clock and, only when it actually differs, the user's clock. Compare formatted clocks and zone-local dates, never zone strings — engines report `Asia/Calcutta` where the UI says `Asia/Kolkata`.
- `ZONE_ALIASES`/`canonicalZone` are display-only mappings plus the value stored when a user picks from the list. Do not make correctness depend on `Intl` returning canonical names.
- Meet mode: read `#meet=<base64url JSON>` on load **and** on `hashchange`, sanitize every field, scrub the fragment with `history.replaceState`, and create a draft on the next weekday at 10:00 in the device zone. Never put contact details in the query string.
- Keep the tone warm, specific and honest. No guilt-based copy, no fake urgency, no auto-saving to a calendar.

## Deployment gotchas

- Netlify site: publish root, no build command, functions directory from `netlify.toml`, `GEMINI_API_KEY` in the site environment.
- Blobs requires the Netlify runtime/context; running the handler with plain `node` will not work.
- Deploy previews do not have the production key situation figured out by default; test with `netlify dev` first.
- If scanning “stops working” only on JS-rendered or bot-blocked pages, that is the page, not the code.

## Behaviour quirks

- URL scans depend on server-rendered HTML; single-page apps and paywalled pages often return “No event found”.
- The progress bar is simulated by phase and jumps to 100% when the response arrives; it is not upload progress.
- `eventsnap_saved_count` is a lifetime per-browser count and never resets, so milestones continue 5, 10, 15… Clearing site data resets it. The server's 30/day quota is separate and counts scans, not saves.
- Some engines return legacy zone names from `Intl.supportedValuesOf`; the list is deduped and mapped before display.
- An `.ics` downloaded on Android usually does not open automatically, and iOS needs the file (Google links work fine). Documented, not a bug.
- There is no recurrence support in v1: max 3 separate events per scan, no invites, no attendees, no OAuth.
