#!/usr/bin/env python3
"""Sets the password for the Edit button. Run:  python3 set_password.py

Writes owner.json, which holds a scrambled (salted, hashed) version of the password,
never the password itself. Commit owner.json for it to take effect. Setting a new
password locks every device until the new one is entered.
"""
import hashlib, json, secrets, unicodedata
from pathlib import Path

a = ""
while True:
    a = input("Type your new password, then press Enter: ").strip()
    if len(a) >= 4:
        break
    print("That was empty or too short (4 characters at least). Try again.")
salt, rounds = secrets.token_bytes(16), 600_000
h = hashlib.pbkdf2_hmac("sha256", unicodedata.normalize("NFC", a).encode(), salt, rounds)
(Path(__file__).resolve().parent / "owner.json").write_text(json.dumps({"salt": salt.hex(), "iterations": rounds, "hash": h.hex()}) + "\n")
print("Password saved.")
