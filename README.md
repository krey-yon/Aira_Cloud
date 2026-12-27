# aira-on-cloud

To install dependencies:

```bash
bun install
```

To run:

```bash
bun run index.ts
```

This project was created using `bun init` in bun v1.3.6. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.

## Website visit emails

Aira sends a Resend email to `AIRA_NOTIFY_EMAIL` with the site, time in India and approximate city or country when available. It uses the existing server-side `RESEND` or `RESEND_API_KEY` and `RESEND_FROM` settings.

1. In Coolify, set `VISIT_ORIGINS=https://example.com,https://www.example.com` with your own exact origins. Include the scheme and any nonstandard port. Omit paths and trailing slashes. An empty list disables alerts.
2. For local city, region and country detection, set server secrets `MAXMIND_ACCOUNT_ID` and `MAXMIND_LICENSE_KEY` from a [GeoLite2 account](https://www.maxmind.com/en/geolite2/signup). Persist `/app/data` in Coolify. With visits enabled, Aira downloads GeoLite2 City in the background, checks every six hours, and refreshes files at least a day old. It validates each replacement and keeps the previous database on failure. The first visits during setup may have limited location data. Alternatively mount a maintained city database at `GEOLITE_DB_PATH` (default `./data/GeoLite2-City.mmdb`) and omit the secrets.
3. Choose the IP source for **Aira's hostname**. Restrict direct access to the origin before trusting proxy headers.
   - For direct connections, leave both proxy settings unset. Aira uses the socket address.
   - Behind a known reverse proxy, set `VISIT_TRUSTED_PROXY_HOPS=1` only if that proxy appends the actual client IP to or overwrites `X-Forwarded-For`. The value selects the address counting from the right. Verify the chain before increasing it.
   - For a Cloudflare-only origin, set `VISIT_TRUST_CLOUDFLARE=true`. This takes precedence over proxy hops. Aira uses `CF-Connecting-IP` for local lookup and honors trusted [visitor location headers](https://developers.cloudflare.com/rules/transform/managed-transforms/reference/#add-visitor-location-headers) when present. A country alone can be supplemented with a matching local city. VPNs and mobile networks can affect accuracy.
4. Redeploy Aira and include this once in each site's shared HTML layout. Replace the hostname if self-hosting.

```html
<script defer crossorigin="anonymous" referrerpolicy="origin" src="https://aira.kreyon.in/visit.js"></script>
```

Revisit history is stored in SQLite at `/app/data/visits.sqlite` (override `VISIT_DB`). Visitors are keyed by an HMAC-SHA256 of the IP using `VISIT_HASH_SECRET` (falls back to `CLOUD_TOKEN`); raw IPs are never stored. Repeat visits include the visit number, previous visit dates and times in the alert.

When GeoLite2 returns coordinates, the email also embeds a static map centered on the most specific available level (city, region or country) and links to OpenStreetMap. Map images load from `static-maps.yandex.ru`.

If using CSP, allow the Aira origin in both `script-src` and `connect-src`. Load the script after consent where appropriate. The script sends a text/plain POST with the page pathname, referrer hostname, browser language, time zone and screen dimensions. It omits cookies, query strings and fragments. Avoid loading it on routes with secrets or personal data in the path. Aira derives browser, OS and device from the user agent. The visit handler performs IP lookups in memory and excludes raw IPs and user agents from emails. Proxy logs are separate. GeoLite2 data is created by [MaxMind](https://www.maxmind.com/).

Open a new tab and check the network panel for `POST /v1/visits`. A 204 means Resend accepted the email. A 403 indicates an unlisted origin, 429 means the limit was reached, and 502 indicates mail failure. Alerts are best effort with no queue. Refreshes within 30 minutes of the last page load in the same tab are suppressed when session storage works. A new tab can trigger another alert.

The endpoint is public. Origin checks limit browser access but scripts outside browsers can forge headers. Each Aira process allows 10 attempts per rolling minute and 60 per rolling hour across all sites. Excess attempts are dropped. Apply edge rate limits for additional abuse protection.

The authenticated `/v1/visits/ingest` route remains available for the optional
Cloudflare Worker (`VISIT_SHARED_SECRET`). Local GeoLite2 lookups on `/v1/visits`
do not depend on Cloudflare.
