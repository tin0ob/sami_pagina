# Samuel Guajardo — portfolio

A complete portfolio for Samuel: the **original repo design** with its fixed *fondo 3* background, the negative/inverted version in Spanish mode, logo hero, vertical photo scroll and biography — plus a password-protected admin and an automatically generated CV PDF.

**Live:** <https://sami.c0ns.gripe/> · **Admin:** <https://sami.c0ns.gripe/admin> (password `sami123`) · **CV:** <https://sami.c0ns.gripe/portfolio.pdf> · **GitHub:** <https://github.com/tin0ob/sami_pagina>

## Public design

The public site deliberately follows the original `index.html` from the repo:

- Fixed background image (`fondo/fondo3`) with the **negative/inverted version when switching to Spanish** (`body.negative`): background, logo, every gallery photo, the biography text and the footer all invert. English is the normal/positive version.
- Only the original language toggle (**EN first, ES second**) and dots navigation are fixed on top — no top bar, no chapter cards, no extra panels.
- The logo hero with its scroll hint and 3-second reveal.
- The old horizontal carousel is replaced by a **vertical scroll**: every photo keeps its ratio and fits the viewport (`max-height: 78svh; max-width: 86vw`), with compact spacing between pictures and no captions or extra chrome on top of them.
- At the end: the biography with the **Obra / Selected works** list, then a footer in the **Patri-site format** — centred wordmark, small subtitle and a row of icon + text links for **Instagram, email, WhatsApp and CV**. On small screens the labels collapse to icons, like Patri's footer.
- The site is in English by default; Spanish is the second toggle option and activates the negative version. The chosen language is stored in `localStorage` (`sg:lang`).

All copy and photos are editable from the admin. The typeface, colours and background are fixed to the repo design; the old Design tab was removed on purpose.

## Quick start

### Docker

From the project root:

```bash
docker compose up -d --build
```

Then open:

- Site: <http://127.0.0.1:3005/>
- Admin: <http://127.0.0.1:3005/admin>
- CV PDF: <http://127.0.0.1:3005/portfolio.pdf>

The container binds to `127.0.0.1:3005` so a host reverse proxy (Caddy on the droplet) can expose it. Change the host port with `HOST_PORT=...` in a local `.env`.

### Without Docker

Requires Node.js 20+ (Node 22 is used in the image).

```bash
npm ci
npm start
```

The server listens on <http://127.0.0.1:3000>. For a different port or data directory:

```bash
PORT=3100 DATA_DIR=./data ADMIN_PASSWORD='sami123' npm start
```

### Tests

```bash
npm test
```

The suite covers the public API, admin authentication, content editing, legacy-schema migration, media upload/ordering/removal, PDF generation and replacement, validation, XSS-safe content injection and PDF layout.

## Admin guide

Open `/admin` and enter the password. The password is `sami123` by default and can be set with `ADMIN_PASSWORD`. Sessions are HttpOnly, SameSite=Strict cookies and last seven days.

The admin has three tabs. Changes stay local until **Save changes** is pressed; a dot and the browser title show unsaved work.

### Site content

- **Profile & biography:** name (used in the bio title, footer wordmark, page title), footer subtitle in EN/ES (e.g. Photography / Fotografía) and the biography in EN/ES.
- **Selected works:** the list heading in EN/ES (Obra / Selected works) and up to 12 entries in each language. Leave the list empty to hide it.
- **Contact & footer:** email, Instagram URL or `@handle`, WhatsApp number with country code (e.g. `+34 600 000 000`) and the CV link label in EN/ES.

Saving updates the live site immediately and rebuilds the generated PDF (unless a custom PDF is active).

### Images

- **Add:** drop files into the upload box or choose up to 8 at a time. JPG, PNG, WebP and AVIF up to 20 MB each. Each upload is auto-oriented, optimised to 2400 px, and gets a 760 px thumbnail and a 1500 px PDF variant.
- **CV grid toggle:** decides whether a photo appears in the generated PDF.
- **Order:** ↑ and ↓ reorder both the vertical gallery and the PDF grid.
- **Alt text:** optional accessibility description per photo.
- **Remove:** × removes the photo from the site. Uploaded files are deleted after saving; seeded files can be restored by resetting the data volume.
- **Save changes** applies removals, order, alt text and CV selection together.

