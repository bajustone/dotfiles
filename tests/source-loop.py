"""Real Pi and Neovim: a reply names code, F9 and Space po open it beside the draft."""

from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
from source_runtime import selected
import subprocess
import tempfile
import threading
import time

LAUNCHER = Path(__file__).resolve().parents[1] / 'scripts/.local/bin/source-first'
REPLY = """The retry covers every method.

- Review `src/api/charges.ts:34`: it creates a charge.
- See invoices.ts:21 and `app/(shop)/[id]/page data.ts` line 2.
- Not files: src/api/missing.ts:3, ../outside.txt:1, .git/config, e.g. this/that, v1.2
- Ambiguous: index.ts:1. Too far: src/api/charges.ts:9999
"""


requests = []


class Provider(BaseHTTPRequestHandler):
    before_reply = None
    try_write = False

    def log_message(self, *_):
        pass

    def do_POST(self):
        requests.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        if callback := type(self).before_reply:
            type(self).before_reply = None
            callback()
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        response = ((dict(role='assistant', content=REPLY), None), ({}, 'stop'))
        if type(self).try_write:
            type(self).try_write = False
            call = dict(index=0, id='check_hold', type='function',
                        function=dict(name='write', arguments='{"path":"gate.txt","content":"written"}'))
            response = ((dict(role='assistant'), None), (dict(tool_calls=[call]), None), ({}, 'tool_calls'))
        for delta, finish in response:
            body = dict(id='sf', object='chat.completion.chunk', model='fixture',
                        choices=[dict(index=0, delta=delta, finish_reason=finish)])
            self.wfile.write(f'data: {json.dumps(body)}\n\n'.encode())
        self.wfile.write(b'data: [DONE]\n\n')


