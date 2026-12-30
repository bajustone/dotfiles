"""Make Source First what Ghostty, nvim, pi and jt open, or put things back."""

import os
from pathlib import Path
import shutil
import subprocess
import sys


HERE = Path(__file__).resolve().parent
HOME = Path.home()
CONFIG = Path(os.environ.get('XDG_CONFIG_HOME') or HOME / '.config')
NOTE = '# Source First is the default. Undo with: source-first --default off'
LINE = f'config-file = ?"{HERE / "default/ghostty.conf"}"'
LINKS = [(CONFIG / 'nvim-source-first', HERE / 'nvim'), (HOME / '.zsh/90-source-first.zsh', HERE / 'default/shell.zsh')]


def ghostty():
    """The config file Ghostty already uses, or the one it would create."""
    mac = HOME / 'Library/Application Support/com.mitchellh.ghostty'
    places = [mac / 'config.ghostty', mac / 'config', CONFIG / 'ghostty/config.ghostty', CONFIG / 'ghostty/config']
    found = [path for path in places if path.is_file()]
    return found[0] if found else (mac if sys.platform == 'darwin' else CONFIG / 'ghostty') / 'config'


def linked(link, target):
    return link.is_symlink() and link.resolve() == target.resolve()


def state():
    path = ghostty()
    lines = path.read_text().splitlines() if path.is_file() else []
    return [('Ghostty windows', LINE in lines, path)] + [
        (label, linked(link, target), link) for label, (link, target) in zip(('nvim', 'shell (jt, pi)'), LINKS)]


def show():
    for label, on, path in state():
        print(f'{label:16} {"Source First" if on else "normal":13} {path}')


def write(path, text):
    # Edit in place through a dotfiles symlink, never replace the link itself.
    path = path.resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    staged = path.with_name(path.name + '.source-first')
    staged.write_text(text)
    if path.exists():
        shutil.copymode(path, staged)
    staged.replace(path)


def valid(path):
    if not shutil.which('ghostty'):
        return True
    return subprocess.run(['ghostty', '+validate-config', f'--config-file={path}']).returncode == 0


def on():
    # Check everything before changing anything.
    for link, target in LINKS:
        if (link.exists() or link.is_symlink()) and not linked(link, target):
            sys.exit(f'source-first: {link} already exists and is not ours; nothing was changed')
        if not link.parent.is_dir():
            sys.exit(f'source-first: missing {link.parent}; nothing was changed')
    path = ghostty()
    before = path.read_text() if path.is_file() else ''
    if LINE not in before.splitlines():
        write(path, before + ('' if not before or before.endswith('\n') else '\n') + f'\n{NOTE}\n{LINE}\n')
        if not valid(path):
            write(path, before)
            sys.exit('source-first: Ghostty rejected the change, so its config was restored; nothing else was changed')
    for link, target in LINKS:
        if not linked(link, target):
            link.symlink_to(os.path.relpath(target, link.parent.resolve()))
    show()
    print('\nNew Ghostty windows use it after Cmd-Shift-, (reload) or a restart. Open a new shell for nvim, pi and jt.')


def off():
    path = ghostty()
    if path.is_file():
        before = path.read_text()
        after = before.replace(f'\n{NOTE}\n{LINE}\n', '')
        after = '\n'.join(line for line in after.split('\n') if line not in (NOTE, LINE))
        if after != before:
            write(path, after)
    for link, target in LINKS:
        if linked(link, target):
            link.unlink()
    show()
    print('\nYour tasks, worktrees and conversations are untouched. Reload Ghostty and open a new shell.')
