"""Real Pi in a private tmux server, with only a synthetic loopback model."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time

launcher = Path(__file__).resolve().parents[1] / 'scripts/.local/bin/source-first'
requests = []
messages = []
stopped = threading.Event()
release = threading.Event()


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        requests.append(payload['messages'][-1]['role'])
        messages.append(payload['messages'][-1]['content'])
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def chunk(delta, finish=None):
            body = dict(id='sf', object='chat.completion.chunk', model=payload['model'],
                        choices=[dict(index=0, delta=delta, finish_reason=finish)])
            self.wfile.write(f'data: {json.dumps(body)}\n\n'.encode())

        try:
            chunk(dict(role='assistant'))
            if len(requests) == 1:
                call = dict(index=0, id='sf_1', type='function',
                            function=dict(name='read', arguments='{"path":"demo.txt"}'))
                chunk(dict(tool_calls=[call]))
                chunk({}, 'tool_calls')
            else:
                chunk(dict(content='LOOPBACK_WORKING'))
                while not release.wait(.1):
                    self.wfile.write(b': ping\n\n')
                chunk({}, 'stop')
            self.wfile.write(b'data: [DONE]\n\n')
        except (BrokenPipeError, ConnectionResetError):
            stopped.set()


def exercise(tmp, port):
    agent, project = tmp / 'agent', tmp / 'project'
    project.mkdir()
    (project / 'demo.txt').write_text('local-fixture\n')
    (project / 'sample.txt').write_text('zero\n\tone ```\nlast line\n')
    (tmp / 'outside').write_text('never staged\n')
    (project / 'link').symlink_to(tmp / 'outside')
    (agent / 'extensions').mkdir(parents=True)
    (agent / 'extensions/wait.ts').write_text("""
