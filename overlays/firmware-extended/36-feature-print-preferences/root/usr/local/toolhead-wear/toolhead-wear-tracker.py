#!/usr/bin/env python3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
import base64, json, math, os, re, signal, socket, struct, subprocess, sys, threading, time, urllib.request

MOONRAKER = "http://127.0.0.1:7125"
PDIR = "/oem/printer_data/config/persistent"
PRINTER_CFG = "/oem/printer_data/config/printer.cfg"
FLAG_FILE = "/oem/printer_data/config/extended/toolhead_wear_balance.enabled"
SIDEBAR_FILE = "/oem/printer_data/config/extended/toolhead_wear_sidebar.enabled"
CARD_FILE = "/oem/printer_data/config/extended/toolhead_wear_card.enabled"
SIDEBAR_CONF_SRC = "/usr/local/toolhead-wear/nginx-sidebar.conf"
SIDEBAR_CONF_DST = "/etc/nginx/fluidd.d/toolhead-wear-sidebar.conf"

WEB_UI_INDEXES = ("/home/lava/mainsail/index.html", "/home/lava/fluidd/index.html")
SIDEBAR_SCRIPT_TAG = "<script defer src=\"/toolhead-wear-sidebar.js\"></script>"

BY_ID_DIR = "/dev/serial/by-id"
DEFAULT_SLOT_PATHS = {
    "extruder": "/dev/serial/by-path/platform-xhci-hcd.0.auto-usb-0:1.3:1.0",
    "extruder1": "/dev/serial/by-path/platform-xhci-hcd.0.auto-usb-0:1.4:1.0",
    "extruder2": "/dev/serial/by-path/platform-xhci-hcd.0.auto-usb-0:1.2:1.0",
    "extruder3": "/dev/serial/by-path/platform-xhci-hcd.0.auto-usb-0:1.1:1.0",
}
MCU_TO_TOOL = {"e0": "extruder", "e1": "extruder1", "e2": "extruder2", "e3": "extruder3"}
VALID_MODES = ("filament", "swaps", "hybrid")

def _sync_ui_indexes(enabled):
    for idx_path in WEB_UI_INDEXES:
        if not os.path.exists(idx_path):
            continue
        with open(idx_path, "r", encoding="utf-8", errors="ignore") as f:
            html = f.read()
        html = html.replace(SIDEBAR_SCRIPT_TAG + "\n", "").replace(SIDEBAR_SCRIPT_TAG, "")
        if enabled and "</body>" in html:
            html = html.replace("</body>", SIDEBAR_SCRIPT_TAG + "\n</body>", 1)
        with open(idx_path, "w", encoding="utf-8") as f:
            f.write(html)

