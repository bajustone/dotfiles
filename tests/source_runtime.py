"""The real mise installation for tests that replace HOME with a disposable directory."""
import os
import re
from pathlib import Path

MISE_DATA = os.environ.get('MISE_DATA_DIR') or str(Path.home() / '.local/share/mise')
PINS = Path(__file__).resolve().parents[1] / 'source-first/mise.toml'
BUN = Path(MISE_DATA) / 'installs/bun' / re.search(r'^bun = "([^"]+)"', PINS.read_text(), re.M)[1] / 'bin/bun'


def selected(ansi, label):
    """The popup uses a filled bar and row, not a printable arrow."""
    return any('48;2;67;56;95' in line and label in re.sub(r'\x1b\[[0-9;:]*m', '', line)
               for line in ansi.splitlines())
