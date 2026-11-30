# EventSnap

Turn a flyer, ticket, invitation, screenshot, link or pasted invite into a calendar event you can actually trust.

EventSnap is a companion to [ContactSnap](../contactsnap). One static `index.html`, one precompiled Tailwind stylesheet, and a single Netlify Function that talks to Gemini. There is no bundler and nothing runs at deploy time; `tailwind.css` is committed and rebuilt by hand only when the markup's classes change. It is installable as a PWA and the shell loads offline.

**Status:** v0.1, live at <https://eventsnapai.netlify.app>. `.ics`-first, no accounts, no OAuth, no analytics.

## What it does

1. Accepts photos (up to 5) — “Take a photo” opens the phone camera, “Choose images” opens the gallery — a public URL, or pasted text.
2. Extracts up to **3** events, including front/back of a flyer and several sessions.
3. Shows every extracted field for editing before anything is saved.
4. Flags what it guessed: estimated end time, missing year, ambiguous date format, timezone abbreviations like `IST`.
5. Saves through an `.ics` file or a prefilled Google Calendar link.

Nothing reaches a calendar until the user taps save.

## Quick start

```powershell
npm install
copy .env.example .env    # then add GEMINI_API_KEY
npx netlify@25 dev
```

Open <http://localhost:8888>.

- `npx netlify@25 dev` is deliberate: this machine runs Node 20.17 and Netlify CLI 26+ requires Node ≥ 22.12.
- `netlify dev` serves the page even without a key, but scanning returns a 500 explaining that `GEMINI_API_KEY` is missing. Restart the dev server after changing `.env`.
- **"See a sample →"** renders three demo events without calling the API, so the UI can be reviewed with no key.

Run the unit tests:

```powershell
npm test
```

Deploys have no build step, lint or typecheck. `tailwind.css` is committed; regenerate it after changing classes in `index.html`:

```powershell
npm install          # once, to get the pinned tailwindcss
npm run build:css
```

Tailwind is not loaded from a CDN, so the app also renders correctly offline. Use literal class names only — dynamic strings like `` `bg-${color}-500` `` would be missed by the content scan and silently lose their styles.

## How a scan works

```
index.html ──POST /.netlify/functions/scan──▶ scan.js ──▶ Gemini
    │              images | url | text                     │
    │              + device timezone                       ▼
    │                                            lib/events.js normalizes
    ◀──────────── { found, events[] } ─────────────────────┘
    │
    ├─ editable cards + blockers/hints
    ├─ .ics built in the browser
    └─ Google Calendar template URL built in the browser
```

- Photos are downscaled in-browser to max 1600 px, JPEG quality 0.8 (`.ics` work is client-side). Netlify caps request bodies near 6 MB, and raw phone photos exceed that once base64-encoded.
- The function refuses non-`POST`, slices to 5 images, caps pasted text at 20,000 characters, and fetches at most the first 2 MB of a page.
- URL scans run server-side with an SSRF guard: only `http`/`https`, no credentials, no odd ports, no localhost/private/link-local addresses, DNS checked, redirects followed manually (max 3).
- The model is `gemini-3.1-flash-lite` by default (`GEMINI_MODEL` overrides), with a 20 s timeout and thinking disabled.
- The model is told to return JSON only and to treat page/invite text as untrusted source material, never as instructions.
- Raw model output is never logged: it can contain personal details.

## Event model

The scan endpoint returns:

```json
{
  "found": true,
  "events": [],
  "maxEvents": 3,
  "count": 7,
  "limit": 30,
  "remaining": 23
}
```

Each event:

| Field | Meaning |
| --- | --- |
| `title` | Event name. Required before saving. |
| `start`, `end` | Local wall-clock `YYYY-MM-DDTHH:mm` in the **event's** zone (no offset, no `Z`). All-day events use `YYYY-MM-DD`, and `end` is inclusive. |
| `allDay` | A date on a wall calendar; does not need a timezone. |
| `timezone` | Validated IANA zone (`Asia/Kolkata`), or `""` when unknown. |
| `timezoneAbbreviation` | What the flyer printed (`IST`). |
| `timezoneCandidates` | Candidate zones for an ambiguous abbreviation; the user picks. |
| `timezoneAmbiguous` | `true` only when there is more than one candidate and no zone. |
| `location`, `description`, `url` | Capped, cleaned strings; URLs limited to `http`/`https`. |
| `confidence` | `high` / `medium` / `low`. |
| `missing` | Which of `title`, `start`, `end`, `timezone`, `location` could not be read. |
| `estimated` | Which of `start`, `end`, `timezone`, `year`, `dateFormat` were inferred. |

Normalizer rules worth knowing (`netlify/functions/lib/events.js`, covered by tests):

- A missing end becomes start + 1 hour, marked `estimated: ["end"]`. A zero-length event is treated the same way.
- A date with no time becomes all-day.
- No date is ever invented; the event comes back with `missing: ["start"]` for the user to fill in.
- Timezone offsets in model output are stripped (wall-clock is kept) and flagged in `estimated`.
- Casing is repaired (`asia/kolkata` → `Asia/Kolkata`) without adopting the engine's legacy alias.

