"""Project/session modal regression: real fzf + attached tmux, stub apps, no network."""

import fcntl
import json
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
sys.dont_write_bytecode = True
from source_runtime import BUN, MISE_DATA

ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = ROOT / 'scripts/.local/bin/source-first'


def unit():
    subprocess.run([BUN, 'test', 'core/picker.test.ts', 'core/closing.test.ts', 'core/key-guide.test.ts'],
                   cwd=ROOT / 'source-first', check=True)


def versions(tmp):
    """A new window may find another fzf than this shell. All of them must agree."""
    found = {}
    for folder in os.environ['PATH'].split(':') + ['/opt/homebrew/bin', '/usr/local/bin']:
        path = Path(folder or '.') / 'fzf'
        if os.access(path, os.X_OK):
            found.setdefault(subprocess.check_output([path, '--version'], text=True).split()[0], path)
    rows = {Path('/x/information_and_network_security'): 'git', Path('/x/web-app'): 'open', Path('/x/ngome'): 'git',
            Path('/x/ngome-lane-a'): 'git'}
    code = (f"import * as picker from {str(ROOT / 'source-first/core/picker.ts')!r};"
            f"const rows = new Map({json.dumps([(str(k), v) for k, v in rows.items()])});"
            'console.log("GOT", picker.choose(rows, [], process.env)[0]);')
    for version, path in found.items():
        folder = tmp / ('fzf-' + version)
        folder.mkdir()
        (folder / 'fzf').symlink_to(path)
        for keys, want in ((['ngome\r'], 'ngome'), (['\r'], 'information_and_network_security'), (['\x1b[B', '\r'], 'web-app'),
                           ([*'ngome', '\x1b[B', '\r'], 'ngome-lane-a'), (['\x1b[B', *'inf', '\r'], 'information_and_network_security')):
            client = Client([str(BUN), '--no-install', '--no-env-file', '-e', code],
                            dict(os.environ, PATH=f'{folder}:/usr/bin:/bin', TERM='xterm-256color', PYTHONDONTWRITEBYTECODE='1', HOME=str(tmp / 'home'), MISE_DATA_DIR=MISE_DATA))
            try:
                client.wait('choose')
                client.pump(.2)
                client.press(*keys)
                client.wait('GOT /x/' + want + '\r')
            finally:
                client.close()
    print('PASS: best match first, moves respected, same answer from fzf ' + ' and '.join(found))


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

    def wait(self, text):
        end = time.monotonic() + 15
        while time.monotonic() < end:
            self.pump()
            if text.encode() in self.seen:
                return
        raise AssertionError(f'{text!r} not shown: {self.seen[-5000:]!r}')

    def resize(self, cols, rows):
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
        os.kill(self.pid, signal.SIGWINCH)
        self.pump(.3)

    def close(self):
        # First, or macOS keeps the killed program until someone reads what it last drew.
        os.close(self.fd)
        os.kill(self.pid, signal.SIGKILL)
        os.waitpid(self.pid, 0)


