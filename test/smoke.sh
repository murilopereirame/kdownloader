#!/bin/sh
# Starts the Docker image with empty mounted folders and downloads a file and a locked RAR archive with it. Also opens the captcha browser.
set -eu
dir=$(mktemp -d)
cookies="$dir/cookies"
docker network create kd-smoke >/dev/null
trap 'docker logs kd-smoke-app || true; docker rm -f kd-smoke-app kd-smoke-site >/dev/null; docker network rm kd-smoke >/dev/null' EXIT

docker run -d --name kd-smoke-site --network kd-smoke \
  -v "$(cd "$(dirname "$0")" && pwd)/fixtures:/fixtures:ro" --entrypoint node "$1" -e '
  const file = Buffer.alloc(3000000, "kdownloader");
  require("http").createServer((req, res) => {
    const data = req.url.endsWith(".rar") ? require("fs").readFileSync("/fixtures" + req.url) : file;
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
    const start = range ? +range[1] : 0, end = range && range[2] ? +range[2] : data.length - 1;
    res.writeHead(range ? 206 : 200, { "content-length": end - start + 1, "accept-ranges": "bytes",
      ...(range && { "content-range": `bytes ${start}-${end}/${data.length}` }) });
    res.end(data.subarray(start, end + 1));
  }).listen(80);' >/dev/null
docker run -d --name kd-smoke-app --network kd-smoke -p 127.0.0.1:18080:8080 \
  -e PUID="$(id -u)" -e PGID="$(id -g)" -v "$dir/data:/data" -v "$dir/downloads:/downloads" "$1" >/dev/null

call() {
  curl -fsS -b "$cookies" -c "$cookies" -H 'x-kdownloader: 1' -H 'content-type: application/json' "$@"
}
url=http://127.0.0.1:18080
for _ in $(seq 30); do
  curl -fs "$url/api/health" >/dev/null && break
  sleep 1
done
curl -fsS "$url/" | grep -q '<title>KDownloader</title>'
call "$url/api/setup" -d '{"username":"smoke","password":"smoke-test-1"}' >/dev/null
call "$url/api/downloads" -d '{"folder":"","unpack":false,"password":"","deleteArchives":false,"items":[{"url":"http://kd-smoke-site/file.bin","name":"file.bin","size":0,"routeId":1}]}' >/dev/null
for _ in $(seq 30); do
  call "$url/api/downloads" | grep -q '"status":"done"' && break
  sleep 1
done
file="$dir/downloads/smoke/file.bin"
test "$(wc -c <"$file")" = 3000000
test "$(stat -c %u "$file")" = "$(id -u)"

part() { printf '{"url":"http://kd-smoke-site/%s","name":"%s","size":0,"routeId":1}' "$1" "$1"; }
parts="$(part trip.part1.rar),$(part trip.part2.rar),$(part trip.part3.rar)"
call "$url/api/downloads" -d "{\"folder\":\"\",\"unpack\":true,\"password\":\"sesame\",\"deleteArchives\":true,\"items\":[$parts]}" >/dev/null
for _ in $(seq 30); do
  test -f "$dir/downloads/smoke/trip/notes [1].txt" && break
  sleep 1
done
test "$(cat "$dir/downloads/smoke/trip/notes [1].txt")" = 'unpacked fine'
test "$(stat -c %u "$dir/downloads/smoke/trip/photo.jpg")" = "$(id -u)"

# The captcha browser starts and passes a file on.
docker exec -u "$(id -u):$(id -g)" kd-smoke-app node --input-type=module -e '
  const { Browser } = await import("/app/dist/server/browser.js");
  const options = { url: "http://kd-smoke-site/file.bin", buttons: [], proxy: null, width: 1024, height: 720, accept: async () => true };
  const link = await new Browser("/usr/bin/chromium").fetch(options, AbortSignal.timeout(60000));
  if (link?.url !== options.url) throw new Error("The captcha browser found no file");
  process.exit();'

docker stop -t 15 kd-smoke-app >/dev/null
test "$(docker inspect -f '{{.State.ExitCode}}' kd-smoke-app)" = 0
echo 'The image works.'
