"""Real Pi in a private tmux server, with only a synthetic loopback model."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from source_runtime import selected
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
  pi.registerShortcut("ctrl+alt+e", { handler: ctx => {
    setTimeout(() => ctx.ui.select("Late question", ["Yes", "No"]), 900);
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

    def shown(text):
        """The one screen row with this text, and where it starts."""
        rows = [(y, row.index(text)) for y, row in enumerate(screen().split('\n')) if text in row]
        assert len(rows) == 1, (rows, screen())
        return rows[0]

    def click(y, x):
        for end in 'Mm':
            keys('-H', *(f'{ord(c):x}' for c in f'\x1b[<0;{x + 1};{y + 1}{end}'))

    def chosen(label):
        end = time.monotonic() + 4
        while not selected(mx('capture-pane', '-ept', pane), label):
            assert time.monotonic() < end, f'Not selected: {label}\n{screen()}'
            time.sleep(.06)

    def gone(text):
        end = time.monotonic() + 4
        while text in screen():
            assert time.monotonic() < end, f'Still shown: {text}\n{screen()}'
            time.sleep(.06)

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
        wait(label + ' → pi:main')
        keys('C-y')

    try:
        for arg in (['--setup-pi'], ['--detach', project]):
            subprocess.run([launcher, *arg], env=env, check=True)
        source, pane = mx('list-panes', '-a', '-F', '#{pane_id}').splitlines()
        wait('To pi:main')
        state('idle')
        wait('fixture-a')
        # Only the focused pane advertises keys. The prompt names its recipient
        # and the model stays in the row above it while the draft is edited.
        assert 'Shift-Enter preview' not in screen(), screen()
        mx('select-pane', '-t', pane)
        # Detached tmux servers have no outer terminal to send focus reports.
        keys('-H', '1b', '5b', '49')
        wait('Ctrl-Y send')
        rows = screen().splitlines()
        assert 'π pi:main' in rows[0] and 'fixture-a' not in rows[0] + rows[1], screen()
        info = rows[next(i for i, row in enumerate(rows) if '🭽' in row) - 1]
        assert '…/project  fixture-a  ·  low' in info and info.rstrip().endswith('0% of 128k'), screen()
        badge, _ = shown('INSERT')
        assert 'Shift-Enter preview' in rows[badge] and 'Esc normal' in rows[badge], screen()
        assert 'Ask pi:main' in screen() and '/ commands' in screen() and '@ paths' in screen(), screen()
        assert shown('To pi:main')[0] < badge, screen()
        assert '48;2;205;214;244' in mx('capture-pane', '-ept', pane).splitlines()[badge]
        assert ' FILES ' in mx('capture-pane', '-pt', source).splitlines()[badge], mx('capture-pane', '-pt', source)
        keys('C-y')  # An empty prompt cannot submit.
        assert not requests and 'Ask pi:main' in screen(), screen()
        keys('C-o')
        wait('Tool output: expanded')
        keys('C-o')
        wait('Tool output: collapsed')
        draft('Check this draft')
        assert 'Ask pi:main' not in screen()
        keys('Escape')
        # A click lands on the letter under the pointer, inside the box.
        y, x = shown('Check this draft')
        click(y, x + len('Check '))
        keys('x')
        wait('Check his draft')
        keys('u')
        wait('Check this draft')
        keys('0', 'c', 'i', 'w')
        draft('Review')
        keys('Escape')
        wait('Review this draft')
        plain = mx('capture-pane', '-ept', pane).split('\n')[shown('Review this draft')[0]]
        keys('v', 'w')
        wait(' VISUAL')
        painted = mx('capture-pane', '-ept', pane).split('\n')[shown('Review this draft')[0]]
        assert painted.count('48;') > plain.count('48;'), (plain, painted)
        keys('Escape')
        keys('Enter', 'Enter')
        wait('Send → pi:main')
        # Docked above the prompt, with the draft still in view below it.
        wait('Preview  project / pi:main')
        wait('fixture-a · low')
        assert screen().count('Review this draft') == 2 and 'i insert' not in screen(), screen()
        mx('set-buffer', 'pasted\x19\r')
        mx('paste-buffer', '-p', '-t', pane)
        time.sleep(.15)
        wait('Send → pi:main')
        keys('Escape')
        wait(' NORMAL')
        keys('C-M-t')
        wait('Tools  ')
        keys('-l', 'grep')
        wait('› grep')
        wait('Built-in · ')
        assert 'Execute a bash' not in screen() and 'active' not in screen(), screen()
        keys('Enter')
        wait('0 calls recorded')
        keys('Escape')
        keys('Escape')
        wait('Review this draft')
        defaults = json.loads((agent / 'settings.json').read_text())
        keys('Space', 'm')
        wait('Model Name:')
        keys('Escape')
        wait('Review this draft')
        for model in ('fixture-b', 'fixture-a'):
            keys('Space', 'm')
            wait('Model Name:')
            keys('-l', model)
            keys('Enter')
            wait(model)
            wait('Review this draft')
        keys('Space', 'r')
        wait('Reasoning effort')
        wait('current')
        keys('j', 'C-y')
        wait('Reasoning effort')
        assert not requests, requests
        keys('Escape')
        gone('Reasoning effort')
        wait('fixture-a  ·  low')
        keys('Space', 'r', 'j', 'Enter')
        wait('fixture-a  ·  medium')
        wait('Review this draft')
        keys('i', 'BTab')
        wait('fixture-a  ·  high')
        assert json.loads((agent / 'settings.json').read_text()) == defaults
        print('PASS: Space m picks models and Space r picks effort; keys keep draft and defaults, Shift-Tab still cycles')
        keys('C-c')
        draft('/')
        wait(' Commands ')
        chosen('/settings')
        keys('Down')
        chosen('/model')
        assert 'Enter choose' in screen() and 'Esc close list' in screen() and '→ model' not in screen(), screen()
        draft('relo')
        chosen('/reload')
        wait('› /relo')
        wait('Reload keybindings')
        # Enter completes the name. Only a confirmed preview runs it.
        keys('Enter')
        gone(' Commands ')
        wait('/reload ')
        assert 'Reloaded' not in screen() and 'Esc edit' not in screen() and not requests
        keys('C-u')
        draft('see @samp')
        wait(' Paths ')
        chosen('sample.txt')
        keys('Enter')
        gone(' Paths ')
        wait('see sample.txt ')
        keys('C-u')
        draft('/relo')
        wait('Reload keybindings')
        keys('Escape')
        wait(' INSERT')
        assert 'Reload keybindings' not in screen() and '/relo' in screen()
        keys('Escape')
        keys('d', 'd', 'i')
        mx('set-buffer', 'first\nsecond\n')
        mx('paste-buffer', '-p', '-t', pane)
        wait('second')
        keys('Enter')
        draft('third')
        keys('S-Enter')
        wait('Send → pi:main')
        keys('Escape')
        wait('third')
        assert not requests
        print('PASS: Vim edits, menus, model, effort, autocomplete, multiline paste, cancel')
        keys('C-c')
        confirm('/reload', 'Slash input')
        wait('Reloaded keybindings')
        wait('Ask about the code.')
        wait(' INSERT')
        confirm('/toolbox grep', 'Slash input')
        wait('› grep')
        click(*shown('Built-in · '))
        wait('Tool  grep')
        keys('Escape')
        keys('Escape')
        gone('Tools  ')
        confirm('!!sleep 15', 'Shell')
        wait('$ sleep 15')
        keys('Escape')
        keys('Escape')
        assert '(cancelled)' not in screen()
        keys('F9')  # an open list never holds back the stop key
        wait('No files from this checkout')
        keys('F8')
        gone('No files from this checkout')
        wait('(cancelled)')
        wait(' NORMAL')
        assert not requests
        print('PASS: reload, shell confirmation, double Escape, F8')
        keys('i')
        mx('select-pane', '-t', source)
        nvim(':e link', 'Enter')
        nvim('Space', 'p', 'a')
        wait('outside this checkout', target=source)
        nvim(':e sample.txt', 'Enter')
        nvim('G', 'A', ' edited', 'Escape')
        nvim('V', 'k', 'Space', 'p', 'a')
        wait('CODE  sample.txt:2–3 (unsaved)')
        wait('1 staged · F6')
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
        keys('C-y')
        wait('Remove staged context')
        assert 'Shell →' not in screen()
        keys('C-c')
        draft('/reload')
        keys('M-Enter')
        assert 'Slash input →' not in screen() and '2 staged' in screen() and not requests
        keys('Escape')
        keys('Escape')
        keys('d', 'd', 'i')
        draft('exercise local read')
        keys('S-Enter')
        wait('Send → pi:main')
        wait('last line edited')
        wait('Reference: sample.txt')
        nvim('Space', 'p', 'a')
        wait('Close the Pi pop-up or preview', target=source)
        assert not requests
        keys('Escape')
        wait('2 staged')
        assert 'edited' not in (project / 'sample.txt').read_text()
        keys('Escape', 'C-y')  # It is not a send key from Normal mode.
        assert not requests and 'exercise local read' in screen(), screen()
        keys('A', 'F9')
        wait('Code mentioned')
        keys('C-y')  # Nor with a pop-up taking input above Insert.
        assert not requests and 'Code mentioned' in screen(), screen()
        keys('Escape')
        gone('Code mentioned')
        keys('C-y')
        wait('LOOPBACK_WORKING')
        assert 'Send → pi:main' not in screen()
        state('working')
        assert 'working' in screen().splitlines()[0], screen()
        wait('F8 stop')
        keys('F7')
        wait('Reporting to pi:main, now working')
        keys('F8')
        state('working')
        keys('F7')
        wait('F8 stop')
        wait('Ctrl-Y steer')
        assert requests == ['user', 'tool'], requests
        text = messages[0]
        if isinstance(text, list):
            text = ''.join(p.get('text', '') for p in text)
        assert 'exercise local read' in text and text.count('Snapshot: sample.txt:2–3') == 1, text
        assert '\n\tone ```\nlast line edited\n````' in text, repr(text)
        assert 'Reference: sample.txt (disk only; buffer modified)' in text
        assert 'never staged' not in text and 'staged ·' not in screen()
        print('PASS: Insert Ctrl-Y sends staged context directly; Normal and pop-ups do not submit')
        keys('C-o')
        wait('local-fixture')
        keys('C-M-w')
        wait('Test question')
        state('waiting')
        assert 'needs you' in screen().splitlines()[0], screen()
        wait('CHOOSE')
        wait('Your answer goes to pi:main')
        chosen('Yes')
        keys('Down')
        chosen('No')
        nvim('Space', 'p', 'b')
        wait('Close the Pi pop-up or preview', target=source)
        keys('Escape')
        wait('Dismissed question')
        state('working')
        keys('C-M-t')
        wait('read demo.txt')
        wait(' ok ')
        wait('Recorded call · pi:main')
        keys('Escape')
        # Pi's own dialog takes over: ours closes and the draft waits behind it.
        draft('kept behind the question')
        keys('C-M-e')
        keys('S-Enter')
        wait('Steer → pi:main')
        wait('Late question')
        gone('Esc edit')
        keys('Escape')
        gone('Late question')
        wait('kept behind the question')
        assert 'Esc edit' not in screen() and len(requests) == 2, screen()
        keys('C-c')
        draft('saved follow-up')
        nvim('Space', 'p', 'l')
        wait('PATH  sample.txt:2')
        wait('1 staged · F6')
        keys('M-Enter')
        wait('Follow-up → pi:main')
        keys('C-y')
        wait('saved follow-up')
        assert 'Esc edit' not in screen() and 'Follow-up' in screen(), screen()
        keys('Escape')
        keys('Escape')
        time.sleep(.4)
        assert not stopped.is_set() and len(requests) == 2, screen()
        keys('i')
        draft('unfinished steering')
        keys('S-Enter')
        wait('Steer → pi:main')
        keys('C-q')
        assert stopped.wait(4), screen()
        state('stopped')
        wait('saved follow-up')
        wait('unfinished steering')
        wait('Reference: sample.txt:2')
        assert 'Esc edit' not in screen() and 'staged ·' not in screen(), screen()
        assert bindings.read_text() == '{"app.interrupt": "escape"}\n'
        print('PASS: tool execution, dialog dismissal, follow-up queue, Ctrl-Q abort, draft recovery')
        keys('C-c')
        confirm('stream again', 'Send')
        wait('Working')
        draft('must not become a new prompt')
        keys('S-Enter')
        wait('Steer → pi:main')
        release.set()
        time.sleep(.7)
        keys('C-y')
        wait('run state changed.')
        state('done')
        wait('must not become a new prompt')
        assert len(requests) == 3, requests
        print('PASS: stale steering confirmation refused after stream ended')

        # A long message scrolls, and a small pane keeps the recipient and the keys.
        keys('C-c')
        mx('set-buffer', '\n'.join(f'line {n}' for n in range(1, 61)))
        mx('paste-buffer', '-p', '-t', pane)
        wait('[paste #1 +60 lines]')
        mx('resize-window', '-t', pane, '-x', '100', '-y', '16')
        mx('resize-pane', '-t', source, '-x', '59')
        wait('Ctrl-Y send')
        assert mx('display-message', '-pt', pane, '#{pane_width}x#{pane_height}') == '40x16', mx('list-panes', '-t', pane, '-F', '#{pane_width}x#{pane_height}')
        assert 'To pi:main' in screen() and '[paste #1' in screen(), screen()
        # The title keeps the state. The row above the prompt keeps where, with what and how full.
        wait(' of 128k')
        rows = screen().splitlines()
        assert 'π pi:main' in rows[0] and 'done' in rows[0] and '128k' not in rows[0], screen()
        info = next(row for row in rows if ' of 128k' in row)
        assert '…/project  fixtu' in info, screen()
        keys('Escape')
        wait('NORMAL')
        keys('Space', 'r')
        wait('Reasoning effort')
        keys('Escape')
        wait('[paste #1 +60 lines]')
        keys('i', 'S-Enter')
        wait('Send → pi:main')
        wait('/60 j/k')
        assert 'line 1 ' in screen() and 'line 60' not in screen() and 'Ctrl-Y send' in screen(), screen()
        for _ in range(12):
            keys('NPage')
        wait('line 60')
        wait('–60/60 j/k')
        keys('Escape')
        gone('Esc edit')
        wait('[paste #1 +60 lines]')
        keys('C-M-t')
        wait('Tools  calls')
        wait(' ok ')
        keys('Escape')
        mx('resize-window', '-t', pane, '-x', '150', '-y', '50')
        wait('fixture-a')
        assert len(requests) == 3, requests
        print('PASS: long preview scrolls, 40x16 pane keeps recipient and keys')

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

        # Pi's other screen mode keeps the conversation in the terminal's scrollback.
        (agent / 'extensions/other.ts').unlink()
        settings = json.loads((agent / 'settings.json').read_text())
        (agent / 'settings.json').write_text(json.dumps(dict(settings, tuiMode='regular')))
        inline = tmp / 'inline'
        inline.mkdir()
        subprocess.run([launcher, '--detach', inline], env=env, check=True)
        main, pane = pane, mx('list-panes', '-a', '-f', '#{&&:#{==:#{@sf-role},PI},#{m:inline-*,#{session_name}}}', '-F', '#{pane_id}')
        wait('Ask pi:main')
        draft('/relo')
        chosen('/reload')
        keys('Enter')
        gone(' Commands ')
        keys('S-Enter')
        wait('Slash input → pi:main')
        wait('Preview  inline / pi:main')
        keys('Escape')
        gone('Esc edit')
        wait('/reload ')
        assert len(requests) == 3 and mx('display-message', '-pt', pane, '#{alternate_on}') == '0'
        keys('C-y')
        wait('Reloaded keybindings')
        assert len(requests) == 3 and 'Slash input →' not in screen()
        pane = main
        print('PASS: preview and direct Ctrl-Y in Pi\'s regular screen mode')

        # Refuse a stale adapter before any new session or worktree is created.
        for adapter in (tmp / 'data/source-first').glob('pi-vim-*/profile-*/profile.ts'):
            adapter.unlink()
        other = tmp / 'other'
        other.mkdir()
        attempt = subprocess.run([launcher, '--detach', other], env=env, text=True, capture_output=True)
        assert attempt.returncode and '--setup-pi' in attempt.stderr, attempt
        subprocess.run([launcher, '--detach', other], env=dict(env, SOURCE_FIRST_NATIVE_PI='1'), check=True)
        commands = mx('list-panes', '-a', '-F', '#{pane_start_command}').splitlines()
        assert len(commands) == 6 and sum('--extension' in s for s in commands) == 2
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
