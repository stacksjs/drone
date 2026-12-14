/** Generate a transfer-specific POSIX shell bootstrap. The installer digest
 * must reach the operator separately from the files it authenticates. */
export function farmInstaller(label: string, digest: string) {
  if (!/^drone-farm-linux-arm64-[0-9a-f]{12}$/.test(label) || !/^[0-9a-f]{64}$/.test(digest))
    throw new TypeError('Invalid companion build identity')
  return `#!/bin/sh
set -eu
umask 077
export PATH=/usr/bin:/bin
unset TAR_OPTIONS GZIP CDPATH
fail() { printf '%s\\n' "$1" >&2; exit 1; }
[ "$#" -eq 0 ] || fail 'Run the installer without arguments.'
[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = aarch64 ] || fail 'Linux ARM64 required.'
[ "$(id -u)" -gt 0 ] || fail 'Use a regular account.'
case "$HOME" in /*) ;; *) fail 'An absolute home directory is required.' ;; esac
bundle=$(dirname -- "$0")/${label}.tar.gz
[ -f "$bundle" ] && [ ! -L "$bundle" ] || fail 'Place the original archive beside this installer.'
root=$(mktemp -d "$HOME/drone-bench.XXXXXXXX")
printf 'Private bench directory: %s\\n' "$root" >&2
cp -- "$bundle" "$root/package.tar.gz"
cd "$root"
printf '%s  package.tar.gz\\n' '${digest}' | sha256sum --strict --quiet -c - >&2 || fail 'Archive checksum mismatch. Nothing extracted.'
tar -xzf package.tar.gz
rm package.tar.gz
cd ${label}
sha256sum --strict --quiet -c SHA256SUMS >&2
./drone farming:bench examples "$root/trial" > "$root/result.json"
cmp "$root/result.json" "$root/trial/receipt.json"
cat "$root/result.json"
printf 'Installed in %s\\n' "$PWD" >&2
`
}