export default function(pi) {
  // Pi's shortcut UI bypasses the extension runner's ui_prompt_* events.
  // Use a running tool's context, as an interactive agent tool would.
  let ui;
  pi.on("tool_execution_start", (_, ctx) => { ui = ctx.ui; });
  pi.registerShortcut("ctrl+alt+w", { handler: async ctx => {
    const answer = await ui.select("Test question", ["Yes", "No"]);
    ctx.ui.notify(answer || "Dismissed question", "info");
  }});
}
""")
    provider = dict(baseUrl=f'http://127.0.0.1:{port}/v1', api='openai-completions',
                    apiKey='mock', models=[dict(id=name, reasoning=True) for name in ('fixture-a', 'fixture-b')])
    (agent / 'models.json').write_text(json.dumps(dict(providers=dict(loopback=provider))))
    (agent / 'settings.json').write_text(json.dumps(dict(defaultProvider='loopback',
                                                        defaultModel='fixture-a', defaultThinkingLevel='low')))
    bindings = agent / 'keybindings.json'
    bindings.write_text('{"app.interrupt": "escape"}\n')
    env = {k: os.environ[k] for k in ('PATH', 'HOME', 'LANG', 'SHELL', 'TMPDIR') if k in os.environ}
    env.update(XDG_STATE_HOME=str(tmp / 'state'), XDG_DATA_HOME=str(tmp / 'data'),
               XDG_CACHE_HOME=str(tmp / 'cache'), XDG_CONFIG_HOME=str(tmp / 'config'),
               PI_CODING_AGENT_DIR=str(agent), PI_OFFLINE='1', npm_config_offline='true')
    sock = tmp / 'state/source-first/tmux.sock'

    def mx(*args):
        return subprocess.check_output(['tmux', '-S', str(sock), *args], env=env, text=True).rstrip()

    def screen(target=None):
        return mx('capture-pane', '-pt', target or pane)

    def wait(expected, timeout=8, target=None):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if expected in screen(target):
                return
            time.sleep(.07)
        raise AssertionError(f'Missing: {expected}\n{screen(target)}\nRequests: {requests}')

    def keys(*data):
        mx('send-keys', '-t', pane, *data)
        time.sleep(.13)

    def draft(text):
        keys('-l', text)
        wait(text)

    def nvim(*seq):
        mx('send-keys', '-t', source, *seq)
        time.sleep(.18)

    def state(expected):
        end = time.monotonic() + 4
        while time.monotonic() < end:
            actual = mx('display-message', '-pt', pane, '#{@sf-state}')
            if actual == expected:
                break
            time.sleep(.06)
        assert actual == expected, (actual, expected, screen())
        if expected != 'idle':
            label = 'needs you' if expected == 'waiting' else expected
            assert label in mx('display-message', '-pt', source, '#{T:window-status-current-format}')

    def confirm(text, label):
        draft(text)
        keys('S-Enter')
        wait('Review · ' + label)
        keys('C-y')

    try:
        for arg in (['--setup-pi'], ['--detach', project]):
            subprocess.run([launcher, *arg], env=env, check=True)
        source, pane = mx('list-panes', '-a', '-F', '#{pane_id}').splitlines()
        wait('⇧Enter review')
        wait('fixture-a')
        state('idle')
        def heading():
            return mx('display-message', '-pt', pane, '#{T:pane-border-format}')
        assert 'π main' in heading() and 'fixture-a' in heading() and '#[fg=#f9e2af]low' in heading(), heading()
        wait('• low')
        draft('Check this draft')
        keys('Escape')
        keys('0', 'c', 'i', 'w')
        draft('Review')
        keys('Escape')
        wait('Review this draft')
        keys('v', 'w')
        wait(' VISUAL')
        keys('Escape')
        keys('Enter', 'Enter')
        wait('Review · Send')
        mx('set-buffer', 'pasted\x19\r')
        mx('paste-buffer', '-p', '-t', pane)
        time.sleep(.15)
        wait('Review · Send')
        keys('Escape')
        wait(' NORMAL')
        keys('C-M-t')
        wait('Tools ·')
        keys('Enter')
        wait('Observed since load')
        keys('Escape')
        wait('Review this draft')
        keys('C-l')
        wait('fixture-b')
        keys('Escape')
        wait('Review this draft')
        keys('i')
        keys('BTab')
        wait('• medium')
        assert '#[fg=#f9e2af]medium' in heading(), heading()
        keys('C-c')
        draft('/relo')
        wait('Reload keybindings')
        keys('Escape')
        wait(' INSERT')
        assert '→ reload' not in screen()
        keys('Escape')
        keys('d', 'd', 'i')
        mx('set-buffer', 'first\nsecond\n')
        mx('paste-buffer', '-p', '-t', pane)
        wait('second')
        keys('Enter')
        draft('third')
        keys('S-Enter')
        wait('Review · Send')
        keys('Escape')
        wait('third')
        assert not requests
        print('PASS: Vim edits, menus, model, effort, autocomplete, multiline paste, cancel')
        keys('C-c')
        confirm('/reload', 'Slash input')
        wait('Reloaded keybindings')
        wait('ctrl+q/f8 interrupt')
        wait(' INSERT')
        confirm('!!sleep 15', 'Shell')
        wait('$ sleep 15')
        keys('Escape')
        keys('Escape')
        assert '(cancelled)' not in screen()
        keys('F8')
        wait('(cancelled)')
        wait(' NORMAL')
        assert not requests
        print('PASS: reload, shell confirmation, double Escape, F8')
        keys('i')
        nvim(':e link', 'Enter')
        nvim('Space', 'p', 'a')
        wait('outside this checkout', target=source)
        nvim(':e sample.txt', 'Enter')
        nvim('G', 'A', ' edited', 'Escape')
        nvim('V', 'k', 'Space', 'p', 'a')
        wait('1 staged · sample.txt:2–3 (unsaved)')
        wait('V-LINE', target=source)
        nvim('Space', 'p', 'a')
        wait('Already staged', target=source)
        nvim('Escape', 'Space', 'p', 'b')
        wait('2 staged')
        nvim('Space', 'p', 'l')
        wait('3 staged')
        assert mx('display-message', '-pt', source, '#{pane_active}') == '1'
        nvim('Space', 'p', 'i')
        assert mx('display-message', '-pt', pane, '#{pane_active}') == '1'
        keys('F6')
        wait('d remove')
        keys('d', 'Escape')
        wait('2 staged')
        draft('!!echo forbidden')
        keys('S-Enter')
        wait('Remove staged context')
        assert 'Review · Shell' not in screen()
        keys('C-c')
        draft('/reload')
        keys('M-Enter')
        assert 'Review ·' not in screen() and '2 staged' in screen()
        keys('Escape')
        keys('Escape')
        keys('d', 'd', 'i')
        draft('exercise local read')
        keys('S-Enter')
        wait('Review · Send')
        wait('last line edited')
        wait('Reference: sample.txt')
        nvim('Space', 'p', 'a')
        wait('Close the Pi menu or review', target=source)
        assert not requests
        keys('Escape')
        wait('2 staged')
        assert 'edited' not in (project / 'sample.txt').read_text()
        keys('S-Enter')
        wait('Review · Send')
        keys('C-y')
        wait('LOOPBACK_WORKING')
        state('working')
        assert requests == ['user', 'tool'], requests
        text = messages[0]
        if isinstance(text, list):
            text = ''.join(p.get('text', '') for p in text)
        assert 'exercise local read' in text and text.count('Snapshot: sample.txt:2–3') == 1, text
        assert '\n\tone ```\nlast line edited\n````' in text, repr(text)
        assert 'Reference: sample.txt (disk only; buffer modified)' in text
        assert 'never staged' not in text and 'F6 ·' not in screen()
        print('PASS: staged Visual snapshot, references, duplicate, removal, focus, exact confirmed payload')
        keys('C-o')
        wait('local-fixture')
        keys('C-M-w')
        wait('Test question')
        state('waiting')
        nvim('Space', 'p', 'b')
        wait('Close the Pi menu or review', target=source)
        keys('Escape')
        wait('Dismissed question')
        state('working')
        keys('C-M-t')
        wait('1 call, 0 errors')
        keys('Escape')
        draft('saved follow-up')
        nvim('Space', 'p', 'l')
        wait('1 staged · sample.txt:2')
        keys('M-Enter')
        wait('Review · Follow-up')
        keys('C-y')
        wait('saved follow-up')
        assert 'Review ·' not in screen() and 'Follow-up' in screen(), screen()
        keys('Escape')
        keys('Escape')
        time.sleep(.4)
        assert not stopped.is_set() and len(requests) == 2, screen()
        keys('i')
        draft('unfinished steering')
        keys('S-Enter')
        wait('Review · Steer')
        keys('C-q')
        assert stopped.wait(4), screen()
        state('stopped')
        wait('saved follow-up')
        wait('unfinished steering')
        wait('Reference: sample.txt:2')
        assert 'Review ·' not in screen() and 'F6 ·' not in screen(), screen()
        assert bindings.read_text() == '{"app.interrupt": "escape"}\n'
        print('PASS: tool execution, dialog dismissal, follow-up queue, Ctrl-Q abort, draft recovery')
        keys('C-c')
        confirm('stream again', 'Send')
        wait('Working')
        draft('must not become a new prompt')
        keys('S-Enter')
        wait('Review · Steer')
        release.set()
        time.sleep(.7)
        keys('C-y')
        wait('run state changed.')
        state('done')
        wait('must not become a new prompt')
        assert len(requests) == 3, requests
        print('PASS: stale steering confirmation refused after stream ended')

        # A pre-existing prompt editor must not silently restore Enter-to-send.
        (agent / 'extensions/other.ts').write_text("""
