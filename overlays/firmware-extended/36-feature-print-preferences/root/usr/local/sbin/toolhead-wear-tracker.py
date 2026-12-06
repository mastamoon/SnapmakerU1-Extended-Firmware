#!/usr/bin/env python3
import json, os, signal, sys, time, urllib.request

MOONRAKER = "http://127.0.0.1:7125"
PDIR = "/oem/printer_data/config/persistent"
WEAR_FILE = os.path.join(PDIR, "toolhead_wear.json")
SW_FILE = os.path.join(PDIR, "extruder_switch_recorder.json")
TOOLS = ["extruder", "extruder1", "extruder2", "extruder3"]
RUNNING = True

def on_sig(_s, _f):
    global RUNNING
    RUNNING = False

def get_json(url):
    with urllib.request.urlopen(url, timeout=3.0) as r:
        return json.loads(r.read().decode("utf-8"))

def save_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, sort_keys=True)
    os.replace(tmp, path)

def blank_tool():
    return {"filament_mm": 0.0, "filament_g": 0.0, "active_print_seconds": 0.0, "heated_seconds": 0.0, "switch_count": 0, "error_count": 0}

def seed_history(st):
    try:
        jobs = (get_json(f"{MOONRAKER}/server/history/list?limit=2000").get("result") or {}).get("jobs") or []
    except Exception:
        return False
    mm, gr = [0.0]*4, [0.0]*4
    for j in jobs:
        if j.get("status") != "completed":
            continue
        m = j.get("metadata") or {}
        umm = m.get("filament_used_mm") or []
        ugr = m.get("filament_weights") or m.get("filament_weight") or []
        for i in range(min(4, len(umm))):
            mm[i] += max(0.0, float(umm[i] or 0.0))
            if i < len(ugr):
                gr[i] += max(0.0, float(ugr[i] or 0.0))
    for i, t in enumerate(TOOLS):
        st["tools"][t]["filament_mm"] = round(mm[i], 3)
        st["tools"][t]["filament_g"] = round(gr[i], 3)
    st["seeded_from_history"] = True
    return True

def load_state():
    st = {"version": 1, "seeded_from_history": False, "updated_at": None, "tools": {t: blank_tool() for t in TOOLS}}
    if os.path.exists(WEAR_FILE):
        try:
            d = json.load(open(WEAR_FILE, "r", encoding="utf-8"))
            st["seeded_from_history"] = bool(d.get("seeded_from_history"))
            for t in TOOLS:
                if isinstance((d.get("tools") or {}).get(t), dict):
                    st["tools"][t].update(d["tools"][t])
        except Exception:
            pass
    if not st["seeded_from_history"]:
        for _ in range(15):
            if not RUNNING or (seed_history(st) and not save_json(WEAR_FILE, st)):
                break
            time.sleep(2.0)
    return st

def sync_sw(st):
    if not os.path.exists(SW_FILE):
        return
    try:
        sw = json.load(open(SW_FILE, "r", encoding="utf-8"))
        for t in TOOLS:
            if isinstance(sw.get(t), dict):
                st["tools"][t]["switch_count"] = int(sw[t].get("switch_count") or 0)
                st["tools"][t]["error_count"] = int(sw[t].get("error_count") or 0)
    except Exception:
        pass

def main():
    signal.signal(signal.SIGTERM, on_sig)
    signal.signal(signal.SIGINT, on_sig)
    st = load_state()
    sync_sw(st)
    last_e, t0, tsave, dirty = {}, time.monotonic(), time.monotonic(), True
    while RUNNING:
        now = time.monotonic()
        dt, t0 = max(0.0, min(now - t0, 10.0)), now
        try:
            s = (get_json(f"{MOONRAKER}/printer/objects/query?print_stats&toolhead&{'&'.join(TOOLS)}").get("result") or {}).get("status") or {}
            printing = (s.get("print_stats") or {}).get("state") == "printing"
            act = (s.get("toolhead") or {}).get("extruder") or ""
            for t in TOOLS:
                es = s.get(t) or {}
                e = st["tools"][t]
                if float(es.get("temperature") or 0.0) >= 150.0:
                    e["heated_seconds"] = round(e["heated_seconds"] + dt, 2); dirty = True
                if printing and t == act:
                    e["active_print_seconds"] = round(e["active_print_seconds"] + dt, 2); dirty = True
                if es.get("position") is not None:
                    pos = float(es["position"])
                    prev = last_e.get(t)
                    last_e[t] = pos
                    if printing and prev is not None and 0.0 < (pos - prev) < 500.0:
                        dmm = pos - prev
                        e["filament_mm"] = round(e["filament_mm"] + dmm, 3)
                        e["filament_g"] = round(e["filament_g"] + dmm * 0.00298, 3); dirty = True
            sync_sw(st)
        except Exception:
            pass
        if dirty and (now - tsave) >= 30.0:
            st["updated_at"] = int(time.time())
            try: save_json(WEAR_FILE, st); tsave, dirty = now, False
            except Exception: pass
        time.sleep(2.0)
    st["updated_at"] = int(time.time()); sync_sw(st)
    try: save_json(WEAR_FILE, st)
    except Exception: pass

if __name__ == "__main__":
    main()
