#!/usr/bin/env bash
# Installed in /usr/local by install-updater.sh. It is the only checkout-independent code the root service executes.
set -euo pipefail

fail() { echo "The updater stopped: $1" >&2; exit 1; }

assert_safe_checkout() {
  local root=$1 request path owner group mode unsafe acl link target
  request=$root/run/request

  [[ $EUID -eq 0 ]] || fail "the checkout safety check must run as root."
  [[ $root =~ ^/[A-Za-z0-9._/-]+$ && $root != / ]] || fail "the checkout path must be an absolute path using only letters, numbers, '.', '_' and '-'."
  [[ -d $root && ! -L $root && $(readlink -f -- "$root") == "$root" ]] || fail "the checkout path must be a real directory, not a link."
  command -v getfacl >/dev/null || fail "checking access lists needs getfacl. Run: apt install acl"

  # A writable ancestor lets another account replace the checkout between this check and execution.
  path=$root
  while :; do
    read -r owner mode < <(stat -Lc '%u %a' -- "$path") || fail "can't inspect $path."
    [[ $owner == 0 ]] || fail "$path is not owned by root."
    (( (8#$mode & 8#022) == 0 )) || fail "$path is writable by its group or by everyone."
    [[ $path == / ]] && break
    path=${path%/*}; [[ -n $path ]] || path=/
  done

  # The web container may write only this directory. The updater treats every file inside it as hostile.
  if [[ -e $request || -L $request ]]; then
    [[ -d $request && ! -L $request ]] || fail "$request must be a real directory."
    read -r owner group mode < <(stat -Lc '%u %g %a' -- "$request") || fail "can't inspect $request."
    # Compose may have created this bind mount as root on first startup.
    # Only the installer can adopt it, after checking the checkout itself.
    if [[ ${2:-} != install || $owner != 0 || $group != 0 ]] || (( 8#$mode & 8#022 )); then
      [[ $owner == 1000 && $group == 1000 && $mode == 700 ]] || fail "$request must be owned by 1000:1000 with mode 700."
    fi
  fi

  # Check every updater, Git, Compose and build-context byte, while preserving the narrow request channel above.
  if ! unsafe=$(find -P "$root" -path "$request" -prune -o \( ! -uid 0 -o \( ! -type l -a -perm /022 \) \) -print -quit); then
    fail "can't inspect the checkout."
  fi
  [[ -z $unsafe ]] || fail "${unsafe#"$root"/} is not root-owned or is writable by a non-root account."

  # Symlink permissions are ignored by Linux, so accept only links whose resolved targets are also in the checked tree.
  local -a links=()
  mapfile -d '' -t links < <(find -P "$root" -path "$request" -prune -o -type l -print0)
  for link in "${links[@]}"; do
    target=$(readlink -e -- "$link") || fail "${link#"$root"/} is a broken link."
    case $target in "$root"|"$root"/*) ;; *) fail "${link#"$root"/} points outside the checkout." ;; esac
    case $target in "$request"|"$request"/*) fail "${link#"$root"/} points into the writable request directory." ;; esac
  done

  if ! acl=$(getfacl --recursive --absolute-names --omit-header --skip-base -- "$root" 2>/dev/null); then
    fail "can't inspect the checkout's access lists."
  fi
  [[ -z $acl ]] || fail "the checkout has extended access lists; remove them before enabling the root updater."
}

main() {
  local config=/etc/isec-camera/updater-root root extra="" owner mode
  [[ $EUID -eq 0 ]] || fail "this program must run as root."
  [[ -f $config && ! -L $config ]] || fail "$config must be a regular file."
  read -r owner mode < <(stat -Lc '%u %a' -- "$config") || fail "can't inspect $config."
  [[ $owner == 0 ]] || fail "$config is not owned by root."
  (( (8#$mode & 8#077) == 0 )) || fail "$config must not be accessible by non-root accounts."
  exec 3< "$config"
  IFS= read -r root <&3 || fail "$config is empty."
  if IFS= read -r extra <&3 || [[ -n $extra ]]; then fail "$config must contain exactly one line."; fi
  exec 3<&-
  assert_safe_checkout "$root"
  exec /bin/bash "$root/deploy/updater.sh"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