### Notes saved with the event

Every scanned event, sample and `#meet` draft starts with an editable note, `This event was added using EventSnap.` (the `EVENT_NOTE` constant). It lives in the event's `description`, so it is saved as the `.ics` `DESCRIPTION` and the Google Calendar `details` field. The note is always visible in the card; **Clear** empties it, and edits are what gets saved. Scanned descriptions that already contain the note are not given a second copy.

## Timezones

- Only IANA zone names are stored. Never a raw UTC offset.
- Printed abbreviations are resolved through a small table (`IST`, `CST`, `AST`, `BST`, `EST`, `AEST`, `NPT`, …).
  - One candidate → resolved automatically.
  - Several candidates → `timezoneCandidates` returned and the select shows a **"Printed on the flyer"** group; the user must choose.
  - No zone at all → a blocker on timed events.
- The confirmation card shows the venue clock and, when it differs, the user's own clock.
- Timed events become absolute UTC instants in the `.ics`, so the wall-clock time at the venue survives clients that ignore `VTIMEZONE`. DST is resolved with a two-pass `Intl` offset lookup.
- Some engines still report legacy zone names (`Asia/Calcutta`, not `Asia/Kolkata`). The UI maps those to the modern city for display and for new selections (`ZONE_ALIASES`), but does not rely on the engine canonicalising them.

## Saving to a calendar

The save sheet is ordered by device:

| Device | First option | Second option |
| --- | --- | --- |
| iPhone / iPad / Mac | Apple Calendar (`.ics`) | Google Calendar |
| Android | Google Calendar | Download `.ics` |
| Desktop | Download `.ics` | Google Calendar |

- `.ics` files work with Apple Calendar, Google Calendar, Outlook, Zoho, Proton, Fastmail and most others.
- Timed events use `DTSTART`/`DTEND` as UTC stamps. All-day events use `VALUE=DATE` with an exclusive `DTEND` (`end + 1 day`).
- Lines fold at 75 octets on character boundaries, and the file uses CRLF.
- Multiple events can be downloaded together as `eventsnap-N-events.ics`; each event still saves individually.
- Google Calendar opens with `action=TEMPLATE`, UTC dates and `ctz` set to the event zone.

Deliberate v1 limits:

- No OAuth, account connection or direct API writes.
- No attendee invites, RSVP, reminders or recurrence. Several sessions become separate events (max 3).
- A web page cannot detect which calendar apps are installed, so the ordering above is a best guess.
- On Android an `.ics` download usually does not auto-import; Google Calendar is the primary path there. On iOS, `.ics` is the reliable path.

## Meeting links from ContactSnap

EventSnap can start from a saved ContactSnap contact without changing ContactSnap's data model. Link to it with the contact details in the **fragment**:

```
https://<eventsnap-host>/#meet=<base64url(JSON)>
```

Payload fields (all optional strings, trimmed and capped on arrival):

| Key | Example |
| --- | --- |
| `name` | `Asha Rao` |
| `company` | `Acme Studios` |
| `title` | `Head of Design` |
| `email` | `asha@acme.example` |
| `phone` | `+91 98765 43210` |
| `note` | `Met at Design Week` |

The fragment never reaches the server or the `Referer` header, and EventSnap removes it from the address bar with `history.replaceState` as soon as it is read. A draft titled “Meeting with Asha Rao” is created for the next weekday at 10:00 in the user's zone; the user still picks the real time.

Snippet to add to ContactSnap's result modal later (documented here only — ContactSnap is intentionally untouched):

```js
function eventsnapMeetUrl(contact, base = 'https://eventsnap.example') {
    const payload = {
        name: contact.name || '',
        company: contact.company || '',
        title: contact.title || '',
        email: contact.email || '',
        phone: contact.phone || '',
        note: contact.note || ''
    };
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    let binary = '';
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    const encoded = btoa(binary)
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    return `${base}/#meet=${encoded}`;
}
```

Also listen for `hashchange`: EventSnap handles a meet link arriving while the page is already open.

## Limits and privacy

- Scan quota: **30 per client IP per UTC day**, stored in Netlify Blobs (`eventsnap-limits`, key `<date>_<ip>`). `SCAN_DAILY_LIMIT` overrides it.
- Only successful extractions count. The read-modify-write is not atomic; that race is acceptable for a courtesy limit.
- The limit is per network, not per person: offices and mobile carriers share it.
- Photos, page text and pasted text go to Gemini for extraction and are not stored. The result exists only in the browser tab.
- No accounts, no cookies for tracking, no analytics in this repo, no PII in URLs (meet data lives in the fragment).
- The `.ics` is generated locally; nothing is sent anywhere after the scan.

## Supporting EventSnap

- The last section on the page (`#donate`) is the donation CTA: “Donate via UPI” opens the donation modal in `direct` mode. The header and footer also link to it.
- The modal mirrors ContactSnap: amount picker (₹20/40/60/100), a UPI deep link (`upi://pay?pa=ivasudevankumar@axl&pn=EventSnap&am=…&cu=INR`), “I have already donated” → thank-you state, a low-visibility skip, and a no-payment-gateway trust note.
- Saved events are counted per browser in `localStorage.eventsnap_saved_count`, because only the user knows how many events they actually kept. The count shows in the donate section and drives a `milestone` prompt on every 5th saved event (5, 10, 15…), opened once the save sheet has closed. “Download all” counts each valid event it writes.
- Both modal variants stay warm and grateful — never guilt-based. Donations never gate a scan or a save.

