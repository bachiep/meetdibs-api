#!/bin/sh
# Writes the systemd timers that run backup.sh and watch.sh:
#   MEETDIBS_DIR=<folder> docker/timers.sh [folder, /etc/systemd/system when left out]
# Starting them is a step of its own, see the readme.
set -eu
. "$(dirname "$0")/lib.sh"
umask 022
to=${1:-/etc/systemd/system}

unit() { # name, command in this folder, longest run, when
  cat > "$to/meetdibs-$1.service" <<UNIT
[Unit]
Description=MeetDibs $1
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
Environment=MEETDIBS_DIR=$dir
ExecStart=$root/docker/$2
TimeoutStartSec=$3
UNIT
  cat > "$to/meetdibs-$1.timer" <<UNIT
[Unit]
Description=MeetDibs $1

[Timer]
OnCalendar=$4
AccuracySec=5s
Persistent=$5

[Install]
WantedBy=timers.target
UNIT
}
# A night that was missed because the machine was off is made up for.
unit backup backup.sh 2h '*-*-* 02:00:00 Asia/Ho_Chi_Minh' true
unit alive 'watch.sh alive' 1min '*-*-* *:*:00' false
unit state 'watch.sh state' 2min '*-*-* *:0/5:30' false
say "Đã ghi sáu tệp meetdibs-* vào $to"
