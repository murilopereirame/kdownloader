#!/bin/sh
# Starts the Docker image with empty mounted folders and downloads one file with it.
set -eu
dir=$(mktemp -d)
cookies="$dir/cookies"
docker network create kd-smoke >/dev/null
trap 'docker logs kd-smoke-app || true; docker rm -f kd-smoke-app kd-smoke-site >/dev/null; docker network rm kd-smoke >/dev/null' EXIT

docker run -d --name kd-smoke-site --network kd-smoke --entrypoint node "$1" -e '
  const data = Buffer.alloc(3000000, "kdownloader");
  require("http").createServer((req, res) => {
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
call "$url/api/downloads" -d '{"folder":"","items":[{"url":"http://kd-smoke-site/file.bin","name":"file.bin","size":0,"routeId":1}]}' >/dev/null
for _ in $(seq 30); do
  call "$url/api/downloads" | grep -q '"status":"done"' && break
  sleep 1
done
file="$dir/downloads/smoke/file.bin"
test "$(wc -c <"$file")" = 3000000
test "$(stat -c %u "$file")" = "$(id -u)"
docker stop -t 15 kd-smoke-app >/dev/null
test "$(docker inspect -f '{{.State.ExitCode}}' kd-smoke-app)" = 0
echo 'The image works.'
