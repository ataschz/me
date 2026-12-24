#!/usr/bin/env bash
set -euo pipefail

# The game and every migration must be scoped to the personal portfolio.
api="https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID:?}"
verify() {
  curl -fsS -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN:?}" "$api$1" |
    jq -e "$2" >/dev/null
}
verify "" '.success and .result.name == "ataschz"'
verify /workers/subdomain '.success and .result.subdomain == "ataschz"'
echo 'Verified personal Cloudflare account and Workers namespace (ataschz).'
