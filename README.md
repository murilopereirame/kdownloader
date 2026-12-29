<p align="center">
  <img src="src/web/public/icon.svg" alt="" width="112" />
</p>
<h1 align="center">KDownloader</h1>
<p align="center">
  A download manager you run on your own computer and use from your browser.<br />
  Paste links, pick how they reach the internet, and leave it running.
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/downloads-dark.png" />
  <img src="docs/screenshots/downloads-light.png" alt="The list of downloads. Each has a bar with one block for each file, its speed, and buttons to pause and remove it." />
</picture>

**Works now**

- Several connections per file, with pause and resume. Downloads go on where they stopped, even after a restart.
- Split archives are grouped in one folder. The app says which parts are missing, and lets you add them later.
- RAR, ZIP and 7z archives are unpacked when all parts are there. Locked ones are opened with your saved passwords.
- HTTP proxies, SOCKS5 proxies and WireGuard VPNs, chosen for each site or each download. If one drops, its downloads pause. They never switch to your normal connection.
- Accounts, each with their own list and folder.
- Webhooks that tell you when a download needs a captcha or a password, finishes or fails.
- Links from Google Drive, MediaFire, Gofile, Rootz, 1fichier, VikingFile, DataNodes, AkiraBox and Mocha. Folders work for the first three and Mocha.
- Short links and pages that send you on by themselves are followed, until they lead to one of these sites or to a file.
- Pages behind a Cloudflare check are opened with [FlareSolverr](https://github.com/FlareSolverr/FlareSolverr). When a site asks for a captcha, you solve it inside the app, in a browser that uses the same route as the download.

**Not there yet**

- Paid accounts for these sites.

## Screenshots

The page comes in light and dark. It follows your device until you pick one under **Theme**.

| | Light | Dark |
| --- | --- | --- |
| Downloads | ![Downloads, light](docs/screenshots/downloads-light.png) | ![Downloads, dark](docs/screenshots/downloads-dark.png) |
| Add links | ![Add links, light](docs/screenshots/add-links-light.png) | ![Add links, dark](docs/screenshots/add-links-dark.png) |
| Settings | ![Settings, light](docs/screenshots/settings-light.png) | ![Settings, dark](docs/screenshots/settings-dark.png) |
| On a phone | <img src="docs/screenshots/phone-light.png" alt="Downloads on a phone, light" width="260" /> | <img src="docs/screenshots/phone-dark.png" alt="Downloads on a phone, dark" width="260" /> |

## Start

You need [Docker](https://docs.docker.com/get-docker/).

```sh
git clone https://github.com/murilopereirame/kdownloader
cd kdownloader
docker compose up -d --build
```

Open <http://localhost:8080> and create the first account. Do this right away, because whoever opens the page first becomes the admin.

Files go to `downloads/<your name>` next to `docker-compose.yml`. To save them somewhere else, copy `.env.example` to `.env` and set `DOWNLOADS`.

Only your own computer can open the page. To allow others on your network, change the port in `docker-compose.yml` to `"8080:8080"`. Put a reverse proxy with HTTPS in front before you open it to the internet.

## Use a VPN

The VPN runs in its own container ([Gluetun](https://github.com/qdm12/gluetun)), so it doesn't touch the rest of your computer.

1. Get a WireGuard file from your VPN provider and save it as `wg0.conf` next to `docker-compose.yml`. Its `Endpoint` has to be an IP address, not a name.
2. Copy `.env.example` to `.env` and remove the `#` from `COMPOSE_PROFILES` and `VPN_1`.
3. Run `docker compose up -d` again.

The VPN shows up under **Settings, Routes**, named after the country it leads to. If it says that sites still see your normal address, the VPN isn't working.

For a second location, copy the `vpn` service under a new name with its own WireGuard file, and add `VPN_2: http://<that name>:8888` to the `kdownloader` service.

## Use a proxy

Add it in the app under **Settings, Routes**. A user name and password are optional. They are stored unencrypted in the `data` folder, like your archive passwords, so keep that folder private.

## Links with a password

When a link has a password, **Add links** shows a field for it. This works for 1fichier, Gofile, MediaFire, Mocha and Rootz. For DataNodes you type it on the page that opens for the captcha. If a password turns out to be wrong, the download waits, and its key button takes a new one.

1fichier only tells the name of a locked file when its download starts. Until then the app shows the code of the link. Several locked links added together stay together, so the parts of an archive still get unpacked.

## Captchas

VikingFile, DataNodes, AkiraBox and Mocha ask for a captcha for every file. The download then says **Solve a captcha**. Press its check mark, tick the box on the page that opens, and the download starts by itself. A pause doesn't need a new captcha unless the link has run out.

Links from FileDitch work too. FileDitch checks the browser by itself, without a captcha. The app opens its page in the background, which takes a few seconds per file.

1fichier refuses servers, proxies and VPNs, and gives one file at a time.

Docker doesn't let Chromium use its own sandbox, so the container is what separates these pages from the rest of your computer.

## Webhooks

Under **Settings, Webhooks** each person can add addresses that get a message when one of their downloads needs a captcha, needs a password, finishes or fails. There are examples for Discord, Gotify, ntfy, Slack and Telegram, and you can write the headers and the body yourself for anything else that takes a POST request.

These values are filled in, in the body and in the headers:

| Value | Example |
| --- | --- |
| `{{event}}` | `captcha`, `password`, `finished` or `failed` |
| `{{title}}` | `Captcha needed` |
| `{{message}}` | `trip waits for a captcha from vikingfile.com.` |
| `{{name}}` | Name of the download |
| `{{file}}` | The file it is about, or the first one |
| `{{site}}` | `vikingfile.com` |
| `{{error}}` | What went wrong, only for `failed` |
| `{{folder}}` | Where the files are |
| `{{size}}`, `{{bytes}}` | `1.5 GB`, `1500000000` |
| `{{time}}` | `2026-12-28T16:50:00.000Z` |

In a JSON body, put text values between quotes. Special characters in them are escaped for you. For different messages, add a webhook for each event.

Webhooks use your normal connection, not a proxy or VPN. A download of many parts sends one message for each event, not one for each part. When an address doesn't answer, KDownloader tries three more times within about three minutes. Tokens in the address and headers are stored unencrypted in the `data` folder.

## Settings in docker-compose

| Variable | Meaning | Default |
| --- | --- | --- |
| `PUID`, `PGID` | User and group that own the files on Linux | `1000` |
| `VPN_1`, `VPN_2`, … | HTTP proxy address of a VPN container | none |
| `VPN_1_NAME`, … | Name for that VPN | its country |
| `FLARESOLVERR_URL` | Address of FlareSolverr. Without it, Cloudflare pages go straight to the captcha browser | none |
| `IP_CHECK_URL` | Service asked, through each route, which address websites see. Has to return JSON with `ip`, and can add `city` and `country` | `https://ipinfo.io/json` |

The address check runs when the app starts, when you add a proxy, and when you ask for it in the settings.

## Development

You need Node.js 22.19 or newer, aria2, and 7-Zip with RAR support (`7zip` and `7zip-rar` on Debian and Ubuntu). The captcha browser also needs Chromium, `xvfb` and `xdotool`.

```sh
npm install
npm run dev:server   # in one terminal
npm run dev:web      # in another, then open http://localhost:5173
npm test
```

The server is in `src/server`, the web page in `src/web`. The page is made with [Svelte](https://svelte.dev) and [shadcn-svelte](https://www.shadcn-svelte.com), whose components are in `src/web/lib/components/ui`. Add more with `npx shadcn-svelte@latest add <name>`. The colors are in `src/web/app.css`. The tests run real downloads against small local sites and proxies. Set `BROWSER_PATH` to your Chrome or Chromium to include the tests of the captcha browser. Each file site has its own file in `src/server/sites`.
