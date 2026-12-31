"""One keyboard-only session in an attached terminal: real tmux, Neovim and Pi.

Every action is a keystroke written to the terminal. tmux is queried only to
observe. Nothing is submitted: the sole configured model is a loopback port
that must never receive a connection.
"""

import fcntl
import hashlib
import json
import os
from pathlib import Path
from source_runtime import MISE_DATA
import pty
import re
import select
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import termios
import time

ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = Path('scripts/.local/bin/source-first')
PREFIX, ENTER, ESC, F6 = '\x13', '\r', '\x1b', '\x1b[17~'
LEFT, RIGHT, BACKSPACE = '\x08', '\x0c', '\x7f'  # Ctrl-H, Ctrl-L, the Backspace key
SHIFT_ENTER = '\x1b[13;2u'
BASE = 'first line\nsecond line\nthird line\n'


class Terminal:
    """A 160x46 terminal running the launcher as a user would."""

    def __init__(self, launcher, env, project):
        self.output = b''
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            try:
                # Size the terminal before tmux reads it, so there is no resize race.
                fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 46, 160, 0, 0))
                os.execve(launcher, [str(launcher), str(project)], env)
            finally:
                os._exit(127)

    def pump(self, seconds):
        end = time.monotonic() + seconds
        while (left := end - time.monotonic()) > 0:
            if self.fd is None or not select.select([self.fd], [], [], left)[0]:
                time.sleep(max(0, end - time.monotonic()))
                return
            try:
                data = os.read(self.fd, 65536)
            except OSError:  # Linux reports a closed terminal as EIO.
                data = b''
            if not data:
                os.close(self.fd)
                self.fd = None
            self.output += data

    def press(self, *keys):
        # Separate keys: tmux treats input under 1 ms apart as a paste, not bindings.
        for key in keys:
            os.write(self.fd, key.encode())
            self.pump(.03)

    def tail(self):
        # Popups, including a refused task, appear only here and not in any pane.
        text = re.sub(rb'\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)|[()].|.)', b' ', self.output)
        return ' '.join(text.decode(errors='replace').split())[-1200:]

    def exit_status(self, timeout=5):
        end = time.monotonic() + timeout
        while self.pid and time.monotonic() < end:
            self.pump(.05)
            pid, status = os.waitpid(self.pid, os.WNOHANG)
            if pid:
                self.pid = None
                return os.waitstatus_to_exitcode(status)
        raise AssertionError('terminal client did not exit')

    def close(self):
        # First, or macOS keeps the killed program until someone reads what it last drew.
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None
        if self.pid:
            os.kill(self.pid, signal.SIGKILL)
            os.waitpid(self.pid, 0)
            self.pid = None


def environment(tmp, launcher, port):
    """No inherited credentials, home directory, npm config or agent identity."""
    agent = tmp / 'agent'
    agent.mkdir()
    provider = dict(baseUrl=f'http://127.0.0.1:{port}/v1', api='openai-completions',
                    apiKey='unused', models=[dict(id='no-send-fixture')])
    (agent / 'models.json').write_text(json.dumps(dict(providers=dict(loopback=provider))))
    (agent / 'settings.json').write_text(json.dumps(dict(defaultProvider='loopback',
                                                        defaultModel='no-send-fixture')))
    for name in ('home', 'run'):
        (tmp / name).mkdir()
    return dict(
        PATH=f'{launcher.parent}:{os.environ["PATH"]}', LANG=os.environ.get('LANG', 'en_US.UTF-8'),
        HOME=str(tmp / 'home'), MISE_DATA_DIR=MISE_DATA, TMPDIR=str(tmp / 'run'), SHELL='/bin/sh',
        TERM='xterm-256color', COLORTERM='truecolor',
        XDG_STATE_HOME=str(tmp / 'state'), XDG_DATA_HOME=str(tmp / 'data'),
        XDG_CACHE_HOME=str(tmp / 'cache'), XDG_CONFIG_HOME=str(tmp / 'config'),
        PI_CODING_AGENT_DIR=str(agent), PI_OFFLINE='1',
        GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1',
        npm_config_offline='true', npm_config_update_notifier='false',
        npm_config_cache=os.environ.get('npm_config_cache') or str(Path.home() / '.npm'),
        npm_config_logs_dir=str(tmp / 'npm-logs'),
        npm_config_userconfig=str(tmp / 'npmrc'), npm_config_globalconfig=str(tmp / 'npmrc-global'))