The public gallery and the PDF grid are built in the order shown in the admin.

### CV & PDF

- **CV cover:** name, subtitle, **page 2 heading** (`BTS` by default, shown top-left above the photo grid with the same size as the CV subtitle), section heading and footer.
- **Selected productions & clients:** add, edit, reorder or remove entries (date, role, production/client, credit). Empty entries are ignored. Long lines wrap and extra pages are added automatically.
- The generated PDF is A4. Page 1 is the typographic CV. Page 2 starts with the editable heading (`BTS`), then an auto-fitting, justified grid of all photos marked **CV grid**. Rows are balanced automatically so the last row is not an orphaned giant image; if the grid can fit with a small reduction it stays on the heading page, otherwise more pages are added.
- **Upload replacement PDF:** replaces `/portfolio.pdf` immediately with a hand-designed PDF (max 30 MB). It is validated to start with `%PDF-`.
- **Generate from CV entries / Rebuild from CV entries:** regenerates the PDF and removes any custom upload.
- **Remove custom PDF:** deletes the uploaded file and restores the generated CV.
- While a custom PDF is active, editing CV entries saves the text but does not change the served PDF until you press **Generate from CV entries**.

The footer link uses `download`, while the URL stays `/portfolio.pdf`.

### WhatsApp default

The repo did not contain a WhatsApp number, so the field is empty by default. The footer still shows the WhatsApp icon/format, linking to a generic WhatsApp share screen until a number with country code is set in **Site content → Contact & footer**.

## Deployment on the droplet

The droplet at `206.81.4.149` runs a shared Caddy for other apps. The deploy script follows the same pattern: a container on localhost and a Caddy vhost.

From the project root:

```bash
SAMI_SSH_PASS='<root SSH password>' ./scripts/deploy-droplet.sh
```

If the droplet password is stored in `DROPLET_PASS`, the script uses that as a fallback. SSH keys/agent also work when no password variable is set.

What the script does:

1. Syncs the production source (no `node_modules`, tests or `.env`) to `/opt/sami-site/app`.
2. Builds the Docker image **on the droplet** while the old container stays up.
3. Creates `/opt/sami-site/app.env` (mode 600) on first run with `ADMIN_PASSWORD=sami123` and a random `SESSION_SECRET`. Later runs keep the existing file and secrets.
4. Starts/replaces the `sami-site` container on `127.0.0.1:3005` with the named volume `sami-site-data` mounted at `/app/data`.
5. Adds the `sami.c0ns.gripe` vhost if missing, validates the Caddyfile and reloads Caddy; on validation failure it restores the previous Caddyfile.
6. Waits for `http://127.0.0.1:3005/api/health` inside the droplet.

The existing vhost is:

```caddyfile
sami.c0ns.gripe {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3005
	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "strict-origin-when-cross-origin"
	}
}
```

Useful variables:

| Variable | Default |
| --- | --- |
| `SAMI_HOST` | `root@206.81.4.149` |
| `SAMI_DOMAIN` | `sami.c0ns.gripe` |
| `SAMI_DIR` | `/opt/sami-site/app` |
| `SAMI_ENV_FILE` | `/opt/sami-site/app.env` |
| `SAMI_PORT` | `3005` |
| `SAMI_ADMIN_PASSWORD` | `sami123` (only used when creating the env file) |
| `SAMI_SESSION_SECRET` | random 32-byte hex (only used when creating the env file) |
| `SAMI_SSH_PASS` / `DROPLET_PASS` | — (otherwise SSH key/agent auth) |

The shared droplet has fail2ban: do not run several deploys at once or make repeated password SSH attempts.

### Manual equivalent on the droplet