def terminal(tmp):
    """The tty, not redirected stdout, controls size; the guide restores modes."""
    output = tmp / 'columns'
    env = dict(os.environ, HOME=str(tmp / 'home'), MISE_DATA_DIR=MISE_DATA,
               TERM='xterm-256color', SF_COLUMNS=str(output))
    code = (f"import {{ columns, room }} from {str(ROOT / 'source-first/core/picker.ts')!r};"
            'console.log(columns(), room());')
    client = Client(['/bin/sh', '-c', 'stty cols 80 rows 24; "$@" > "$SF_COLUMNS"; echo MEASURED; sleep 1',
                     'columns', str(BUN), '--no-install', '--no-env-file', '-e', code], env)
    try:
        client.wait('MEASURED')
        assert output.read_text().strip() == '80 71', output.read_text()
    finally:
        client.close()
    code = f"import {{ show }} from {str(ROOT / 'source-first/core/key-guide.ts')!r}; show();"
    for cancel in ('\x1b', '\x03'):
        client = Client(['/bin/sh', '-c', 'echo READY; read ignored; "$@"; echo GUIDE_STATUS=$?; sleep 1',
                         'keys', str(BUN), '--no-install', '--no-env-file', '-e', code], env)
        try:
            client.wait('READY')
            before = termios.tcgetattr(client.fd)
            client.press('\r')
            client.wait('Source First keys')
            client.wait('Space gd')
            client.resize(50, 16)
            client.seen = b''
            client.press(*['f'] * 8)
            client.wait('Pi conversation')
            client.press(cancel)
            client.wait('GUIDE_STATUS=0')
            after = termios.tcgetattr(client.fd)
            # Darwin sets this transient state bit whenever tcsetattr is used.
            before[3] &= ~getattr(termios, 'PENDIN', 0)
            after[3] &= ~getattr(termios, 'PENDIN', 0)
            assert before == after, (before, after)
            assert b'\x1b[?25h\x1b[?1049l' in client.seen
        finally:
            client.close()
    print('PASS: redirected-stdout tty width, guide resize/scroll, Esc/Ctrl-C and restored terminal modes')

    code = (f"import {{ ask }} from {str(ROOT / 'source-first/core/picker.ts')!r};"
            'console.log("GOT", ask("open task", "billing-api\\0A new name starts from the last commit, without '
            'uncommitted changes.\\0Use main for the original checkout.", "Ctrl-S t · opens or creates", "Task name…", process.env));')
    client = Client(['/bin/sh', '-c', 'stty cols 42 rows 12; exec "$@"', 'task', str(BUN), '--no-install',
                     '--no-env-file', '-e', code], env)
    try:
        client.wait('open task')
        client.wait('uncommitted')
        client.wait('Use main for the original')
        client.wait('checkout.')
        client.wait('Enter open')
        client.press(*'retry-limits', '\r')
        client.wait('GOT retry-limits\r')
    finally:
        client.close()
    print('PASS: narrow task prompt retains its note and accepts only the entered task name')

    code = (f"import {{ confirm }} from {str(ROOT / 'source-first/core/picker.ts')!r};"
            'console.log("CLOSED " + confirm("close session", "work", "/tmp/work", '
            '[["#fab387", "Not saved: " + "notes.txt, ".repeat(18)], '
            '["#fab387", "Unsent drafts are lost."]], process.env));')
    for height in (12, 32):
        client = Client(['/bin/sh', '-c', f'stty cols 54 rows {height}; exec "$@"', 'close', str(BUN),
                         '--no-install', '--no-env-file', '-e', code], env)
        try:
            client.wait('close session')
            if height == 12:
                client.wait('Enlarge to close')
                assert b'y close it' not in client.seen
                client.press('y', '\x1b')
            else:
                client.wait('Unsent drafts are lost.')
                client.wait('y close it')
                client.resize(42, 12)
            client.wait('CLOSED false')
        finally:
            client.close()
    print('PASS: close cannot accept hidden warnings or a resized confirmation')


