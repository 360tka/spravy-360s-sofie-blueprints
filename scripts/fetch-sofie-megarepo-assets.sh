#!/usr/bin/env bash
# Fetch canonical sofie megarepo assets/ for standalone CI / local use.
#
# Local (export survives in the current shell):
#   eval "$(bash scripts/fetch-sofie-megarepo-assets.sh)"
#   # optional dest: eval "$(bash scripts/fetch-sofie-megarepo-assets.sh /tmp/sofie-assets)"
#
# CI: run as usual — also appends SOFIE_MEGAREPO_ASSETS to $GITHUB_ENV when set.
# Status messages go to stderr; the only stdout line is `export SOFIE_MEGAREPO_ASSETS=…`
# so `eval "$(…)"` is safe.
#
# Trust model: a single immutable sofie commit SHA (not a branch, not a fallback
# list) plus per-file SHA-256 verification. Fail closed if that revision cannot
# be fetched or any checksum mismatches — never silently use an older incompatible
# asset tree. Bump PINNED_SOFIE_ASSETS_REF and every EXPECTED_SHA256 entry when
# megarepo assets change (keep in sync with sofie docs/integration/MEGAREPO-ASSETS-FETCH.md).
#
# Promotion: download into a complete generation directory, then atomically
# point `current` at it. Consumers must use SOFIE_MEGAREPO_ASSETS → …/current so
# they never observe a mixed old/new tree.
set -euo pipefail

DEST="${1:-${GITHUB_WORKSPACE:-.}/.sofie-assets}"
mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd)"
BASE="https://raw.githubusercontent.com/tojemoc/sofie"
FILES=(
	spravy-v3-smoke-rundown.json
	sofie-rundown-editor-piece-types.json
	sofie-rundown-editor-part-types.json
	sofie-rundown-editor-segment-types.json
)

# Single pin — fail closed (no older REFS fallback). Bump SHA + checksums together.
# Pinned smoke rundown uses the Rundown Editor export shape
# (part-headlines-* / part-tema-*-* / seg-tema-* IDs; blueprints specs assert these).
PINNED_SOFIE_ASSETS_REF="2e0079af4d4ca039da67fb0341e863db8cd9192d" # editorial pod-headline + bg-loop assets

# filename → expected sha256 (of the pinned commit's assets/)
declare -A EXPECTED_SHA256=(
	[spravy-v3-smoke-rundown.json]=6e465528e43fc5e3c73ea730b227ba1677d982caec808f873e2b14f890a2db9b
	[sofie-rundown-editor-piece-types.json]=acd76ead472f8ad371ae291cb7a3ae815fb2ca46b49e1c7ee739ed70a41aaba8
	[sofie-rundown-editor-part-types.json]=b7e1b39f665b090431a7d34d9719c1f72b876916a24c5e52663b7291e0294991
	[sofie-rundown-editor-segment-types.json]=161bb0718f8e8690123423cd3ff3b60b57f77c6ce821ea4c7dbeac5dfdecbb96
)

CURL_OPTS=(
	-fsSL
	--connect-timeout 10
	--max-time 60
	--retry 3
	--retry-delay 2
	--retry-connrefused
)

GENERATIONS="${DEST}/generations"
mkdir -p "$GENERATIONS"
GEN_DIR="${GENERATIONS}/${PINNED_SOFIE_ASSETS_REF}"
CURRENT_LINK="${DEST}/current"

# Stage a full generation; never publish file-by-file into the live pointer.
STAGE="$(mktemp -d "${GENERATIONS}/.fetch-XXXXXX")"
cleanup_partial() {
	rm -rf "${STAGE}"
}
trap 'cleanup_partial' EXIT INT TERM

for f in "${FILES[@]}"; do
	if ! curl "${CURL_OPTS[@]}" -o "$STAGE/$f" "$BASE/${PINNED_SOFIE_ASSETS_REF}/assets/$f"; then
		echo "Could not fetch sofie megarepo assets/ from pinned SHA ${PINNED_SOFIE_ASSETS_REF} ($f)" >&2
		cleanup_partial
		exit 1
	fi
	actual="$(sha256sum "$STAGE/$f" | awk '{print $1}')"
	expected="${EXPECTED_SHA256[$f]}"
	if [[ "$actual" != "$expected" ]]; then
		echo "Checksum mismatch for $f (sofie@${PINNED_SOFIE_ASSETS_REF})" >&2
		echo "  expected: $expected" >&2
		echo "  actual:   $actual" >&2
		cleanup_partial
		exit 1
	fi
done

# Install the complete generation (replace same-SHA dir only after stage is full).
rm -rf "$GEN_DIR"
mv "$STAGE" "$GEN_DIR"
# STAGE no longer exists; disable cleanup of the promoted tree.
STAGE=""
trap - EXIT INT TERM

# Atomically switch the consumer pointer; keep prior generation until this succeeds.
LINK_STAGE="${DEST}/.current-new-$$"
ln -sfn "generations/${PINNED_SOFIE_ASSETS_REF}" "$LINK_STAGE"
mv -Tf "$LINK_STAGE" "$CURRENT_LINK"

# Drop other generation dirs now that current points at the new tree.
for gen in "$GENERATIONS"/*; do
	[ -d "$gen" ] || continue
	[ "$(basename "$gen")" = "$PINNED_SOFIE_ASSETS_REF" ] && continue
	rm -rf "$gen"
done

EXPORT_PATH="$CURRENT_LINK"
if [ -n "${GITHUB_ENV:-}" ]; then
	echo "SOFIE_MEGAREPO_ASSETS=$EXPORT_PATH" >>"$GITHUB_ENV"
fi
echo "Fetched and verified sofie megarepo assets from ${PINNED_SOFIE_ASSETS_REF} into $EXPORT_PATH" >&2
# stdout: eval-compatible for local shells (CI relies on GITHUB_ENV above)
printf 'export SOFIE_MEGAREPO_ASSETS=%q\n' "$EXPORT_PATH"
