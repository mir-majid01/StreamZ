#!/usr/bin/env bash
#
# Build the release APK on GitHub Actions instead of this machine.
#
# Why: the local build needs several GB of RAM and a matching JDK/SDK, and a Gradle build
# that dies at mergeDexRelease costs an hour and teaches nothing. The workflow already has
# the keystore, the SDK and the disk. This script only asks for the run, waits for it, and
# downloads the signed APK plus its checksum, so "make an APK" is always the same command:
#
#   npm run apk:ci
#
# Requirements: git, and the GitHub CLI signed in (`gh auth login`).
#
# Optional overrides:
#   APP_VERSION=2.3.6 ANDROID_VERSION_CODE=20306 npm run apk:ci
#   APK_CI_REF=main npm run apk:ci          # build a branch other than the current one
#   APK_CI_OUT=./out npm run apk:ci         # keep the download somewhere specific
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

WORKFLOW="android-ci.yml"

die() {
  printf 'apk:ci: %s\n' "$1" >&2
  exit 1
}

command -v gh >/dev/null 2>&1 || die "the GitHub CLI (gh) is not installed: https://cli.github.com/"
gh auth status >/dev/null 2>&1 || die "gh is not signed in — run: gh auth login"

REF="${APK_CI_REF:-$(git rev-parse --abbrev-ref HEAD)}"
[ "$REF" != "HEAD" ] || die "detached HEAD — set APK_CI_REF=<branch> and run again"

# Same arithmetic as the workflows, kept identical on purpose: an APK whose versionCode is
# not higher than the installed one is refused by Android with "App not installed".
bump_patch() {
  local raw="${1#v}" major=0 minor=0 patch=0
  IFS='.' read -r major minor patch _ <<< "${raw}.0.0"
  printf '%s.%s.%s\n' "$major" "$minor" "$((patch + 1))"
}

version_code() {
  local raw="${1#v}" major=0 minor=0 patch=0
  IFS='.' read -r major minor patch _ <<< "${raw}.0.0"
  printf '%s\n' "$((major * 10000 + minor * 100 + patch))"
}

# This repo tags in two schemes (2.3.4 and v0.1.7); the prefix is stripped before sorting so
# the newest release is found whichever scheme it used.
git fetch --tags --quiet origin 2>/dev/null || true
LATEST_TAG="$(git tag -l '[0-9]*' 'v[0-9]*' | sed 's/^v//' | sort -V | tail -n 1 || true)"

VERSION="${APP_VERSION:-$(bump_patch "${LATEST_TAG:-0.0.0}")}"
CODE="${ANDROID_VERSION_CODE:-$(version_code "$VERSION")}"

printf 'Triggering %s on %s — version %s (versionCode %s), newest tag %s\n' \
  "$WORKFLOW" "$REF" "$VERSION" "$CODE" "${LATEST_TAG:-none}"

gh workflow run "$WORKFLOW" --ref "$REF" \
  -f "app_version=$VERSION" \
  -f "version_code=$CODE"

# `workflow_dispatch` returns as soon as the run is queued, before it has an id.
RUN_ID=""
for _ in $(seq 1 20); do
  sleep 3
  RUN_ID="$(gh run list --workflow="$WORKFLOW" --branch="$REF" --limit=1 \
    --json databaseId --jq '.[0].databaseId // empty')"
  [ -n "$RUN_ID" ] && break
done
[ -n "$RUN_ID" ] || die "the run was queued but no run id appeared — check the Actions tab"

printf 'Watching run %s (Ctrl-C stops watching; the build continues)\n' "$RUN_ID"
gh run watch "$RUN_ID" --exit-status

OUT="${APK_CI_OUT:-${TMPDIR:-/tmp}/streamz-apk-$VERSION}"
mkdir -p "$OUT"
gh run download "$RUN_ID" --pattern 'streamz-release-*' --dir "$OUT"

APK="$(find "$OUT" -name '*.apk' -print -quit)"
[ -n "$APK" ] || die "the run finished but produced no APK artifact"

printf '\nBuilt by CI: %s\n' "$APK"
CHECKSUM="$(find "$OUT" -name '*.sha256' -print -quit)"
[ -n "$CHECKSUM" ] && printf 'Checksum:   %s\n' "$CHECKSUM"
printf 'Install with: adb install -r "%s"\n' "$APK"
