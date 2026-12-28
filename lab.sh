set -x
mark() { echo "--- $(date +%T) $1" | tee -a log.txt; screencapture -x "shot-$1.png" || true; }
ioreg -n Root -d1 -a > ioreg-before.txt
id -u; sw_vers
sudo dscl . -passwd /Users/runner labpass || sudo sysadminctl -resetPasswordFor runner -newPassword labpass || true
dscl . -authonly runner labpass && echo PASSWORD-SET
sysadminctl -screenLock immediate -password labpass || true
npx electron . &
sleep 8
round() {
  mark "$1-start"
  python3 -c 'import ctypes; print(ctypes.CDLL("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login").SACLockScreenImmediate())'
  sleep 12; mark "$1-locked"
  ioreg -n Root -d1 -a > "ioreg-$1.txt"
  osascript -e 'tell application "System Events" to key code 53'; sleep 2
  osascript -e 'tell application "System Events" to keystroke "labpass"'; sleep 1
  osascript -e 'tell application "System Events" to key code 36'; sleep 10; mark "$1-after-typing"
}
open -a TextEdit; sleep 4
round background
osascript -e 'tell application "Electron" to activate'; sleep 6; mark back-in-front
round front
sleep 3
cat log.txt
