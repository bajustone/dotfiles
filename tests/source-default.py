"""The switch that makes Source First the default, in a disposable home."""

import fcntl
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time
from source_runtime import MISE_DATA, BUN

ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = ROOT / 'scripts/.local/bin/source-first'
START = ROOT / 'source-first/default/start'


class Window:
    """A terminal with the bare environment a desktop app gives a new window."""

    def __init__(self, env, *argv, columns=140):
        self.pid, self.fd = pty.fork()
        if not self.pid:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 40, columns, 0, 0))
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
        # First, or macOS keeps the killed program until someone reads what it last drew.
        os.close(self.fd)
        os.kill(self.pid, signal.SIGKILL)
        os.waitpid(self.pid, 0)


def exercise(tmp):
    home, tools, stubs, chosen = tmp / 'home', tmp / 'tools', tmp / 'stubs', tmp / 'chosen'
    for folder in (home / '.zsh', home / '.config', home / '.local/bin', tools, stubs, chosen):
        folder.mkdir(parents=True)
    for name in ('pi', 'nvim'):
        (stubs / name).write_text(f'#!/bin/sh\necho {name.upper()}-READY\nexec cat\n')
        (stubs / name).chmod(0o755)
    # In a shell, show what pi was given and return to the prompt.
    (stubs / 'pi').write_text('#!/bin/sh\nif [ -n "$PI_ONCE" ]; then printf "pi"; printf "[%s]" "$SOURCE_FIRST_PAIR" "$@"; echo " end"; exit; fi\n'
                              'echo PI-READY\nexec cat\n')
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
                GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1', MISE_DATA_DIR=MISE_DATA, PYTHONDONTWRITEBYTECODE='1')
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
    # A Stow-managed Ghostty config must remain a link after activation and rollback.
    original = home / 'ghostty-source'
    original.write_text('font-size = 15\n')
    config.unlink()
    config.symlink_to(original)
    default('on')
    assert config.is_symlink() and 'config-file' in original.read_text()
    default('off')
    assert config.is_symlink() and original.read_text() == 'font-size = 15\n'
    config.unlink()
    # Something of yours in the way stops it before any change.
    config.write_text('font-size = 15\n')
    (home / '.config/nvim-source-first').mkdir()
    assert 'nothing was changed' in default('on', ok=False)
    assert config.read_text() == 'font-size = 15\n' and not (home / '.zsh/90-source-first.zsh').exists()
    (home / '.config/nvim-source-first').rmdir()
    print('PASS: on and off are repeatable and exact, conflicts change nothing')

    windows = []

    def window(environment=bare, **size):
        windows.append(Window(environment, START, **size))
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
        second.wait(' projects ')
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
        third.wait(' projects ')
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
        # Laid out for this window, so Pi has its 36% although tmux never had to stretch anything.
        sizes = [row for row in mx('list-panes', '-a', '-F', '#{session_name} #{@sf-role} #{pane_width}x#{pane_height}').splitlines() if 'web-app-' in row]
        assert [row.split()[1:] for row in sizes] == [['SOURCE', '89x39'], ['PI', '50x39']], sizes
        third.close()
        windows.remove(third)
        print('PASS: a project opens by name, with your own tool versions')

        compact = tmp / 'compact'
        compact.mkdir()
        subprocess.run(['git', 'init', '-q', compact], env=env, check=True)
        recent = dict(env, _ZO_DATA_DIR=str(tmp / 'zo'))
        subprocess.run([shutil.which('zoxide'), 'add', compact], env=recent, check=True)
        narrow = window(dict(bare, _ZO_DATA_DIR=recent['_ZO_DATA_DIR']), columns=101)
        narrow.wait('compact')
        narrow.press('compact\r')
        narrow.wait('CHOSEN-NVIM')
        widths = [row.split()[1:] for row in mx('list-panes', '-a', '-F', '#{session_name} #{@sf-role} #{pane_width}').splitlines()
                  if row.startswith('compact-')]
        assert widths == [['SOURCE', '50'], ['PI', '50']], widths
        narrow.close()
        windows.remove(narrow)
        print('PASS: compact windows split evenly at launch')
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

        # A typed pi is a conversation with the Source First look; everything else is plain Pi.
        shell = Window({**{k: v for k, v in bare.items() if k != 'SOURCE_FIRST_NATIVE_PI'},
                        'PI_ONCE': '1', 'SOURCE_FIRST_PAIR': 'f' * 32}, '/bin/zsh', '-il')
        windows.append(shell)
        shell.wait('ready>')

        def typed(line, *expected, absent=()):
            shell.press(line, '\r')
            for text in expected:
                shell.wait(text)
            assert not [text for text in absent if text.encode() in shell.seen], shell.seen
            shell.pump(.2)

        typed('pi --continue', 'missing or outdated', 'pi[][--continue] end')
        package = home / '.local/share/source-first/pi-vim-0.16.0/package'
        package.mkdir(parents=True)
        (package / 'index.ts').touch()
        adapter = subprocess.check_output([LAUNCHER, '--setup-pi'], env=env, text=True).strip().split(': ')[1]
        theme = f'[--theme][{ROOT}/source-first/source-first-mocha.json][--use-theme][source-first-mocha]'
        prompt = f'[--extension][{adapter}]'
        shell.press('stty cols 2000', '\r')  # keep long lines whole
        typed('pi', f'pi[]{theme}{prompt} end')
        typed('pi --session "a  b.jsonl" --model x:high -- @f "-p" "it\'s \\$x"',
              f'pi[]{theme}{prompt}[--session][a  b.jsonl][--model][x:high][--][@f][-p][it\'s $x] end')
        # Yours come first: another theme, your own extensions, or none.
        typed('pi --use-theme light', f'pi[]{prompt}[--use-theme][light] end')
        typed('pi -e ./mine.ts', f'pi[]{theme}{prompt}[-e][./mine.ts] end')
        typed(f'pi --extension {adapter} --session s', f'pi[]{theme}[--extension][{adapter}][--session][s] end')
        typed('pi -ne', 'pi[][-ne] end')
        for line in ('install npm:x', 'remove x', 'uninstall x', 'update', 'list', 'config -l', 'auth login x', 'mcp list',
                     '--agent-dir d list', '--agent-dir d --agent-dir e list', '-p hi', '--model x --print hi', '--mode json hi', '--export a b', '--list-models',
                     '--help', '-h', '--version', '-v'):
            typed(f'pi {line}', 'pi[][' + line.replace(' ', '][') + '] end')
        typed('pi hi | /bin/cat', 'pi[][hi] end')
        typed('pi hi < /dev/null', 'pi[][hi] end')
        typed('pi-old hi', 'pi[][hi] end')
        typed('command pi hi', 'pi[][hi] end')
        typed('SOURCE_FIRST_NATIVE_PI=1 pi hi', 'pi[][hi] end')
        # An outdated adapter, and a Source First that fails or never answers, still leave you Pi.
        os.rename(adapter, adapter + '.old')
        typed('pi hi', 'missing or outdated', 'pi[][hi] end', absent=['Traceback'])
        os.rename(adapter + '.old', adapter)
        for body in ('echo --junk; exit 1', 'kill -ALRM $$'):
            (home / 'broken').mkdir(exist_ok=True)
            (home / 'broken/source-first').write_text(f'#!/bin/sh\n{body}\n')
            (home / 'broken/source-first').chmod(0o755)
            typed('PATH="$HOME/broken:$PATH" pi hi', 'pi[][hi] end')
        # Pi may add commands; a new one must not be taken for a prompt.
        if shutil.which('pi'):
            text = subprocess.run(['pi', '--help'], env=dict(env, PATH=os.environ['PATH'], PI_OFFLINE='1'),
                                  text=True, capture_output=True, stdin=subprocess.DEVNULL).stdout
            known = subprocess.check_output([BUN, '--no-env-file', '--no-install', '--eval',
                                             'import {COMMANDS} from "./core/pi-profile.ts"; console.log(...COMMANDS)'],
                                            cwd=ROOT / 'source-first', env=env, text=True).split()
            commands = set(re.findall(r'^  pi ([a-z]+)\b', text, re.M))
            assert 'install' in commands and commands <= set(known), commands
        print('PASS: a typed pi has the Source First look, keeps your arguments, and is plain Pi for everything else')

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
    # The macOS system Python 3.9 lacks this 3.10+ cleanup option.
    cleanup = {'ignore_cleanup_errors': True} if sys.version_info >= (3, 10) else {}
    with tempfile.TemporaryDirectory(prefix='sf-default.', dir='/tmp', **cleanup) as temp:
        exercise(Path(temp).resolve())
