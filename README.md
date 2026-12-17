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
2. For location, proxy **Aira's hostname** through Cloudflare and enable [Add visitor location headers](https://developers.cloudflare.com/rules/transform/managed-transforms/reference/#add-visitor-location-headers). Restrict direct access to the origin so callers cannot supply their own location headers. Then set `VISIT_TRUST_CLOUDFLARE=true`. Without trusted headers the email says location unavailable. VPNs and mobile networks can affect accuracy.
3. Redeploy Aira and include this once in each site's shared HTML layout. Replace the hostname if self-hosting.

```html
<script defer crossorigin="anonymous" referrerpolicy="origin" src="https://aira.kreyon.in/visit.js"></script>
```

If using CSP, allow the Aira origin in both `script-src` and `connect-src`. Load the script after consent where appropriate. The script sends a bodyless POST with the site origin, omits cookies and excludes page paths and query strings. Aira and its proxy receive normal network metadata. The visit handler does not store IPs or use a third-party lookup API.

Open a new tab and check the network panel for `POST /v1/visits`. A 204 means Resend accepted the email. A 403 indicates an unlisted origin, 429 means the limit was reached, and 502 indicates mail failure. Alerts are best effort with no queue. Refreshes within 30 minutes of the last page load in the same tab are suppressed when session storage works. A new tab can trigger another alert.

The endpoint is public. Origin checks limit browser access but scripts outside browsers can forge headers. Each Aira process allows 10 attempts per rolling minute and 60 per rolling hour across all sites. Excess attempts are dropped. Apply edge rate limits for additional abuse protection.
