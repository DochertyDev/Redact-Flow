import json
from importlib.metadata import distribution
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, copy_metadata

# Presidio loads this package by name. spaCy checks its distribution metadata
# before importing it, then reads the pipeline and vectors relative to __file__.
model = "en_core_web_lg"
wheel = distribution(model)
origin = json.loads(wheel.read_text("direct_url.json") or "{}")
digest = origin.get("archive_info", {}).get("hashes", {}).get("sha256")
requirements = (Path(SPECPATH) / "requirements.txt").read_text(encoding="utf-16")
if not digest or f"{model} @ {origin.get('url')}#sha256={digest}" not in requirements.splitlines():
    raise SystemExit("Install the pinned English model with pip -r requirements.txt")

data = copy_metadata(model) + collect_data_files(model)
data += collect_data_files("tldextract", includes=[".tld_set_snapshot"])
data += [(str(Path(SPECPATH).parent / "LICENSE"), ".")]

a = Analysis(
    ["startup.py"],
    datas=data,
    hiddenimports=[model],
    runtime_hooks=["offline_suffixes.py"],
)
pyz = PYZ(a.pure)
# Keep stdout available to the desktop parent.
name = "redactflow-backend"
exe = EXE(pyz, a.scripts, exclude_binaries=True, name=name, console=True, upx=False)
bundle = COLLECT(exe, a.binaries, a.datas, name=name, upx=False)