def exercise(tmp, tree, runtime):
    launcher = tree / LAUNCHER
    # A listening socket that is never accepted. A pending connection means Pi tried to send.
    provider = socket.create_server(('127.0.0.1', 0))
    env = environment(tmp, launcher, provider.getsockname()[1])
    if runtime:
        data = tmp / 'data/nvim-source-first'
        data.mkdir(parents=True)
        (data / runtime.name).symlink_to(runtime)
    sock = tmp / 'state/source-first/tmux.sock'
    project = tmp / 'checkout'
    project.mkdir()
    demo = project / 'demo.txt'
    demo.write_text(BASE)
    terminal = None

    def run(*args):
        return subprocess.check_output(args, cwd=project, env=env, text=True).rstrip('\n')

    def observe(*args):
        return run('tmux', '-S', sock, *args)

    def panes():
        rows = observe('list-panes', '-a', '-F', '#{@sf-task}:#{@sf-role} #{pane_id} #{pane_pid}')
        return {name: (pane, pid) for name, pane, pid in map(str.split, rows.splitlines())}

    def focus():
        return observe('list-clients', '-F', '#{@sf-task}:#{@sf-role}')

    def screen(name):
        return observe('capture-pane', '-pt', panes()[name][0])

    def top(name):
        return screen(name).split('\n')[0]

    def styled(name, *args):
        return observe('capture-pane', '-ept', panes()[name][0], *args)

    def surfaces(active):
        # Sample below the last file AND below the Start/fixture text. A
        # title can dim correctly while EndOfBuffer still paints a bright slab.
        base, inset, gap = '30;30;46', '21;21;32', '17;17;27'
        def matches():
            row = styled('main:SOURCE', '-N', '-S', '38', '-E', '38')
            colors = re.findall(r'48;2;(\d+;\d+;\d+)m', row)
            return colors == [base if active == 'files' else inset, gap, base if active == 'editor' else inset]
        until(f'Files and editor backgrounds with {active} focused', matches)

    def comparison(name):
        # A patch head lists every comparison; only the one shown is underlined.
        text, on = '', False
        for code, char in re.findall(r'\x1b\[([0-9;:]*)m|([^\x1b])', styled(name)):
            if char:
                text += char if on else ''
                continue
            params = iter(code.split(';'))
            for param in params:
                if param in ('38', '48', '58'):  # A color, whose values are not attributes.
                    for _ in range(1 if next(params) == '5' else 3):
                        next(params)
                elif param == '4':
                    on = True
                elif param in ('', '0', '24'):
                    on = False
        return text

    def until(description, condition, timeout=10):
        end = time.monotonic() + timeout
        while not condition():
            if time.monotonic() > end:
                report = [f'Timed out: {description}']
                if sock.exists():
                    report[0] += f' (focus {focus()})'
                    report += [f'--- {name}\n{screen(name)}' for name in panes()]
                raise AssertionError('\n'.join([*report, '--- terminal output', terminal.tail()]))
            terminal.pump(.07)

    def wait(name, *expected):
        for text in expected:
            until(f'{text!r} in {name}', lambda: text in screen(name))

    def title(expected):
        # The last title sent to the terminal itself, not tmux's opinion of it.
        def last():
            found = re.findall(rb'\x1b\][02];([^\x07\x1b]*)', terminal.output)
            return found[-1].decode() if found else ''
        until(f'window title {expected!r}, not {last()!r}', lambda: last() == expected)

    def go(key, name):
        terminal.press(PREFIX, key)
        until(f'focus on {name}', lambda: focus() == name)

    def move(key, name):
        terminal.press(key)
        until(f'direct focus on {name}', lambda: focus() == name)

    def zoomed():
        return observe('list-clients', '-F', '#{window_zoomed_flag}') == '1'

    def commit_state():
        return run('git', 'rev-parse', 'HEAD'), run('git', 'write-tree')

    run('git', 'init', '-q')
    run('git', 'add', '.')
    run('git', '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
    committed = commit_state()
    run(launcher, '--setup-pi')
    pids, leads = [], []
    try:
        terminal = Terminal(launcher, env, project)
        until('both panes', lambda: sock.exists() and set(panes()) == {'main:SOURCE', 'main:PI'}, 15)
        wait('main:SOURCE', 'Files', 'demo.txt')
        wait('main:PI', 'INSERT', 'Ask pi:main…', 'To pi:main')
        until('attached client', lambda: focus() == 'main:SOURCE')
        if runtime:
            wait('main:SOURCE', 'Recent files')
            surfaces('files')

        # Space sf is the documented entry point with and without the runtime.
        terminal.press(*' sf')
        if runtime:
            wait('main:SOURCE', 'Find Files')
            terminal.press(*'demo')
            wait('main:SOURCE', '› demo', 'third line')
            terminal.press(ENTER)
        else:
            terminal.press(*'/demo.txt', ENTER, ENTER)
        wait('main:SOURCE', 'third line', 'NORMAL')
        title('checkout · main · demo.txt')
        if runtime:
            # The tree is on the left: Ctrl-H reaches it inside Neovim, and Ctrl-L
            # comes back through the source before leaving for Pi.
            wait('main:SOURCE', 'Files')
            for key in (LEFT, LEFT, RIGHT):
                terminal.press(key)
                terminal.pump(.4)
                assert focus() == 'main:SOURCE'
            surfaces('editor')
            move(RIGHT, 'main:PI')
            surfaces('pi')
            move(LEFT, 'main:SOURCE')
            surfaces('editor')
            # A file written by an agent appears without a refresh.
            (project / 'from-agent.txt').write_text('new\n')
            wait('main:SOURCE', 'from-agent.txt')
            (project / 'from-agent.txt').unlink()
            until('tree follows deletion', lambda: 'from-agent.txt' not in screen('main:SOURCE'))
            terminal.press(*' e')
            until('tree closed', lambda: 'Files' not in top('main:SOURCE'))
            print('PASS: file tree beside the source, live updates, Ctrl-HJKL through splits and panes')
        move(RIGHT, 'main:PI')
        terminal.press(*'explain the main change')
        wait('main:PI', 'explain the main change')
        title('checkout · main · Pi')
        # One title row in each pane, level with the other, and a mauve badge only where the keys go.
        def titled(focused):
            def shown():
                return all(name in top(f'main:{role}') and ('48;2;203;166;247' in styled(f'main:{role}', '-S', '0', '-E', '0')) == (role == focused)
                           for role, name in (('SOURCE', 'demo.txt'), ('PI', 'π pi:main')))
            until(f'titles with {focused} focused', shown)
        titled('PI')
        move(LEFT, 'main:SOURCE')
        titled('SOURCE')
        move(RIGHT, 'main:PI')
        print('PASS: attached launch, file opened, Ctrl-L to Pi, draft typed')

        def guide(role):
            before = panes()
            for chord, title, command in [(' ?', b'Source First keys', 'keys'), (' ph', b'Activity history', 'timeline')]:
                terminal.output = b''
                terminal.press(*chord)
                until(command + ' opens', lambda: title in terminal.output)
                if command == 'timeline':
                    terminal.press('/', 'x', 'y', ENTER, 'r')
                    until('filter history', lambda: b'No matching' in terminal.output)
                terminal.press(ESC)
                until(command + ' closes', lambda: subprocess.run(
                    ['pgrep', '-f', re.escape(str(tree / 'source-first/bootstrap.ts')) + ' .* cli --' + command + '$'],
                    stdout=subprocess.DEVNULL).returncode != 0)
                assert focus() == 'main:' + role and panes() == before

        terminal.press(ESC)
        wait('main:PI', 'NORMAL')
        guide('PI')
        terminal.press('A')
        wait('main:PI', 'INSERT', 'explain the main change')
        move(LEFT, 'main:SOURCE')
        guide('SOURCE')
        move(RIGHT, 'main:PI')
        print('PASS: Space ? and Space ph from both panes preserve focus, pane processes and the Pi draft')

        # At an edge, and while zoomed there, the key must not wrap or unzoom.
        for edge, other, name, far in ((RIGHT, LEFT, 'main:PI', 'main:SOURCE'),
                                       (LEFT, RIGHT, 'main:SOURCE', 'main:PI')):
            terminal.press(edge)
            terminal.pump(.2)
            assert focus() == name
            terminal.press(PREFIX, 'm')
            until('zoom', zoomed)
            terminal.press(edge)
            terminal.pump(.2)
            assert focus() == name and zoomed()
            move(other, far)
            assert not zoomed()
        # Backspace still edits, and the prefix forwards the native keys.
        # Pi has no Ctrl-H binding; Neovim deletes with it in Insert mode.
        terminal.press('Z')
        wait('main:PI', 'explain the main changeZ')
        terminal.press(BACKSPACE)
        until('character deleted', lambda: 'changeZ' not in screen('main:PI'))
        move(LEFT, 'main:SOURCE')
        terminal.press('A')
        for key in (BACKSPACE, (PREFIX, LEFT)):
            terminal.press('Z')
            wait('main:SOURCE', 'first lineZ')
            terminal.press(*key)
            until('character deleted', lambda: 'lineZ' not in screen('main:SOURCE'))
        terminal.press(ESC)
        wait('main:SOURCE', 'NORMAL')
        terminal.press('u')
        until('buffer clean', lambda: 'unsaved' not in top('main:SOURCE'))
        move(RIGHT, 'main:PI')
        terminal.press(PREFIX, RIGHT)
        wait('main:PI', 'Model Name:')
        terminal.press(ESC)
        until('model picker closed', lambda: 'Model Name:' not in screen('main:PI'))
        wait('main:PI', 'explain the main change')
        assert focus() == 'main:PI'
        # Scrollback has its own key table on each side.
        terminal.press(PREFIX, '[')
        move(LEFT, 'main:SOURCE')
        terminal.press(PREFIX, '[')
        move(RIGHT, 'main:PI')
        terminal.press('q')
        move(LEFT, 'main:SOURCE')
        terminal.press('q')
        move(RIGHT, 'main:PI')
        print('PASS: edges and zoom hold, native Ctrl-H/L and Backspace still work, focus from scrollback')

        demo.write_text(BASE + 'agent line\n')
        wait('main:SOURCE', 'agent line', '1 file uncommitted')
        # Repeated edits must keep arriving without a key press in Neovim.
        for number in range(2):
            demo.write_text(BASE + f'agent edit {number}\n')
            wait('main:SOURCE', f'agent edit {number}')
        demo.write_text(BASE + 'agent line\n')
        wait('main:SOURCE', 'agent line')
        assert focus() == 'main:PI' and 'unsaved' not in top('main:SOURCE')
        move(LEFT, 'main:SOURCE')
        terminal.press(*'GA + unsaved', ESC)
        wait('main:SOURCE', 'agent line + unsaved', 'NORMAL')
        until('unsaved mark in the file title', lambda: 'unsaved' in top('main:SOURCE'))
        title('checkout · main · demo.txt ●')
        move(RIGHT, 'main:PI')
        external = BASE + 'agent rewrite\n'
        demo.write_text(external)
        wait('main:SOURCE', 'DISK CHANGED')
        assert focus() == 'main:PI' and 'agent line + unsaved' in screen('main:SOURCE')
        assert 'explain the main change' in screen('main:PI')
        print('PASS: clean buffer refreshed and dirty buffer flagged while Pi kept focus')

        move(LEFT, 'main:SOURCE')
        terminal.press(*' ww')
        wait('main:SOURCE', 'Disk changed. Compare')
        assert demo.read_text() == external
        terminal.press(*' gd')
        wait('main:SOURCE', 'M  demo.txt:4', '●', 'unsaved edits, which are not compared', '4 + agent rewrite')
        terminal.press('v')
        wait('main:SOURCE', 'Unsaved draft excluded', '+agent rewrite')
        until('HEAD → disk is current', lambda: 'HEAD → disk' in comparison('main:SOURCE'))
        assert 'Disk → draft' not in comparison('main:SOURCE')
        terminal.press('b')
        wait('main:SOURCE', '-agent rewrite', '+agent line + unsaved')
        until('Disk → draft is current', lambda: 'Disk → draft' in comparison('main:SOURCE'))
        assert 'HEAD → disk' not in comparison('main:SOURCE')
        terminal.press('q')
        wait('main:SOURCE', 'M  demo.txt:4', '●', 'unsaved edits, which are not compared', '4 + agent rewrite')
        terminal.press('q')
        until('drawer closed', lambda: 'unsaved edits, which are not compared' not in screen('main:SOURCE'))
        assert demo.read_text() == external
        print('PASS: guarded write refused, both sides of the conflict reviewed')

        terminal.press(*'GVk pa')
        wait('main:PI', 'CODE  demo.txt:3–4 (unsaved)', '1 staged · F6', 'explain the main change')
        wait('main:SOURCE', 'V-LINE', 'Staged 1')
        assert focus() == 'main:SOURCE' and demo.read_text() == external
        terminal.press(ESC)
        wait('main:SOURCE', 'NORMAL')
        terminal.press(*' pi')
        until('Space pi focus', lambda: focus() == 'main:PI')
        terminal.press(SHIFT_ENTER)
        preview = ('Send → pi:main', 'explain the main change', 'third line', 'agent line + unsaved')
        wait('main:PI', *preview)
        terminal.press(ENTER, ENTER)
        terminal.pump(.3)
        assert all(text in screen('main:PI') for text in preview)
        terminal.press(ESC)

        def main_kept():
            # Back in the prompt, not left in the preview.
            wait('main:PI', 'Shift-Enter preview', 'To pi:main', 'CODE  demo.txt:3–4 (unsaved)', '1 staged · F6', 'explain the main change')
            assert 'Send → pi:main' not in screen('main:PI') and 'Esc edit' not in screen('main:PI')
            wait('main:SOURCE', 'agent line + unsaved', 'DISK CHANGED')
            assert demo.read_text() == external

        main_kept()
        print('PASS: unsaved selection staged beside the draft, preview ignored Enter and cancelled')

        mark = len(terminal.output)
        terminal.press(PREFIX, 't')
        until('task prompt', lambda: b'without uncommitted changes' in terminal.output[mark:])
        terminal.press(*'retry', ENTER)
        until('task window', lambda: focus() == 'retry:SOURCE', 15)
        wait('retry:PI', 'To pi:retry')
        wait('retry:SOURCE', 'Files', 'demo.txt')
        terminal.press(*':e demo.txt', ENTER)
        wait('retry:SOURCE', 'third line')
        if runtime:
            terminal.press(*' e')
            until('tree closed', lambda: 'Files' not in top('retry:SOURCE'))
        assert 'agent' not in screen('retry:SOURCE')
        move(RIGHT, 'retry:PI')
        terminal.press(*'separate retry draft')
        wait('retry:PI', 'separate retry draft')
        assert 'staged ·' not in screen('retry:PI') and 'explain the main' not in screen('retry:PI')
        title('checkout · retry · Pi')
        go('a', 'main:PI')
        title('checkout · main · Pi')
        main_kept()
        go('a', 'retry:PI')
        wait('retry:PI', 'separate retry draft')
        go('a', 'main:PI')
        print('PASS: Ctrl-S t created an isolated task, both drafts restored when switching')

        before = panes()
        terminal.press(PREFIX, 'd')
        assert terminal.exit_status() == 0
        assert focus() == '' and panes() == before
        terminal.close()
        [worktree] = (tmp / 'state/source-first/worktrees').glob('*/retry')
        (worktree / 'demo.txt').write_text(BASE + 'changed while detached\n')
        terminal = Terminal(launcher, env, project)
        until('resumed client', lambda: focus() == 'main:PI')
        assert panes() == before
        main_kept()
        terminal.press(SHIFT_ENTER)
        wait('main:PI', *preview)
        terminal.press(ESC)
        main_kept()
        go('a', 'retry:PI')
        wait('retry:PI', 'separate retry draft')
        wait('retry:SOURCE', 'changed while detached')
        go('a', 'main:PI')
        terminal.press(F6)
        wait('main:PI', 'd remove')
        terminal.press('d')
        until('context removed', lambda: 'demo.txt:3–4' not in screen('main:PI'))
        wait('main:PI', 'explain the main change')
        print('PASS: detach and resume kept processes, focus, drafts, context and unsaved edits')

        # Close Pi for good, then bring it back beside the same unsaved editor.
        [history] = (tmp / 'state/source-first/pi').glob('checkout-*[0-9a-f]')
        stamp = '2026-01-01T00:00:00.000Z'
        entries = [
            dict(type='session', version=3, id='01900000-0000-7000-8000-000000000001', timestamp=stamp,
                 cwd=str(project)),
            dict(type='message', id='aaaaaaaa', parentId=None, timestamp=stamp, message=dict(
                role='assistant', content=[dict(type='text', text='SAVED_ANSWER')], api='openai-completions',
                provider='loopback', model='no-send-fixture', stopReason='stop', timestamp=0,
                usage=dict(input=0, output=0, cacheRead=0, cacheWrite=0, totalTokens=0,
                           cost=dict(input=0, output=0, cacheRead=0, cacheWrite=0, total=0))))]
        (history / 'saved.jsonl').write_text(''.join(json.dumps(entry) + '\n' for entry in entries))
        editor = panes()['main:SOURCE']
        terminal.press(PREFIX, 'x', 'y')
        until('Pi closed', lambda: 'main:PI' not in panes() and focus() == 'main:SOURCE')
        terminal.press(*' pi')
        wait('main:SOURCE', 'Ctrl-S | then p reopens it')
        mark = len(terminal.output)
        terminal.press(PREFIX, '|')
        until('menu', lambda: b'Open right' in terminal.output[mark:])
        terminal.press('p')
        until('Pi reopened', lambda: focus() == 'main:PI', 15)
        wait('main:PI', 'SAVED_ANSWER', 'To pi:main')
        terminal.press(*'after reopening')
        wait('main:PI', 'after reopening')
        move(LEFT, 'main:SOURCE')
        assert panes()['main:SOURCE'] == editor and 'agent line + unsaved' in screen('main:SOURCE')
        terminal.press(*' pb')
        wait('main:PI', 'PATH  demo.txt (disk only; buffer modified)', '1 staged · F6', 'after reopening')
        assert focus() == 'main:SOURCE'
        print('PASS: closed Pi reopened from the menu with its conversation, still paired with the unsaved editor')

        assert not select.select([provider], [], [], 0)[0], 'Pi contacted the model endpoint'
        for log in (tmp / 'state/source-first/pi').rglob('*.jsonl'):
            assert '"role":"user"' not in log.read_text(), log
        assert commit_state() == committed and demo.read_text() == external
        print('PASS: no provider connection, submitted message, index change or source write')
    finally:
        if terminal:
            terminal.close()
        if sock.exists():
            # Only this test's server. Let shutdown hooks finish before removing XDG roots.
            pids = [int(pid) for _, pid in panes().values()]
            leads = observe('list-panes', '-a', '-F', '#{@sf-context}').split()
            subprocess.run(['tmux', '-S', sock, 'kill-server'], env=env, check=False)
            end = time.monotonic() + 5
            while (pids := [pid for pid in pids if alive(pid)]) and time.monotonic() < end:
                time.sleep(.05)
        provider.close()
    assert not pids, f'still running after shutdown: {pids}'
    assert not any(Path('/tmp/sf-ctx-' + token[-6:]).exists() for token in leads), leads


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def snapshot(tree):
    """Copy the profile: launches refuse an adapter that is edited after setup."""
    shutil.copytree(ROOT / 'source-first', tree / 'source-first', ignore=shutil.ignore_patterns('__pycache__', 'node_modules'))
    (tree / LAUNCHER).parent.mkdir(parents=True)
    shutil.copy2(ROOT / LAUNCHER, tree / LAUNCHER)


def installed_runtime(tree):
    data = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
    lock = (tree / 'source-first/nvim/editor-lock.json').read_bytes()
    path = data / 'nvim-source-first' / ('runtime-' + hashlib.sha256(lock).hexdigest()[:12])
    return path.resolve() if (path / 'manifest.json').is_file() else None


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    # A short path keeps the tmux and Neovim sockets under Darwin's limit.
    with tempfile.TemporaryDirectory(prefix='sf-e2e.', dir='/tmp') as temp:
        base = Path(temp).resolve()
        snapshot(base / 'tree')
        found = installed_runtime(base / 'tree')
        for name, runtime in [('bare', None), ('full', found)]:
            if name == 'full' and not found:
                print('SKIP: installed-runtime pass; run source-first --setup-editor to include it')
                continue
            print('Editor runtime:', runtime or 'absent', flush=True)
            (base / name).mkdir()
            exercise(base / name, base / 'tree', runtime)
