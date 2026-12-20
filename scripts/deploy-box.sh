#!/usr/bin/env bash
set -euo pipefail

BOX="${NACEL_BOX:-box-2432c9}"
PUBLIC_URL="${NACEL_PUBLIC_URL:-https://3000-agrhe3xfcfrwyfo46rsig2ojc4.instabox.tech}"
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
	set -a
	. ~/nacel-web.env
	set +a
	npm run build
	systemctl --user restart nacel-web nacel-worker
	sleep 6
	systemctl --user is-active nacel-web nacel-worker
'

curl -fsS -o /dev/null -w "web publik: %{http_code}\n" --max-time 30 "$PUBLIC_URL/masuk"
