#!/bin/bash
# Verify that built dist/ artifacts contain the correct platform-native binaries.
# Native modules ship platform-specific .node files, so a Windows-built Linux/macOS
# artifact that still embeds a Windows binary would fail to load at runtime. This
# helper checks the magic bytes of better_sqlite3.node and the @node-datachannel
# platform package present inside each artifact's app.asar.
#
# Usage: verify-artifacts.sh [dist-dir]   (default: ./dist)
# Prints PASS/FAIL per artifact and exits nonzero if any check fails.
set -u
DIST="${1:-dist}"
FAIL=0

# expected magic bytes:
#   ELF (Linux)  = 7f454c46   Mach-O (macOS) = cffaedfe / cafebabe
#   PE (Windows) = 4d5a9000

extract_zip() {
  # $1 = zip, $2 = outdir. The macOS .app zip is written by bsdtar (and is not
  # a format Python's zipfile/PowerShell always reads cleanly on Windows), while
  # the electron-builder Windows zip is a normal PK zip that PowerShell reads but
  # bsdtar may not. Try bsdtar first; if no app.asar appears, fall back to
  # PowerShell with Windows-native paths (Git Bash /tmp paths are not valid there).
  tar --force-local -xf "$1" -C "$2" >/dev/null 2>&1 || tar -xf "$1" -C "$2" >/dev/null 2>&1 || true
  if find "$2" -name app.asar 2>/dev/null | grep -q .; then return 0; fi
  if command -v powershell.exe >/dev/null 2>&1; then
    local winZip winOut
    winZip="$(cygpath -w "$1" 2>/dev/null || echo "$1")"
    winOut="$(cygpath -w "$2" 2>/dev/null || echo "$2")"
    powershell.exe -NoProfile -Command "Expand-Archive -LiteralPath '$winZip' -DestinationPath '$winOut' -Force" >/dev/null 2>&1 || true
  fi
  find "$2" -name app.asar 2>/dev/null | grep -q .
}

extract_tar_gz() {
  # $1 = tar.gz, $2 = outdir
  tar --force-local -xzf "$1" -C "$2" >/dev/null 2>&1 || tar -xzf "$1" -C "$2" >/dev/null 2>&1
}

# check_asar <asar> <expected-magic> <expected-ndc-substring>
check_asar() {
  local asar="$1" magic="$2" ndc="$3" out ok=1
  out="$(mktemp -d)"
  if ! node node_modules/@electron/asar/bin/asar.js extract "$asar" "$out" >/dev/null 2>&1; then
    echo "  FAIL: cannot extract $asar"; rm -rf "$out"; return 1
  fi
  local b="$out/node_modules/better-sqlite3/build/Release/better_sqlite3.node"
  if [ -f "$b" ]; then
    local m; m="$(head -c4 "$b" | xxd -p)"
    echo "  better_sqlite3 magic: $m (expected $magic)"
    [ "$m" = "$magic" ] || { echo "  FAIL: wrong platform binary"; ok=0; }
  else
    echo "  FAIL: better_sqlite3.node missing"; ok=0
  fi
  local ndcroot="$out/node_modules/@node-datachannel"
  if [ -d "$ndcroot" ]; then
    echo "  node-datachannel packages: $(ls "$ndcroot" | tr '\n' ' ')"
    for d in "$ndcroot"/*/; do
      [ -d "$d" ] || continue
      case "$d" in
        *"$ndc"*) ;;
        *) echo "  FAIL: unexpected node-datachannel package: $(basename "$d")"; ok=0 ;;
      esac
      [ -f "$d/node_datachannel.node" ] || { echo "  FAIL: missing node_datachannel.node in $(basename "$d")"; ok=0; }
    done
  else
    echo "  FAIL: @node-datachannel dir missing"; ok=0
  fi
  rm -rf "$out"
  [ "$ok" -eq 1 ]
}

# check_archive <file> <type:zip|targz> <magic> <ndc>
check_archive() {
  local f="$1" kind="$2" magic="$3" ndc="$4"
  echo "== $f"
  local d; d="$(mktemp -d)"
  if [ "$kind" = "zip" ]; then
    extract_zip "$f" "$d" || { echo "  FAIL: cannot extract (no extractor produced app.asar)"; FAIL=1; rm -rf "$d"; return; }
  else
    extract_tar_gz "$f" "$d" || { echo "  FAIL: cannot extract"; FAIL=1; rm -rf "$d"; return; }
  fi
  local asar; asar="$(find "$d" -name app.asar 2>/dev/null | head -1)"
  if [ -z "$asar" ]; then echo "  FAIL: app.asar not found"; FAIL=1; rm -rf "$d"; return; fi
  if check_asar "$asar" "$magic" "$ndc"; then
    echo "  PASS"
  else
    FAIL=1
  fi
  rm -rf "$d"
}

check_archive "$DIST/dblockbuster-file-provider-electron-1.0.0.tar.gz" "targz" "7f454c46" "linux-x64-gnu"
check_archive "$DIST/dblockbuster-file-provider-electron-1.0.0-mac-x64.zip" "zip" "cffaedfe" "darwin-x64"
check_archive "$DIST/dblockbuster-file-provider-electron-1.0.0-win.zip" "zip" "4d5a9000" "win32-x64-msvc"

if [ "$FAIL" -eq 0 ]; then echo; echo "ALL CHECKS PASSED"; else echo; echo "SOME CHECKS FAILED"; fi
exit "$FAIL"