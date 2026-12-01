# M9 attachment storage probe

Use an authorized disposable text channel on a representative self-hosted build. The bot needs send, embed, attachment, and history access there. The run writes two bot-owned messages, edits one 100 times, and then deletes both through the application. The operator measures the storage behind the API. Keep other uploads away from the test channel for the duration.

## Set up the probe

Run these commands from the reporter checkout on a machine with Node.js 24 and npm 11. Keep the bot token in a private local env file. Set `FLUXER_API_URL`, `FLUXER_BOT_TOKEN`, `FLUXER_GUILD_ID`, and `FLUXER_MARKET_CHANNEL_ID`. Add `FLUXER_M9_TEST_CHANNEL_ID` and give both channel variables the disposable test channel ID.

```bash
npm ci
npm run build
set -o pipefail
umask 077
probe_env=/absolute/path/to/fluxer-m9.env
probe_dir=$(mktemp -d)
printf 'Probe output directory %s\n' "$probe_dir"
probe() {
  node --env-file="$probe_env" scripts/fluxer-attachment-retention.mjs "$1" "$probe_dir" |
    tee -a "$probe_dir/$1.jsonl"
}
```

Keep the same shell and working directory across phases. The probe records the installed build, message and attachment IDs, original object keys, byte lengths and SHA-256 digests. The files it prints contain no bot token or signed media URLs.

If a phase is interrupted, rerun it with the same probe directory. Allow a minute for reconciliation if Fluxer may have accepted a create before the connection failed. The replacement phase resumes from the current chart's sequence number. Include all JSONL entries, including repeated observations, in the results.

## Inspect storage on Ubuntu 24

For a Docker installation, record the installed image and mounts. With a native installation, obtain the version and storage path from the deployment configuration.

```bash
docker ps --format '{{.Names}} {{.Image}}'
fluxer_container=replace-with-api-or-fluxer-container
docker inspect --format '{{.Config.Image}} {{.Image}}{{println}}{{range .Mounts}}{{println .Source .Destination}}{{end}}' "$fluxer_container"
set -o pipefail
umask 077
storage_output=$(mktemp -d)
measure_stage() {
  date -u +%FT%TZ > "$storage_output/$1.utc"
  measure | tee "$storage_output/$1.storage.txt"
}
printf 'Storage output directory %s\n' "$storage_output"
```

