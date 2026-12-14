"""FieldTrack daily backup + keep-alive (Windows, Python standard library only).

Signs in to Supabase as you and downloads every sighting to a dated CSV and
JSON file. A new dated copy is only written when the data has changed, and
backups are never deleted, so every version is kept. Signing in daily also
counts as activity, so the free Supabase project doesn't get paused.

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
import sys
import urllib.error
import urllib.request
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
BACKUP_DIR = Path(os.environ["USERPROFILE"]) / "Documents" / "FieldTrack Backups"
CRED_FILE = Path(os.environ["LOCALAPPDATA"]) / "FieldTrack" / "login.bin"
PAGE = 1000
COLUMNS = ["id", "observed_at", "lat", "lon", "accuracy_m", "species", "tag",
           "count", "notes", "deleted", "received_at"]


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


def latest_json():
    """The most recent earlier backup (by date in the filename), or None."""
    today = f"sightings-{dt.date.today().isoformat()}.json"
    older = sorted(p for p in BACKUP_DIR.glob("sightings-*.json") if p.name != today)
    return older[-1] if older else None


def save(rows):
    """Save today's backup, unless the data is identical to the last one.
    Backups are never deleted, so every version of the data is kept."""
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = dt.date.today().isoformat()
    text = json.dumps(rows, indent=1, ensure_ascii=False)

    prev = latest_json()
    if prev and not (BACKUP_DIR / f"sightings-{stamp}.json").exists():
        if prev.read_text(encoding="utf-8") == text:
            return prev.name  # unchanged since last backup

    def write_json(p):
        p.write_text(text, encoding="utf-8")

    def write_csv(p):
        # utf-8-sig so Excel shows accents and symbols correctly.
        with p.open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=COLUMNS, extrasaction="ignore")
            w.writeheader()
            w.writerows(rows)

    write_atomic(BACKUP_DIR / f"sightings-{stamp}.json", write_json)
    write_atomic(BACKUP_DIR / f"sightings-{stamp}.csv", write_csv)
    return None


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
        rows = fetch_all(url, key, token)
        unchanged = save(rows)
        current = sum(1 for r in rows if not r.get("deleted"))
        summary = f"{len(rows)} rows ({current} current, {len(rows) - current} deleted)"
        if unchanged:
            log(f"OK  {summary}, no changes since {unchanged}, nothing new saved")
        else:
            log(f"OK  {summary} -> {BACKUP_DIR}")
    except Exception as e:
        log(f"FAILED  {e}")
        sys.exit(1)


if __name__ == "__main__":
    setup() if "--setup" in sys.argv else run()
