"""The switch that makes Source First the default, in a disposable home."""

import fcntl
import os
from pathlib import Path
import pty
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = ROOT / 'scripts/.local/bin/source-first'
START = ROOT / 'source-first/default/start'


class Window:
    """A terminal with the bare environment a desktop app gives a new window."""

    def __init__(self, env, *argv):
        self.pid, self.fd = pty.fork()
        if not self.pid:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 140, 0, 0))
            os.execve(argv[0], [str(arg) for arg in argv], env)
        self.seen = b''

    def pump(self, seconds=.1):
        end = time.monotonic() + seconds
        while (left := end - time.monotonic()) > 0:
            if select.select([self.fd], [], [], left)[0]:
                try:
                    self.seen += os.read(self.fd, 65536)
                except OSError:
                    return

    def wait(self, text, timeout=25):
        end = time.monotonic() + timeout
        while text.encode() not in self.seen:
            assert time.monotonic() < end, f'{text!r} not shown: {self.seen[-2500:]!r}'
            self.pump()

    def press(self, *keys):
        self.seen = b''
        for key in keys:
            os.write(self.fd, key.encode())
            self.pump(.05)

    def shell(self):
        """Prove this is a working shell, not just text that looks like one."""
        self.press('echo $((40+2))-$ZSH_NAME', '\r')
        self.wait('42-zsh')

    def close(self):
        os.kill(self.pid, signal.SIGKILL)
        os.waitpid(self.pid, 0)
        os.close(self.fd)


