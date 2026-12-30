"""Ctrl-S menus, movement, resizing and a typed pi: real attached tmux, stub apps, no network.

The last part links a typed real Pi to a real Neovim; nothing is submitted.
"""

import fcntl
import json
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
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / 'source-first'))
import projects

PREFIX, ENTER, ESC = '\x13', '\r', '\x1b'
LEFT, DOWN, UP, RIGHT = '\x08', '\x0a', '\x0b', '\x0c'
APPS = {
    # Record the pairing and arguments, then behave like a program reading raw keys.
    'pi': 'printf "%s\\n" "$SOURCE_FIRST_PAIR" "$@" > "$SF_TMP/pi.args"; echo PI-READY; stty raw -echo; exec cat -v',
    'nvim': 'printf "%s\\n" "$SOURCE_FIRST_PAIR" "$@" > "$SF_TMP/nvim.args"; echo NVIM-READY; stty raw -echo; exec cat -v',
    'lazygit': 'echo "LAZY in $PWD"; read line; exit "${line:-0}"',
}


class Client:
    def __init__(self, command, env):
        self.pid, self.fd = pty.fork()
        if not self.pid:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 46, 160, 0, 0))
            os.execvpe(command[0], list(map(str, command)), env)
        self.seen = b''

    def pump(self, seconds=.1):
        end = time.monotonic() + seconds
        while (remaining := end - time.monotonic()) > 0:
            if select.select([self.fd], [], [], remaining)[0]:
                try:
                    self.seen += os.read(self.fd, 65536)
                except OSError:
                    return

    def press(self, *keys):
        for key in keys:
            os.write(self.fd, key.encode())
            self.pump(.05)

    def close(self):
        # First, or macOS keeps the killed program until someone reads what it last drew.
        os.close(self.fd)
        os.kill(self.pid, signal.SIGKILL)
        os.waitpid(self.pid, 0)


def default_shell(tmp):
    """An interactive zsh with Source First as the default, for panes opened from now on."""
    link = tmp / 'config/nvim-source-first'
    link.parent.mkdir(exist_ok=True)
    link.symlink_to(ROOT / 'source-first/nvim')
    (tmp / 'home/.config').symlink_to(tmp / 'config')
    # Like Powerlevel10k: output is held back until everything else has run before the first prompt.
    (tmp / 'home/.zshrc').write_text(f'PS1="zsh> "\nexec {{held}}>&1 >/dev/null\nsource {ROOT}/source-first/default/shell.zsh\n'
                                     'release() { precmd_functions=(${precmd_functions:#release}); exec >&$held {held}>&- }\n'
                                     'precmd_functions+=(release)\n')


