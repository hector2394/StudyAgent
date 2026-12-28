#!/usr/bin/env bash
# Run only against a fresh local project. No hosted database or API key.
set -euo pipefail
cd "$(dirname "$0")/../.."

fail() {
  echo "[evals/agent] $1" >&2
  exit 1
}

for file in .env .env.local .env.production .env.production.local evals/results/agent/decisions.jsonl; do
  [[ ! -e "$file" ]] || fail "Use a clean checkout and a new recording"
done
[[ "$(supabase --version)" == 3.8.0 ]] || fail "Expected Supabase CLI 3.8.0"
[[ "$(docker context show)" == default && -z "${DOCKER_HOST:-}" ]] || fail "Use local Docker"
listeners=$(ss -H -ltn 'sport = :55421 or sport = :55422 or sport = :31731 or sport = :31733 or sport = :31735 or sport = :31737')
[[ -z "$listeners" ]] || fail "A study port is already in use"
curl --noproxy '*' -fsS --max-time 5 http://127.0.0.1:31732/health >/dev/null 2>&1 ||
  fail "Start the local generation server first"
printf '["control"]' | python evals/agent/encode.py >/dev/null 2>&1 ||
  fail "Check the Python environment, encoder files and their checksums"

umask 077
scratch=$(mktemp -d /tmp/studyagent-agent-XXXXXXXXXXXX)
project=${scratch##*/}
network=
started=false
cli=(--network-id "$project" --workdir "$scratch")

cleanup() {
  local result=$?
  trap - EXIT
  if [[ "$started" == true ]]; then
    supabase stop "${cli[@]}" --project-id "$project" --no-backup >/dev/null 2>&1 || result=1
  fi
  if [[ -n "$network" ]] && docker network inspect "$network" >/dev/null 2>&1; then
    docker network rm "$network" >/dev/null || result=1
  fi
  [[ "$scratch" =~ ^/tmp/studyagent-agent-[[:alnum:]]{12}$ ]] || exit 1
  rm -rf -- "$scratch"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

mkdir -p "$scratch/supabase/migrations"
cp supabase/migrations/*.sql "$scratch/supabase/migrations/"
cat >"$scratch/supabase/config.toml" <<EOF
project_id = "$project"
[api]
port = 55421
[db]
port = 55422
major_version = 17
[auth]
site_url = "http://127.0.0.1:31731"
EOF

resources=$(docker ps -aq --filter "name=$project" && docker volume ls -q --filter "name=$project")
[[ -z "$resources" ]] || fail "Project ID already in use"
network=$(docker network create --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 "$project")
started=true
echo '[evals/agent] Starting local Supabase and applying migrations'
supabase start "${cli[@]}" \
  --exclude realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor \
  >/dev/null 2>&1 || fail "Local Supabase startup failed"
supabase status -o json "${cli[@]}" 2>/dev/null | node --import tsx evals/agent/collect.ts