def exercise(tmp, port):
    agent, project = tmp / 'agent', tmp / 'project'
    agent.mkdir()
    files = {'src/api/charges.ts': 60, 'src/api/invoices.ts': 60, 'app/(shop)/[id]/page data.ts': 5,
             'src/index.ts': 3, 'app/index.ts': 3}
    for name, count in files.items():
        (project / name).parent.mkdir(parents=True, exist_ok=True)
        (project / name).write_text(''.join(f'{Path(name).stem} {i}\n' for i in range(1, count + 1)))
    (tmp / 'outside.txt').write_text('outside\n')
    provider = dict(baseUrl=f'http://127.0.0.1:{port}/v1', api='openai-completions', apiKey='mock',
                    models=[dict(id='fixture', reasoning=True), dict(id='plain'),
                            dict(id='thinker', reasoning=True)])
    (agent / 'models.json').write_text(json.dumps(dict(providers=dict(loopback=provider))))
    (agent / 'settings.json').write_text(json.dumps(dict(defaultProvider='loopback', defaultModel='fixture',
                                                        defaultThinkingLevel='low')))
    defaults = (agent / 'settings.json').read_text()
    env = {k: os.environ[k] for k in ('PATH', 'HOME', 'LANG', 'SHELL', 'TMPDIR') if k in os.environ}
    env.update(XDG_STATE_HOME=str(tmp / 'state'), XDG_DATA_HOME=str(tmp / 'data'),
               XDG_CACHE_HOME=str(tmp / 'cache'), XDG_CONFIG_HOME=str(tmp / 'config'),
               PI_CODING_AGENT_DIR=str(agent), PI_OFFLINE='1', npm_config_offline='true',
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1')
    sock = tmp / 'state/source-first/tmux.sock'

    def run(*args):
        # With a tty on stdin, nvim 0.11 probes the terminal on stdout instead of returning the expression.
        return subprocess.check_output(list(map(str, args)), cwd=project, env=env, text=True, stdin=subprocess.DEVNULL).rstrip()

    def mx(*args):
        return run('tmux', '-S', sock, *args)

    def screen(pane):
        return mx('capture-pane', '-pt', pane)

    def until(check, what):
        end = time.monotonic() + 12
        while not check():
            assert time.monotonic() < end, f'{what}\nSOURCE\n{screen(source)}\nPI\n{screen(pi)}'
            time.sleep(.08)

    def wait(pane, *texts):
        for text in texts:
            until(lambda: text in screen(pane), f'missing {text!r}')

    def keys(pane, *seq):
        for key in seq:
            mx('send-keys', '-t', pane, key)
            time.sleep(.15)

    def active():
        return mx('list-panes', '-t', source, '-f', '#{pane_active}', '-F', '#{pane_id}')

    def current():
        # The pinned checkout/model row sits immediately above the prompt.
        rows = screen(pi).splitlines()
        for i, row in enumerate(rows):
            if '🭽' in row and i:
                return ' '.join(rows[i - 1].split())
        # With focus in Neovim the prompt has no visible border.
        return next((' '.join(row.split()) for row in reversed(rows) if ' of ' in row and ('%' in row or '?' in row)), '')

    def engine(model, effort):
        until(lambda: f'{model} · {effort}' in current(), f'Pi is not on {model} at {effort}')

    def cursor():
        """File and line, asked of the editor itself."""
        server = mx('display-message', '-pt', source, '#{@sf-server}')
        return run('nvim', '--server', server, '--remote-expr', "expand('%:.') .. ':' .. line('.')")

    run('git', 'init', '-q')
    run('git', 'add', '.')
    run('git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base')
    run(LAUNCHER, '--setup-pi')
    run(LAUNCHER, '--detach', project)
    source, pi = mx('list-panes', '-a', '-F', '#{pane_id}').splitlines()
    try:
        wait(source, 'Files')
        wait(pi, 'To pi:main')
        until(lambda: mx('display-message', '-pt', source, '#{@sf-server}').startswith('/'), 'no editor address')
        mx('select-pane', '-t', pi)
        keys(pi, 'F9')
        wait(pi, 'No files from this checkout')
        keys(pi, 'Escape')
        (project / 'src/index.ts').write_text('older uncommitted work\n')
        marks_at_request = []

        def provider_edits():
            # The provider sees a mark before its first output. Commit during the
            # response, with pre-existing dirty work in another file.
            marks_at_request.extend((tmp / 'state/source-first/turns').glob('*/mark'))
            (project / 'app/index.ts').write_text('index 1\nadded by this turn\nindex 3\n')
            run('git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'during turn', 'app/index.ts')

        Provider.before_reply = provider_edits
        mx('send-keys', '-t', pi, '-l', 'where is the risk?')
        keys(pi, 'S-Enter')
        wait(pi, 'Send → pi:main')
        keys(pi, 'C-y')
        wait(pi, 'Too far')
        mx('send-keys', '-t', pi, '-l', 'half a thought')
        wait(pi, 'half a thought', '1 file changed')
        assert len(marks_at_request) == 1 and active() == pi
        keys(pi, 'Escape', 'Space', 'g', 'd')
        until(lambda: active() == source, 'Pi did not open Changes in the paired editor')
        wait(source, 'app/index.ts:2', 'added by this turn')
        assert 'src/index.ts:' not in screen(source) and 'half a thought' in screen(pi)
        keys(source, 'S')
        wait(source, 'Uncommitted', 'src/index.ts:1')
        assert 'app/index.ts:2' not in screen(source)
        keys(source, 'S')
        wait(source, 'app/index.ts:2')
        keys(source, 'P')
        wait(source, 'Set this checkout')
        keys(source, 's')
        wait(source, 'since review checkpoint', 'app/index.ts:2')
        keys(source, 'Space', 'p', 'a')
        # A narrow tray may drop the directory, never the file name or the comparison.
        wait(pi, 'CODE  ', 'index.ts:2 (review checkpoint → now)', '1 staged · F6', 'half a thought')
        keys(pi, 'F6')
        wait(pi, 'app/index.ts:2 (review checkpoint → now)', 'd remove')
        keys(pi, 'Escape')
        keys(pi, 'S-Enter')
        wait(pi, 'review checkpoint →', 'now)', '+added by this turn')
        keys(pi, 'Escape', 'F6', 'd', 'Escape')
        keys(source, 'S')
        wait(source, 'since your message')
        keys(source, 'Enter')
        until(lambda: cursor() == 'app/index.ts:2', 'Enter did not open the committed hunk')
        mx('select-pane', '-t', pi)
        keys(pi, 'i')
        print('PASS: message snapshot before network, committed hunk from Pi, prior uncommitted work separate, draft preserved')

        keys(pi, 'F9')
        wait(pi, 'src/api/charges.ts:34', 'src/api/invoices.ts:21', 'app/(shop)/[id]/page data.ts:2',
             'src/api/charges.ts:9999', 'Code mentioned  4 places')
        until(lambda: selected(mx('capture-pane', '-ept', pi), 'src/api/charges.ts:34'), 'first place not selected')
        wait(pi, 'it creates a charge.')
        keys(pi, 'Enter')
        until(lambda: active() == source, 'focus did not follow')
        assert cursor() == 'src/api/charges.ts:34', cursor()
        wait(source, 'charges 34')
        # The draft and mode survive, and Ctrl-O returns through what was opened.
        assert 'half a thought' in screen(pi) and 'Code mentioned' not in screen(pi) and 'INSERT' in screen(pi)
        print('PASS: F9 lists only real files in this checkout and opens the line beside the kept draft')

        # Unsaved work in the current file is left alone, and an odd path is literal.
        keys(source, 'o')
        mx('send-keys', '-t', source, '-l', 'my draft')
        mx('select-pane', '-t', pi)
        keys(pi, 'F9', 'j', 'j', 'Enter')
        until(lambda: active() == source, 'focus did not follow')
        assert cursor() == 'app/(shop)/[id]/page data.ts:2', cursor()
        keys(source, 'C-o')
        until(lambda: cursor() == 'src/api/charges.ts:35', 'Ctrl-O did not return')
        wait(source, 'my draft')
        until(lambda: 'unsaved' in screen(source).split('\n')[0], 'file bar does not mark the unsaved buffer')
        assert 'my draft' not in (project / 'src/api/charges.ts').read_text()
        mx('select-pane', '-t', pi)
        keys(pi, 'F9', 'j', 'j', 'j', 'Enter')
        until(lambda: active() == source and cursor() == 'src/api/charges.ts:61', 'line was not clamped')
        print('PASS: unsaved work kept, literal paths, jump list, out-of-range lines')

        keys(source, 'Space', 'p', 'o')
        # Without the pinned runtime this is the plain selection prompt.
        wait(source, 'Mentioned by Pi', 'src/api/invoices.ts:21')
        keys(source, '2', 'Enter')
        until(lambda: cursor() == 'src/api/invoices.ts:21', 'Space po did not open the file')
        print('PASS: Space po pulls the same list into Neovim')

        # Model and effort, for this conversation only, without leaving the source.
        # The bare editor shows a numbered list; the current model comes first.
        mx('select-pane', '-t', source)
        keys(source, 'Space', 'p', 'm')
        wait(source, 'Model for this conversation', '1: fixture', 'loopback · off / minimal', '· current', 'thinker')
        rows = [row.split(':')[0].strip() for row in screen(source).splitlines() if 'thinker' in row]
        keys(source, rows[0], 'Enter')
        wait(source, 'thinker · low')
        engine('thinker', 'low')
        keys(source, 'Space', 'p', 'e')
        wait(source, 'Effort for thinker', 'low  · current')
        high = [row.split(':')[0].strip() for row in screen(source).splitlines() if row.strip().endswith(': high')]
        keys(source, high[0], 'Enter')
        engine('thinker', 'high')
        assert active() == source and 'half a thought' in screen(pi)
        keys(source, 'Space', 'p', 'm')
        wait(source, 'Model for this conversation')
        keys(source, 'Escape')
        # A choice made for a model that is no longer current is refused.
        keys(source, 'Space', 'p', 'e')
        wait(source, 'Effort for thinker', 'high  · current')
        keys(pi, 'C-p')
        until(lambda: ('fixture' in current() or 'plain' in current()) and 'thinker' not in current(), 'Ctrl-P did not change the model')
        keys(source, '1', 'Enter')
        wait(source, 'Model changed meanwhile')
        # A model without levels says so. An open review in Pi is not changed underneath.
        keys(source, 'Space', 'p', 'm')
        wait(source, 'plain')
        rows = [row.split(':')[0].strip() for row in screen(source).splitlines() if ': plain ' in row]
        keys(source, rows[0], 'Enter')
        wait(source, 'plain · off')
        keys(source, 'Space', 'p', 'e')
        wait(source, 'plain has no effort levels')
        keys(pi, 'S-Enter')
        wait(pi, 'Send → pi:main')
        keys(source, 'Space', 'p', 'm')
        wait(source, '1: plain')
        keys(source, '2', 'Enter')
        wait(source, 'Close the Pi pop-up or preview first')
        keys(pi, 'Escape')
        # Pi stamps its own changelog version at startup; nothing else may differ.
        saved = json.loads((agent / 'settings.json').read_text())
        saved.pop('lastChangelogVersion', None)
        assert saved == json.loads(defaults), saved
        print('PASS: Space pm and pe change this conversation only; stale choices and open reviews refused')

        # Share from the patch view: a hunk, selected lines, the whole patch, a path.
        go = project / 'main.go'
        go.write_text(''.join(f'\tstep{i}()\n' for i in range(1, 41)))
        run('git', 'add', '.')
        run('git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'go')
        text = go.read_text().replace('\tstep5()\n', '\tretry()\n\tstep5()\n').replace('\tstep30()\n', '\tdone() // ```\n')
        go.write_text(text)
        keys(source, 'Escape')
        mx('send-keys', '-t', source, '-l', ':e main.go')
        keys(source, 'Enter', 'Space', 'g', 'v')
        wait(source, 'HEAD → disk', '+       retry()', ']h next hunk')
        assert '^I' not in screen(source)
        keys(source, ']', 'h', 'j', 'Space', 'p', 'a')
        wait(pi, 'CODE  main.go:2–8 (HEAD → disk)', '1 staged · F6', 'half a thought')
        keys(source, ']', 'h')
        mx('send-keys', '-t', source, '-l', '/done')
        keys(source, 'Enter', 'V', 'k', 'Space', 'p', 'a')
        wait(pi, 'CODE  main.go:31 (HEAD → disk)', '2 staged · F6')
        keys(source, 'Escape', 'g', 'g', 'Space', 'p', 'a')
        wait(pi, 'CODE  main.go:2–34 (HEAD → disk)', '3 staged · F6')
        keys(source, 'Space', 'p', 'b')
        wait(pi, 'PATH  main.go', '4 staged · F6', '… 2 more')
        assert active() == source and 'HEAD → disk' in screen(source)
        keys(source, 'q')
        # This file was committed after the message. Compare just its later edits, then share one.
        keys(source, 'Space', 'g', 'd')
        wait(source, 'since ', '+  main.go:1')
        keys(source, 'Space', 'p', 'a')
        wait(pi, 'main.go:1–41 (before your message → now)', '5 staged · F6', 'half a thought')
        assert active() == source
        keys(pi, 'F6', 'd', 'Escape')
        wait(pi, '4 staged · F6')
        keys(source, 'S')
        wait(source, 'Uncommitted', 'M  main.go:5', 'main.go:31')
        keys(source, 'g', 'g', 'Space', 'p', 'a')
        wait(pi, 'CODE  main.go:5 (HEAD → disk)', '5 staged · F6', 'half a thought')
        assert active() == source
        keys(source, 'q')
        count = len(requests)
        keys(pi, 'S-Enter')
        wait(pi, 'Send → pi:main')
        keys(pi, 'C-y')
        until(lambda: len(requests) > count, 'nothing sent')
        sent = requests[-1]['messages'][-1]['content']
        sent = sent if isinstance(sent, str) else ''.join(part.get('text', '') for part in sent)
        hunk, lines, whole, path, change = sent.split('[Source context]\n\n')[1].replace('\n\nReference', '\n\nPatch').split('\n\nPatch: ')
        assert change.startswith('main.go:5 (HEAD → disk)\n```diff\n@@ -2,6 +2,7 @@'), change
        assert '\n+\tretry()\n' in change and 'done' not in change, change
        assert hunk.startswith('Patch: main.go:2–8 (HEAD → disk)\n```diff\n@@ -2,6 +2,7 @@'), hunk
        assert '\n+\tretry()\n' in hunk and 'done' not in hunk and hunk.endswith('\n```'), hunk
        assert lines == 'main.go:31 (HEAD → disk)\n````diff\n-\tstep30()\n+\tdone() // ```\n````', lines
        assert whole.count('@@ -') == 2 and 'diff --git' not in whole, whole
        assert requests[-1]['model'] == 'plain'
        print('PASS: patch hunk, selected lines, whole patch and path reach the confirmed message exactly')

        def try_write():
            before = len(requests)
            Provider.try_write = True
            keys(pi, 'test the gate', 'C-y')
            until(lambda: len(requests) >= before + 2, 'no tool result')
            until(lambda: mx('display-message', '-pt', pi, '#{@sf-state}') == 'done', 'lead still busy')
            return json.dumps(requests[-1]['messages'][-1])

        # Holding does not submit, edit the draft, or require a child RPC.
        until(lambda: mx('display-message', '-pt', pi, '#{@sf-state}') == 'done', 'lead not settled')
        # The second question made no changes. Its baseline must not replace
        # the original comparison, even though the hunk has long been committed.
        keys(source, 'Space', 'g', 'd')
        wait(source, 'Uncommitted')
        keys(source, 'S')
        wait(source, 'since review checkpoint', 'app/index.ts:2')
        keys(source, 'S')
        wait(source, 'No changes since your message')
        assert 'app/index.ts:2' not in screen(source)
        keys(source, 'q')
        print('PASS: pinned comparison retains committed hunk across another message and stages with correct label')
        keys(source, 'Space', 'p', 't')
        wait(source, 'Child status unavailable')
        keys(source, 'T')
        wait(source, 'Take over:')
        keys(source, 'y')
        wait(pi, 'Lead tools held')
        wait(source, 'H hand back')
        assert 'lead tools held' in try_write() and not (project / 'gate.txt').exists()
        keys(source, 'r')
        until(lambda: 'Refreshing' not in screen(source) and 'H hand back' in screen(source), 'no fresh hold status')
        keys(source, 'H')
        wait(source, 'Hand back:')
        keys(source, 'y')
        wait(source, 'T take over')
        keys(source, 'q')
        assert not (project / 'gate.txt').exists()
        try_write()
        assert (project / 'gate.txt').read_text() == 'written'
        print('PASS: explicit gate rejects new model writes until handback, never replays a blocked call')

        # Installed Pi writes via its own packaged Bun entry point, not an
        # import of the working tree or a scan of old session content.
        def history():
            return json.loads(run(LAUNCHER, '--history', '--here', '--json'))['rows']

        until(lambda: any(r['kind'] == 'tool' and r['state'] == 'returned' for r in history()), 'no tool result in history')
        rows = history()
        leads = [r for r in rows if r['kind'] == 'lead']
        assert any(r['state'] == 'working' for r in leads) and any(r['state'] == 'done' for r in leads), rows
        assert any(r['kind'] == 'review' and r['state'] == 'pinned' for r in rows), rows
        assert any(r.get('tool') == 'write' and r['session'] == leads[0]['session'] for r in rows), rows
        assert all(text not in json.dumps(rows) for text in ['gate.txt', 'check_hold', 'test the gate', 'retry()', 'written'])
        print('PASS: linked session, tools, lead transitions and checkpoint metadata, no command or message bodies')

        # Another editor, a changed pair and a closed one are refused with a reason.
        server = mx('display-message', '-pt', source, '#{@sf-server}')
        said = run('nvim', '--server', server, '--remote-expr', "v:lua.SourceFirstOpen('" + 'a' * 32 + "', 'e30=')")
        assert said == 'not the paired editor', said
        mx('set-option', '-pu', '-t', source, '@sf-server')
        mx('select-pane', '-t', pi)
        keys(pi, 'F9', 'Enter')
        wait(pi, 'restart it with :qa')
        assert active() == pi
        mx('kill-pane', '-t', source)
        source = pi
        keys(pi, 'Enter')
        wait(pi, 'no paired editor here')
        keys(pi, 'Escape')
        until(lambda: 'Code mentioned' not in screen(pi) and 'To pi:main' in screen(pi), 'pop-up not closed')
        print('PASS: wrong, old and closed editors are refused with a reason')
    finally:
        pids = mx('list-panes', '-a', '-F', '#{pane_pid}').split()
        subprocess.run(['tmux', '-S', str(sock), 'kill-server'], env=env, check=False)
        # Let both programs finish writing before their directories go.
        end = time.monotonic() + 5
        while time.monotonic() < end and subprocess.run(['ps', '-p', ','.join(pids)], stdout=subprocess.DEVNULL).returncode == 0:
            time.sleep(.05)


if __name__ == '__main__':
    server = HTTPServer(('127.0.0.1', 0), Provider)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory(prefix='sf-loop.', dir='/tmp') as temp:
        exercise(Path(temp).resolve(), server.server_port)