def exercise(tmp):
    home, tools, stubs, chosen = tmp / 'home', tmp / 'tools', tmp / 'stubs', tmp / 'chosen'
    for folder in (home / '.zsh', home / '.config', home / '.local/bin', tools, stubs, chosen):
        folder.mkdir(parents=True)
    for name in ('pi', 'nvim'):
        (stubs / name).write_text(f'#!/bin/sh\necho {name.upper()}-READY\nexec cat\n')
        (stubs / name).chmod(0o755)
    (chosen / 'nvim').write_text('#!/bin/sh\necho CHOSEN-NVIM\nexec cat\n')
    (chosen / 'nvim').chmod(0o755)
    for name in ('tmux', 'git', 'fzf', 'python3', 'ghostty', 'zoxide'):
        if shutil.which(name):
            (tools / name).symlink_to(os.path.realpath(shutil.which(name)) if name == 'python3' else shutil.which(name))
    (home / '.local/bin/source-first').symlink_to(LAUNCHER)
    # Tools are reachable only through the user's own shell setup, as with mise.
    (home / '.zshrc').write_text(f'export PATH="$HOME/.local/bin:{stubs}:{tools}:$PATH"\nPS1="ready> "\n'
                                 'for conf in "$HOME/.zsh/"[0-9]*.zsh(N); do source "$conf"; done\n'
                                 # Oh My Zsh asks before the prompt, but not when told to wait.
                                 '[[ $DISABLE_AUTO_UPDATE = true ]] || print OMZ-WOULD-ASK\n'
                                 # Like mise: the right versions come first only once a prompt appears.
                                 f'_mise_hook_precmd() {{ export PATH="{chosen}:$PATH" }}\nprecmd_functions+=(_mise_hook_precmd)\n')
    bare = dict(HOME=str(home), USER='test', TERM='xterm-256color', COLORTERM='truecolor', LANG='en_US.UTF-8',
                PATH='/usr/bin:/bin:/usr/sbin:/sbin', SHELL='/bin/zsh', SOURCE_FIRST_NATIVE_PI='1',
                GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1', PYTHONDONTWRITEBYTECODE='1')
    env = dict(bare, PATH=f'{home}/.local/bin:{stubs}:{tools}:{bare["PATH"]}')
    mac = home / 'Library/Application Support/com.mitchellh.ghostty'
    config = (mac if sys.platform == 'darwin' else home / '.config/ghostty') / 'config'

    def default(value, ok=True):
        result = subprocess.run([LAUNCHER, '--default', value], env=env, text=True, capture_output=True)
        assert (result.returncode == 0) == ok, result
        return result.stdout + result.stderr

    assert default('status').count('normal') == 3
    # Your own settings survive, byte for byte, whether or not they end in a newline.
    for original in ('# mine\nfont-size = 15\n', 'font-size = 15', None):
        if original is None:
            shutil.rmtree(config.parent)
        else:
            config.parent.mkdir(parents=True, exist_ok=True)
            config.write_text(original)
            config.chmod(0o600)
        assert 'normal ' not in default('on').split('\n\n')[0]
        once = config.read_text()
        default('on')
        assert config.read_text() == once and once.count('config-file') == 1
        if original:
            assert once.startswith(original) and config.stat().st_mode & 0o777 == 0o600
        if shutil.which('ghostty'):
            probe = dict(env, XDG_CONFIG_HOME=str(home / '.config'))
            loaded = subprocess.check_output(['ghostty', '+show-config'], env=probe, text=True) if sys.platform != 'darwin' else ''
            assert not loaded or 'default/start' in loaded, loaded
        assert default('off').count('normal') == 3
        assert not (home / '.config/nvim-source-first').is_symlink() and not (home / '.zsh/90-source-first.zsh').is_symlink()
        assert config.read_text().rstrip('\n') == (original or '').rstrip('\n'), repr(config.read_text())
    # Something of yours in the way stops it before any change.
    config.write_text('font-size = 15\n')
    (home / '.config/nvim-source-first').mkdir()
    assert 'nothing was changed' in default('on', ok=False)
    assert config.read_text() == 'font-size = 15\n' and not (home / '.zsh/90-source-first.zsh').exists()
    (home / '.config/nvim-source-first').rmdir()
    print('PASS: on and off are repeatable and exact, conflicts change nothing')

    windows = []

    def window(environment=bare):
        windows.append(Window(environment, START))
        return windows[-1]

    sock = home / '.local/state/source-first/tmux.sock'

    def mx(*args):
        return subprocess.check_output(['tmux', '-S', str(sock), *args], env=env, text=True).rstrip()

    try:
        default('on')
        # Nothing open yet: pick a project, or press Esc for a normal shell.
        project = tmp / 'billing-api'
        project.mkdir()
        subprocess.run(['git', 'init', '-q', project], env=env, check=True)
        subprocess.run([LAUNCHER, '--detach', project], env=env, check=True, capture_output=True)
        first = window()
        first.wait('NVIM-READY')
        assert mx('list-clients', '-F', '#{session_name}').startswith('billing-api-')
        assert b'OMZ-WOULD-ASK' not in first.seen
        assert 'DISABLE_AUTO_UPDATE' not in mx('show-environment', '-g')
        print('PASS: a bare window finds your tools and reopens the last workspace')
        # A second window offers projects instead of mirroring the first.
        second = window()
        second.wait('Ghostty  /  projects')
        second.press('\x1b')
        second.wait('OMZ-WOULD-ASK')
        second.wait('ready>')
        second.shell()
        assert len(mx('list-clients').splitlines()) == 1
        # Choosing by name opens it, with the versions a prompt would give you.
        other = tmp / 'web-app'
        other.mkdir()
        subprocess.run(['git', 'init', '-q', other], env=env, check=True)
        third = window(dict(bare, _ZO_DATA_DIR=str(tmp / 'zo')))
        third.wait('Ghostty  /  projects')
        third.press('billing\r')
        third.wait('NVIM-READY')
        third.close()
        windows.remove(third)
        subprocess.run([shutil.which('zoxide'), 'add', other], env=dict(env, _ZO_DATA_DIR=str(tmp / 'zo')), check=True)
        third = window(dict(bare, _ZO_DATA_DIR=str(tmp / 'zo')))
        third.wait('web-app')
        third.press('web-app\r')
        third.wait('CHOSEN-NVIM')
        assert mx('list-panes', '-a', '-F', '#{session_name}').count('web-app-') == 2
        third.close()
        windows.remove(third)
        print('PASS: a project opens by name, with your own tool versions')
        # Detaching leaves a normal shell in the same window; work keeps running.
        first.press('\x13', 'd')
        first.wait('ready>')
        first.shell()
        assert set(mx('list-panes', '-a', '-F', '#{pane_dead}').splitlines()) == {'0'}
        print('PASS: a second window picks a project; Esc and detach both give a normal shell')

        second.press('jt', '\r')
        second.wait('usage: jt')
        second.press('print -r -- app=$NVIM_APPNAME', '\r')
        second.wait('app=nvim-source-first')
        print('PASS: nvim and jt point at Source First in a new shell')

        # Broken in different ways, you must still get a shell.
        broken = window(dict(bare, XDG_STATE_HOME='/dev/null/nowhere'))
        broken.wait('This is your normal shell')
        broken.shell()
        (home / '.local/bin/source-first').unlink()
        missing = window()
        missing.wait('This is your normal shell')
        missing.shell()
        missing.press('print -r -- app=[$NVIM_APPNAME]', '\r')
        missing.wait('app=[]')
        print('PASS: a broken or missing Source First still opens a working shell and your old nvim')
    finally:
        for item in windows:
            item.close()
        if sock.exists():
            subprocess.run(['tmux', '-S', str(sock), 'kill-server'], env=env, check=False)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='sf-default.', dir='/tmp', ignore_cleanup_errors=True) as temp:
        exercise(Path(temp).resolve())
