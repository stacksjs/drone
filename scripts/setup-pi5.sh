#!/usr/bin/env bash
set -euo pipefail

# One-command Raspberry Pi 5 setup for Holybro X500 v2 + Pi AI Camera (IMX500).
# Physical telemetry stays receive-only; no flight commands or firmware flashes are run.

DRY_RUN=0
SKIP_APT=0
INSTALL_UDEV=1
INSTALL_SERVICE=0
DISABLE_MM=0
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

read_package_bun_version() {
  local pkg="$1"
  [ -f "$pkg" ] || return 1
  awk '
    /"engines"[[:space:]]*:/ { in_engines = 1; next }
    in_engines && /\}/ { in_engines = 0 }
    in_engines && /"bun"[[:space:]]*:/ {
      val = $0
      sub(/.*"bun"[[:space:]]*:[[:space:]]*"/, "", val)
      sub(/".*/, "", val)
      sub(/^(>=|<=|[~^=])[[:space:]]*/, "", val)
      print val
      exit
    }
  ' "$pkg"
}

DEFAULT_BUN_VERSION="$(read_package_bun_version "$REPO_ROOT/package.json" || true)"
DEFAULT_BUN_VERSION="${DEFAULT_BUN_VERSION:-1.4.4}"
BUN_VERSION="${BUN_VERSION:-$DEFAULT_BUN_VERSION}"

# Embedded SHA-256 digests for the pinned Bun 1.4.4 Linux release archives.
PINNED_BUN_1_4_4_AARCH64_SHA256="baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e"
PINNED_BUN_1_4_4_X64_SHA256="bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c"

usage() {
  cat <<'EOF'
Usage: ./scripts/setup-pi5.sh [options]

Prepares a Raspberry Pi 5 (64-bit Raspberry Pi OS) for Holybro X500 v2 + Pi AI Camera:
  1. Installs OS camera and USB packages (imx500-all, python3-picamera2, python3-opencv, usbutils)
  2. Adds your user to dialout (Pixhawk USB) and video (vcgencmd + camera) groups
  3. Ensures exact pinned Bun 1.4.4 is installed via SHA-256 verified release archive and installs dependencies
  4. Installs /etc/udev/rules.d/99-drone-pixhawk.rules from ./buddy x500:setup --print-udev
  5. Initializes .env (APP_KEY + DRONE_CAMERA_TOKEN) and runs ./buddy x500:doctor

Options:
  --dry-run                Print the commands without modifying the system
  --skip-apt               Skip apt-get update/install
  --no-udev                Skip installing /etc/udev/rules.d/99-drone-pixhawk.rules
  --disable-modemmanager   Also disable and stop the ModemManager systemd service
  --install-service        Write ~/.config/systemd/user/drone-companion.service (opt-in)
  -h, --help               Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --skip-apt) SKIP_APT=1 ;;
    --no-udev) INSTALL_UDEV=0 ;;
    --disable-modemmanager) DISABLE_MM=1 ;;
    --install-service) INSTALL_SERVICE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; usage >&2; exit 1 ;;
  esac
  shift
done

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

fail() {
  printf 'Error: %s\n' "$1" >&2
  exit 1
}

CLEANUP_PATHS=()
cleanup_temp() {
  local p
  for p in ${CLEANUP_PATHS[@]+"${CLEANUP_PATHS[@]}"}; do
    [ -n "$p" ] && rm -rf -- "$p" 2>/dev/null || true
  done
}
trap cleanup_temp EXIT