```bash
cd /opt/sami-site/app
docker build -t sami-site:latest .
docker rm -f sami-site 2>/dev/null || true
docker run -d --name sami-site --restart unless-stopped \
  -p 127.0.0.1:3005:3000 \
  -v sami-site-data:/app/data \
  --env-file /opt/sami-site/app.env \
  -e NODE_ENV=production -e PORT=3000 -e DATA_DIR=/app/data -e TZ=Europe/Madrid \
  sami-site:latest
```

Then validate and reload Caddy:

```bash
docker exec caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker exec caddy caddy reload --config /etc/caddy/Caddyfile
```

## Data, backups and resets

Runtime data lives in `DATA_DIR` (`/app/data` in Docker, `./data` locally):

```
data/
  content.json                # site copy, CV entries, media list and PDF state
  portfolio.generated.pdf     # generated CV
  portfolio.custom.pdf        # only while a custom PDF is active
  uploads/
    u-….jpg                   # full-size upload (2400 px)
    thumbs/u-…_thumb.jpg
    pdf/u-…_pdf.jpg
  .session-secret             # only if SESSION_SECRET is not set
```

- The first start copies `seed/content.json` into `data/content.json` and generates the PDF.
- Older schema-1 data (from the first deployed version with the horizontal design) is migrated automatically on start: the repo-design content fields are restored, the photo library/uploads are kept, and the PDF is regenerated. Any schema-1 theme/custom-design settings are intentionally dropped.
- Seeded photos and fonts live in the image under `public/`; uploaded files live in the volume.
- To reset the site copy to the seed, stop the container and remove the volume (this also deletes uploads and custom PDF):

```bash
docker rm -f sami-site
docker volume rm sami-site-data
```

- Backup (droplet deployment uses the named volume `sami-site-data`):

```bash
docker run --rm -v sami-site-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/sami-site-data-$(date +%F).tgz -C /data .
```

With plain `docker compose`, the volume is usually named `app_sami-data` (project-name prefix). Check with `docker volume ls`.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Port inside the container / local server |
| `HOST` | `0.0.0.0` | Bind address |
| `DATA_DIR` | `./data` locally, `/app/data` in Docker | Persistent content and uploads |
| `ADMIN_PASSWORD` | `sami123` | Password for `/admin` |
| `SESSION_SECRET` | random, stored in `data/.session-secret` | Signs admin cookies; set it to keep sessions across secret-file loss |
| `NODE_ENV` | `production` in Docker | Runtime mode |

## How the generation works

- `src/app.js` — Express app, routes, auth guard, uploads, media workspace, PDF uploads.
- `src/pdf.js` — PDFKit layout: CV text flow (automatic page breaks) and the DP-balanced justified image grid; footers/page numbers on every page.
- `src/validate.js` — server-side validation/whitelisting for the simplified content and CV fields.
- `src/store.js` — atomic JSON persistence, seeded data bootstrap, schema migration, PDF paths.
- `src/auth.js` — HMAC-signed seven-day cookie, constant-time password comparison, login rate limiting.
- `public/index.html`, `public/css/site.css`, `public/js/site.js` — public site following the original repo design: fixed background (negative in Spanish), logo hero, vertical gallery, biography and Patri-style footer.
- `public/admin/` — admin login, forms and image workspace.
- `public/images/`, `public/thumbs/`, `public/pdf-images/` — optimised seed photo variants.
- `public/fonts/` — self-hosted Playfair Display plus TTF files used by PDFKit.
- `scripts/deploy-droplet.sh` — Docker/Caddy deployment helper.

Security notes:

- Admin cookies are HttpOnly, SameSite=Strict and Secure when the request arrives over HTTPS (Caddy sets `X-Forwarded-Proto`).
- Login attempts are limited to 10 failures per IP per 10 minutes.
- Uploads are type-checked and processed through Sharp; SVG uploads are not accepted.
- Content JSON injected into `/site-content.js` escapes `<`, `>`, `&` and line separators to prevent script breakout.
- The admin HTML/API responses are `no-store`; no admin data is included on the public site except the portfolio content itself.
- Change the default password for a public deployment. `sami123` is intentionally kept as the requested default.
