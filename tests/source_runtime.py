"""The real mise installation for tests that replace HOME with a disposable directory."""
import os
from pathlib import Path

MISE_DATA = os.environ.get('MISE_DATA_DIR') or str(Path.home() / '.local/share/mise')
