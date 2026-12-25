#!/usr/bin/env bash
set -euo pipefail

# One-command Raspberry Pi 5 setup for Holybro X500 v2 + Pi AI Camera (IMX500).
# Physical telemetry stays receive-only; no flight commands or firmware flashes are run.

DRY_RUN=0
SKIP_APT=0
INSTALL_UDEV=1
INSTALL_SERVICE=0

usage() {
  cat <<'EOF'
Usage: ./scripts/setup-pi5.sh [options]

Prepares a Raspberry Pi 5 (64-bit Raspberry Pi OS) for Holybro X500 v2 + Pi AI Camera:
  1. Installs OS camera and USB packages (imx500-all, python3-picamera2, python3-opencv, usbutils)
  2. Adds your user to dialout (Pixhawk USB) and video (vcgencmd + camera) groups
  3. Installs /etc/udev/rules.d/99-drone-pixhawk.rules (blocks ModemManager from probing Pixhawk)
  4. Ensures Bun >= 1.4.4 is installed and installs project dependencies
  5. Initializes .env (APP_KEY + DRONE_CAMERA_TOKEN) and runs ./buddy x500:doctor

Options:
  --dry-run          Print the commands without modifying the system
  --skip-apt         Skip apt-get update/install
  --no-udev          Skip installing /etc/udev/rules.d/99-drone-pixhawk.rules
  --install-service  Write ~/.config/systemd/user/drone-companion.service (opt-in)
  -h, --help         Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --skip-apt) SKIP_APT=1 ;;
    --no-udev) INSTALL_UDEV=0 ;;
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

[ "$(uname -s)" = "Linux" ] || fail "This bootstrap script is for Raspberry Pi 5 running Linux (detected $(uname -s)). On macOS/dev hosts run: ./buddy x500:setup"
[ "$(id -u)" -gt 0 ] || fail "Run this script as your regular Pi user account (not root)."

ARCH="$(uname -m)"
MODEL="$(tr -d '\0' < /proc/device-tree/model 2>/dev/null || echo 'Unknown Linux host')"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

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
    run sudo apt-get install -y git curl unzip usbutils imx500-all python3-picamera2 python3-opencv
    NEEDS_REBOOT=1
  else
    printf '[1/5] apt-get not found; skipping OS package install.\n'
  fi
else
  printf '[1/5] Skipping apt-get (--skip-apt).\n'
fi

# 2. Linux groups: dialout (Pixhawk USB serial) and video (vcgencmd + camera)
printf '[2/5] Checking dialout and video group memberships...\n'
CURRENT_GROUPS=" $(id -Gn) "
for grp in dialout video; do
  if getent group "$grp" >/dev/null 2>&1; then
    case "$CURRENT_GROUPS" in
      *" $grp "*) printf '  Already in group: %s\n' "$grp" ;;
      *)
        printf '  Adding %s to group: %s\n' "$USER" "$grp"
        run sudo usermod -aG "$grp" "$USER"
        NEEDS_RELOGIN=1
        ;;
    esac
  fi
done

# 3. Pixhawk udev rule to stop ModemManager from grabbing /dev/ttyACM*
if [ "$INSTALL_UDEV" -eq 1 ]; then
  printf '[3/5] Installing Holybro Pixhawk udev rule (/etc/udev/rules.d/99-drone-pixhawk.rules)...\n'
  UDEV_CONTENT='# Prevent ModemManager from probing Pixhawk USB CDC-ACM ports and allow dialout access.
SUBSYSTEM=="tty", ATTRS{idVendor}=="3185", ATTRS{idProduct}=="0038", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"
SUBSYSTEM=="tty", ATTRS{idVendor}=="3185", ATTRS{idProduct}=="0035", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"
SUBSYSTEM=="tty", ATTRS{idVendor}=="3185", ATTRS{idProduct}=="0036", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"
SUBSYSTEM=="tty", ATTRS{idVendor}=="3185", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"
SUBSYSTEM=="tty", ATTRS{idVendor}=="2dae", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"
SUBSYSTEM=="tty", ATTRS{idVendor}=="26ac", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"
'
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run] write /etc/udev/rules.d/99-drone-pixhawk.rules and reload udev\n'
  else
    printf '%s' "$UDEV_CONTENT" | sudo tee /etc/udev/rules.d/99-drone-pixhawk.rules >/dev/null
    sudo udevadm control --reload-rules
    sudo udevadm trigger --subsystem-match=tty || true
  fi
else
  printf '[3/5] Skipping Pixhawk udev rule (--no-udev).\n'
fi

# 4. Bun runtime + repo dependencies
printf '[4/5] Checking Bun runtime and installing dependencies...\n'
export PATH="$HOME/.bun/bin:$PATH"
if ! command -v bun >/dev/null 2>&1; then
  printf '  Installing Bun...\n'
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run] curl -fsSL https://bun.sh/install | bash\n'
  else
    curl -fsSL https://bun.sh/install | bash
    export PATH="$HOME/.bun/bin:$PATH"
  fi
fi

cd "$REPO_ROOT"
run bun install --frozen-lockfile

# 5. Initialize .env (APP_KEY + DRONE_CAMERA_TOKEN) and run readiness doctor
printf '[5/5] Initializing .env and running X500 + Pi 5 readiness doctor...\n'
if [ "$DRY_RUN" -eq 1 ]; then
  printf '[dry-run] ./buddy x500:setup\n'
else
  ./buddy x500:setup || true
fi

if [ "$INSTALL_SERVICE" -eq 1 ]; then
  SERVICE_DIR="$HOME/.config/systemd/user"
  SERVICE_FILE="$SERVICE_DIR/drone-companion.service"
  printf '\nWriting opt-in user service to %s...\n' "$SERVICE_FILE"
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run] ./buddy x500:setup --print-service > %s\n' "$SERVICE_FILE"
  else
    mkdir -p "$SERVICE_DIR"
    ./buddy x500:setup --print-service > "$SERVICE_FILE"
    printf 'Service file written (not auto-started). Enable when ready with:\n'
    printf '  systemctl --user daemon-reload && systemctl --user enable --now drone-companion.service\n'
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
printf '  1. ./buddy x500:doctor     # Verify Pi 5 power, camera and Pixhawk USB\n'
printf '  2. ./buddy x500:watch      # Watch live receive-only Pixhawk telemetry\n'
printf '  3. ./buddy dev             # Open the /setup and /camera web workspaces\n'
