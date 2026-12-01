import hashlib
import os
import sys

if len(sys.argv) != 2:
    print("usage: kb_fingerprint.py <path>", file=sys.stderr)
    sys.exit(2)

path = sys.argv[1]
st = os.stat(path)
h = hashlib.sha256()
with open(path, "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""):
        h.update(chunk)

print("file:", path)
print("sha256:", h.hexdigest())
print("size_bytes:", st.st_size)
print("mtime_ns:", st.st_mtime_ns)
print("mtime_local:", __import__("datetime").datetime.fromtimestamp(st.st_mtime).isoformat())