[[ "$BUN_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Invalid BUN_VERSION (expected X.Y.Z): $BUN_VERSION"

semver_lt() {
  # Returns 0 if installed version ($1) is strictly less than required release ($2).
  # Prereleases of the same X.Y.Z (e.g. 1.4.4-canary) are strictly less than 1.4.4.
  local inst="${1%%+*}" req="${2%%+*}"
  local inst_core="${inst%%-*}"
  local inst_pre=""
  [ "$inst_core" != "$inst" ] && inst_pre="${inst#*-}"
  local req_core="${req%%-*}"
  local i1 i2 i3 r1 r2 r3
  IFS=. read -r i1 i2 i3 <<< "$inst_core"
  IFS=. read -r r1 r2 r3 <<< "$req_core"
  i1="${i1:-0}"; i2="${i2:-0}"; i3="${i3:-0}"
  r1="${r1:-0}"; r2="${r2:-0}"; r3="${r3:-0}"
  if ! [[ "$i1" =~ ^[0-9]+$ && "$i2" =~ ^[0-9]+$ && "$i3" =~ ^[0-9]+$ ]]; then
    return 0
  fi
  if [ "$i1" -ne "$r1" ]; then [ "$i1" -lt "$r1" ]; return; fi
  if [ "$i2" -ne "$r2" ]; then [ "$i2" -lt "$r2" ]; return; fi
  if [ "$i3" -ne "$r3" ]; then [ "$i3" -lt "$r3" ]; return; fi
  [ -n "$inst_pre" ]
}

[ "$(uname -s)" = "Linux" ] || fail "This bootstrap script is for Raspberry Pi 5 running Linux (detected $(uname -s)). On macOS/dev hosts run: ./buddy x500:setup"
[ "$(id -u)" -gt 0 ] || fail "Run this script as your regular Pi user account (not root)."

ARCH="$(uname -m)"
MODEL="$(tr -d '\0' < /proc/device-tree/model 2>/dev/null || echo 'Unknown Linux host')"

printf '=== Stacks Drone: X500 + Raspberry Pi 5 Setup ===\n'
printf 'Host: %s (%s)\n' "$MODEL" "$ARCH"
printf 'Repo: %s\n\n' "$REPO_ROOT"

if [ "$ARCH" != "aarch64" ]; then
  printf 'Warning: Expected aarch64 (64-bit Raspberry Pi OS), found %s.\n' "$ARCH" >&2
fi

NEEDS_RELOGIN=0
NEEDS_REBOOT=0

# 1. OS packages for Pi AI Camera (IMX500) + USB tools
if [ "$SKIP_APT" -eq 0 ]; then
  if command -v apt-get >/dev/null 2>&1; then
    printf '[1/5] Installing Raspberry Pi OS camera and serial packages...\n'
    run sudo apt-get update
    run sudo apt-get install -y ca-certificates git curl unzip usbutils imx500-all python3-picamera2 python3-opencv
    [ "$DRY_RUN" -eq 0 ] && NEEDS_REBOOT=1
  else
    printf '[1/5] apt-get not found; skipping OS package install.\n'
  fi
else
  printf '[1/5] Skipping apt-get (--skip-apt).\n'
fi

# 2. Linux groups: dialout (Pixhawk USB serial) and video (vcgencmd + camera)
printf '[2/5] Checking dialout and video group memberships...\n'
CURRENT_USER="$(id -un)"
CURRENT_GROUPS=" $(id -Gn) "
for grp in dialout video; do
  if getent group "$grp" >/dev/null 2>&1; then
    case "$CURRENT_GROUPS" in
      *" $grp "*) printf '  Already in group: %s\n' "$grp" ;;
      *)
        printf '  Adding %s to group: %s\n' "$CURRENT_USER" "$grp"
        run sudo usermod -aG "$grp" "$CURRENT_USER"
        [ "$DRY_RUN" -eq 0 ] && NEEDS_RELOGIN=1
        ;;
    esac
  fi
done

# 3. Bun runtime (pinned from package.json engines.bun, verified with embedded SHA-256 digests) + repo dependencies
printf '[3/5] Checking Bun runtime and installing dependencies...\n'
export PATH="$HOME/.bun/bin:$PATH"
INSTALL_BUN=0
if ! command -v bun >/dev/null 2>&1; then
  INSTALL_BUN=1
else
  INSTALLED_BUN="$(bun --version 2>/dev/null || echo '0.0.0')"
  if [ "$INSTALLED_BUN" != "$BUN_VERSION" ]; then
    printf '  Existing Bun v%s does not match pinned v%s; installing pinned version...\n' "$INSTALLED_BUN" "$BUN_VERSION"
    INSTALL_BUN=1
  fi
