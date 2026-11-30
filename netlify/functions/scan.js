import { getStore } from "@netlify/blobs";
import { lookup } from "node:dns/promises";
import {
  MAX_EVENTS,
  buildPrompt,
  extractJsonLdEvents,
  htmlToText,
  isEventCountable,
  normalizeParsedEvents
} from "./lib/events.js";

const MAX_IMAGES = 5;
const MAX_TOTAL_BASE64 = 6_000_000;
const MAX_TEXT_CHARS = 20000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const GEMINI_TIMEOUT_MS = 20000;
const DEFAULT_DAILY_LIMIT = 30;

const JSON_HEADERS = { "Content-Type": "application/json" };

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

class UserError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

function normalizeImages(payload) {
  const list = Array.isArray(payload.images) ? payload.images.slice() : [];
  if (payload.imageBase64) {
    list.push({ imageBase64: payload.imageBase64, mimeType: payload.mimeType });
  }

  const images = list
    .filter((img) => img && typeof img.imageBase64 === "string" && img.imageBase64.length > 0)
    .slice(0, MAX_IMAGES)
    .map((img) => ({
      data: img.imageBase64.replace(/^data:[^,]+,/, ""),
      mimeType:
        typeof img.mimeType === "string" && img.mimeType.startsWith("image/")
          ? img.mimeType
          : "image/jpeg"
    }));

  const total = images.reduce((sum, img) => sum + img.data.length, 0);
  if (total > MAX_TOTAL_BASE64) {
    throw new UserError(
      "Those photos are too large to scan together. Try one or two photos, or a smaller image.",
      413
    );
  }

  return images;
}

function isPrivateAddress(address) {
  const raw = String(address || "").toLowerCase().replace(/^\[|\]$/g, "");
  const withoutZone = raw.split("%")[0];
  if (!withoutZone) return true;

  if (withoutZone.includes(":")) {
    const mapped = withoutZone.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (withoutZone === "::1" || withoutZone === "::") return true;
    if (/^f[cd][0-9a-f]{0,2}:/.test(withoutZone)) return true; // fc00::/7 unique local
    if (/^fe[89ab][0-9a-f]?:/.test(withoutZone)) return true; // fe80::/10 link local
    if (/^ff[0-9a-f]{2}:/.test(withoutZone)) return true; // multicast
    if (/^2001:db8:/.test(withoutZone)) return true; // documentation range
    if (/^64:ff9b:/.test(withoutZone)) return true; // NAT64
    return false;
  }

  const match = withoutZone.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;

  const octets = match.slice(1).map(Number);
  if (octets.some((part) => part > 255)) return false;
  const [a, b, c] = octets;

  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function isBlockedHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;

  if (isPrivateAddress(host)) return true;

  const isIpv6 = host.includes(":");
  if (!isIpv6 && !host.includes(".")) return true; // single-label hosts resolve on private networks

  return [
    "localhost",
    ".localhost",
    ".local",
    ".internal",
    ".home.arpa",
    ".test",
    ".invalid",
    ".example"
  ].some((suffix) => (suffix.startsWith(".") ? host.endsWith(suffix) : host === suffix));
}

// Best-effort SSRF guard against DNS rebinding: a hostname can look public and
// still resolve to a private address. Lookup failures fall through so the fetch
// itself reports the problem.
async function hostnameResolvesPrivate(hostname) {
  try {
    const records = await Promise.race([
      lookup(hostname, { all: true, verbatim: true }),
      new Promise((resolve) => setTimeout(() => resolve([]), 1500))
    ]);
    return records.some((record) => isPrivateAddress(record.address));
  } catch {
    return false;
  }
}

async function assertSafeUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UserError("That link doesn't look valid. Try a full URL like https://example.com/event.");
  }

  if (!/^https?:$/.test(parsed.protocol)) {
    throw new UserError("Only http and https links are supported.");
  }
  if (parsed.username || parsed.password) {
    throw new UserError("Links with a username or password can't be scanned. Use the plain page URL.");
  }
  if (parsed.port && parsed.port !== "80" && parsed.port !== "443") {
    throw new UserError("That link uses a port we can't reach. Use the normal https:// link.");
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new UserError("That link points to a private network address and can't be scanned.");
  }
  if (await hostnameResolvesPrivate(parsed.hostname)) {
    throw new UserError("That link points to a private network address and can't be scanned.");
  }

  return parsed;
}

async function fetchPage(rawUrl) {
  let next = await assertSafeUrl(rawUrl);
  let response;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      response = await fetch(next.toString(), {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "EventSnap/1.0",
          accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5"
        }
      });
    } catch (err) {
      if (err?.name === "AbortError") {
        throw new UserError("That page took too long to load. Try a different link.");
      }
      throw new UserError("Could not load that link. Check the URL and try again.");
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) break;
      next = await assertSafeUrl(new URL(location, next).toString());
      continue;
    }
    break;
  }

  if (!response || (response.status >= 300 && response.status < 400)) {
    throw new UserError("That link redirects too many times. Try the final page URL.");
  }
  if (!response.ok) {
    throw new UserError(`That link returned an error (${response.status}). Check the URL and try again.`);
  }

  const contentType = response.headers.get("content-type") || "";
  if (!/text\/html|application\/xhtml\+xml|text\/plain|application\/xml/i.test(contentType)) {
    throw new UserError("That link is not a page we can read. Try a link to the event page itself.");
  }

  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > MAX_PAGE_BYTES) {
    throw new UserError("That page is too large to scan. Try a more specific event page.");
  }

  const html = (await response.text()).slice(0, MAX_PAGE_BYTES);

  return {
    url: next.toString(),
    text: htmlToText(html),
    jsonLd: extractJsonLdEvents(html)
  };
}

