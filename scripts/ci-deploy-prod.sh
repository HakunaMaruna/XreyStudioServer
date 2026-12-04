#!/usr/bin/env bash
set -euo pipefail

# CI build on GitHub Actions + deploy to prod by pulling GHCR images.
# Requires: .github-token.local (PAT with Actions read/write), SSH key for prod.

REPO="HakunaMaruna/XreyStudioServer"
WORKFLOW="images.yml"
BRANCH="${1:-$(git rev-parse --abbrev-ref HEAD)}"
PROD_HOST="${PROD_HOST:-user1@213.171.30.186}"
PROD_DIR="${PROD_DIR:-/home/user1/xss}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519_xss}"
TOKEN_FILE="${TOKEN_FILE:-$(dirname "$0")/../.github-token.local}"

if [[ ! -f "$TOKEN_FILE" ]]; then echo "Missing $TOKEN_FILE"; exit 1; fi
TOKEN="$(cat "$TOKEN_FILE")"

api() {
  curl -fsS -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" "$@"
}

echo "==> Dispatching $WORKFLOW for $BRANCH"
code=$(curl -s -o /tmp/dispatch.json -w "%{http_code}" -X POST \
  -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/$REPO/actions/workflows/$WORKFLOW/dispatches" \
  -d "{\"ref\":\"$BRANCH\"}")
if [[ "$code" != "204" ]]; then echo "Dispatch failed: $code"; cat /tmp/dispatch.json; exit 1; fi

echo "==> Waiting for run..."
sleep 5
run_id=""
sha=""
for _ in $(seq 1 60); do
  runs=$(api "https://api.github.com/repos/$REPO/actions/workflows/$WORKFLOW/runs?branch=$BRANCH&per_page=5")
  run_id=$(python3 -c 'import json,sys; d=json.load(sys.stdin); r=d.get("workflow_runs",[]); print(r[0]["id"] if r else "")' <<<"$runs")
  sha=$(python3 -c 'import json,sys; d=json.load(sys.stdin); r=d.get("workflow_runs",[]); print(r[0]["head_sha"][:7] if r else "")' <<<"$runs")
  if [[ -n "$run_id" ]]; then break; fi
  sleep 5
done
[[ -n "$run_id" ]] || { echo "No run found"; exit 1; }
echo "==> Run $run_id sha=$sha"

for _ in $(seq 1 120); do
  run=$(api "https://api.github.com/repos/$REPO/actions/runs/$run_id")
  status=$(python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["status"])' <<<"$run")
  concl=$(python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("conclusion") or "")' <<<"$run")
  echo "   status=$status conclusion=$concl"
  if [[ "$status" == "completed" ]]; then
    [[ "$concl" == "success" ]] || { echo "Build failed"; exit 2; }
    break
  fi
  sleep 20
done

TAG="sha-$sha"
echo "==> Deploying $TAG to $PROD_HOST"
ssh -i "$SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=no "$PROD_HOST" "bash -se" <<SSH
set -euo pipefail
cd $PROD_DIR
git fetch origin
git reset --hard origin/$BRANCH
if grep -q '^XSS_IMAGE_TAG=' .env; then sed -i 's/^XSS_IMAGE_TAG=.*/XSS_IMAGE_TAG=$TAG/' .env; else echo 'XSS_IMAGE_TAG=$TAG' >> .env; fi
sudo docker compose -f docker-compose.control.yml -f docker-compose.cluster.yml pull backend backend-worker frontend store
sudo docker compose -f docker-compose.control.yml -f docker-compose.cluster.yml up -d --no-build --no-deps --force-recreate backend backend-worker frontend store
ok=""
for i in 1 2 3 4 5 6 7 8 9 10; do
  code=\$(curl -s -o /tmp/xss-health.json -w "%{http_code}" http://127.0.0.1:3000/api/health || true)
  if [ "\$code" = "200" ]; then ok=1; cat /tmp/xss-health.json; break; fi
  echo "health attempt \$i: \$code"
  sleep 6
done
if [ -z "\$ok" ]; then
  echo "Health check failed after retries"
  sudo docker compose -f docker-compose.control.yml -f docker-compose.cluster.yml ps
  exit 1
fi
SSH
echo "==> Deploy OK: $TAG"