fi
if [ "$INSTALL_BUN" -eq 1 ]; then
  case "$ARCH" in
    aarch64|arm64) BUN_ASSET="bun-linux-aarch64.zip"; BUN_DIR="bun-linux-aarch64" ;;
    x86_64|amd64) BUN_ASSET="bun-linux-x64.zip"; BUN_DIR="bun-linux-x64" ;;
    *) fail "Unsupported Linux architecture for pinned Bun archive install: $ARCH" ;;
  esac
  PINNED_SHA=""
  if [ "$BUN_VERSION" = "1.4.4" ]; then
    case "$BUN_ASSET" in
      bun-linux-aarch64.zip) PINNED_SHA="$PINNED_BUN_1_4_4_AARCH64_SHA256" ;;
      bun-linux-x64.zip) PINNED_SHA="$PINNED_BUN_1_4_4_X64_SHA256" ;;
    esac
  fi
  BUN_BASE_URL="https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}"
  printf '  Installing verified Bun v%s (%s)...\n' "$BUN_VERSION" "$BUN_ASSET"
  if [ "$DRY_RUN" -eq 1 ]; then
    if [ -n "$PINNED_SHA" ]; then
      printf '[dry-run] download %s/%s and verify against embedded SHA-256 %s\n' "$BUN_BASE_URL" "$BUN_ASSET" "$PINNED_SHA"
    elif [ -n "${BUN_SHA256:-}" ]; then
      printf '[dry-run] download %s/%s and verify against BUN_SHA256=%s\n' "$BUN_BASE_URL" "$BUN_ASSET" "$BUN_SHA256"
    else
      fail "Non-pinned BUN_VERSION (${BUN_VERSION}) requires an explicit BUN_SHA256 digest"
    fi
  else
    if [ -n "$PINNED_SHA" ]; then
      EXPECTED_SHA="$PINNED_SHA"
    elif [ -n "${BUN_SHA256:-}" ]; then
      EXPECTED_SHA="$BUN_SHA256"
    else
      fail "Non-pinned BUN_VERSION (${BUN_VERSION}) requires an explicit BUN_SHA256 digest instead of unverified same-origin checksums"
    fi
    [[ "$EXPECTED_SHA" =~ ^[0-9a-fA-F]{64}$ ]] || fail "Valid SHA-256 checksum for ${BUN_ASSET} was not found"
    BUN_TMP="$(mktemp -d)"
    CLEANUP_PATHS+=("$BUN_TMP")
    curl --proto '=https' --tlsv1.2 --connect-timeout 15 --max-time 180 -fsSL "${BUN_BASE_URL}/${BUN_ASSET}" -o "${BUN_TMP}/${BUN_ASSET}"
    (cd "$BUN_TMP" && printf '%s  %s\n' "$EXPECTED_SHA" "$BUN_ASSET" | sha256sum -c -)
    unzip -q -o "${BUN_TMP}/${BUN_ASSET}" -d "$BUN_TMP"
    mkdir -p "$HOME/.bun/bin"
    install -m 0755 "${BUN_TMP}/${BUN_DIR}/bun" "$HOME/.bun/bin/bun"
    ln -sf "$HOME/.bun/bin/bun" "$HOME/.bun/bin/bunx"
    export PATH="$HOME/.bun/bin:$PATH"
  fi
fi

# Ensure login and interactive bash shells find ~/.bun/bin
if [ "$DRY_RUN" -eq 0 ] && [ -d "$HOME/.bun/bin" ]; then
  for rcfile in "$HOME/.profile" "$HOME/.bashrc" "$HOME/.bash_profile"; do
    if [ "$rcfile" = "$HOME/.bash_profile" ] && [ ! -f "$rcfile" ]; then
      continue
    fi
    if [ ! -f "$rcfile" ] || ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?PATH=.*\.bun/bin' "$rcfile" 2>/dev/null; then
      printf '\nexport PATH="$HOME/.bun/bin:$PATH"\n' >> "$rcfile"
    fi
  done
fi

cd "$REPO_ROOT"
run bun install --frozen-lockfile

