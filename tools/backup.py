"""FieldTrack daily backup + keep-alive (Windows, Python standard library only).

Signs in to Supabase as you and updates one growing backup,
sightings-all.csv (for Excel) and sightings-all.json. Nothing is ever removed
from it: new sightings are added, changes are updated, and any sighting that
disappears from Supabase is kept and marked missing_from_server = True. Before
each change the previous version is saved as sightings-all.previous.*.
Signing in daily also counts as activity, so the free Supabase project
doesn't get paused.

  First time (in a normal PowerShell window, so it can ask for your password):
      py tools\\backup.py --setup
  Normal run (what the scheduled task does):
      pyw tools\\backup.py

Your login is stored encrypted with Windows DPAPI: only your Windows account
on this PC can decrypt it. Backups go outside the project folder so they can
never be committed to the public GitHub repo.
"""
import csv
import ctypes
import ctypes.wintypes as wt
import datetime as dt
import getpass
import json
import os
import re
import shutil
import sys
import urllib.error
import urllib.request
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
BACKUP_DIR = Path(os.environ["USERPROFILE"]) / "Documents" / "FieldTrack Backups"
CRED_FILE = Path(os.environ["LOCALAPPDATA"]) / "FieldTrack" / "login.bin"
PAGE = 1000
MASTER = "sightings-all"
COLUMNS = ["id", "observed_at", "lat", "lon", "accuracy_m", "species", "tag",
           "count", "notes", "deleted", "received_at"]
EXTRA_COLUMNS = ["missing_from_server", "first_backed_up"]


# ---- Windows DPAPI encryption ---------------------------------------------
class _Blob(ctypes.Structure):
    _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi(data: bytes, encrypt: bool) -> bytes:
    buf = ctypes.create_string_buffer(data, len(data))
    blob_in = _Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    blob_out = _Blob()
    fn = ctypes.windll.crypt32.CryptProtectData if encrypt else ctypes.windll.crypt32.CryptUnprotectData
    if not fn(ctypes.byref(blob_in), None, None, None, None, 0x1, ctypes.byref(blob_out)):
        raise ctypes.WinError()
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.cast(blob_out.pbData, ctypes.c_void_p))


# ---- Supabase -------------------------------------------------------------
def read_config():
    text = (PROJECT / "config.js").read_text(encoding="utf-8")
    url = re.search(r"SUPABASE_URL\s*=\s*'([^']+)'", text).group(1)
    key = re.search(r"SUPABASE_KEY\s*=\s*'([^']+)'", text).group(1)
    return url.rstrip("/"), key


def request(method, url, key, body=None, token=None):
    headers = {"apikey": key, "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.loads(res.read() or b"null")
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:300]
        raise RuntimeError(f"HTTP {e.code} from {url.split('?')[0]}: {detail}") from None


def sign_in(url, key, email, password):
    data = request("POST", f"{url}/auth/v1/token?grant_type=password", key,
                   {"email": email, "password": password})
    return data["access_token"]


def fetch_all(url, key, token):
    rows, offset = [], 0
    while True:
        page = request("GET", f"{url}/rest/v1/sightings?select=*&order=observed_at.asc,id.asc"
                              f"&limit={PAGE}&offset={offset}", key, token=token)
        rows += page
        if len(page) < PAGE:
            return rows
        offset += PAGE


# ---- Backup files ---------------------------------------------------------
def write_atomic(path: Path, write):
    tmp = path.with_suffix(path.suffix + ".tmp")
    write(tmp)
    os.replace(tmp, path)


def load_master():
    """Rows already backed up, keyed by id. On the first run after switching to
    the single-file backup, seed it from any older dated backups (oldest first,
    so newer values win) so nothing already saved is lost."""
    master = BACKUP_DIR / f"{MASTER}.json"
    if master.exists():
        return {r["id"]: r for r in json.loads(master.read_text(encoding="utf-8"))}
    rows = {}
    for p in sorted(BACKUP_DIR.glob("sightings-????-??-??.json")):
        for r in json.loads(p.read_text(encoding="utf-8")):
            r.setdefault("first_backed_up", p.stem.split("-", 1)[1])
            r["missing_from_server"] = False
            rows[r["id"]] = {**rows.get(r["id"], {}), **r}
    return rows


