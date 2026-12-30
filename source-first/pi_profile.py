"""Prepare a pinned pi-vim without modifying Pi's package or settings files."""

import base64
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile


VERSION = '0.16.0'
INTEGRITY = 's8dH2R4OOmviGi5TvcqMk/N4obBPxbQZhucVmfMShxPu+uHJMu5nIs8f13wH5BIMz6mitmZfwgtPHoxONPJoYQ=='
DATA = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share').resolve() / 'source-first'
PACKAGE = DATA / f'pi-vim-{VERSION}'
SOURCE = Path(__file__).with_name('pi')
FILES = ('profile.ts', 'context.ts', 'agents.ts', 'places.ts', 'engine.ts', 'look.ts', 'modal.ts')


def extension():
    # Include the adapter revision so a changed profile cannot silently load old code.
    rev = hashlib.sha256(b'\0'.join((SOURCE / f).read_bytes() for f in FILES)).hexdigest()[:12]
    return PACKAGE / f'profile-{rev}' / 'profile.ts'


def installed():
    directory = extension().parent
    return all((directory / f).is_file() for f in FILES) and (PACKAGE / 'package/index.ts').is_file()


def status(env):
    if env.get('SOURCE_FIRST_NATIVE_PI') == '1':
        return 'native (SOURCE_FIRST_NATIVE_PI=1)'
    if installed():
        return extension()
    if PACKAGE.exists():
        return 'outdated or incomplete; rerun source-first --setup-pi'
    return 'native; run source-first --setup-pi for Vim'


def arguments(env):
    if env.get('SOURCE_FIRST_NATIVE_PI') == '1' or not PACKAGE.exists():
        return []
    if not installed():
        raise SystemExit(f'source-first: Pi prompt {status(env)}')
    return ['--extension', extension()]


def install():
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DATA) as tmp:
        stage = Path(tmp)
        if not PACKAGE.exists():
            subprocess.run(['npm', 'pack', '--silent', '--ignore-scripts', f'pi-vim@{VERSION}'],
                           cwd=stage, check=True)
            archive = stage / f'pi-vim-{VERSION}.tgz'
            digest = hashlib.sha512(archive.read_bytes()).digest()
            if digest != base64.b64decode(INTEGRITY):
                raise SystemExit('source-first: unexpected pi-vim archive; refusing to extract')
            unpack = stage / 'runtime'
            unpack.mkdir()
            subprocess.run(['tar', '-xzf', archive, '-C', unpack], check=True)
            unpack.rename(PACKAGE)
        if not (PACKAGE / 'package/index.ts').is_file():
            raise SystemExit(f'source-first: incomplete package; inspect {PACKAGE}')
        target = extension().parent
        if not target.exists():
            adapter = stage / 'adapter'
            adapter.mkdir()
            for name in FILES:
                (adapter / name).write_bytes((SOURCE / name).read_bytes())
            adapter.rename(target)
        if not installed():
            raise SystemExit(f'source-first: incomplete adapter; inspect {target}')
    print('Source First Pi editor:', extension())