function clientIpFor(req) {
  return (
    req.headers.get("x-nf-client-connection-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown-ip"
  );
}

function dailyLimit() {
  const configured = Number(process.env.SCAN_DAILY_LIMIT);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : DEFAULT_DAILY_LIMIT;
}

function limitMessage(limit) {
  return `You have reached the daily limit of ${limit} scans for this network. Please try again tomorrow.`;
}

async function callGemini({ apiKey, model, parts }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

  try {
    return await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.1,
            thinkingConfig: { thinkingBudget: 0 }
          }
        })
      }
    );
  } finally {
    clearTimeout(timer);
  }
}

export default async (req) => {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  try {
    let payload;
    try {
      payload = await req.json();
    } catch {
      return json({ error: "Invalid request body. Send JSON with images, a url, or text." }, 400);
    }

    const images = normalizeImages(payload || {});
    const targetUrl = typeof payload?.url === "string" ? payload.url.trim() : "";
    const pastedText = typeof payload?.text === "string" ? payload.text.trim() : "";

    if (!images.length && !targetUrl && !pastedText) {
      return json({ error: "Add a photo, a link or some invite text to scan." }, 400);
    }
    if (pastedText.length > MAX_TEXT_CHARS) {
      return json({ error: "That text is too long. Paste just the event details." }, 413);
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.error("GEMINI_API_KEY is not set in the function environment.");
      return json(
        {
          error:
            "Scanning is not configured on the server yet (GEMINI_API_KEY is missing). Add it to .env and restart netlify dev."
        },
        500
      );
    }

    const limit = dailyLimit();
    const today = new Date().toISOString().split("T")[0];
    const storageKey = `${today}_${clientIpFor(req)}`;
    const store = getStore("eventsnap-limits");

    let currentCount = 0;
    try {
      const existing = await store.get(storageKey);
      if (existing) currentCount = parseInt(existing, 10) || 0;
    } catch (blobErr) {
      console.error("Blob read warning:", blobErr);
    }

    if (currentCount >= limit) {
      return json({ limitReached: true, count: currentCount, limit, error: limitMessage(limit) }, 429);
    }

    const page = targetUrl ? await fetchPage(targetUrl) : null;

    const prompt = buildPrompt({
      page,
      text: pastedText.slice(0, MAX_TEXT_CHARS),
      jsonLd: page?.jsonLd,
      clientTimezone: typeof payload?.timezone === "string" ? payload.timezone : "",
      nowIso: new Date().toISOString()
    });

    const parts = [{ text: prompt }];
    for (const image of images) {
      parts.push({ inline_data: { mime_type: image.mimeType, data: image.data } });
    }

    const model = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";
    let geminiResponse;
    try {
      geminiResponse = await callGemini({ apiKey, model, parts });
    } catch (geminiErr) {
      if (geminiErr?.name === "AbortError") {
        return json({ error: "Reading that took too long. Try a sharper photo or a shorter page." }, 504);
      }
      throw geminiErr;
    }

    if (!geminiResponse.ok) {
      const detail = await geminiResponse.text().catch(() => "");
      console.error("Gemini API error:", geminiResponse.status, detail.slice(0, 500));

      if ([400, 401, 403].includes(geminiResponse.status)) {
        return json({ error: "The AI service rejected the request. Check that GEMINI_API_KEY is valid." }, 502);
      }
      if (geminiResponse.status === 429) {
        return json({ error: "The AI service is busy right now. Please try again in a moment." }, 503);
      }
      return json({ error: "The AI service is unavailable right now. Please try again." }, 502);
    }

    const geminiResult = await geminiResponse.json();
    const rawText = geminiResult?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!rawText) {
      console.error("Gemini returned no text for a scan.");
      return json({ error: "We could not read anything on that. Try a clearer photo." }, 502);
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      // Never log the model output itself: it can contain personal details.
      console.error("Gemini returned non-JSON text, length:", rawText.length);
      return json({ error: "That scan came back in an unexpected shape. Please try again." }, 502);
    }

    const result = normalizeParsedEvents(parsed);
    const countable = result.events.filter(isEventCountable);

    if (countable.length) {
      currentCount += 1;
      try {
        // Read-modify-write: two simultaneous scans can lose one increment.
        // Acceptable for a courtesy limit; the daily cap is not a security control.
        await store.set(storageKey, String(currentCount));
      } catch (writeErr) {
        console.error("Blob write warning:", writeErr);
      }
    }

    return json({
      ...result,
      maxEvents: MAX_EVENTS,
      count: currentCount,
      limit,
      remaining: Math.max(0, limit - currentCount)
    });
  } catch (err) {
    if (err instanceof UserError) {
      return json({ error: err.message }, err.status);
    }
    console.error("Scan failed:", err?.message || err);
    return json({ error: "Something went wrong while reading that. Please try again." }, 500);
  }
};
