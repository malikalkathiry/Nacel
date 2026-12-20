#!/usr/bin/env bash
set -euo pipefail

BOX="${NACEL_BOX:-box-2432c9}"
PUBLIC_URL="${NACEL_PUBLIC_URL:-https://web-production-5f808250.up.railway.app}"
SECRETS_FILE="${NACEL_SECRETS_FILE:-$HOME/.nacel-prod.env}"

cd "$(git rev-parse --show-toplevel)"

if [ "${1:-}" = "--migrate" ]; then
	set -a
	. "$SECRETS_FILE"
	set +a
	node scripts/migrate.ts up 2>&1 | sed -E 's#postgres(ql)?://[^ ]+#<url>#g'
fi

git archive HEAD | instabox exec "$BOX" --stdin --timeout 180 -- bash -c '
	set -euo pipefail
	tar -x -C ~/nacel
	cd ~/nacel
	npm install --ignore-scripts --no-audit --no-fund
	systemctl --user restart nacel-worker
	sleep 6
	systemctl --user is-active nacel-worker
'

curl -fsS -o /dev/null -w "web publik: %{http_code}\n" --max-time 30 "$PUBLIC_URL/masuk"