# 4. Pixhawk udev rule generated from single source of truth (x500/px4-profile.ts)
if [ "$INSTALL_UDEV" -eq 1 ]; then
  printf '[4/5] Installing Holybro Pixhawk udev rule (/etc/udev/rules.d/99-drone-pixhawk.rules)...\n'
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run] ./buddy x500:setup --print-udev | sudo tee /etc/udev/rules.d/99-drone-pixhawk.rules && sudo udevadm control --reload-rules\n'
  else
    UDEV_TMP="$(mktemp)"
    CLEANUP_PATHS+=("$UDEV_TMP")
    if ./buddy x500:setup --print-udev > "$UDEV_TMP" && [ -s "$UDEV_TMP" ] && ! grep -Ev '^[[:space:]]*(#.*)?$|^[[:space:]]*SUBSYSTEM=="(usb|tty)",' "$UDEV_TMP" >/dev/null; then
      sudo install -m 0644 "$UDEV_TMP" /etc/udev/rules.d/99-drone-pixhawk.rules
      sudo udevadm control --reload-rules
      sudo udevadm trigger --subsystem-match=usb --subsystem-match=tty || true
    else
      fail "Failed to generate valid Pixhawk udev rules via ./buddy x500:setup --print-udev"
    fi
  fi
else
  printf '[4/5] Skipping Pixhawk udev rule (--no-udev).\n'
fi

if [ "$DISABLE_MM" -eq 1 ] && command -v systemctl >/dev/null 2>&1; then
  if systemctl is-active --quiet ModemManager 2>/dev/null || systemctl is-enabled --quiet ModemManager 2>/dev/null; then
    printf '  Disabling ModemManager service (--disable-modemmanager)...\n'
    run sudo systemctl disable --now ModemManager
  fi
fi

# 5. Initialize .env (APP_KEY + DRONE_CAMERA_TOKEN) and run readiness doctor
printf '[5/5] Initializing .env and running X500 + Pi 5 readiness doctor...\n'
if [ "$DRY_RUN" -eq 1 ]; then
  printf '[dry-run] ./buddy x500:setup\n'
else
  SETUP_STATUS=0
  ./buddy x500:setup || SETUP_STATUS=$?
  if [ "$SETUP_STATUS" -ne 0 ] && [ "$SETUP_STATUS" -ne 2 ]; then
    fail "./buddy x500:setup failed with exit code $SETUP_STATUS"
  fi
fi

if [ "$INSTALL_SERVICE" -eq 1 ]; then
  SERVICE_DIR="$HOME/.config/systemd/user"
  SERVICE_FILE="$SERVICE_DIR/drone-companion.service"
  printf '\nWriting opt-in user service to %s...\n' "$SERVICE_FILE"
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run] ./buddy x500:setup --print-service > %s\n' "$SERVICE_FILE"
  else
    mkdir -p "$SERVICE_DIR"
    TMP_SERVICE="$(mktemp "$SERVICE_DIR/drone-companion.service.XXXXXX")"
    CLEANUP_PATHS+=("$TMP_SERVICE")
    if ./buddy x500:setup --print-service > "$TMP_SERVICE" && [ -s "$TMP_SERVICE" ] && grep -q '^\[Unit\]$' "$TMP_SERVICE" && grep -q '^\[Service\]$' "$TMP_SERVICE"; then
      mv "$TMP_SERVICE" "$SERVICE_FILE"
    else
      fail "Failed to generate valid systemd service unit"
    fi
    printf 'Service file written (not auto-started). Enable when ready with:\n'
    printf '  systemctl --user daemon-reload && systemctl --user enable --now drone-companion.service\n'
    printf '  # For headless boot without an active login session, also run: sudo loginctl enable-linger %s\n' "$CURRENT_USER"
  fi
fi

printf '\n=== Setup Complete ===\n'
if [ "$NEEDS_REBOOT" -eq 1 ]; then
  printf 'Reboot recommended so IMX500 camera firmware and new group permissions take effect:\n'
  printf '  sudo reboot\n'
elif [ "$NEEDS_RELOGIN" -eq 1 ]; then
  printf 'Log out and back in so your new dialout/video group memberships take effect.\n'
fi
printf '\nNext commands (with propellers removed):\n'
printf '  1. ./buddy x500:doctor       # Verify Pi 5 power, camera, storage and Pixhawk USB\n'
printf '  2. ./buddy x500:camera-test  # Verify IMX500 packages, model SHA-256 and capture pipeline\n'
printf '  3. ./buddy x500:watch        # Watch live receive-only Pixhawk telemetry\n'
printf '  4. ./buddy dev               # Open /setup and /camera (use ssh -L 3000:127.0.0.1:3000 -L 3008:127.0.0.1:3008 from your laptop)\n'
