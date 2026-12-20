#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later

import fcntl
import json
import os
import struct
import time
import sys
import urllib.request

FLAG_FILE = "/oem/printer_data/config/extended/lcd_keep_awake.enabled"
MOONRAKER_URL = "http://127.0.0.1:7125/printer/objects/query?print_stats"
TOUCH_DEV = "/dev/input/event0"
POLL_INTERVAL = 15
WAKE_INTERVAL = 45

EV_SYN = 0x00
EV_KEY = 0x01
EV_ABS = 0x03
SYN_REPORT = 0x00
BTN_TOUCH = 0x14A
ABS_MT_SLOT = 0x2F
ABS_MT_TRACKING_ID = 0x39
ABS_MT_POSITION_X = 0x35
ABS_MT_POSITION_Y = 0x36


def send_wake_tap():
    fd = os.open(TOUCH_DEV, os.O_WRONLY)
    try:
        def write_ev(ev_type, code, value):
            now = time.time()
            pkt = struct.pack("llHHi", int(now), int((now % 1) * 1000000), ev_type, code, value)
            os.write(fd, pkt)

        def abs_max(code, default=0):
            try:
                buf = fcntl.ioctl(fd, 0x80184540 + code, b"\x00" * 24)
                return struct.unpack("iiiiii", buf)[2]
            except OSError:
                return default

        tap_x = max(0, abs_max(ABS_MT_POSITION_X, 0) - 2)
        tap_y = 2

        for ev_type, code, val in (
            (EV_ABS, ABS_MT_SLOT, 0),
            (EV_ABS, ABS_MT_TRACKING_ID, 1),
            (EV_ABS, ABS_MT_POSITION_X, tap_x),
            (EV_ABS, ABS_MT_POSITION_Y, tap_y),
            (EV_KEY, BTN_TOUCH, 1),
            (EV_SYN, SYN_REPORT, 0),
        ):
            write_ev(ev_type, code, val)

        time.sleep(0.05)

        for ev_type, code, val in (
            (EV_ABS, ABS_MT_TRACKING_ID, -1),
            (EV_KEY, BTN_TOUCH, 0),
            (EV_SYN, SYN_REPORT, 0),
        ):
            write_ev(ev_type, code, val)
    finally:
        os.close(fd)


def is_printing():
    req = urllib.request.Request(MOONRAKER_URL)
    with urllib.request.urlopen(req, timeout=2) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    state = data.get("result", {}).get("status", {}).get("print_stats", {}).get("state", "")
    return state == "printing"


def main():
    last_wake = 0.0
    while True:
        try:
            if os.path.exists(FLAG_FILE) and is_printing():
                now = time.monotonic()
                if now - last_wake >= WAKE_INTERVAL:
                    send_wake_tap()
                    last_wake = now
        except Exception as exc:
            print(f"[lcd-keep-awake] error: {exc}", file=sys.stderr, flush=True)
        time.sleep(POLL_INTERVAL)


if __name__ == "__main__":
    main()
