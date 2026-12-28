#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

fail() {
  echo "[stack/verify] $1" >&2
  exit 1
}

for file in .env .env.local .env.production .env.production.local; do
  [[ ! -e "$file" ]] || fail "Use a clean checkout without dotenv files"
done
[[ "$(supabase --version)" == 3.8.0 ]] || fail "Expected Supabase CLI 3.8.0"
[[ "$(docker context show)" == default && -z "${DOCKER_HOST:-}" ]] || fail "Use local Docker"
listeners=$(ss -H -ltn 'sport = :54321 or sport = :54322 or sport = :31731')
[[ -z "$listeners" ]] || fail "Ports 54321, 54322 and 31731 must be free"

umask 077
scratch=$(mktemp -d /tmp/studyagent-stack-XXXXXXXXXXXX)
project=${scratch##*/}
network=
started=false

cleanup() {
  local result=$?
  trap - EXIT
  if [[ "$started" == true ]]; then
    supabase stop --workdir "$scratch" --network-id "$project" --project-id "$project" \
      --no-backup >/dev/null 2>&1 || result=1
  fi
  if [[ -n "$network" ]] && docker network inspect "$network" >/dev/null 2>&1; then
    docker network rm "$network" >/dev/null || result=1
  fi
  [[ "$scratch" =~ ^/tmp/studyagent-stack-[[:alnum:]]{12}$ ]] || exit 1
  rm -rf -- "$scratch"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Run the CLI from a new project with no link to a hosted database.
mkdir -p "$scratch/supabase/migrations"
cp supabase/migrations/*.sql "$scratch/supabase/migrations/"
cat >"$scratch/supabase/config.toml" <<EOF
project_id = "$project"
[db]
major_version = 17
[auth]
site_url = "http://127.0.0.1:31731"
EOF

resources=$(docker ps -aq --filter "name=$project" && docker volume ls -q --filter "name=$project")
[[ -z "$resources" ]] || fail "Project ID already in use"
network=$(docker network create --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 "$project")
cli=(--network-id "$project" --workdir "$scratch")
echo '[stack/verify] Starting disposable Supabase and applying migrations'
started=true
supabase start "${cli[@]}" \
  --exclude realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor \
  >/dev/null 2>&1 || fail "Local Supabase startup failed"
if [[ -d supabase/tests/database ]]; then
  cp -r supabase/tests "$scratch/supabase/"
  supabase test db --local "${cli[@]}" >/dev/null 2>&1 || fail "Database tests failed"
  echo '[stack/verify] Passed database tests'
fi

# Status contains credentials. Pipe it straight to the validator.
supabase status -o json "${cli[@]}" 2>/dev/null | node --import tsx tests/stack/run.ts
