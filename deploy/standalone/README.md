# Standalone deployment

The release workflow builds `flowplan-linux-x64.tar.gz` on a glibc 2.34
baseline and publishes it to this fork's GitHub Releases. The archive
includes Node.js and the Next.js standalone application.

On a Linux x86_64 host with systemd, install `curl`, `jq`, `sqlite3`,
`flock`, `tar`, `libatomic` and the usual GNU core utilities. Create a system user and
group named `flowplan`, then install the service files:

```sh
sudo install -m 755 deploy/standalone/update.sh /usr/local/sbin/flowplan-update
sudo install -m 644 deploy/standalone/flowplan.service deploy/standalone/flowplan-update.service deploy/standalone/flowplan-update.timer /etc/systemd/system/
sudo install -d -m 700 /etc/flowplan
```

Create `/etc/flowplan/flowplan.env` with mode `0600` and your real values
for `APP_URL` and `FLOWPLAN_SETUP_TOKEN`. For COS, add `S3_BUCKET`,
`S3_ENDPOINT` (the regional COS endpoint), `S3_REGION`,
`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and an optional `S3_PREFIX`.
The default COS cache is 1 GiB with a seven-day idle timeout. Adjust both
under **Instance → Storage & backup**. SQLite and the attachment cache
live in `/var/lib/flowplan`. The scheduled database backup uses COS when
configured.

```sh
sudo systemctl daemon-reload
sudo systemctl start flowplan-update.service
sudo systemctl enable flowplan.service
sudo systemctl enable --now flowplan-update.timer
```

Use an HTTPS reverse proxy to `127.0.0.1:3000`. Set `PORT` in
`flowplan.env` to use a different loopback port. The updater checks every
15 minutes. It verifies the release asset digest, keeps the previous
runtime, takes a SQLite snapshot, and temporarily pauses API requests
while it swaps the runtime and checks readiness. A failed release is
recorded in `/opt/flowplan/failed-release`. Remove that file to retry the
same release after resolving the issue. Use
`journalctl -u flowplan-update.service` for the update log.