def _reload_nginx():
    subprocess.run(["nginx", "-t"], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run(["/etc/init.d/S50nginx", "reload"], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

def _set_flag(flag_path, enabled):
    os.makedirs(os.path.dirname(flag_path), exist_ok=True)
    try:
        os.chmod(os.path.dirname(flag_path), 0o755)
    except OSError:
        pass
    if enabled:
        open(flag_path, "a").close()
        try:
            os.chmod(flag_path, 0o644)
        except OSError:
            pass
    elif os.path.exists(flag_path):
        os.remove(flag_path)


def ensure_web_permissions():
    app_dir = os.path.dirname(os.path.realpath(__file__))
    try:
        if (os.stat(app_dir).st_mode & 0o777) != 0o755:
            os.chmod(app_dir, 0o755)
        for root_dir, dirs, files in os.walk(app_dir):
            for d in dirs:
                p = os.path.join(root_dir, d)
                if (os.stat(p).st_mode & 0o777) != 0o755:
                    os.chmod(p, 0o755)
            for fn in files:
                p = os.path.join(root_dir, fn)
                mode = 0o755 if fn.endswith(".py") else 0o644
                if (os.stat(p).st_mode & 0o777) != mode:
                    os.chmod(p, mode)
    except Exception as exc:
        print(f"[toolhead-wear] chmod warning: {exc}", file=sys.stderr, flush=True)


def sync_ui_conf(sidebar_en=None, card_en=None, reload_web=True):
    if sidebar_en is not None:
        _set_flag(SIDEBAR_FILE, bool(sidebar_en))
    if card_en is not None:
        _set_flag(CARD_FILE, bool(card_en))
    sb_active = os.path.exists(SIDEBAR_FILE)
    cd_active = os.path.exists(CARD_FILE)
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        feature_active = os.path.exists(FLAG_FILE) or sb_active or cd_active
        if feature_active:
            if os.path.exists(SIDEBAR_CONF_SRC):
                os.makedirs(os.path.dirname(SIDEBAR_CONF_DST), exist_ok=True)
                with open(SIDEBAR_CONF_SRC, "rb") as rf, open(SIDEBAR_CONF_DST, "wb") as wf:
                    wf.write(rf.read())
                try:
                    os.chmod(SIDEBAR_CONF_DST, 0o644)
                except OSError:
                    pass
            _sync_ui_indexes(True)
        else:
            if os.path.exists(SIDEBAR_CONF_DST):
                os.remove(SIDEBAR_CONF_DST)
            _sync_ui_indexes(False)
        if reload_web:
            threading.Timer(0.2, _reload_nginx).start()
    return {"sidebar": sb_active, "card": cd_active}

WEAR_FILE = os.path.join(PDIR, "toolhead_wear.json")
FILAMENT_AREA_CM2 = math.pi * (0.0875 ** 2)
MATERIAL_DENSITIES = {"PLA": 1.24, "PETG": 1.27, "ABS": 1.05, "ASA": 1.07, "TPU": 1.21, "PA": 1.14, "PC": 1.20}
def normalize_material_key(r):
    if not r or not isinstance(r, str): return "UNKNOWN"
    u = re.sub(r"[^A-Z0-9+]+", " ", r.upper()).strip()
    for k in ("PETG", "ASA", "ABS", "TPU", "PC", "PLA"):
        if k in u: return k
    return "PA" if ("NYLON" in u or re.search(r"\bPA\d*\b", u)) else (u or "UNKNOWN")
def resolve_active_material(st, t):
    idx = {"extruder":0,"extruder1":1,"extruder2":2,"extruder3":3}.get(str(t or ""))
    ptc = (st or {}).get("print_task_config") or {}
    ft, fe = ptc.get("filament_type"), ptc.get("filament_exist")
    if idx is not None and isinstance(ft, list) and idx < len(ft):
        if (not isinstance(fe, list) or idx >= len(fe) or fe[idx]) and isinstance(ft[idx], str):
            v = ft[idx].strip()
            if v and v.upper() not in ("NONE","NULL","UNKNOWN"): return v
    return None
def mm_to_grams(d, r=None):
    return 0.0 if d <= 0 else (float(d) * 0.1) * FILAMENT_AREA_CM2 * MATERIAL_DENSITIES.get(normalize_material_key(r), 1.24)

SW_FILE = os.path.join(PDIR, "extruder_switch_recorder.json")
TOOLS = ["extruder", "extruder1", "extruder2", "extruder3"]
LOCK = threading.Lock()
STATE = {
    "version": 3,
    "score_mode": "filament",
    "seeded_from_history": False,
    "updated_at": None,
    "tools": {},
    "hardware": {},
    "slot_hardware": {},
    "slot_connected": {t: True for t in TOOLS},
    "sw_baseline": {},
}
_MISSING_STREAK = {t: 0 for t in TOOLS}
STOP_EVENT = threading.Event()

def on_sig(_s, _f):
    STOP_EVENT.set()

def get_json(url):
    with urllib.request.urlopen(url, timeout=3.0) as r:
        return json.loads(r.read().decode("utf-8"))

def save_json(path, data):
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        persist = {k: v for k, v in data.items() if k != "slot_connected"}
        tmp = f"{path}.tmp.{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(persist, f, indent=2, sort_keys=True)
        os.replace(tmp, path)
    except Exception as exc:
        print(f"[toolhead-wear] save_json failed for {path}: {exc}", file=sys.stderr, flush=True)
        raise

def blank_tool():
    return {"filament_mm": 0.0, "filament_g": 0.0, "switch_count": 0, "error_count": 0, "grams_by_material": {}, "last_material": None}

def _safe_float(v, default=0.0):
    try:
        val = float(v if v is not None else default)
        return val if math.isfinite(val) else default
    except (TypeError, ValueError):
        return default

def _safe_int(v, default=0):
    try:
        return int(float(v if v is not None else default))
    except (TypeError, ValueError):
        return default

def _clean_rec(src, include_slot=False):
    rec = blank_tool()
    if not isinstance(src, dict):
        return rec
    for k in ("filament_mm", "filament_g"):
        if k in src:
            rec[k] = max(0.0, _safe_float(src[k], 0.0))
    for k in ("switch_count", "error_count"):
        if k in src:
            rec[k] = max(0, _safe_int(src[k], 0))
    gbm = src.get("grams_by_material")
    if isinstance(gbm, dict):
        cleaned_gbm = {}
        for m, v in gbm.items():
            mk = str(m).strip()
            fv = _safe_float(v, 0.0)
            if mk and fv > 0:
                cleaned_gbm[mk] = round(max(0.0, fv), 4)
        rec["grams_by_material"] = cleaned_gbm
    lm = src.get("last_material")
    if isinstance(lm, str) and lm.strip():
        rec["last_material"] = lm.strip()
    if include_slot and isinstance(src.get("last_slot"), str):
        rec["last_slot"] = src["last_slot"]
    return rec

def wear_score(d, mode="filament"):
    f_pts = float(d.get("filament_mm") or 0) / 100000.0
    s_pts = float(d.get("switch_count") or 0) / 100.0
    if mode == "swaps":
        return round(s_pts, 3)
    if mode == "hybrid":
        return round(0.5 * f_pts + 0.5 * s_pts, 3)
    return round(f_pts, 3)

def _get_slot_serial_paths():
    paths = dict(DEFAULT_SLOT_PATHS)
    if not os.path.exists(PRINTER_CFG):
        return paths
    cur_tool = None
    try:
        with open(PRINTER_CFG, "r", encoding="utf-8", errors="ignore") as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("[") and line.endswith("]"):
                    sec = line[1:-1].strip()
                    parts = sec.split()
                    cur_tool = MCU_TO_TOOL.get(parts[1]) if len(parts) == 2 and parts[0] == "mcu" else None
                elif cur_tool and line.startswith("serial:"):
                    paths[cur_tool] = line.split(":", 1)[1].strip()
    except Exception:
        pass
    return paths

def _extract_hw_id(by_id_name):
    m = re.search(r"_([0-9A-Fa-f]{12,})-if\d+$", by_id_name)
    return m.group(1).upper() if m else by_id_name

def detect_hardware_map():
    tty_to_hwid = {}
    if os.path.isdir(BY_ID_DIR):
        try:
            for name in os.listdir(BY_ID_DIR):
                full = os.path.join(BY_ID_DIR, name)
                if os.path.exists(full):
                    tty_to_hwid[os.path.realpath(full)] = _extract_hw_id(name)
        except Exception:
            pass
    slot_paths = _get_slot_serial_paths()
    result = {}
    for t in TOOLS:
        p = slot_paths.get(t)
        if p and os.path.exists(p):
            hw = tty_to_hwid.get(os.path.realpath(p))
            if hw:
                result[t] = hw
    return result

def bind_hardware(st, hw_map, confirm_missing=False):
    changed = False
    st.setdefault("hardware", {})
    st.setdefault("slot_hardware", {})
    conn = st.setdefault("slot_connected", {t: True for t in TOOLS})
    bus_active = len(hw_map) > 0
    prev_recs = {t: _clean_rec(st["tools"].get(t) or {}) for t in TOOLS}
    prev_hw_map = dict(st["slot_hardware"])
    for t in TOOLS:
        hw = hw_map.get(t)
        if not hw:
            if bus_active:
                _MISSING_STREAK[t] = _MISSING_STREAK.get(t, 0) + 1
                if not confirm_missing or _MISSING_STREAK[t] >= 2:
                    if conn.get(t, True) is not False:
                        conn[t], changed = False, True
                    if t in st["slot_hardware"]:
                        st["slot_hardware"].pop(t, None)
                        st["tools"][t] = blank_tool()
                        changed = True
            continue
        _MISSING_STREAK[t] = 0
        if conn.get(t) is not True:
            conn[t], changed = True, True
        if hw not in st["hardware"]:
            if prev_hw_map.get(t) is None and any(prev_recs[t].get(k, 0) for k in ("filament_mm", "switch_count")):
                rec = prev_recs[t]
            else:
                rec = blank_tool()
            rec["last_slot"] = t
            st["hardware"][hw] = rec
            changed = True
        elif st["hardware"][hw].get("last_slot") != t:
            st["hardware"][hw]["last_slot"] = t
            changed = True
        for ot in TOOLS:
            if ot != t and st["slot_hardware"].get(ot) == hw and hw_map.get(ot) != hw:
                st["slot_hardware"].pop(ot, None)
                st["tools"][ot] = blank_tool()
                changed = True
        if st["slot_hardware"].get(t) != hw:
            st["slot_hardware"][t] = hw
            changed = True
        st["tools"][t] = st["hardware"][hw]
    return changed

def seed_history(st):
    try:
        jobs = (get_json(f"{MOONRAKER}/server/history/list?limit=2000").get("result") or {}).get("jobs") or []
    except Exception:
        return False
    mm, gr = [0.0]*4, [0.0]*4
    for j in jobs:
        if j.get("status") != "completed": continue
        m = j.get("metadata") or {}
        umm, ugr = m.get("filament_used_mm") or [], m.get("filament_weights") or m.get("filament_weight") or []
        for i in range(min(4, max(len(umm), len(ugr)))):
            g = max(0.0, float(ugr[i] or 0.0)) if i < len(ugr) else 0.0
            mm[i] += max(0.0, float(umm[i] or 0.0)) if i < len(umm) else (g / 2.98 * 1000.0 if g > 0 else 0.0)
            gr[i] += g
    if sum(mm) <= 0 and sum(gr) <= 0: return False
    for i, t in enumerate(TOOLS):
        st["tools"][t]["filament_mm"], st["tools"][t]["filament_g"] = round(mm[i], 3), round(gr[i], 3)
    st["seeded_from_history"] = True
    return True

def _read_raw_sw():
    if not os.path.exists(SW_FILE):
        return None
    try:
        with open(SW_FILE, "r", encoding="utf-8") as f:
            sw = json.load(f)
        out = {}
        for t in TOOLS:
            if isinstance(sw.get(t), dict):
                out[t] = {
                    "switch_count": int(sw[t].get("switch_count") or 0),
                    "error_count": int(sw[t].get("error_count") or 0),
                }
        return out
    except Exception:
        return None

def rebaseline_sw(st):
    raw = _read_raw_sw()
    if raw is None:
        return
    st["sw_baseline"] = raw

def sync_sw(st):
    raw = _read_raw_sw()
    if raw is None:
        return False
    st.setdefault("sw_baseline", {})
    changed = False
    for t in TOOLS:
        if t not in raw:
            continue
        r_sw = raw[t]["switch_count"]
        r_err = raw[t]["error_count"]
        if t not in st["sw_baseline"]:
            if int(st["tools"][t].get("switch_count") or 0) == 0 and r_sw > 0:
                st["tools"][t]["switch_count"] = r_sw
                st["tools"][t]["error_count"] = r_err
            st["sw_baseline"][t] = {"switch_count": r_sw, "error_count": r_err}
            changed = True
            continue
        prev_sw = int(st["sw_baseline"][t].get("switch_count") or 0)
        prev_err = int(st["sw_baseline"][t].get("error_count") or 0)
        d_sw = (r_sw - prev_sw) if r_sw >= prev_sw else r_sw
        d_err = (r_err - prev_err) if r_err >= prev_err else r_err
        if d_sw > 0 or d_err > 0:
            st["tools"][t]["switch_count"] = int(st["tools"][t].get("switch_count") or 0) + d_sw
            st["tools"][t]["error_count"] = int(st["tools"][t].get("error_count") or 0) + d_err
            changed = True
        if r_sw != prev_sw or r_err != prev_err:
            st["sw_baseline"][t] = {"switch_count": r_sw, "error_count": r_err}
            changed = True
    return changed

def load_state():
    st = {
        "version": 3,
        "score_mode": "filament",
        "seeded_from_history": False,
        "updated_at": None,
        "tools": {t: blank_tool() for t in TOOLS},
        "hardware": {},
        "slot_hardware": {},
        "slot_connected": {t: True for t in TOOLS},
        "sw_baseline": {},
    }
    if os.path.exists(WEAR_FILE):
        try:
            d = json.load(open(WEAR_FILE, "r", encoding="utf-8"))
            if d.get("score_mode") in VALID_MODES:
                st["score_mode"] = d["score_mode"]
            st["seeded_from_history"] = bool(d.get("seeded_from_history"))
            for t in TOOLS:
                if isinstance((d.get("tools") or {}).get(t), dict):
                    st["tools"][t] = _clean_rec(d["tools"][t])
            if isinstance(d.get("hardware"), dict):
                for hw, rec in d["hardware"].items():
                    if isinstance(rec, dict):
                        st["hardware"][hw] = _clean_rec(rec, include_slot=True)
            if isinstance(d.get("slot_hardware"), dict):
                st["slot_hardware"].update(d["slot_hardware"])
            if isinstance(d.get("sw_baseline"), dict):
                st["sw_baseline"].update(d["sw_baseline"])
        except Exception:
            pass
    if not st["seeded_from_history"]:
        for _ in range(15):
            if STOP_EVENT.is_set() or (seed_history(st) and not save_json(WEAR_FILE, st)): break
            STOP_EVENT.wait(2.0)
    hw_changed = bind_hardware(st, detect_hardware_map())
    sw_changed = sync_sw(st)
    if hw_changed or sw_changed:
        try:
            save_json(WEAR_FILE, st)
        except Exception:
            pass
    return st

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_a): pass
    def _send(self, code, obj, extra_headers=None):
        b = json.dumps(obj, indent=2, sort_keys=True).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)
        if path.startswith("/api/sidebar") or path.startswith("/api/ui"):
            return self._send(200, {
                "sidebar": os.path.exists(SIDEBAR_FILE),
                "card": os.path.exists(CARD_FILE),
            })
        if path.startswith("/api/backup"):
            sel_indices = []
            if "tools" in qs:
                for raw in qs["tools"]:
                    for part in raw.split(","):
                        part = part.strip()
                        if part.isdigit() and 0 <= int(part) < 4 and int(part) not in sel_indices:
                            sel_indices.append(int(part))
                sel_indices.sort()
                if not sel_indices:
                    return self._send(400, {"error": "no valid toolheads selected"})
            with LOCK:
                full = json.loads(json.dumps(STATE))
            if sel_indices:
                sel_tools = [TOOLS[i] for i in sel_indices]
                sel_hw = {}
                sel_slot_hw = {}
                sel_tool_map = {}
                for t in sel_tools:
                    sel_tool_map[t] = full["tools"].get(t) or blank_tool()
                    hw = (full.get("slot_hardware") or {}).get(t)
                    if hw:
                        sel_slot_hw[t] = hw
                        if hw in (full.get("hardware") or {}):
                            sel_hw[hw] = full["hardware"][hw]
                snap = {
                    "version": full.get("version", 3),
                    "backup_format": "snapmaker-u1-toolhead-wear-v1",
                    "scope": "partial",
                    "selected_slots": sel_tools,
                    "score_mode": full.get("score_mode", "filament"),
                    "exported_at": int(time.time()),
                    "hardware": sel_hw,
                    "tools": sel_tool_map,
                    "slot_hardware": sel_slot_hw,
                }
                tag = "-".join(f"T{i}" for i in sel_indices)
                fname = f"toolhead-wear-backup-{tag}.json"
            else:
                snap = full
                snap["backup_format"] = "snapmaker-u1-toolhead-wear-v1"
                snap["scope"] = "all"
                snap["exported_at"] = int(time.time())
                fname = "toolhead-wear-backup.json"
            return self._send(200, snap, {"Content-Disposition": f'attachment; filename="{fname}"'})
        if not path.startswith("/api/status"): return self._send(404, {"error": "not found"})
        with LOCK:
            out = json.loads(json.dumps(STATE))
        mode = out.get("score_mode") if out.get("score_mode") in VALID_MODES else "filament"
        out["score_mode"] = mode
        conn_map = out.get("slot_connected") or {}
        for t in TOOLS:
            out["tools"][t]["score"] = wear_score(out["tools"][t], mode)
            out["tools"][t]["hardware_id"] = out.get("slot_hardware", {}).get(t)
            out["tools"][t]["connected"] = bool(conn_map.get(t, True))
        out["enabled"] = os.path.exists(FLAG_FILE)
        self._send(200, out)
    def do_POST(self):
        if not (self.headers.get("Content-Type") or "").lower().startswith("application/json"):
            return self._send(415, {"error": "json required"})
        try: ln = int(self.headers.get("Content-Length") or 0)
        except ValueError: return self._send(400, {"error": "bad length"})
        if ln < 0: return self._send(400, {"error": "bad length"})
        if ln > 1048576:
            return self._send(413, {"error": "payload too large"})
        try:
            body = json.loads(self.rfile.read(ln) or b"{}")
        except Exception:
            return self._send(400, {"error": "invalid json"})
        if not isinstance(body, dict):
            return self._send(400, {"error": "invalid payload"})
        if self.path.startswith("/api/mode"):
            mode = str(body.get("mode") or "").strip().lower()
            if mode not in VALID_MODES:
                return self._send(400, {"error": "invalid mode"})
            with LOCK:
                STATE["score_mode"] = mode
                STATE["updated_at"] = int(time.time())
                save_json(WEAR_FILE, STATE)
            return self._send(200, {"score_mode": mode})
        if self.path.startswith("/api/sidebar") or self.path.startswith("/api/ui"):
            sb = bool(body["sidebar"]) if "sidebar" in body else (bool(body["enabled"]) if "enabled" in body else None)
            cd = bool(body["card"]) if "card" in body else (bool(body["enabled"]) if "enabled" in body and "sidebar" not in body else None)
            res = sync_ui_conf(sidebar_en=sb, card_en=cd)
            return self._send(200, res)
        if self.path.startswith("/api/toggle"):
            en = bool(body.get("enabled"))
            if en:
                os.makedirs(os.path.dirname(FLAG_FILE), exist_ok=True)
                open(FLAG_FILE, "a").close()
                sync_ui_conf()
            elif os.path.exists(FLAG_FILE):
                os.remove(FLAG_FILE)
                sync_ui_conf(sidebar_en=False, card_en=False)
            return self._send(200, {"enabled": os.path.exists(FLAG_FILE)})
        if self.path.startswith("/api/reset"):
            raw_tools = body.get("tools")
            indices = []
            if isinstance(raw_tools, list):
                for item in raw_tools:
                    try:
                        val = int(item)
                    except (TypeError, ValueError):
                        continue
                    if 0 <= val < 4 and val not in indices:
                        indices.append(val)
            elif body.get("all") is True:
                indices = [0, 1, 2, 3]
            else:
                try:
                    val = int(body.get("tool", -1))
                except (TypeError, ValueError):
                    val = -1
                if 0 <= val < 4:
                    indices = [val]
            if not indices:
                return self._send(400, {"error": "no valid toolheads selected"})
            indices.sort()
            with LOCK:
                for idx in indices:
                    t = TOOLS[idx]
                    fresh = blank_tool()
                    hw = STATE.get("slot_hardware", {}).get(t)
                    if hw:
                        fresh["last_slot"] = t
                        STATE["hardware"][hw] = fresh
                    STATE["tools"][t] = fresh
                rebaseline_sw(STATE)
                STATE["updated_at"] = int(time.time())
                save_json(WEAR_FILE, STATE)
            return self._send(200, {"ok": True, "reset_tools": indices})
        if self.path.startswith("/api/restore"):
            hw_in = body.get("hardware")
            tools_in = body.get("tools")
            if not isinstance(hw_in, dict) and not isinstance(tools_in, dict):
                return self._send(400, {"error": "invalid backup file"})
            merge_mode = bool(body.get("merge")) or str(body.get("scope") or "").lower() == "partial"
            new_hw = {}
            if isinstance(hw_in, dict):
                for hw, rec in hw_in.items():
                    if isinstance(rec, dict) and re.match(r"^[A-Za-z0-9_-]{4,64}$", str(hw)):
                        new_hw[str(hw).upper()] = _clean_rec(rec, include_slot=True)
            new_tools = {}
            if isinstance(tools_in, dict):
                for t in TOOLS:
                    if isinstance(tools_in.get(t), dict):
                        new_tools[t] = _clean_rec(tools_in[t])
            if not new_hw and not new_tools:
                return self._send(400, {"error": "no toolhead records selected"})

            hw_map = detect_hardware_map()
            with LOCK:
                sync_sw(STATE)
                STATE["seeded_from_history"] = True
                if merge_mode:
                    for hw, rec in new_hw.items():
                        if not rec.get("last_slot") and hw in STATE["hardware"] and STATE["hardware"][hw].get("last_slot"):
                            rec["last_slot"] = STATE["hardware"][hw]["last_slot"]
                        STATE["hardware"][hw] = rec
                    if not new_hw:
                        for t, rec in new_tools.items():
                            cur_hw = hw_map.get(t) or STATE.get("slot_hardware", {}).get(t)
                            if cur_hw:
                                rec["last_slot"] = t
                                STATE["hardware"][cur_hw] = rec
                            else:
                                STATE["tools"][t] = rec
                    bind_hardware(STATE, hw_map)
                    restored_count = len(new_hw) if new_hw else len(new_tools)
                else:
                    if body.get("score_mode") in VALID_MODES:
                        STATE["score_mode"] = body["score_mode"]
                    full_tools = {t: blank_tool() for t in TOOLS}
                    full_tools.update(new_tools)
                    STATE["hardware"] = new_hw
                    STATE["tools"] = full_tools
                    STATE["slot_hardware"] = {}
                    bind_hardware(STATE, hw_map)
                    restored_count = len(new_hw) if new_hw else len(new_tools)
                rebaseline_sw(STATE)
                STATE["updated_at"] = int(time.time())
                save_json(WEAR_FILE, STATE)
            return self._send(200, {"ok": True, "merge": merge_mode, "restored_hardware_count": restored_count})
        self._send(400, {"error": "bad request"})