def exercise(tmp):
    stubs = tmp / 'bin'
    stubs.mkdir()
    editor = shutil.which('nvim')
    for name in ('pi', 'nvim'):
        # Questions about unsaved files go to the real Neovim opened further down.
        (stubs / name).write_text(f'#!/bin/sh\n[ "$1" = --server ] && exec {editor} "$@"\nexec cat\n')
        (stubs / name).chmod(0o755)
    # No user HOME, credentials, Git config, zoxide database or Pi extensions.
    env = dict(PATH=f'{stubs}:{LAUNCHER.parent}:{os.environ["PATH"]}', HOME=str(tmp / 'home'),
               LANG='en_US.UTF-8', TERM='xterm-256color', COLORTERM='truecolor', SHELL='/bin/sh',
               XDG_STATE_HOME=str(tmp / 'state'), XDG_DATA_HOME=str(tmp / 'data'),
               XDG_CACHE_HOME=str(tmp / 'cache'), XDG_CONFIG_HOME=str(tmp / 'config'),
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1', SOURCE_FIRST_NATIVE_PI='1', MISE_DATA_DIR=MISE_DATA,
               FZF_DEFAULT_OPTS=f'--select-1 --bind=start:execute-silent(touch {tmp}/pwned)+accept')
    env['TMPDIR'] = str(tmp / 't')
    (tmp / 't').mkdir()
    sock = tmp / 'state/source-first/tmux.sock'

    def run(*args):
        return subprocess.check_output(list(map(str, args)), cwd=tmp, env=env, text=True).strip()

    def mx(*args):
        return run('tmux', '-u', '-S', sock, *args)

    def focus():
        return mx('list-clients', '-F', '#{session_name}:#{pane_id}')

    def shape():
        return mx('list-panes', '-a', '-F', '#{session_id}:#{window_id}:#{pane_id}:#{pane_pid}')

    def until(check):
        end = time.monotonic() + 15
        while not check():
            assert time.monotonic() < end, f'condition timed out; {client.seen[-2500:]!r}'
            client.pump()

    def open_modal(key, title):
        client.seen = b''
        if key == '\x05':
            client.press(key)  # Projects are a direct Ctrl-E binding, without the prefix.
        else:
            client.press('\x13', key)
        client.wait(title)
        assert b'Ghostty  /  ' not in client.seen
        client.wait('billing-api')
        client.wait('Switch project')
        client.wait('choose')

    def cancel_modal():
        client.press('\x1b')
        ttys = '|'.join(mx('list-clients', '-F', '#{client_name}').splitlines())
        until(lambda: subprocess.run(
            ['pgrep', '-f', re.escape(str(ROOT / 'source-first/bootstrap.ts')) + f' .* cli --pick(-session)? --origin ({ttys})[|]'],
            stdout=subprocess.DEVNULL).returncode != 0)
        client.pump(.2)

    client = None
    try:
        names = []
        work = tmp / 'space #here' / 'billing-api'
        for root in (work, tmp / 'web-app', tmp / 'dotfiles'):
            root.mkdir(parents=True)
            names.append(run(LAUNCHER, '--detach', root))
        recent = tmp / 'recent-only'
        recent.mkdir()
        run('git', 'init', '-q', recent)
        (stubs / 'zoxide').write_text(f'#!/bin/sh\nprintf "%s\\n" "{recent}"\n')
        (stubs / 'zoxide').chmod(0o755)
        for name, state, children in zip(names, ('working', 'done', 'waiting'), ('0', '1', '2')):
            pane = mx('display-message', '-pt', '=' + name + ':main.2', '#{pane_id}')
            pid = mx('display-message', '-pt', pane, '#{pane_pid}')
            token = 'ab' * 16 + ':' + pid + ':aB3xYz'
            for field, value in dict(context=token, owner=token, state=state, children=children).items():
                mx('set-option', '-p', '-t', pane, '@sf-' + field, value)
        # Keep a visible draft in the destination Pi, with Pi as its active pane.
        destination = mx('display-message', '-pt', '=' + names[1] + ':main.2', '#{pane_id}')
        mx('select-pane', '-t', destination)
        mx('send-keys', '-t', destination, '-l', 'draft stays here')
        before = shape()
        client = Client(['tmux', '-S', sock, 'attach-session', '-t', '=' + names[0]], env)
        until(lambda: focus().startswith(names[0] + ':'))
        # The bar names other projects that need an answer, never the current one,
        # and ignores telemetry that a previous process left behind.
        def bar(session):
            mx('switch-client', '-c', mx('list-clients', '-F', '#{client_name}'), '-t', '=' + session)
            return mx('display-message', '-pt', '=' + session + ':', '#{T:status-right}')
        assert 'needs you' not in bar(names[0]) and 'Ctrl-' not in bar(names[0])
        leads = [mx('display-message', '-pt', '=' + name + ':main.2', '#{pane_id}') for name in names]
        for pane in leads:
            for field, form in dict(window='#{window_id}', pid='#{pane_pid}').items():
                mx('set-option', '-p', '-t', pane, '@sf-' + field, mx('display-message', '-pt', pane, form))
        assert '!  dotfiles needs you' in bar(names[0]) and 'billing-api' not in bar(names[0]), bar(names[0])
        assert 'web-app' not in bar(names[0]) and 'active' not in bar(names[0])
        client.wait('dotfiles needs you')
        words = mx('display-message', '-p', '#{T:set-titles-string}')
        assert words.startswith('!  dotfiles needs you  —  billing-api · main · ') and words.endswith(' · working'), words
        assert '#[' not in words, words
        assert 'needs you' not in bar(names[2]), bar(names[2])
        assert 'needs you · 2 active' in mx('display-message', '-pt', leads[2], '#{T:window-status-format}')
        mx('set-option', '-p', '-t', leads[1], '@sf-state', 'error')
        assert 'web-app error' in bar(names[0]) and 'dotfiles needs you' in bar(names[0]), bar(names[0])
        assert 'error · 1 active' in mx('display-message', '-pt', leads[1], '#{T:set-titles-string}')
        assert 'web-app' not in bar(names[1]) and 'dotfiles needs you' in bar(names[1]), bar(names[1])
        # A stopped lead isn't a stopped task. Only show owned, bounded telemetry.
        def activity(state, children):
            mx('set-option', '-p', '-t', leads[1], '@sf-state', state,
               ';', 'set-option', '-p', '-t', leads[1], '@sf-children', children)
            return (mx('display-message', '-pt', leads[1], '#{T:window-status-current-format}'),
                    mx('display-message', '-pt', leads[1], '#{T:set-titles-string}'))

        for state in ('done', 'stopped'):
            tab, title = activity(state, '1')
            assert '1 active' in tab and state not in tab and title.endswith(f' · 1 active · lead {state}'), (tab, title)
            tab, title = activity(state, '0')
            assert f']{state}' in tab and title.endswith(' · ' + state)
            tab, title = activity(state, '?')
            assert f']lead {state}' in tab and title.endswith(' · lead ' + state)
        tab, title = activity('idle', '0')
        assert '○ idle' in tab and 'idle' not in title, (tab, title)
        for state, count in (('idle', '?'), ('idle', '1private'), ('private', '1')):
            tab, title = activity(state, count)
            assert all(word not in tab + title for word in ('idle', 'active', 'private', '?')), (tab, title)
        tab, title = activity('idle', '3')
        assert '3 active' in tab and title.endswith(' · 3 active')
        activity('done', '1')
        mx('set-option', '-p', '-t', leads[2], '@sf-pid', '1')
        assert not bar(names[0]), bar(names[0])
        assert 'active' not in mx('display-message', '-pt', leads[2], '#{T:window-status-format} #{T:set-titles-string}')
        mx('set-option', '-p', '-t', leads[2], '@sf-pid', mx('display-message', '-pt', leads[2], '#{pane_pid}'))
        assert bar(names[0]) and focus().startswith(names[0] + ':')
        print('PASS: strip and title show remaining activity; only owned waiting/error states alert other projects')

        here = focus()
        client.seen = b''
        client.press('\x13', '?')
        client.wait('Source First keys')
        client.wait('Ctrl-E')
        client.wait('Space gd')
        client.wait('Esc close')
        assert focus() == here and shape() == before
        client.resize(50, 16)
        client.seen = b''
        client.press('f', 'f', 'f', 'f', 'f', 'f', 'f', 'f')
        client.wait('Pi conversation')
        client.press('\x1b')
        until(lambda: subprocess.run(['pgrep', '-f', re.escape(str(ROOT / 'source-first/bootstrap.ts')) + ' .* cli --keys$'],
                                     stdout=subprocess.DEVNULL).returncode != 0)
        client.resize(160, 46)
        assert focus() == here and shape() == before
        print('PASS: keyboard guide opens, scrolls in a small popup, and leaves panes in place')

        # The activity popup needs this pane's checkout for v, not tmux's
        # process cwd or a path recovered from persisted history.
        run('git', 'init', '-q', work)
        run('git', '-C', work, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--allow-empty', '-qm', 'init')
        helper = ROOT / 'source-first/run'
        digest = subprocess.check_output([helper, 'evidence'], cwd=work, env=env, text=True).strip()
        check = dict(kind='check', state='passed', at=int(time.time() * 1000), freshness='matched', runner='bun', digest=digest)
        subprocess.run([helper, 'history', 'record'], cwd=work, env=dict(env, SOURCE_FIRST_PAIR='a' * 32),
                       check=True, input=json.dumps([check]), text=True)
        client.seen = b''
        client.press('\x13', 'y')
        client.wait('Activity history')
        client.wait('billing-api')
        client.seen = b''
        client.press('v')
        client.wait('Matched at ')
        client.press('\r')
        client.wait('Evidence: matched at completion')
        client.press('\r')

        # Block a Git grandchild of the evidence reader. Quit must neither
        # wait for the 12s deadline nor leave that grandchild behind.
        blocked = tmp / 'blocked'
        git = stubs / 'git'
        git.write_text(f'#!/bin/sh\nif [ "$1" = --no-optional-locks ]; then\n'
                       f'  echo $$ > "{blocked}"\n  exec sleep 8\nfi\nexec "{shutil.which("git")}" "$@"\n')
        git.chmod(0o755)
        client.seen = b''
        client.press('v')
        until(lambda: blocked.exists() and blocked.stat().st_size)
        pid = int(blocked.read_text())
        os.kill(pid, 0)
        began = time.monotonic()
        client.press('q')
        until(lambda: subprocess.run(['pgrep', '-f', re.escape(str(ROOT / 'source-first/bootstrap.ts')) + ' .* cli --timeline$'],
                                     stdout=subprocess.DEVNULL).returncode != 0)

        def gone():
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return True
            return False

        until(gone)
        assert time.monotonic() - began < 3
        git.unlink()
        print('PASS: quitting during a slow comparison cancels the reader and its Git child')
        assert focus() == here and shape() == before
        assert 'draft stays here' in mx('capture-pane', '-pt', destination)
        print('PASS: Ctrl-S y shows history, compares from the invoking checkout and preserves all panes and drafts')

        open_modal('s', 'tmux sessions')
        client.wait('1 task')
        client.wait('working')
        client.wait('waiting for you · 2 active')
        client.wait('1 active · lead done')
        client.wait('Ctrl-S s · resume project')
        assert b'recent-only' not in client.seen
        assert focus().startswith(names[0] + ':') and shape() == before
        cancel_modal()
        assert focus().startswith(names[0] + ':') and shape() == before
        print('PASS: styled session popup, live statuses, Esc cancellation and no auto-accept')

        open_modal('s', 'tmux sessions')
        client.press(*'web-app', '\r')  # no pause for the search to catch up
        until(lambda: focus() == names[1] + ':' + destination)
        assert 'draft stays here' in mx('capture-pane', '-pt', destination)
        assert shape() == before
        print('PASS: session search + Enter retains the destination active pane, draft and PIDs')

        open_modal('\x05', 'projects')
        client.wait('Ctrl-E')
        client.wait('recent-only')
        client.wait('1 active · lead done')
        client.wait('not open')
        cancel_modal()
        client.resize(80, 24)
        open_modal('s', 'tmux sessions')
        client.wait('Ctrl-S s')
        cancel_modal()
        client.seen = b''
        client.press('\x13', 't')
        client.wait('open task')
        client.wait('starts from the last commit')
        client.wait('Use main for the original checkout.')
        client.wait('Enter open')
        client.press('\x1b')
        client.pump(.3)
        assert shape() == before and not (tmp / 'pwned').exists()
        print('PASS: project/recent distinction, 80-column modal and hostile fzf defaults ignored')

        # Ctrl-X asks first, names what would be lost, and stays in the list.
        client.resize(160, 46)
        def sessions():
            return set(mx('list-sessions', '-F', '#{session_name}').splitlines())
        def ask(label):
            client.seen = b''
            client.press(*label, '\x18')
            client.wait('close session')
            client.wait('keep it')
            assert b'Esc close' not in client.seen.split(b'close session')[-1]
        draft = tmp / 'notes.txt'
        draft.write_text('saved\n')
        mx('new-window', '-d', '-t', '=' + names[2] + ':', '-n', 'Notes', f'{editor} --clean -n {draft}')
        until(lambda: list((tmp / 't').glob('nvim.*/*/nvim.*.0')))
        client.pump(.5)
        mx('send-keys', '-t', '=' + names[2] + ':Notes', 'ggOunsaved')
        client.pump(.3)
        open_modal('s', 'tmux sessions')
        client.wait('Ctrl-X close')
        ask('billing-api')
        client.wait('Stops Pi, working in main')
        assert b'Not saved' not in client.seen and b'You are in' not in client.seen
        client.press('\r', 'n')
        client.pump(.3)
        client.seen = b''
        client.press('\x1b')
        client.wait('Switch project')
        assert sessions() == set(names)
        ask('dotfiles')
        client.wait('Not saved: notes.txt')
        client.wait('Stops Pi, waiting for you in main')
        client.wait('Also stops: nvim')
        client.seen = b''
        client.press('y')
        client.wait('Switch project')
        client.pump(.3)
        assert b'dotfiles' not in client.seen and sessions() == set(names[:2])
        assert draft.read_text() == 'saved\n' and focus() == names[1] + ':' + destination
        until(lambda: subprocess.run(['pgrep', '-f', str(draft)], stdout=subprocess.DEVNULL).returncode)
        print('PASS: Ctrl-X names unsaved files and busy agents; only y closes, and no Neovim is left behind')

        # Closing the session on screen moves this window, and the list still works.
        run(LAUNCHER, '--detach', tmp / 'dotfiles')
        ask('web-app')
        client.wait('Stops Pi, lead done in main · 1 active')
        client.wait('Active child jobs may continue.')
        client.wait('You are in this session')
        client.seen = b''
        client.press('y')
        client.wait('Switch project')
        assert names[1] not in sessions() and not focus().startswith(names[1])
        client.press(*'billing-api', '\r')
        until(lambda: focus().startswith(names[0] + ':'))
        # Nothing runs in an exited session, so there is nothing to ask.
        for pid in mx('list-panes', '-s', '-t', '=' + names[2], '-F', '#{pane_pid}').splitlines():
            os.kill(int(pid), signal.SIGKILL)
        until(lambda: set(mx('list-panes', '-s', '-t', '=' + names[2], '-F', '#{pane_dead}').splitlines()) == {'1'})
        open_modal('s', 'tmux sessions')
        client.seen = b''
        client.press(*'dotfiles', '\x18')
        until(lambda: names[2] not in sessions())
        client.wait('Switch project')
        assert b'close session' not in client.seen
        cancel_modal()
        run(LAUNCHER, '--detach', tmp / 'web-app')
        print('PASS: closing the current or an exited session keeps the window and the list usable')

        # Noninteractive regression of the session-only path: removing the chosen
        # session while the modal is open must fail, not provision a replacement.
        client.resize(160, 46)
        fake = stubs / 'fzf'
        fake.write_text('#!/usr/bin/env python3\nimport os, subprocess, sys\n'
                        'row = sys.stdin.read().split("\\0")[0]\n'
                        f'subprocess.run(["tmux", "-S", {str(sock)!r}, "kill-session", "-t", "={names[0]}"], check=True)\n'
                        'sys.stdout.write("\\0" + row.split("\\t")[0] + "\\0")\n')
        fake.chmod(0o755)
        result = subprocess.run([LAUNCHER, '--detach', '--pick-session'], env=env, cwd=tmp,
                                text=True, capture_output=True)
        assert result.returncode and 'session changed' in result.stderr, result
        assert names[0] not in mx('list-sessions', '-F', '#{session_name}')
        print('PASS: a closed session is not recreated by session selection')

        fake.unlink()
        until(lambda: focus().startswith(names[1] + ':') or not focus())
        if not focus():  # its session was closed above, so this window detached
            client.close()
            client = Client(['tmux', '-S', sock, 'attach-session', '-t', '=' + names[1]], env)
            until(lambda: focus().startswith(names[1] + ':'))
        client.seen = b''
        client.press('\x13', 's')
        client.wait('Switch project')
        client.press('\x18')
        client.wait('this window leaves Source First')
        client.press('y')
        client.wait('[exited]')
        print('PASS: closing the last session gives the window back')
    finally:
        if client:
            client.close()
        if sock.exists():
            subprocess.run(['tmux', '-S', str(sock), 'kill-server'], env=env, check=False)


if __name__ == '__main__':
    unit()
    with tempfile.TemporaryDirectory(prefix='sf-picker.', dir='/tmp') as temp:
        versions(Path(temp).resolve())
        terminal(Path(temp).resolve())
        exercise(Path(temp).resolve())
