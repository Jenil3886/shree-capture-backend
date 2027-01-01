#!/bin/sh
# Trusted runner only. The approved image contains the compiled builder and
# reviewed website tree + dependencies installed from its pinned lock.
set -eu
test "${PUBLISH_ENABLED:-}" = 1 && test "${PUBLISH_TARGET:-}" = staging || exit 64
case "$(env | cut -d= -f1 | grep -Ei 'MONGO|DATABASE|FIXTURE|SYNTHETIC|^VITE_|^SHREE_' || true)" in '') ;; *) exit 64 ;; esac
printf '%s\n' "$PUBLISH_IMAGE" | grep -Eq '^sha256:[a-f0-9]{64}$'
test -f "$PWD/job.json" && test ! -L "$PWD/job.json" || exit 64
name="shree-build-$(node -p 'crypto.randomUUID()')"
cleanup(){ docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 1' INT TERM
# Bound output file separately from tmpfs. Never mount a writable host path.
ulimit -f 196608
timeout -k 5 140 docker run --rm --pull never --name "$name" --network none --read-only \
 --cap-drop ALL --security-opt no-new-privileges --user 10001:10001 --pids-limit 128 \
 --memory 1g --memory-swap 1g --cpus 1 --tmpfs /scratch:rw,nosuid,nodev,size=256m,uid=10001,gid=10001,mode=0700 \
 --mount "type=bind,src=$PWD/job.json,dst=/approval/job.json,readonly" \
 -e NODE_ENV=production -e PUBLISH_TARGET -e PUBLISH_ENABLED -e PUBLISH_REVISION -e PUBLISH_TREE -e PUBLISH_LOCK -e PUBLISH_ENVELOPE_SHA256 \
 --entrypoint node "$PUBLISH_IMAGE" --input-type=module -e "import {runContainer} from '/app/build/server/modules/website/publishing/hostedBuild.js'; await runContainer()" >candidate.tar