class _MiniWS:
    def __init__(self, host="127.0.0.1", port=7125, path="/websocket", timeout=2.0):
        self.sock = socket.create_connection((host, port), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (f"GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\n"
               f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n")
        self.sock.sendall(req.encode("ascii"))
        buf = b""
        while b"\r\n\r\n" not in buf:
            c = self.sock.recv(4096)
            if not c: raise ConnectionError("ws handshake closed")
            buf += c
        hdr, self._rx = buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in hdr.split(b"\r\n", 1)[0]: raise ConnectionError("ws rejected")
        self.sock.settimeout(timeout)

    def _read(self, n):
        while len(self._rx) < n:
            c = self.sock.recv(4096)
            if not c: raise ConnectionError("ws closed")
            self._rx += c
        out, self._rx = self._rx[:n], self._rx[n:]
        return out

    def _frame(self, op, data):
        m, n = os.urandom(4), len(data)
        h = bytearray([0x80 | (op & 0x0F)])
        if n < 126: h.append(0x80 | n)
        elif n < 65536: h.append(0x80 | 126); h.extend(struct.pack("!H", n))
        else: h.append(0x80 | 127); h.extend(struct.pack("!Q", n))
        h.extend(m)
        self.sock.sendall(bytes(h) + bytes(b ^ m[i & 3] for i, b in enumerate(data)))

    def send_json(self, obj):
        self._frame(0x1, json.dumps(obj).encode("utf-8"))

    def recv_json(self):
        b0, b1 = self._read(2)
        op, masked, ln = b0 & 0x0F, bool(b1 & 0x80), b1 & 0x7F
        if ln == 126: ln = struct.unpack("!H", self._read(2))[0]
        elif ln == 127: ln = struct.unpack("!Q", self._read(8))[0]
        if ln > 2097152: raise ConnectionError("frame too large")
        mk = self._read(4) if masked else None
        d = self._read(ln)
        if mk: d = bytes(b ^ mk[i & 3] for i, b in enumerate(d))
        if op == 0x8: raise ConnectionError("peer closed")
        if op == 0x9: self._frame(0xA, d); return None
        return json.loads(d.decode("utf-8", errors="ignore")) if op == 0x1 else None

    def close(self):
        try: self.sock.close()
        except Exception: pass

def _merge_status(cache, patch):
    for k, v in (patch or {}).items():
        if isinstance(v, dict):
            if isinstance(cache.get(k), dict): cache[k].update(v)
            else: cache[k] = dict(v)

def _apply_sample(kstate, ctx):
    ps, th = kstate.get("print_stats") or {}, kstate.get("toolhead") or {}
    printing = ps.get("state") == "printing"
    active_t, raw_used, prev_t = th.get("extruder"), ps.get("filament_used"), ctx.get("tool")
    dirty = False
    with LOCK:
        if raw_used is not None:
            used, prev_u = float(raw_used), ctx.get("used")
            ctx["used"] = used
            ct = prev_t if (prev_t in STATE["tools"] and active_t and active_t != prev_t) else active_t
            if printing and ct in STATE["tools"] and prev_u is not None and 0.0 < (used - prev_u) < 500.0:
                e, dmm = STATE["tools"][ct], used - prev_u
                e["filament_mm"] = round(e["filament_mm"] + dmm, 3)
                mk = normalize_material_key(resolve_active_material(kstate, ct))
                ag = mm_to_grams(dmm, mk)
                e["filament_g"] = round(float(e.get("filament_g") or 0.0) + ag, 3)
                bm = e.setdefault("grams_by_material", {})
                bm[mk] = round(float(bm.get(mk) or 0.0) + ag, 3)
                e["last_material"] = mk
                dirty = True
        if active_t in STATE["tools"]:
            ctx["tool"] = active_t
    return dirty

def main():
    global STATE
    signal.signal(signal.SIGTERM, on_sig)
    signal.signal(signal.SIGINT, on_sig)
    with LOCK:
        STATE = load_state()
    ensure_web_permissions()
    script_path = os.path.realpath(__file__)
    try:
        initial_mtime = os.path.getmtime(script_path)
    except OSError:
        initial_mtime = None
    ThreadingHTTPServer.allow_reuse_address = True
    srv = ThreadingHTTPServer(("127.0.0.1", 9095), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    kstate, ctx, ws, dirty = {}, {}, None, True
    tsave = thw = tsw = time.monotonic()
    while not STOP_EVENT.is_set():
        now = time.monotonic()
        if (now - thw) >= 10.0:
            thw = now
            ensure_web_permissions()
            if initial_mtime is not None:
                try:
                    if os.path.getmtime(script_path) != initial_mtime:
                        print("[toolhead-wear] detected update on disk, reloading...", file=sys.stderr, flush=True)
                        with LOCK:
                            STATE["updated_at"] = int(time.time())
                            try:
                                save_json(WEAR_FILE, STATE)
                            except Exception:
                                pass
                        if ws is not None:
                            try:
                                ws.close()
                            except Exception:
                                pass
                        srv.server_close()
                        os.execv(sys.executable, [sys.executable, "-B"] + sys.argv)
                except OSError:
                    pass
            with LOCK:
                if bind_hardware(STATE, detect_hardware_map(), confirm_missing=True): dirty = True
        if (now - tsw) >= 2.0:
            tsw = now
            with LOCK:
                if sync_sw(STATE): dirty = True
        if ws is None:
            try:
                ws = _MiniWS(timeout=2.0)
                ws.send_json({"jsonrpc": "2.0", "method": "printer.objects.subscribe",
                              "params": {"objects": {"print_task_config": None, "print_stats": None, "toolhead": None}}, "id": 1})
            except Exception:
                ws = None
        if ws is not None:
            try:
                msg = ws.recv_json()
                if isinstance(msg, dict):
                    if msg.get("id") == 1 and isinstance((msg.get("result") or {}).get("status"), dict):
                        _merge_status(kstate, msg["result"]["status"])
                        if _apply_sample(kstate, ctx): dirty = True
                    elif msg.get("method") == "notify_status_update":
                        p0 = (msg.get("params") or [None])[0]
                        if isinstance(p0, dict):
                            _merge_status(kstate, p0)
                            if _apply_sample(kstate, ctx): dirty = True
                    elif msg.get("method") == "notify_klippy_ready":
                        ws.close(); ws = None
            except socket.timeout:
                pass
            except Exception:
                ws.close(); ws = None
        else:
            try:
                sh = (get_json(f"{MOONRAKER}/printer/objects/query?print_task_config&print_stats&toolhead").get("result") or {}).get("status") or {}
                _merge_status(kstate, sh)
                if _apply_sample(kstate, ctx): dirty = True
            except Exception:
                pass
            STOP_EVENT.wait(2.0)
        now = time.monotonic()
        if dirty and (now - tsave) >= 30.0:
            with LOCK:
                STATE["updated_at"] = int(time.time())
                try: save_json(WEAR_FILE, STATE); tsave, dirty = now, False
                except Exception: pass
    if ws is not None: ws.close()
    srv.shutdown()
    with LOCK:
        STATE["updated_at"] = int(time.time())
        sync_sw(STATE)
        try: save_json(WEAR_FILE, STATE)
        except Exception: pass

if __name__ == "__main__":
    main()
