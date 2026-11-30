"""Install the upstream v1.2.0 runtime omitted from the Git checkout."""
import hashlib
import os
import shutil
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ASSET = "4v4-windows-v1.2.0.zip"
URL = "https://github.com/lanxi-whale/weishu-invasion/releases/download/v1.2.0/" + ASSET
SHA256 = "6e70101d7edf8cb529ef158a705b1d83b5c713fec5b39324e90f36bb419a073e"
PREFIX = "4v4-Portable/"

def install(archive):
    with open(archive, "rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != SHA256:
            raise ValueError("Release ZIP checksum mismatch")
    with zipfile.ZipFile(archive) as bundle, tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        for name in ("game_ops", "node_modules", "game/public/vendor"):
            target = ROOT / name
            if target.exists():
                continue
            stage = Path(tmp) / name
            prefix = PREFIX + name + "/"
            for item in bundle.infolist():
                if not item.filename.startswith(prefix) or item.is_dir():
                    continue
                dest = (stage / item.filename[len(prefix):]).resolve()
                if not dest.is_relative_to(stage):
                    raise ValueError("Unexpected archive path")
                dest.parent.mkdir(parents=True, exist_ok=True)
                with bundle.open(item) as src, dest.open("wb") as out:
                    shutil.copyfileobj(src, out)
            if not stage.is_dir():
                raise ValueError("Missing release component " + name)
            os.rename(stage, target)

if __name__ == "__main__":
    if len(sys.argv) > 1:
        install(Path(sys.argv[1]))
    else:
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / ASSET
            urllib.request.urlretrieve(URL, archive)
            install(archive)
