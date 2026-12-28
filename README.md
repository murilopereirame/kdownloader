# KDownloader

A download manager you run on your own computer and use from your browser. Paste links, pick how they reach the internet, and leave it running.

**Works now**

- Several connections per file, with pause and resume. Downloads go on where they stopped, even after a restart.
- Split archives are grouped in one folder. The app says which parts are missing, and lets you add them later.
- RAR, ZIP and 7z archives are unpacked when all parts are there. Locked ones are opened with your saved passwords.
- HTTP proxies, SOCKS5 proxies and WireGuard VPNs, chosen for each site or each download. If one drops, its downloads pause. They never switch to your normal connection.
- Accounts, each with their own list and folder.

**Not there yet**

- File sites that hand out files through their own pages, such as MediaFire or Gofile, including captchas and FlareSolverr. For now, use links that lead straight to a file.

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

## Settings in docker-compose

| Variable | Meaning | Default |
| --- | --- | --- |
| `PUID`, `PGID` | User and group that own the files on Linux | `1000` |
| `VPN_1`, `VPN_2`, … | HTTP proxy address of a VPN container | none |
| `VPN_1_NAME`, … | Name for that VPN | its country |
| `IP_CHECK_URL` | Service asked, through each route, which address websites see. Has to return JSON with `ip`, and can add `city` and `country` | `https://ipinfo.io/json` |

The address check runs when the app starts, when you add a proxy, and when you ask for it in the settings.

## Development

You need Node.js 22.19 or newer, aria2, and 7-Zip with RAR support (`7zip` and `7zip-rar` on Debian and Ubuntu).

```sh
npm install
npm run dev:server   # in one terminal
npm run dev:web      # in another, then open http://localhost:5173
npm test
```

The server is in `src/server`, the web page in `src/web`. The tests run real downloads against small local sites and proxies.
