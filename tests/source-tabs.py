"""Live Pi tabs: one editor, independent drafts and a turn completed off-screen."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('e2e', ROOT / 'tests/source-e2e.py')
e2e = importlib.util.module_from_spec(spec)
spec.loader.exec_module(e2e)


class Provider(BaseHTTPRequestHandler):
    started, release = threading.Event(), threading.Event()
    requests = []

    def log_message(self, *_):
        pass

    def do_POST(self):
        self.requests.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        self.started.set()
        self.release.wait(35)
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        for delta, finish in [(dict(role='assistant', content='Completed in the background.'), None), ({}, 'stop')]:
            body = dict(id='sf', model='no-send-fixture', object='chat.completion.chunk',
                        choices=[dict(index=0, delta=delta, finish_reason=finish)])
            self.wfile.write(f'data: {json.dumps(body)}\n\n'.encode())
        self.wfile.write(b'data: [DONE]\n\n')


def exercise(tmp, port):
    launcher = ROOT / e2e.LAUNCHER
    env = e2e.environment(tmp, launcher, port)
    models = tmp / 'agent/models.json'
    config = json.loads(models.read_text())
    config['providers']['loopback']['models'].append(dict(id='second-model', reasoning=True))
    models.write_text(json.dumps(config))
    project = tmp / 'checkout'
    project.mkdir()
    (project / 'demo.txt').write_text('visible source\n')
    sock = tmp / 'state/source-first/tmux.sock'

    def run(*args):
        return subprocess.check_output(list(map(str, args)), cwd=project, env=env, text=True, stdin=subprocess.DEVNULL).rstrip()

    def mx(*args):
        return run('tmux', '-S', sock, *args)

    def panes():
        pairs = mx('list-panes', '-t', window, '-F', '#{@sf-role} #{pane_id}').splitlines()
        assert len(pairs) == 2, pairs
        return dict(row.split() for row in pairs)

    def screen(pane):
        return mx('capture-pane', '-pt', pane)

    def until(what, predicate, timeout=20):
        end = time.monotonic() + timeout
        while not predicate():
            if time.monotonic() > end:
                all_panes = mx('list-panes', '-a', '-F', '#{session_name} #{pane_id} #{pane_dead} #{@sf-role}')
                raise AssertionError(f'{what}\n{all_panes}\n{screen(source)}\n{screen(panes()["PI"])}')
            time.sleep(.09)

    def wait(*words):
        until(words, lambda: all(word in screen(panes()['PI']) for word in words))

    def keys(pane, *seq):
        for key in seq:
            mx('send-keys', '-t', pane, key)
            time.sleep(.12)

    def chord(pane, key):
        keys(pane, 'Space', 't', key)

    run('git', 'init', '-q', '-b', 'demo-branch')
    run('git', 'add', '.')
    run('git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base')
    run(launcher, '--setup-pi')
    try:
        run(launcher, '--detach', project)
        window = mx('display-message', '-p', '#{window_id}')
        mx('resize-window', '-t', window, '-x', 240, '-y', 56)
        source, first = panes()['SOURCE'], panes()['PI']
        wait('To pi:main', 'demo-branch')
        keys(source, ':edit', 'Space', 'demo.txt', 'Enter')
        until('open file', lambda: 'visible source' in screen(source))
        keys(source, 'Space', 'p', 'a')
        wait('1 staged')
        mx('select-pane', '-t', first)
        mx('send-keys', '-t', first, '-l', 'private first draft')
        keys(first, 'Escape')
        wait('NORMAL', 'private first draft')
        geometry = '#{pane_pid}:#{pane_width}:#{pane_height}:#{pane_left}'
        original = mx('display-message', '-pt', source, geometry)
        chord(first, 'o')
        until('new live tab', lambda: panes()['PI'] != first)
        second = panes()['PI']
        wait('INSERT', 'demo-branch', 'To pi:')
        assert 'private first draft' not in screen(second) and '1 staged' not in screen(second)
        assert 'To pi:main ' not in screen(second) and 'Ask pi:main…' not in screen(second)
        assert panes()['SOURCE'] == source and mx('display-message', '-pt', source, geometry) == original
        wait('To pi:chat-2')
        keys(second, 'C-p')
        wait('second-model')
        print('PASS: new tab with a separate prompt and model, editor and layout unchanged')
        mx('send-keys', '-t', second, '-l', 'run while away')
        keys(second, 'C-y')
        until('request reached loopback', Provider.started.is_set)
        keys(second, 'Escape')
        chord(second, 'p')
        until('previous tab', lambda: panes()['PI'] == first)
        wait('private first draft', '1 staged', 'working', 'no-send-fixture')
        assert 'second-model' not in screen(first)
        until('task still working while the active tab is idle', lambda:
              mx('display-message', '-pt', first, '#{@sf-state}:#{E:@sf-task-state}') == 'idle:working')
        # The fleet still identifies the visible lead, but its row must also
        # report the parked writer. A parking session isn't another task.
        fleet = subprocess.run([launcher, '--fleet'], cwd=project, env=env, text=True, capture_output=True, check=True)
        rows = fleet.stdout.splitlines()[1:]
        assert len(rows) == 1 and rows[0].startswith('idle') and 'parked tab working' in rows[0], fleet
        assert not fleet.stderr, fleet
        assert 'private first draft' not in json.dumps(Provider.requests) and 'visible source' not in json.dumps(Provider.requests)
        Provider.release.set()
        until('background reply', lambda: 'Completed in the background.' in screen(second))
        assert 'Completed in the background.' not in screen(first)
        print('PASS: background turn completes without switching or sending the other tab’s draft')
        chord(first, 'n')
        until('next tab', lambda: panes()['PI'] == second)
        wait('Completed in the background.', 'NORMAL', 'second-model')
        mx('resize-window', '-t', window, '-x', 120, '-y', 34)
        wait('1 hidden', '1 draft', '2 tabs', 'demo-branch')
        mx('resize-window', '-t', window, '-x', 240, '-y', 56)
        wait('1 main', '2 chat-2')
        # This detached window doesn't poll the drawer. Rename between its
        # snapshot and confirmation; neither the task nor the session changed.
        session = mx('display-message', '-pt', second, '#{@sf-tab-conversation}')[-8:]
        assert len(session) == 8
        target = f' · task main · session {session}'
        mx('select-pane', '-t', source)
        keys(source, 'Space', 'p', 't')
        until('original lead in Agents', lambda: 'Conversation pi:chat-2' + target in screen(source))
        mx('select-pane', '-t', second)
        chord(second, 'e')
        wait('Rename tab')
        keys(second, 't', 'e', 's', 't', 's', 'Enter')
        wait('To pi:tests', 'Completed in the background.')
        mx('select-pane', '-t', source)
        keys(source, 'T')
        until('original confirmation', lambda: 'Take over pi:chat-2' in screen(source))
        keys(source, 'y')
        until('stale hold refused', lambda: 'Lead changed' in screen(source))
        assert 'Lead tools held' not in screen(second)
        keys(source, 'r')
        until('renamed lead in Agents', lambda: 'Conversation pi:tests' + target in screen(source) and 'T take over' in screen(source))
        keys(source, 'T')
        until('takeover names the chat', lambda: 'Take over pi:tests' in screen(source))
        keys(source, 'Escape', 'q')
        assert 'Lead tools held' not in screen(second)
        print('PASS: fleet reports parked work; takeover refuses a stale name and refreshes to the visible tab')
        keys(source, 'Space', 'p', 'a')
        wait('1 staged')
        mx('select-pane', '-t', second)
        chord(second, '1')
        until('numbered tab', lambda: panes()['PI'] == first)
        wait('private first draft', '1 staged')
        assert '2 staged' not in screen(first)
        run('git', 'switch', '-qc', 'changed-branch')
        wait('changed-branch')
        chord(first, '2')
        until('second by number', lambda: panes()['PI'] == second)
        wait('changed-branch')
        print('PASS: editor stages to the visible tab only; branch updates across switches')
        chord(second, 'x')
        wait('Close pi:tests?', 'staged')
        keys(second, 'Escape')
        wait('To pi:', '1 staged')
        assert panes()['PI'] == second
        chord(second, 'x')
        wait('Close', 'staged')
        keys(second, 'y')
        until('only original tab remains', lambda: panes()['PI'] == first and
              mx('list-panes', '-a', '-F', '#{@sf-role}').splitlines().count('PI') == 1)
        wait('private first draft', '1 staged')
        assert len(Provider.requests) == 1
        assert '__sf_tabs_' not in mx('list-sessions', '-F', '#{session_name}')
        print('PASS: rename, cancel and confirm close only the selected tab; first draft, attachments and editor survive')
        chord(first, 'r')
        wait('Resume chat', 'Enter open')
        until('saved conversation', lambda: 'Reading saved chats' not in screen(first) and
              'No other saved' not in screen(first))
        keys(first, 'Enter')
        until('resumed tab', lambda: panes()['PI'] != first)
        resumed = panes()['PI']
        wait('Completed in the background.', 'To pi:resumed-', 'INSERT')
        assert 'private first draft' not in screen(resumed)
        keys(resumed, 'C-d')
        until('native quit promoted the original tab', lambda: panes()['PI'] == first and
              '__sf_tabs_' not in mx('list-sessions', '-F', '#{session_name}'))
        wait('private first draft', '1 staged', 'To pi:main')
        assert len(Provider.requests) == 1
        print('PASS: resume saved conversation and quit natively without orphaning the first tab')

        # A choice belongs to the conversation that listed it, even when another
        # one has the same model. Tabs swap panes; /new keeps the pane and process.
        def running(pane):
            return next((' '.join(row.split()) for row in reversed(screen(pane).splitlines())
                         if 'no-send-fixture' in row or 'second-model' in row), '')

        def on(pane, text):
            until(f'{pane} is not on {text}', lambda: text in running(pane))

        def menu(key, title):
            keys(source, 'Escape', 'Space', 'p', key)
            until(title, lambda: title in screen(source) and '· current' in screen(source))

        def choose(text):
            row = next(row for row in screen(source).splitlines() if text in row and row.strip()[:1].isdigit())
            keys(source, row.split(':')[0].strip(), 'Enter')

        def refused(what):
            until(what, lambda: 'conversation changed' in ' '.join(screen(source).split()))
            keys(source, 'Enter', 'Escape', ':mess', 'Space', 'clear', 'Enter', 'C-l')
            until('refusal cleared', lambda: 'conversation changed' not in ' '.join(screen(source).split()))

        chord(first, 'o')
        until('another live tab', lambda: panes()['PI'] != first)
        other = panes()['PI']
        wait('INSERT', 'To pi:chat-')
        keys(other, 'Escape')
        menu('m', 'Model for this conversation')
        choose('second-model')
        on(other, 'second-model')
        menu('e', 'Effort for second-model')
        choose(': high')
        on(other, 'second-model · high')
        assert 'no-send-fixture' in running(first), running(first)

        menu('m', 'Model for this conversation')
        chord(other, '1')
        until('first tab', lambda: panes()['PI'] == first)
        choose('second-model')
        refused('model chosen for another tab')
        assert 'no-send-fixture' in running(first), running(first)
        menu('m', 'Model for this conversation')
        choose('second-model')
        on(first, 'second-model')
        menu('e', 'Effort for second-model')
        choose(': low')
        on(first, 'second-model · low')

        menu('e', 'Effort for second-model')
        chord(first, '2')
        until('other tab', lambda: panes()['PI'] == other)
        choose(': minimal')
        refused('effort chosen for another tab')
        assert 'second-model · high' in running(other) and 'second-model · low' in running(first)

        for key, title, choice in (('m', 'Model for this conversation', 'second-model'),
                                   ('e', 'Effort for second-model', ': minimal')):
            if 'second-model' not in running(other):
                menu('m', 'Model for this conversation')
                choose('second-model')
                on(other, 'second-model')
            pid, endpoint = mx('display-message', '-pt', other, '#{pane_pid} #{@sf-context}').split()
            menu(key, title)
            keys(other, 'i')
            mx('send-keys', '-t', other, '-l', '/new')
            keys(other, 'C-y')
            until('new session endpoint', lambda: mx('display-message', '-pt', other, '#{@sf-context}') not in ('', endpoint))
            assert mx('display-message', '-pt', other, '#{pane_pid}') == pid and panes()['PI'] == other
            # A new session starts on Pi's default model.
            on(other, 'no-send-fixture')
            choose(choice)
            refused('choice made before /new')
            assert 'no-send-fixture' in running(other), running(other)
            keys(other, 'Escape')

        # An editor still running the previous version cannot say which list it used.
        server = mx('display-message', '-pt', source, '#{@sf-server}')
        run('nvim', '--server', server, '--remote-expr', "luaeval('SourceFirstPi.send({ kind = \"model\", "
            "provider = \"loopback\", id = \"second-model\" })')")
        until('older editor refused', lambda: 'restart Neovim' in screen(source))
        assert 'no-send-fixture' in running(other) and 'second-model · low' in running(first)
        assert len(Provider.requests) == 1 and 'private first draft' in screen(first)
        print('PASS: Space pm and pe change only the conversation that listed them; tab and session changes refused')
    finally:
        Provider.release.set()
        # Wait for Pi's socket cleanup and compile-cache flush before removing its XDG tree.
        processes = subprocess.run(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{pane_pid}'],
                                   env=env, capture_output=True, text=True)
        pids = [int(pid) for pid in processes.stdout.split() if pid.isdigit()]
        subprocess.run(['tmux', '-S', sock, 'kill-server'], env=env, capture_output=True)
        end = time.monotonic() + 5
        while any(e2e.alive(pid) for pid in pids) and time.monotonic() < end:
            time.sleep(.05)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='sf-tabs.', dir='/tmp') as temp, ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            exercise(Path(temp).resolve(), server.server_port)
        finally:
            server.shutdown()
