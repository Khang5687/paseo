#!/system/bin/sh
# guard.sh <screen timeout to put back>: runs ON the phone. Stops our test apps when memory gets low, when the Omen
# went away, or when it is told to end. It ends by itself and leaves nothing running.
D=/data/local/tmp/speed
stop_ours() {
  for p in $(pm list packages sh.paseo.speed | cut -d: -f2); do am force-stop "$p"; done
}
while [ ! -e /data/local/tmp/speed/end ]; do
  free=9999
  while read -r name kb rest; do
    if [ "$name" = "MemAvailable:" ]; then free=$((kb / 1024)); break; fi
  done < /proc/meminfo
  if [ "$free" -lt 1000 ]; then
    stop_ours
    echo "$(date +%T) stopped our apps at $free MB" >> /data/local/tmp/speed/guard.log
  fi
  echo "$free" >> /data/local/tmp/speed/free.log
  if [ $(($(date +%s) - $(stat -c %Y /data/local/tmp/speed/alive))) -gt 180 ]; then
    stop_ours
    settings put system screen_off_timeout "$1"
    input keyevent 223
    echo "$(date +%T) the Omen is gone, put things back" >> /data/local/tmp/speed/guard.log
    exit 0
  fi
  sleep 1
done
stop_ours
settings put system screen_off_timeout "$1"
echo "$(date +%T) ended" >> /data/local/tmp/speed/guard.log