def exercise(tmp):
    stubs = tmp / 'bin'
    stubs.mkdir()
    for name, body in APPS.items():
        (stubs / name).write_text('#!/bin/sh\n' + body + '\n')
        (stubs / name).chmod(0o755)
    (tmp / 'home').mkdir()
    env = dict(PATH=f'{stubs}:{LAUNCHER.parent}:{os.environ["PATH"]}', HOME=str(tmp / 'home'),
               LANG='en_US.UTF-8', TERM='xterm-256color', COLORTERM='truecolor', SHELL='/bin/sh',
               PS1='shell> ', SF_TMP=str(tmp), XDG_STATE_HOME=str(tmp / 'state'), XDG_DATA_HOME=str(tmp / 'data'),
               XDG_CACHE_HOME=str(tmp / 'cache'), XDG_CONFIG_HOME=str(tmp / 'config'),
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1')
    sock = tmp / 'state/source-first/tmux.sock'
    project = tmp / "it's #{session_name} $(touch pwned)"
    project.mkdir()
    client = None

    def run(*args, **extra):
        return subprocess.check_output(list(map(str, args)), cwd=tmp, env={**env, **extra}, text=True).strip()

    def mx(*args):
        return run('tmux', '-u', '-S', sock, *args)

    def panes():
        """Panes of the client's window, in layout order."""
        return [row.split('|') for row in mx(
            'list-panes', '-t', mx('list-clients', '-F', '#{window_id}'), '-F',
            '#{pane_id}|#{@sf-role}|#{pane_active}|#{pane_left}|#{pane_top}|#{pane_width}|#{pane_height}').splitlines()]

    def shape():
        return mx('list-panes', '-a', '-F', '#{window_id}#{pane_id}#{pane_pid}')

    def focus():
        return mx('list-clients', '-F', '#{pane_id}')

    def show(pane):
        return mx('capture-pane', '-pJt', pane)

    def until(check, what):
        end = time.monotonic() + 15
        while not check():
            assert time.monotonic() < end, f'{what}\n{panes()}\n{show(focus())}\n{client.seen[-1500:]!r}'
            client.pump()

    def menu(key, title, *absent):
        client.pump(.6)  # let any repeatable key expire
        client.seen = b''
        client.press(PREFIX, key)
        for text in (title, 'Shell', 'Lazygit', 'Command'):
            until(lambda: text.encode() in client.seen, f'{text!r} not in the menu')
        for text in absent:
            assert text.encode() not in client.seen, text

    def opened(key, title, *choice):
        """Choose an item and return the new pane, which must be focused."""
        before = set(shape().splitlines())
        menu(key, title)
        client.press(*choice)
        until(lambda: len(set(shape().splitlines()) - before) == 1, 'no new pane')
        client.pump(.2)
        return focus()

    def at(pane):
        return next(row for row in panes() if row[0] == pane)

    try:
        name = run(LAUNCHER, '--detach', project, SOURCE_FIRST_NATIVE_PI='1')
        source, lead = (row.split('|')[0] for row in mx('list-panes', '-a', '-F', '#{pane_id}|').splitlines())
        client = Client(['tmux', '-S', sock, 'attach-session', '-t', '=' + name], env)
        until(lambda: sock.exists() and focus() == source, 'not attached')
        until(lambda: 'NVIM-READY' in show(source) and 'PI-READY' in show(lead), 'stubs not started')
        pair = (tmp / 'nvim.args').read_text().splitlines()[0]
        assert len(pair) == 32 and (tmp / 'pi.args').read_text().splitlines()[0] == pair
        assert '--continue' not in (tmp / 'pi.args').read_text()

        # Esc, on every menu, changes nothing.
        before = shape()
        for key, title in (('|', 'Open right'), ('v', 'Open right'), ('-', 'Open below'), ('o', 'New window')):
            menu(key, title)
            client.press(ESC)
            client.pump(.6)
        assert shape() == before and focus() == source
        # An open Pi or Neovim is focused, never duplicated.
        menu('|', 'Open right')
        assert b'Go to Pi' in client.seen and b'Go to Neovim' in client.seen
        client.press('p')
        until(lambda: focus() == lead, 'did not go to Pi')
        menu('-', 'Open below')
        client.press('e')
        until(lambda: focus() == source, 'did not go to Neovim')
        assert shape() == before
        print('PASS: Esc opens nothing; an open Pi or Neovim is focused, not duplicated')

        # Enter takes the first row. The shell starts in the checkout and closes on exit.
        shell = opened('-', 'Open below', ENTER)
        assert at(shell)[3] == at(source)[3] and int(at(shell)[4]) > int(at(source)[4])
        assert not at(shell)[1] and mx('display-message', '-pt', shell, '#{pane_current_path}') == str(project)
        client.press(*'echo "pair=[$SOURCE_FIRST_PAIR]"', ENTER)
        until(lambda: 'pair=[]' in show(shell), 'the shell inherited the pair')

        # Movement: down/up between panes, the program's own key at the edge, no wrap.
        client.press(UP)
        until(lambda: focus() == source, 'up')
        client.press(UP)
        until(lambda: '^K' in show(source), 'Ctrl-K did not reach the program at the top edge')
        client.press(DOWN)
        until(lambda: focus() == shell, 'down')
        client.press(RIGHT)
        until(lambda: focus() == lead, 'right')
        client.press(UP)
        until(lambda: '^K' in show(lead), 'Ctrl-K did not reach Pi')
        row = mx('display-message', '-pt', lead, '#{cursor_y}')
        client.press(DOWN)  # cat prints this one as the newline it is
        until(lambda: mx('display-message', '-pt', lead, '#{cursor_y}') != row, 'Ctrl-J did not reach Pi')
        # The layout has three panes, so index arithmetic would misjudge these edges.
        for pane, key in ((lead, RIGHT), (source, LEFT), (source, UP)):
            mx('select-pane', '-t', pane)
            client.press(PREFIX, 'm')
            client.press(key)
            client.pump(.2)
            assert focus() == pane and mx('display-message', '-pt', pane, '#{window_zoomed_flag}') == '1', (pane, key)
            client.press(PREFIX, 'm')
        client.press(PREFIX, 'm', DOWN)
        until(lambda: focus() == shell, 'leaving zoom downwards')
        assert mx('display-message', '-pt', shell, '#{window_zoomed_flag}') == '0'
        # Scrollback has its own Ctrl-J, which would copy and leave the mode.
        client.press(PREFIX, '[', DOWN)
        client.pump(.2)
        assert focus() == shell and mx('display-message', '-pt', shell, '#{pane_in_mode}') == '1'
        client.press(UP)
        until(lambda: focus() == source, 'up from scrollback')
        mx('send-keys', '-t', shell, '-X', 'cancel')
        # Native keys through the prefix.
        for key, echo in ((LEFT, '^H'), (RIGHT, '^L'), (UP, '^K'), ('\x05', '^E')):
            client.pump(.6)
            client.press(PREFIX, key)
            until(lambda: echo in show(source), f'prefix did not forward {echo}')
        assert focus() == source
        print('PASS: Ctrl-HJKL moves, holds zoom and edges, and leaves J/K to the program there')

        # Resizing repeats without the prefix; then letters are ordinary input again.
        wide = int(at(source)[5])
        client.press(PREFIX, 'h', 'h')
        until(lambda: int(at(source)[5]) == wide - 40, 'h h')
        client.pump(.7)
        client.press(PREFIX, 'l', 'l')
        until(lambda: int(at(source)[5]) == wide, 'l l')
        tall = int(at(source)[6])
        client.pump(.7)
        client.press(PREFIX, 'k')
        until(lambda: int(at(source)[6]) == tall - 7, 'k')
        client.press('j')
        until(lambda: int(at(source)[6]) == tall, 'j')
        client.pump(.7)
        client.press('h')
        until(lambda: show(source).rstrip().endswith('h'), 'plain h swallowed')
        assert int(at(source)[5]) == wide
        mx('select-pane', '-t', shell)
        client.press(*'exit', ENTER)
        until(lambda: len(panes()) == 2, 'the shell pane did not close')
        print('PASS: Ctrl-S hjkl resizes and repeats; shell opens in the checkout and closes on exit')

        # Lazygit closes on success and keeps the reason on failure.
        mx('select-pane', '-t', source)
        lazy = opened('v', 'Open right', 'g')
        until(lambda: 'LAZY in ' + str(project) in show(lazy), 'lazygit path')
        assert int(at(lazy)[3]) > int(at(source)[3]) and int(at(lazy)[3]) < int(at(lead)[3])
        client.press('0', ENTER)
        until(lambda: len(panes()) == 2, 'lazygit did not close')
        lazy = opened('v', 'Open right', 'g')
        client.press('3', ENTER)
        until(lambda: 'Exited (3)' in show(lazy), 'failed lazygit vanished')
        mx('kill-pane', '-t', lazy)
        # A command is taken literally, stays visible, and an empty one opens nothing.
        before = shape()
        menu('|', 'Open right')
        client.press(':')
        until(lambda: b'Run right:' in client.seen, 'no command prompt')
        client.press(ENTER)
        client.pump(.4)
        assert shape() == before
        text = r"""printf '%s\n' "a  b" "#{pane_id}" '$x' "{it's}" 'c\d' 50%%"""
        command = opened('|', 'Open right', ':', *text, ENTER)
        until(lambda: "a  b\n#{pane_id}\n$x\n{it's}\nc\\d\n50%%\n" in show(command), 'command was altered')
        until(lambda: 'Exited (0)' in show(command), 'command output vanished')
        mx('kill-pane', '-t', command)
        print('PASS: Lazygit and literal commands; failures and output stay visible')

        # A closed Pi returns beside the running editor, in its pair, conversation resumed.
        mx('select-pane', '-t', lead)
        client.press(PREFIX, 'x', 'y')
        until(lambda: len(panes()) == 1, 'Pi did not close')
        (tmp / 'pi.args').unlink()
        menu('|', 'Open right')
        assert b'Go to Pi' not in client.seen and b'Go to Neovim' in client.seen
        client.press('p')
        until(lambda: len(panes()) == 2 and (tmp / 'pi.args').exists(), 'Pi did not reopen')
        lead = focus()
        args = (tmp / 'pi.args').read_text().splitlines()
        assert args[0] == pair and '--continue' in args and args[args.index('--name') + 1] == name + '/main', args
        assert args[args.index('--session-dir') + 1] == str(tmp / 'state/source-first/pi' / name)
        assert at(lead)[1] == 'PI' and at(source)[1] == 'SOURCE' and at(lead)[5] == '57', panes()
        assert mx('display-message', '-pt', lead, '#{pane_start_path}') == str(project)
        # Likewise the editor, below, from a window that never recorded its pair.
        mx('kill-pane', '-t', source)
        mx('set-option', '-wu', '-t', lead, '@sf-pair')
        mx('set-option', '-p', '-t', lead, '@sf-context', f'{pair}:1:aB3xYz')
        (tmp / 'nvim.args').unlink()
        source = opened('-', 'Open below', 'e')
        until(lambda: (tmp / 'nvim.args').exists(), 'Neovim did not reopen')
        assert (tmp / 'nvim.args').read_text().splitlines()[0] == pair and at(source)[1] == 'SOURCE'
        assert int(at(source)[4]) > int(at(lead)[4])
        assert run(LAUNCHER, '--detach', project) == name and len(panes()) == 2
        # Without any record there is nothing to rejoin; open, but say so.
        mx('kill-pane', '-t', lead)
        mx('set-option', '-wu', '-t', source, '@sf-pair')
        menu('|', 'Open right')
        client.press('p')
        until(lambda: b'predates pairing' in client.seen, 'no notice about the unpaired editor')
        assert len(panes()) == 2
        # The advice works, and a plain restart keeps the pair. Live panes are refused.
        mx('kill-pane', '-t', source)
        source = opened('|', 'Open right', 'e')
        pair = mx('display-message', '-pt', source, '#{@sf-pair}')
        assert len(pair) == 32
        client.pump(.6)
        client.seen = b''
        client.press(PREFIX, 'r')
        until(lambda: b'still active' in client.seen, 'a running editor was not protected')
        lead = next(row[0] for row in panes() if row[1] == 'PI')
        for app, pane in (('nvim', source), ('pi', lead)):
            until(lambda: (tmp / f'{app}.args').exists(), f'{app} did not start')
            assert (tmp / f'{app}.args').read_text().splitlines()[0] == pair, app
            (tmp / f'{app}.args').unlink()
            os.kill(int(mx('display-message', '-pt', pane, '#{pane_pid}')), signal.SIGKILL)
            until(lambda: 'Ctrl-S r restarts' in show(pane), f'{app} did not exit')
            mx('select-pane', '-t', pane)
            client.pump(.6)
            client.press(PREFIX, 'r')
            until(lambda: (tmp / f'{app}.args').exists(), f'{app} did not restart')
            assert (tmp / f'{app}.args').read_text().splitlines()[0] == pair, app
        # Two quick requests still make one Pi.
        mx('kill-pane', '-t', focus())
        origin = mx('list-clients', '-F', '#{client_name}|#{session_id}|#{window_id}|#{pane_id}')
        jobs = [subprocess.Popen([LAUNCHER, '--open', 'pi', '--origin', origin], env=env, cwd=tmp,
                                 stderr=subprocess.DEVNULL) for _ in range(3)]
        assert 0 in [job.wait(20) for job in jobs]
        assert sorted(row[1] for row in panes()) == ['PI', 'SOURCE'], panes()
        print('PASS: closed Pi and Neovim rejoin their pair once, with the saved conversation')

        # A Pi swapped in from another project is neither focused nor joined.
        other = tmp / 'other'
        other.mkdir()
        run(LAUNCHER, '--detach', other)
        foreign = mx('display-message', '-pt', '=' + projects.identity(other) + ':main.2', '#{pane_id}')
        lead = next(row[0] for row in panes() if row[1] == 'PI')
        source = next(row[0] for row in panes() if row[1] == 'SOURCE')
        mx('swap-pane', '-d', '-s', lead, '-t', foreign)
        mx('select-pane', '-t', source)
        for item in 'pe':
            menu('|', 'Open right')
            client.press(item)
            until(lambda: b'belongs to another task' in client.seen, 'foreign pane accepted')
            assert focus() == source and len(panes()) == 2
        mx('swap-pane', '-d', '-s', lead, '-t', foreign)
        mx('kill-session', '-t', '=' + projects.identity(other))
        print('PASS: restart keeps the pair; a pane swapped in from another project is refused')

        # A typed pi. An open Pi keeps the task, so this one only gets the prompt and theme.
        default_shell(tmp)
        mx('set-option', '-g', 'default-shell', shutil.which('zsh'))
        (tmp / 'data/source-first/pi-vim-0.16.0/package').mkdir(parents=True)
        (tmp / 'data/source-first/pi-vim-0.16.0/package/index.ts').touch()
        adapter = run(LAUNCHER, '--setup-pi').split(': ')[1]
        look = ['--theme', str(ROOT / 'source-first/source-first-mocha.json'), '--use-theme', 'source-first-mocha',
                '--extension', adapter]
        pair = mx('display-message', '-pt', source, '#{@sf-pair}')

        def option(pane, name):
            return mx('display-message', '-pt', pane, '#{' + name + '}')

        def typed(line, *place):
            pane = opened(*(place or ('-', 'Open below')), ENTER)
            until(lambda: 'zsh>' in show(pane), 'no zsh prompt')
            (tmp / 'pi.args').unlink(missing_ok=True)
            client.press(*line, ENTER)
            until(lambda: 'PI-READY' in show(pane), 'pi did not start')
            return pane, (tmp / 'pi.args').read_text().splitlines()

        shell, args = typed('''pi --continue "two  words" '$x' @a''')
        assert args == ['', *look, '--continue', 'two  words', '$x', '@a'], args
        assert not at(shell)[1] and at(lead)[1] == 'PI'
        mx('kill-pane', '-t', shell)
        # Without one, it becomes the task's Pi: same process, same pair, same exit and restart.
        mx('kill-pane', '-t', lead)
        for line in ('(pi)', 'sleep 60 & pi', 'cd /; pi'):
            shell, args = typed(line)
            assert args == ['', *look] and not at(shell)[1], (line, args)
            assert ('is not linked to the task' in show(shell)) == line.startswith('cd'), show(shell)
            mx('kill-pane', '-t', shell)
        lead = opened('|', 'Open right', ENTER)
        until(lambda: 'zsh>' in show(lead), 'no zsh prompt')
        pid = option(lead, 'pane_pid')
        (tmp / 'pi.args').unlink()
        client.press(*'pi --model x', ENTER)
        until(lambda: 'PI-READY' in show(lead), 'pi did not start')
        own = ['--session-dir', str(tmp / 'state/source-first/pi' / name)]  # the task's conversations, like the menu
        assert (tmp / 'pi.args').read_text().splitlines() == [pair, *own, *look, '--model', 'x']
        assert option(lead, 'pane_pid') == pid and at(lead)[1] == 'PI', panes()
        assert run(LAUNCHER, '--fleet').splitlines()[1].startswith('unavailable'), 'the fleet does not know this Pi'
        menu('-', 'Open below')
        assert b'Go to Pi' in client.seen
        client.press(ESC)
        client.pump(.6)
        (tmp / 'pi.args').unlink()
        os.kill(int(pid), signal.SIGKILL)
        until(lambda: 'Ctrl-S r restarts' in show(lead), 'the pane vanished with its Pi')
        client.press(PREFIX, 'r')
        until(lambda: (tmp / 'pi.args').exists() and 'PI-READY' in show(lead), 'Pi did not come back')
        assert (tmp / 'pi.args').read_text().splitlines() == [pair, *own, *look, '--continue']
        # A Pi that said which conversation it has gets that one back, here and from the menu.
        chat = tmp / "my chat's.jsonl"
        chat.write_text('{}\n')
        mx('set-option', '-w', '-t', lead, '@sf-session', str(chat))
        (tmp / 'pi.args').unlink()
        os.kill(int(option(lead, 'pane_pid')), signal.SIGKILL)
        until(lambda: 'Ctrl-S r restarts' in show(lead), 'the pane vanished with its Pi')
        client.press(PREFIX, 'r')
        until(lambda: (tmp / 'pi.args').exists() and 'PI-READY' in show(lead), 'Pi did not come back')
        assert (tmp / 'pi.args').read_text().splitlines() == [pair, *look, '--session', str(chat)]
        mx('kill-pane', '-t', lead)
        (tmp / 'pi.args').unlink()
        lead = opened('|', 'Open right', 'p')
        until(lambda: (tmp / 'pi.args').exists(), 'Pi did not reopen')
        args = (tmp / 'pi.args').read_text().splitlines()
        assert args[-2:] == ['--session', str(chat)] and '--continue' not in args, args
        mx('set-option', '-wu', '-t', lead, '@sf-session')
        assert [row[1] for row in panes()].count('PI') == 1 and at(lead)[1] == 'PI'
        # Two shells at once still make one Pi.
        mx('kill-pane', '-t', lead)
        shells = [opened('-', 'Open below', ENTER) for _ in range(2)]
        for shell in shells:
            until(lambda: 'zsh>' in show(shell), 'no zsh prompt')
        for shell in shells:
            mx('send-keys', '-t', shell, 'pi', 'Enter')
        until(lambda: all('PI-READY' in show(shell) for shell in shells), 'pi did not start twice')
        assert sorted(row[1] for row in panes()) == ['', 'PI', 'SOURCE'], panes()
        mx('kill-pane', '-t', next(row[0] for row in panes() if not row[1]))
        # A plain window has no task to join.
        shell, args = typed('pi', 'o', 'New window')
        assert args == ['', *look] and not option(shell, '@sf-role') and not option(shell, '@sf-pair')
        mx('kill-pane', '-t', shell)
        mx('set-option', '-g', 'default-shell', '/bin/sh')
        print('PASS: a typed pi becomes the task\'s Pi once, survives a restart, and otherwise only gets the look')

        # Plain windows offer no Pi, are not mistaken for tasks and do not alarm the fleet.
        home = mx('list-clients', '-F', '#{window_id}')
        before = shape()
        tool = opened('o', 'New window', ENTER)
        assert mx('display-message', '-pt', tool, '#{window_name} #{pane_current_path}') == f'Shell {project}'
        menu('|', 'Open right', 'Pi', 'Neovim')
        client.press(ESC)
        client.pump(.6)
        listing = subprocess.run([LAUNCHER, '--fleet'], env=env, text=True, capture_output=True, check=True)
        assert not listing.stderr and len(listing.stdout.splitlines()) == 2, listing
        client.press(PREFIX, 'p')
        until(lambda: mx('list-clients', '-F', '#{window_id}') == home, 'previous window')
        client.press(PREFIX, 'n')
        until(lambda: focus() == tool, 'next window')
        client.press(*'exit', ENTER)
        until(lambda: shape() == before, 'the plain window did not close')
        lazy = opened('o', 'New window', 'g')
        assert mx('display-message', '-pt', lazy, '#{window_name}') == 'Lazygit'
        client.press('0', ENTER)
        until(lambda: shape() == before, 'the Lazygit window did not close')
        command = opened('o', 'New window', ':', *'echo done', ENTER)
        until(lambda: 'Exited (0)' in show(command), 'command window')
        mx('kill-window', '-t', command)
        menu('o', 'New window')
        client.press('t')
        until(lambda: b'without uncommitted changes' in client.seen, 'no task prompt')
        client.press(ENTER)
        client.pump(.5)
        assert shape() == before and not list(tmp.rglob('pwned'))
        print('PASS: plain windows, task prompt, previous and next window')
    finally:
        if client:
            client.close()
        if sock.exists():
            subprocess.run(['tmux', '-S', str(sock), 'kill-server'], env=env, check=False)


def linked(tmp):
    """Type pi in a task's shell pane: a real Neovim must be able to stage code to it."""
    for name in ('home', 'agent', 'checkout'):
        (tmp / name).mkdir()
    provider = dict(baseUrl='http://127.0.0.1:9/v1', api='openai-completions', apiKey='unused', models=[dict(id='no-send')])
    (tmp / 'agent/models.json').write_text(json.dumps(dict(providers=dict(loopback=provider))))
    (tmp / 'agent/settings.json').write_text(json.dumps(dict(defaultProvider='loopback', defaultModel='no-send')))
    (tmp / 'checkout/demo.txt').write_text('first line\nsecond line\n')
    env = dict(PATH=f'{LAUNCHER.parent}:{os.environ["PATH"]}', HOME=str(tmp / 'home'), LANG='en_US.UTF-8',
               TERM='xterm-256color', COLORTERM='truecolor', SHELL=shutil.which('zsh'),
               XDG_STATE_HOME=str(tmp / 'state'), XDG_DATA_HOME=str(tmp / 'data'), XDG_CACHE_HOME=str(tmp / 'cache'),
               XDG_CONFIG_HOME=str(tmp / 'config'), PI_CODING_AGENT_DIR=str(tmp / 'agent'), PI_OFFLINE='1',
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1', npm_config_offline='true',
               npm_config_cache=os.environ.get('npm_config_cache') or str(Path.home() / '.npm'))
    default_shell(tmp)
    sock = tmp / 'state/source-first/tmux.sock'

    def mx(*args):
        return subprocess.check_output(['tmux', '-S', str(sock), *args], env=env, text=True).rstrip()

    def wait(pane, *texts):
        end = time.monotonic() + 25
        while not all(text in mx('capture-pane', '-pt', pane) for text in texts):
            assert time.monotonic() < end, f'{texts} not shown\n' + mx('capture-pane', '-pt', pane)
            time.sleep(.1)

    def keys(pane, *seq):
        mx('send-keys', '-t', pane, *seq)
        time.sleep(.2)

    try:
        for args in (['--setup-pi'], ['--detach', tmp / 'checkout']):
            subprocess.run([LAUNCHER, *args], env=env, check=True, stdout=subprocess.DEVNULL)
        source, lead = mx('list-panes', '-a', '-F', '#{pane_id}').splitlines()
        wait(lead, 'INSERT')
        mx('kill-pane', '-t', lead)
        # What the menu's Shell item runs.
        shell = mx('split-window', '-hP', '-F', '#{pane_id}', '-t', source, '-c', str(tmp / 'checkout'))
        mx('set-option', '-p', '-t', shell, 'remain-on-exit', 'off')
        wait(shell, 'zsh>')
        keys(shell, 'pi', 'Enter')
        wait(shell, 'INSERT')
        keys(source, ':e demo.txt', 'Enter')
        keys(source, 'Space', 'p', 'a')
        wait(shell, 'CODE  demo.txt:1 ', '1 staged · F6', 'To pi:main')
        assert mx('display-message', '-pt', shell, '#{E:@sf-live} #{@sf-state} #{pane_active}') == '1 idle 1'
        assert mx('display-message', '-pt', shell, '#{@sf-session}').startswith(str(tmp / 'state/source-first/pi/checkout-'))
        listing = subprocess.check_output([LAUNCHER, '--fleet'], env=env, text=True)
        assert 'idle' in listing.splitlines()[1], listing
        # Pi's own exit keeps the pane; restarting brings the Vim prompt and the link back.
        keys(shell, 'F6', 'd')
        keys(shell, 'C-d')
        wait(shell, 'Ctrl-S r restarts')
        mx('respawn-pane', '-t', shell)
        wait(shell, 'INSERT')
        keys(source, 'j', 'Space', 'p', 'a')
        wait(shell, 'CODE  demo.txt:2 ', '1 staged · F6', 'To pi:main')
        print('PASS: a real Neovim stages code to a typed real Pi, also after a restart')
    finally:
        if sock.exists():
            pids = mx('list-panes', '-a', '-F', '#{pane_pid}').splitlines()
            subprocess.run(['tmux', '-S', str(sock), 'kill-server'], env=env, check=False)
            end = time.monotonic() + 3
            while time.monotonic() < end and subprocess.run(['ps', '-p', ','.join(pids)], stdout=subprocess.DEVNULL).returncode == 0:
                time.sleep(.05)


if __name__ == '__main__':
    for part in (exercise, linked):
        with tempfile.TemporaryDirectory(prefix='sf-open.', dir='/tmp') as temp:
            part(Path(temp).resolve())
