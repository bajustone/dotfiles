"""The real mise installation for tests that replace HOME with a disposable directory."""
import os
import re
from pathlib import Path

MISE_DATA = os.environ.get('MISE_DATA_DIR') or str(Path.home() / '.local/share/mise')
PINS = Path(__file__).resolve().parents[1] / 'source-first/mise.toml'
BUN = Path(MISE_DATA) / 'installs/bun' / re.search(r'^bun = "([^"]+)"', PINS.read_text(), re.M)[1] / 'bin/bun'