def merge(master, server_rows):
    """Add new sightings, update changed ones, and keep (flagged) any that are
    no longer on the server. Returns (merged rows, count newly missing)."""
    today = dt.date.today().isoformat()
    on_server = {r["id"]: r for r in server_rows}
    out, newly_missing = {}, 0
    for sid, r in on_server.items():
        old = master.get(sid, {})
        out[sid] = {**r, "missing_from_server": False,
                    "first_backed_up": old.get("first_backed_up", today)}
    for sid, old in master.items():
        if sid not in on_server:
            if not old.get("missing_from_server"):
                newly_missing += 1
            out[sid] = {**old, "missing_from_server": True}
    rows = sorted(out.values(), key=lambda r: (r.get("observed_at") or "", r["id"]))
    return rows, newly_missing


def save(server_rows):
    """Update the single growing backup. Returns (rows, changed, newly_missing)."""
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    rows, newly_missing = merge(load_master(), server_rows)
    text = json.dumps(rows, indent=1, ensure_ascii=False)
    master_json = BACKUP_DIR / f"{MASTER}.json"
    master_csv = BACKUP_DIR / f"{MASTER}.csv"

    if master_json.exists() and master_json.read_text(encoding="utf-8") == text:
        return rows, False, newly_missing

    # Safety copy of the last good version before overwriting it.
    for src in (master_json, master_csv):
        if src.exists():
            shutil.copy2(src, src.with_name(f"{MASTER}.previous{src.suffix}"))

    def write_json(p):
        p.write_text(text, encoding="utf-8")

    def write_csv(p):
        # utf-8-sig so Excel shows accents and symbols correctly.
        with p.open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=COLUMNS + EXTRA_COLUMNS, extrasaction="ignore")
            w.writeheader()
            w.writerows(rows)

    write_atomic(master_json, write_json)
    write_atomic(master_csv, write_csv)
    return rows, True, newly_missing


def log(msg):
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    line = f"{dt.datetime.now():%Y-%m-%d %H:%M:%S}  {msg}"
    with (BACKUP_DIR / "backup.log").open("a", encoding="utf-8") as f:
        f.write(line + "\n")
    if sys.stdout:  # pyw has no console
        print(line)


# ---- Main -----------------------------------------------------------------
def setup():
    url, key = read_config()
    print(f"FieldTrack backup setup for {url}")
    email = input("Supabase login email: ").strip()
    password = getpass.getpass("Password (not shown as you type): ")
    sign_in(url, key, email, password)  # check it works before saving
    CRED_FILE.parent.mkdir(parents=True, exist_ok=True)
    CRED_FILE.write_bytes(_dpapi(json.dumps({"email": email, "password": password}).encode(), True))
    print(f"Login OK. Saved encrypted to {CRED_FILE}")
    run()


def run():
    try:
        if not CRED_FILE.exists():
            raise RuntimeError("No saved login. Run:  py tools\\backup.py --setup")
        cred = json.loads(_dpapi(CRED_FILE.read_bytes(), False))
        url, key = read_config()
        token = sign_in(url, key, cred["email"], cred["password"])
        rows, changed, newly_missing = save(fetch_all(url, key, token))
        missing = sum(1 for r in rows if r["missing_from_server"])
        deleted = sum(1 for r in rows if r.get("deleted") and not r["missing_from_server"])
        current = len(rows) - missing - deleted
        summary = f"{len(rows)} sightings backed up ({current} current, {deleted} deleted in app"
        summary += f", {missing} missing from server)" if missing else ")"
        log(f"OK  {summary}" + ("" if changed else ", no changes"))
        if newly_missing:
            log(f"WARNING  {newly_missing} sighting(s) have disappeared from Supabase since the last "
                f"backup. They are kept in {MASTER}.csv with missing_from_server = True.")
    except Exception as e:
        log(f"FAILED  {e}")
        sys.exit(1)


if __name__ == "__main__":
    setup() if "--setup" in sys.argv else run()
