"""An agent works in worktrees that its window does not show. Both panes must lead you there, and change nothing."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('e2e', ROOT / 'tests/source-e2e.py')
e2e = importlib.util.module_from_spec(spec)
spec.loader.exec_module(e2e)
GIT = 'git -c user.name=t -c user.email=t@example.invalid'


class Model(BaseHTTPRequestHandler):
    """Plays the calls of the message that asked for them, then answers."""
    turns = {}

    def log_message(self, *_):
        pass

    def do_POST(self):
        messages = json.loads(self.rfile.read(int(self.headers['Content-Length'])))['messages']
        last = max(i for i, m in enumerate(messages) if m['role'] == 'user')
        text = messages[last]['content']
        text = text if isinstance(text, str) else ''.join(p.get('text', '') for p in text)
        steps, done = self.turns.get(text.strip(), []), sum(m['role'] == 'tool' for m in messages[last:])
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def chunk(delta, finish=None):
            self.wfile.write(f"data: {json.dumps(dict(id='w', object='chat.completion.chunk', model='m', choices=[dict(index=0, delta=delta, finish_reason=finish)]))}\n\n".encode())
        if done < len(steps):
            name, arguments = steps[done]
            chunk(dict(role='assistant', tool_calls=[dict(index=0, id=f'c{last}_{done}', type='function', function=dict(name=name, arguments=json.dumps(arguments)))]))
            chunk({}, 'tool_calls')
        else:
            chunk(dict(role='assistant', content=f'Finished {text.strip()}.'))
            chunk({}, 'stop')
        self.wfile.write(b'data: [DONE]\n\n')


def exercise(tmp, port):
    launcher = ROOT / e2e.LAUNCHER
    env = e2e.environment(tmp, launcher, port)
    project, trees = tmp / 'billing-api', tmp / 'trees'
    (project / 'src').mkdir(parents=True)
    (project / 'src/send.ts').write_text('export function send() {\n  return 1;\n}\n')
    sock = tmp / 'state/source-first/tmux.sock'

    def run(*args, cwd=project):
        return subprocess.run(list(map(str, args)), cwd=cwd, env=env, text=True, stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=30).stdout.rstrip()

    def git(*args, cwd=project):
        return run(*GIT.split(), *args, cwd=cwd)

    def mx(*args):
        return run('tmux', '-S', sock, *args)

    def screen(pane):
        return mx('capture-pane', '-pt', pane)

    def until(what, predicate, timeout=25):
        end = time.monotonic() + timeout
        while not predicate():
            assert time.monotonic() < end, f'{what}\n{screen(source)}\n{screen(pi)}'
            time.sleep(.1)

    def shows(pane, *words):
        until(words, lambda: all(word in ' '.join(screen(pane).split()) for word in words))

    def keys(pane, *seq):
        for key in seq:
            mx('send-keys', '-t', pane, key)
            time.sleep(.12)

    def yanked():
        return mx('show-options', '-gqv', '@test-yank')

    def yanks(expected, *seq):
        mx('set-option', '-g', '@test-yank', '')
        keys(source, *seq)
        until(f'yank {expected!r}', lambda: yanked() == expected)

    def ask(text):
        keys(pi, 'Escape', 'i')
        mx('send-keys', '-t', pi, '-l', text)
        keys(pi, 'C-y')
        shows(pi, f'Finished {text}.')

    def places():
        """The rows with a place, right above the prompt."""
        rows = [re.sub('[\ue000-\uf8ff│┃▍]', '', row).strip() for row in screen(pi).splitlines()]
        return [row for row in rows if re.match(r'(edited|ran) (in|here)|Pi in |wip/refunds', row)]

    git('init', '-q', '-b', 'main')
    git('add', '.')
    git('commit', '-qm', 'Start')
    run('git', 'clone', '-q', '--bare', project, tmp / 'remote.git')
    git('remote', 'add', 'origin', tmp / 'remote.git')
    git('fetch', '-q')
    git('remote', 'set-head', 'origin', 'main')
    git('switch', '-qc', 'wip/refunds')
    git('worktree', 'add', '-q', '-b', 'spike/old', trees / 'old', 'main')
    keyed, retry = trees / 'keys', trees / 'retry'
    Model.turns = {
        'build': [
            ('bash', dict(command=f'git worktree add -q -b feat/keys {keyed} main && git worktree add -q -b feat/retry {retry} main')),
            ('edit', dict(path=str(keyed / 'src/send.ts'), edits=[dict(oldText='return 1', newText='return 2')])),
            ('bash', dict(command=f'cd {keyed} && {GIT} commit -qam "Keys"')),
            ('bash', dict(command=f'cd {retry} && git reset -q --hard feat/keys && echo retry > retry.ts && git add . && {GIT} commit -qm "Retry"'))],
        'status': [],
        'home': [('write', dict(path='notes.md', content='mine\n'))],
    }
    run(launcher, '--setup-pi')
    client = None
    try:
        run(launcher, '--detach', project)
        window = mx('display-message', '-p', '#{window_id}')
        mx('resize-window', '-t', window, '-x', 240, '-y', 60)
        role = dict(row.split() for row in mx('list-panes', '-a', '-F', '#{@sf-role} #{pane_id}').splitlines())
        source, pi = role['SOURCE'], role['PI']
        # Neovim only looks around while somebody can see it. A control client does not feed either program.
        client = subprocess.Popen(['tmux', '-S', sock, '-C', 'attach-session', '-f', 'ignore-size'], env=env, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL)
        shows(pi, 'To pi:main', 'wip/refunds')
        shows(source, 'clean here · 1 other worktree')
        assert places() and not places()[0].startswith('Pi in'), places()
        ask('build')
        # The window's own checkout is untouched, and neither pane may leave it at that.
        assert git('status', '--porcelain') == ''
        assert places()[0].startswith('ran in feat/retry, edited in feat/keys') and places()[1].startswith('Pi in wip/refunds'), places()
        shows(source, 'clean here · changes in 2 worktrees')
        print('PASS: Pi names the worktree of its latest command beside its own folder; Neovim no longer says only clean')

        before = {tree: ((tree / '.git').read_text(), git('rev-parse', '--git-path', 'index', cwd=tree)) for tree in (keyed, retry)}
        stamps = {tree: os.stat(index).st_mtime_ns for tree, (_, index) in before.items()}
        keys(source, ':edit', 'Space', 'src/send.ts', 'Enter', '2', 'G')
        keys(source, 'Space', 'g', 'd')
        shows(source, 'Nothing uncommitted here 2 worktrees changed since your message', 'Changed since your message', '└ feat/retry 1 commit on feat/keys', 'Not changed since')
        assert re.search(r'feat/keys +1 commit on main +clean +Pi (edited|ran) \d\d:\d\d +not on origin', screen(source)), screen(source)
        shows(source, 'Built on main → feat/keys → this branch')  # it starts where Pi worked last
        # Every word of the list can be selected. The clipboard is replaced: a test must not touch the real one.
        keys(source, ':lua', 'Space')
        mx('send-keys', '-t', source, '-l', "vim.api.nvim_create_autocmd('TextYankPost', { callback = function() vim.fn.system({ 'tmux', 'set-option', '-g', '@test-yank', table.concat(vim.v.event.regcontents, '|') }) end }); vim.o.clipboard = ''")
        keys(source, 'Enter')
        yanks('feat/retry', 'w', 'w', 'y', 'i', 'W')
        yanks(str(retry), '}', 'y', '$')
        yanks('Folder', '0', 'w', 'v', 'e', 'y')
        shows(source, 'WORKTREES', 'Built on main → feat/keys → this branch')  # still about the same row
        keys(source, '{', 'Enter')
        shows(source, 'In feat/retry 1 change in 1 file since feat/keys', 'read only', 'retry.ts:1')
        yanks('retry', 'C-M-k', 'y', 'y')  # the code above the list
        keys(source, 'Escape')
        yanks('retry.ts:1', '0', 'w', 'v', 'E', 'y')
        keys(source, 'S')
        shows(source, 'In feat/retry 2 changes in 2 files since main', 'Also holds feat/keys')
        keys(source, 'S')
        shows(source, 'Nothing uncommitted', 'Its 2 commits are in the other scopes.')
        keys(source, 'S')
        shows(source, 'In feat/retry 1 change in 1 file')
        keys(source, 'Enter')
        shows(source, '+retry', 'read only', 'PATCH')
        yanks('+retry', 'G', 'V', 'y')
        keys(source, 'Space', 'p', 'a')
        shows(source, 'Pi accepts source from this window’s checkout only.')
        assert 'staged' not in screen(pi)
        keys(source, 'Escape')
        shows(source, 'In feat/retry 1 change')
        keys(source, 'Escape')
        shows(source, 'Nothing uncommitted here')
        keys(source, 'Escape')
        shows(source, 'Ln 2 Col')
        assert 'Not changed since' not in screen(source)
        assert {tree: os.stat(index).st_mtime_ns for tree, (_, index) in before.items()} == stamps, 'an index was written'
        assert git('status', '--porcelain') == '' and git('worktree', 'list').count('\n') == 3
        print('PASS: the list, its details, the code and the patch can be selected and yanked')
        print('PASS: an empty Changes leads to the worktrees; stage, all, uncommitted, patch and back; nothing is written')

        # "What is the status?" starts a new message. The work must not disappear with it.
        ask('status')
        assert places()[0].startswith('ran in feat/retry, edited in feat/keys'), places()
        shows(source, 'clean here · 3 other worktrees')
        mx('select-pane', '-t', pi)
        keys(pi, 'Escape', 'Space', 'g', 'w')
        shows(source, '3 other worktrees none changed since your message', 'Built on main → feat/keys → this branch', 'Esc close')
        assert 'Not changed since' not in screen(source)
        keys(source, 'Escape')
        print('PASS: a follow-up question keeps the row and the way to the work; Space gw works from Pi')

        for columns, rows, expected in ((240, 60, 2), (240, 17, 1), (110, 40, 2), (86, 40, 2), (110, 17, 1)):
            mx('resize-window', '-t', window, '-x', columns, '-y', rows)
            time.sleep(.8)
            found = places()
            assert found and found[0].startswith('ran in ') and 'retry' in found[0], (columns, rows, screen(pi))
            assert not re.search(r'(retry|here|more|no)…|, …', found[0]), found
            if expected == 1:
                assert len(found) == 1 and ('Pi in wip/refunds' in found[0] or ', not here' in found[0]), found
            assert 'To pi:main' in screen(pi)
        mx('resize-window', '-t', window, '-x', 240, '-y', 60)

        # Its own changes come first, with one line about the rest. After work only here, the row goes.
        ask('home')
        until('the row goes', lambda: len(places()) == 1 and places()[0].startswith('wip/refunds'))
        keys(source, 'Escape', 'Space', 'g', 'd')
        shows(source, 'notes.md', 'W 3 other worktrees')
        keys(source, 'W')
        shows(source, 'feat/retry', 'Esc back')
        keys(source, 'Escape')
        shows(source, 'notes.md', '1 change')
        keys(source, 'Escape')
        print('PASS: narrow and short panes keep the latest place; own changes come first with W to the rest')

        run('rm', '-rf', trees / 'old')
        keys(source, 'Space', 'g', 'w')
        shows(source, 'folder missing')
        keys(source, ':SourceBase', 'Space', 'feat/keys', 'Enter')
        shows(source, 'Worktrees are compared with feat/keys.')
        keys(source, 'Enter')
        assert (tmp / 'state/source-first/bases').is_dir() and git('config', '--local', '--list').count('source') == 0
        print('PASS: a missing folder is said to be missing; the base is kept outside the repository')
    finally:
        processes = subprocess.run(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{pane_pid}'], env=env, capture_output=True, text=True)
        pids = [int(pid) for pid in processes.stdout.split() if pid.isdigit()]
        subprocess.run(['tmux', '-S', sock, 'kill-server'], env=env, capture_output=True)
        if client:
            client.stdin.close()
            client.wait(5)
        end = time.monotonic() + 5
        while any(e2e.alive(pid) for pid in pids) and time.monotonic() < end:
            time.sleep(.05)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='sf-trees.', dir='/tmp') as temp, ThreadingHTTPServer(('127.0.0.1', 0), Model) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            exercise(Path(temp).resolve(), server.server_port)
        finally:
            server.shutdown()
