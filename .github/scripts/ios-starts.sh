#!/usr/bin/env bash
# starts a simulator build on the image's newest iOS: Apple signs, takes and delivers a build that iOS then refuses to start
set -euo pipefail

APP="$1"
LIMIT="${2:-300}"
BUNDLE="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Info.plist")"
LOG="$(mktemp)"

PICKED="$(xcrun simctl list devices available --json | node -e '
  const runtimes = JSON.parse(require("node:fs").readFileSync(0, "utf8")).devices;
  const version = (name) => (/iOS-(\d+)-(\d+)/.exec(name) ?? []).slice(1).map(Number);
  const phones = Object.entries(runtimes)
    .filter(([name]) => version(name).length)
    .sort(([a], [b]) => version(b)[0] - version(a)[0] || version(b)[1] - version(a)[1])
    .flatMap(([name, devices]) => devices.filter((d) => d.name.startsWith("iPhone")).map((d) => [d.udid, `iOS ${version(name).join(".")}, ${d.name}`]));
  if (phones.length) console.log(phones[0].join("\t"));
')"
[ -n "$PICKED" ] || { echo "::error::this image has no iPhone simulator to start the app on"; exit 1; }
UDID="${PICKED%%$'\t'*}"
WHERE="${PICKED#*$'\t'}"

xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b > /dev/null
xcrun simctl install "$UDID" "$APP"

# --console stays for as long as the app lives: the call ending is the app ending
xcrun simctl launch --console-pty "$UDID" "$BUNDLE" > "$LOG" 2>&1 &
CALL=$!
LOADED=
for _ in $(seq "$LIMIT"); do
  sleep 1
  kill -0 "$CALL" 2>/dev/null || break
  if grep -q 'WebView loaded' "$LOG"; then LOADED=yes; sleep 5; break; fi
done

if [ -n "$LOADED" ] && kill -0 "$CALL" 2>/dev/null; then
  echo "the app starts and loads its page ($WHERE)"
  xcrun simctl terminate "$UDID" "$BUNDLE" || true
  exit 0
fi

# the app's own log names the environment's addresses, and this run is public: the system's reason alone is printed
echo "::error title=The app does not start::on $WHERE the app $(kill -0 "$CALL" 2>/dev/null && echo "showed no page within $LIMIT s" || echo 'ended by itself')"
grep -iE 'UIScene|Terminating app|Fatal error|not loaded|Symbol not found|assertion' "$LOG" | grep -v '://' | cut -c1-400 | head -20 || true
exit 1
