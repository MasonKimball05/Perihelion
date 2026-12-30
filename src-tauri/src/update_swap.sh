# Puts a new Perihelion in place of this one once it has quit (src/updates.rs starts it,
# as `/bin/sh -c`). A failure at any step leaves, or puts back, the copy that was there.
#   $0 the pid to wait for      $1 this copy            $2 the new, checked copy
#   $3 where the old one goes   $4 the file the new copy writes once it has started
#   $5 what the new copy's signature must be            $6 "open", or "" when only quitting
#   $7 codesign  $8 open  $9 how many fifths of a second to give the new copy to start
PATH=/usr/bin:/bin:/usr/sbin:/sbin
# The path as a pattern, its dots and brackets taken as themselves.
pat=$(printf '%s' "$1/Contents/" | sed 's/[][\.*^$(){}?+|]/\\&/g')
running() { pgrep -f "$pat" >/dev/null; }
mine() { pgrep -u "$(id -u)" -f "$pat" >/dev/null; }
# Left as it was: opened again if that was asked for and it isn't open already.
leave() { [ -z "$6" ] || mine || exec "$8" -n "$1"; exit 0; }

while kill -0 "$0" 2>/dev/null; do sleep 0.2; done
# Another copy running from here (a link opened one as this quit, or another account's) isn't swapped under.
i=0; while running && [ $i -lt 100 ]; do sleep 0.2; i=$((i+1)); done
running && leave "$@"
# Checked again: it can have waited for days in a folder macOS clears out.
"$7" --verify --deep --strict -R="$5" "$2" || leave "$@"

# Beside this copy first, so the swap itself is only renames.
near="${1%/*}/.perihelion-new.app"; was="${1%/*}/.perihelion-old.app"
rm -rf "$near" "$was" "$3" "$4"
mv "$2" "$near" || { rm -rf "$near"; leave "$@"; }
if running; then mv "$near" "$2"; leave "$@"; fi
mv "$1" "$was" || { rm -rf "$near"; leave "$@"; }
mv "$near" "$1" || { mv "$was" "$1"; rm -rf "$near"; leave "$@"; }
mv "$was" "$3"
[ -n "$6" ] || exit 0

"$8" -n "$1"
i=0; while [ ! -e "$4" ] && [ $i -lt "$9" ]; do sleep 0.2; i=$((i+1)); done
# It never said it started, and isn't running: the old copy goes back.
if [ ! -e "$4" ] && ! running; then
  mv "$1" "$near" && { mv "$3" "$1" || { rm -rf "$1"; mv "$near" "$1"; }; }
  rm -rf "$near"
  exec "$8" -n "$1"
fi
