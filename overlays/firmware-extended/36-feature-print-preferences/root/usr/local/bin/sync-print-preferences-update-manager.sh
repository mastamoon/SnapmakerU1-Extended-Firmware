#!/bin/sh

# Escape caller cgroup (e.g. ext/firmware-config 48M limit) so spawned daemons run in root cgroup
[ -w /sys/fs/cgroup/cgroup.procs ] && echo $$ > /sys/fs/cgroup/cgroup.procs 2>/dev/null || true
CFG="/oem/printer_data/config/extended/moonraker/06_print_preferences_mods.cfg"
mkdir -p "$(dirname "$CFG")"
{
  echo "# Managed automatically by print_preferences and toolhead_wear settings"
  if [ -f /oem/printer_data/config/extended/toolhead_wear_balance.enabled ]; then
    cat << 'EOF'

[update_manager toolhead_wear]
type: zip
channel: stable
repo: mastamoon/snapmaker-u1-toolhead-wear
path: /home/lava/.local/share/toolhead-wear
is_system_service: False
EOF
  fi
  if [ -f /oem/printer_data/config/extended/lcd_keep_awake.enabled ]; then
    cat << 'EOF'

[update_manager lcd_keep_awake]
type: zip
channel: stable
repo: mastamoon/snapmaker-u1-keep-lcd-awake
path: /home/lava/.local/share/lcd-keep-awake
is_system_service: False
EOF
  fi
} > "$CFG"
chmod 664 "$CFG"
chown lava:lava "$CFG" 2>/dev/null || true
nohup sh -c 'sleep 2 && /etc/init.d/S61moonraker restart' >/dev/null 2>&1 &