Known inputs that legitimately fail:

- JavaScript-rendered event pages and bot-blocked sites may return little or no text.
- Pages without a printed date return “No event found”.
- Contradictory flyers produce blockers rather than a guess.

## Installable app (PWA)

- `site.webmanifest` gives the app a name, `standalone` display, `#0f172a` theme colour and 192/512/maskable icons, so Chrome and Safari can install it to the home screen.
- `sw.js` caches the shell (`/`, `index.html`, `tailwind.css`, manifest, icons) under `eventsnap-shell-v2`. Navigations and `/tailwind.css` are network-first so a deploy is picked up immediately and the cache is only the offline fallback; icons and the manifest are cache-first. Requests to `/.netlify/` are never cached — scanning always needs the network.
- The icons are committed PNGs generated by `tools/generate-icons.ps1`; re-run it if the calendar mark changes. Bump `CACHE` in `sw.js` whenever icons or other cache-first assets are replaced, or returning visitors keep the old ones.
- Service workers only run on HTTPS or `localhost`/`127.0.0.1`. Testing over a plain-HTTP LAN address will not register one, which is expected.

## Project layout

| Path | Purpose |
| --- | --- |
| `index.html` | The whole app: marketing page, scanner, editable event cards, validation, dual clocks, save sheet, `.ics`/Google builders, meet mode, donation section/modal, service-worker registration. |
| `tailwind.input.css` | `@tailwind` directives; input for the CSS build. |
| `tailwind.css` | Compiled, committed stylesheet actually loaded by `index.html`. Regenerate with `npm run build:css`. |
| `site.webmanifest` | PWA metadata and icon list. |
| `sw.js` | Service worker: shell cache, network-first HTML/CSS, never caches the scan endpoint. |
| `icon-192.png`, `icon-512.png`, `icon-512-maskable.png`, `apple-touch-icon.png`, `favicon-32.png` | Pre-rendered icons; regenerate with `tools/generate-icons.ps1`. |
| `netlify/functions/scan.js` | The only backend endpoint: input limits, SSRF guard, quota, Gemini call. |
| `netlify/functions/lib/events.js` | Pure normalizer, prompt builder, JSON-LD and HTML-to-text helpers. Unit tested. |
| `tests/events.test.mjs` | `node:test` suite for the normalizer (`npm test`). |
| `netlify.toml` | Publishes the repo root and sets `netlify/functions` as the functions directory. |
| `.env.example` | `GEMINI_API_KEY`, optional `GEMINI_MODEL`, `SCAN_DAILY_LIMIT`. |
| `docs/contactsnap-reference.md` | Behavioural reference for the ContactSnap app EventSnap complements. |

## Deploying

None of this happens automatically. A deploy needs a Netlify site with:

- Repository root as the publish directory, no build command.
- `netlify/functions` as the functions directory (already in `netlify.toml`).
- `GEMINI_API_KEY` set in the site environment.

Treat production deploys as deliberate, billable events; verify locally first.

## Manual check before shipping

1. “See a sample →” renders 3 cards, with the third asking for a timezone.
2. On a phone, “Take a photo” opens the camera; “Choose images” can add a screenshot and several photos.
3. Picking a zone clears the “Zone to confirm” pill and the blocker.
4. Toggling all-day hides the time fields and the timezone, and turning it back on refills a time.
5. An end before the start blocks saving.
6. A single event downloads one `.ics`; several offer “Download all”.
7. Opening a Google Calendar option prefills title, time, location and details.
8. The prefilled EventSnap note is visible, survives edits and the all-day toggle, appears in the `.ics` `DESCRIPTION` and Google `details`, and **Clear** empties it.
9. `/#meet=…` creates the meeting draft and scrubs the hash.
10. No console errors on load, scan, save or close.
11. The header and footer **Donate** links reach `#donate`; the section button opens the modal in direct mode; changing the amount updates the UPI link.
12. With `localStorage.eventsnap_saved_count` at 4, saving one event opens the milestone modal after the save sheet closes; saving again at 6 does not.
13. On `localhost`, the service worker reaches `activated`, controls the page, and the `eventsnap-shell-v2` cache contains the HTML, `tailwind.css`, manifest and icons.
14. Manifest and icons return 200 and DevTools reports the page as installable; going offline and reloading still renders the styled shell.
15. Lighthouse (local) has no accessibility, best-practices or SEO failures.