Identify the backend, the bucket for original attachments, and the cache or thumbnail storage from the deployed configuration. Record the versioning, garbage collection or compaction policy and delay, and whether a shared cache is involved. Keep credentials and full configuration dumps out of the results. Fluxer supports filesystem and S3-compatible storage, and its SeaweedFS settings depend on deployment version. [Fluxer operator settings](https://docs.fluxer.com/operator/settings/)

Set the same channel ID used by the probe. Choose the function for your backend and run it at each checkpoint. The expected original keys are `attachments/<channel>/<attachment-id>/<filename>`. Confirm the mapping against both seed objects.

**Filesystem.** Point `cdn_root` at the directory corresponding to the original attachment bucket on the host. This includes any data-volume-to-host mapping.

```bash
channel=replace-with-disposable-channel-id
cdn_root=/absolute/path/to/original-attachment-bucket
measure() {
  local test_prefix="$cdn_root/attachments/$channel"
  sudo test -d "$cdn_root" || return 1
  if sudo test -d "$test_prefix"; then
    sudo find "$test_prefix" -type f -printf '%P\t%s\t%b\n' | sort
  fi
}
```

The columns are the key suffix, logical bytes and allocated 512-byte blocks. If the deployment has a separate cache root, collect its allocated-byte totals at each checkpoint with `sudo du -s -B1 -- "$cache_root"` after setting `cache_root` to that directory. Label shared-cache totals as shared.

**S3-compatible storage or SeaweedFS.** Use an existing read-only operator profile and the original attachment bucket. Record the complete prefix listing and, for a versioned backend, the versions and delete markers. If the profile cannot read versions, obtain them from the operator.

```bash
channel=replace-with-disposable-channel-id
s3_endpoint=https://replace-with-storage-endpoint
cdn_bucket=replace-with-original-attachment-bucket
measure() {
  aws --no-cli-pager --profile fluxer-readonly --endpoint-url "$s3_endpoint" s3api list-objects-v2 \
    --bucket "$cdn_bucket" --prefix "attachments/$channel/" --output json
}
versions() {
  aws --no-cli-pager --profile fluxer-readonly --endpoint-url "$s3_endpoint" s3api list-object-versions \
    --bucket "$cdn_bucket" --prefix "attachments/$channel/" --output json
}
```

For SeaweedFS, record reported used, deleted and compacted bytes if the installed version exposes those metrics. On the host you can also record total local volume bytes using `sudo du -s -B1 -- "$seaweed_volume_root"` after setting the volume path from the deployment mounts. Label shared volume totals as shared. For remote S3, obtain any physical byte or delayed reclamation evidence from the storage operator. A missing object in a listing establishes absence from that namespace. Compaction, retained versions and shared storage require their own measurements.

## Validate retain-then-delete replacement

Use a fresh private probe directory and take a fresh storage baseline. Export `FLUXER_M9_CHASE_LAYOUT=attachment` and `FLUXER_M9_PATCH_TRANSPORT=multipart` before seed and keep them set through deletion. Run the checkpoints below with `probe workaround` in the replacement row. The default inline layout and `probe replace` reproduce the leak. See the [operator results](../verification/2026-12-01-lifecycle-retention.md#retain-then-delete-follow-up).

The workaround phase appends a PNG while retaining the previous attachment ID. It checks both IDs and downloads the new PNG before issuing DELETE for the old ID. It then reads the same message and checks the new PNG again. The phase logs each pending deletion before sending it. If interrupted, rerun `probe workaround` with the same directory. It reads the current message and finishes pending cleanup before uploading again. The probe locks the run directory across phases. Use a single directory for the entire run.

Compare all 100 logged superseded keys against the filesystem snapshot after replacement. The baseline, current Chase PNG and Market PNG should account for all originals in the channel at that point. After message deletion, the snapshot should match the baseline. Record the outcome under the M9 storage gate with the installed build, backend and UTC timings.

## Run and measure

Run the phases in order and save the storage snapshot before moving on. For a versioned backend, run `versions > "$storage_output/STAGE.versions.json"` at each checkpoint using its stage name.

| Checkpoint | Probe machine | Storage host |
| --- | --- | --- |
| Baseline | Keep the disposable channel unused | `measure_stage baseline` |
| After create | `probe seed` | `measure_stage seed`. Confirm the snapshot has both original keys and byte lengths from the probe. |
| Immediately after replacement | `probe replace` | `measure_stage replaced-immediate` |
| After normal GC/compaction | Keep the latest Chase card and Market response in the channel | `measure_stage replaced-after-gc`. Compare with the baseline plus those two original objects. |
| Immediately after deletion | `probe delete` | `measure_stage deleted-immediate` |
| After normal GC/compaction | Keep the disposable channel unused | `measure_stage deleted-after-gc`. Compare with the baseline. |

`probe delete` advances the local retention worker clock to the Market message's real expiry. It leaves the host and Fluxer clocks alone. The phase uses the normal Market retention deletion and the journal-owned Chase message deletion. The API confirms the latest chart and stable Chase message ID during replacement. The storage listing and backend evidence account for original bytes.

Send the phase JSONL files, storage snapshots, backend/build details and UTC measurement times. If there are old objects after the documented delay, preserve the measurements for a separate supported attachment-DELETE test. Use Fluxer APIs for cleanup and leave shared GC on its configured schedule. [Fluxer message and attachment deletion](https://docs.fluxer.com/http-api/messages/#delete-message)