import { CustomEditor } from "@earendil-works/pi-coding-agent";
export default function(pi) {
  pi.on("session_start", async (_, ctx) => {
    await new Promise(resolve => setTimeout(resolve, 150));
    ctx.ui.setEditorComponent((...args) => new CustomEditor(...args));
    ctx.ui.setStatus("conflict", "Replacement ready");
  });
}
""")
        keys('C-c')
        confirm('/reload', 'Slash input')
        wait('Replacement ready')
        keys('-l', 'must not send')
        keys('Enter')
        wait('Another extension replaced')
        assert len(requests) == 3 and 'must not send' not in screen()

        # Refuse a stale adapter before any new session or worktree is created.
        for adapter in (tmp / 'data/source-first').glob('pi-vim-*/profile-*/profile.ts'):
            adapter.unlink()
        other = tmp / 'other'
        other.mkdir()
        attempt = subprocess.run([launcher, '--detach', other], env=env, text=True, capture_output=True)
        assert attempt.returncode and '--setup-pi' in attempt.stderr, attempt
        subprocess.run([launcher, '--detach', other], env=dict(env, SOURCE_FIRST_NATIVE_PI='1'), check=True)
        commands = mx('list-panes', '-a', '-F', '#{pane_start_command}').splitlines()
        assert len(commands) == 4 and sum('--extension' in s for s in commands) == 1
        print('PASS: conflicting editor blocked, stale install refused, explicit native fallback')
    finally:
        release.set()
        if sock.exists():
            # Wait for netrw history and shutdown hooks before deleting XDG roots.
            pids = mx('list-panes', '-a', '-F', '#{pane_pid}').splitlines()
            subprocess.run(['tmux', '-S', sock, 'kill-server'], env=env, check=False)
            end = time.monotonic() + 3
            for pid in pids:
                while time.monotonic() < end:
                    try:
                        os.kill(int(pid), 0)
                    except ProcessLookupError:
                        break
                    time.sleep(.05)


with tempfile.TemporaryDirectory(prefix='sf-pi-test.', dir='/tmp') as temp:
    with ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            exercise(Path(temp).resolve(), server.server_port)
        finally:
            server.shutdown()
