#!/usr/bin/env bash
set -euo pipefail

install_dir="${FLOWPLAN_INSTALL_DIR:-/opt/flowplan}"
data_dir="${FLOWPLAN_DATA_DIR:-/var/lib/flowplan}"
runtime_dir="${RUNTIME_DIRECTORY:-/run/flowplan-update}"
port="${PORT:-3000}"
release_api=https://api.github.com/repos/NageNalock/flowplan/releases/latest
current="$install_dir/current"
database="$data_dir/flowplan.sqlite"
maintenance="$runtime_dir/maintenance"

mkdir -p "$install_dir/releases" "$runtime_dir"
exec 9>"$install_dir/update.lock"
flock -n 9 || exit 0

release=$(curl -fsS --retry 2 --max-time 30 "$release_api")
tag=$(jq -er '.tag_name' <<< "$release")
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
previous=$(readlink "$current" || true)
if [[ -n "$previous" ]]; then
  installed=$(cat "$current/VERSION")
  if [[ $(printf '%s\n' "$installed" "${tag#v}" | sort -V | tail -1) == "$installed" ]]; then exit 0; fi
fi
if [[ -f "$install_dir/failed-release" && $(cat "$install_dir/failed-release") == "$tag" ]]; then exit 0; fi

asset=$(jq -ec '.assets[] | select(.name == "flowplan-linux-x64.tar.gz" and .state == "uploaded")' <<< "$release")
url=$(jq -er '.browser_download_url' <<< "$asset")
digest=$(jq -er '.digest | select(test("^sha256:[a-f0-9]{64}$"))' <<< "$asset")
work=$(mktemp -d "$install_dir/.update.XXXXXX")
archive="$work/flowplan.tar.gz"
next="$install_dir/releases/$tag"
snapshot="$work/rollback.sqlite"
updating=false

switch_to() {
  ln -s "$1" "$work/current"
  mv -Tf "$work/current" "$current"
}

finish() {
  result=$?
  if "$updating"; then
    if [[ $(readlink "$current" || true) == "$next" ]]; then
      systemctl stop flowplan.service
      if [[ -f "$snapshot" ]]; then
        rm -f "$database-wal" "$database-shm"
        install -o flowplan -g flowplan -m 0600 "$snapshot" "$database"
      fi
      if [[ -n "$previous" ]]; then switch_to "$previous"; else rm -f "$current"; fi
    fi
    if [[ -n "$previous" ]]; then
      systemctl reset-failed flowplan.service || true
      systemctl start flowplan.service
    fi
    rm -rf "$next"
    printf '%s\n' "$tag" > "$install_dir/failed-release"
    printf 'Could not start %s. Reverted to the previous installation.\n' "$tag" >&2
  fi
  rm -f "$maintenance"
  rm -rf "$work"
  exit "$result"
}
trap finish EXIT

curl -fLS --retry 2 --max-time 900 "$url" -o "$archive"
printf '%s  %s\n' "${digest#sha256:}" "$archive" | sha256sum --check --status
mkdir "$work/release"
tar --no-same-owner -xzf "$archive" -C "$work/release"
test -x "$work/release/bin/node"
test -f "$work/release/server.js"
test "$(cat "$work/release/VERSION")" = "${tag#v}"
mv -T "$work/release" "$next"

touch "$maintenance"
updating=true
systemctl stop flowplan.service
if [[ -f "$database" ]]; then sqlite3 -bail "$database" ".backup '$snapshot'"; fi
switch_to "$next"
systemctl start flowplan.service
curl -fsS --noproxy 127.0.0.1 --retry 12 --retry-delay 1 --retry-connrefused --max-time 5 \
  "http://127.0.0.1:$port/api/health/ready" | jq -e '.service == "flowplan" and .status == "ok"' >/dev/null
updating=false
rm -f "$install_dir/failed-release"
for candidate in "$install_dir/releases"/v*; do
  if [[ -d "$candidate" && "$candidate" != "$next" && "$candidate" != "$previous" ]]; then rm -rf "$candidate"; fi
done
printf 'Flowplan %s is ready.\n' "$tag"
