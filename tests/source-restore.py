"""Close a project and open it again: real tmux, Neovim and Pi bring back what they showed."""
from http.server import ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('tabs', ROOT / 'tests/source-tabs.py')
tabs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tabs)
e2e = tabs.e2e


class Project:
    def __init__(self, tmp, port, runtime):
        self.launcher, self.tmp = ROOT / e2e.LAUNCHER, tmp
        self.env = e2e.environment(tmp, self.launcher, port)
        if runtime:
            data = tmp / 'data/nvim-source-first'
            data.mkdir(parents=True)
            (data / runtime.name).symlink_to(runtime)
        self.root = tmp / 'billing-api'
        (self.root / 'src').mkdir(parents=True)
        for name in ('send', 'retry', 'queue', 'other'):
            (self.root / f'src/{name}.txt').write_text(''.join(f'{name} {i}\n' for i in range(1, 201)))
        self.git('init', '-q')
        self.git('add', '.')
        self.git('commit', '-qm', 'base')
        self.sock = tmp / 'state/source-first/tmux.sock'
        self.run(self.launcher, '--setup-pi')
        # Something to attach to while the project is closed.
        (tmp / 'web-app').mkdir()

    def git(self, *args):
        self.run('git', '-C', self.root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', *args)

    def run(self, *args, check=True):
        result = subprocess.run(list(map(str, args)), cwd=self.tmp, env=self.env, text=True, capture_output=True, stdin=subprocess.DEVNULL)
        assert not check or result.returncode == 0, (args, result.stdout, result.stderr)
        self.said = result.stderr
        return result.stdout.rstrip('\n')

    def mx(self, *args):
        return self.run('tmux', '-S', self.sock, *args)

    def open(self, *args):
        self.run(self.launcher, '--detach', *args, self.root)
        self.name = self.mx('list-sessions', '-F', '#{session_name}').split('billing-api-')[1].split('\n')[0]
        self.name = 'billing-api-' + self.name

    def panes(self, task='main'):
        rows = self.mx('list-panes', '-t', f'={self.name}:={task}', '-F', '#{@sf-role}|#{pane_id}').splitlines()
        return {role: pane for role, pane in (row.split('|') for row in rows)}

    def shape(self, task='main'):
        return self.mx('list-panes', '-t', f'={self.name}:={task}', '-F',
                       '#{@sf-role} #{pane_left},#{pane_top} #{pane_width}x#{pane_height} #{pane_active}')

    def screen(self, pane):
        return self.mx('capture-pane', '-pt', pane)

    def until(self, what, check, timeout=20):
        end = time.monotonic() + timeout
        while not (found := check()):
            assert time.monotonic() < end, what + '\n' + self.mx('list-panes', '-a', '-F', '#{session_name} #{window_name} #{pane_id} #{pane_dead} #{@sf-role} #{@sf-keeps}') + \
                ''.join('\n' + self.screen(p) for p in self.mx('list-panes', '-a', '-F', '#{pane_id}').splitlines())
            time.sleep(.08)
        return found

    def see(self, pane, *words):
        self.until(f'missing {words}', lambda: all(word in self.screen(pane) for word in words))

    def ready(self, task='main'):
        panes = self.panes(task)
        self.until('editor answers', lambda: self.mx('display-message', '-pt', panes['SOURCE'], '#{@sf-server}#{@sf-keeps}').endswith('1'))
        self.until('Pi keeps', lambda: self.mx('display-message', '-pt', panes['PI'], '#{@sf-keeps}#{@sf-context}').startswith('1'))
        return panes['SOURCE'], panes['PI']

    def ask(self, pane, expression):
        server = self.mx('display-message', '-pt', pane, '#{@sf-server}')
        try:
            result = subprocess.run(['nvim', '--server', server, '--remote-expr', expression], env=self.env, text=True, capture_output=True, timeout=10)
        except subprocess.TimeoutExpired:
            raise AssertionError(f'Neovim did not answer {expression}:\n{self.screen(pane)}') from None
        return (result.stdout or result.stderr).strip()

    def do(self, pane, *commands):
        for command in commands:
            self.ask(pane, "execute('" + command.replace("'", "''") + "')")

    def windows(self, pane):
        """Every tab and split: file, line and size. The tree and the start page have no place to compare."""
        return self.ask(pane, "json_encode(map(range(1,tabpagenr('$')),{_,t->map(range(1,tabpagewinnr(t,'$')),"
                        "{_,w->[bufname(tabpagebuflist(t)[w-1]),line('.',win_getid(w,t)),winwidth(win_getid(w,t))]})}))")

    def keys(self, pane, *keys):
        for key in keys:
            self.mx('send-keys', '-t', pane, key)
            time.sleep(.12)

    def type(self, pane, text):
        self.mx('send-keys', '-t', pane, '-l', text)

    def attach(self):
        self.terminal = e2e.Terminal(self.launcher, self.env, self.tmp / 'web-app')
        self.until('attached', lambda: self.pump() or self.mx('list-clients', '-F', '#{session_name}').startswith('web-app'))

    def pump(self, seconds=.1):
        self.terminal.pump(seconds)

    def close(self, *expected, absent=()):
        """Ctrl-S s, choose, Ctrl-X, y. The warning must be honest."""
        self.terminal.output = b''
        self.terminal.press(e2e.PREFIX, 's')
        self.until('session list', lambda: self.pump() or b'Switch project' in self.terminal.output)
        self.terminal.press(*'billing-api')
        self.pump(.5)
        self.terminal.output = b''
        self.terminal.press('\x18')
        self.until('warning', lambda: self.pump() or b'keep it' in self.terminal.output)
        self.pump(.3)
        shown = self.terminal.tail()
        assert all(word in shown for word in expected) and not any(word in shown for word in absent), shown
        self.terminal.press('y')
        self.until('closed', lambda: self.pump() or 'billing-api' not in self.mx('list-sessions', '-F', '#{session_name}'))
        assert '__sf_tabs_' not in self.mx('list-sessions', '-F', '#{session_name}'), 'a hidden Pi tab was left behind'
        self.pump(.4)
        self.terminal.press(e2e.ESC)
        self.pump(.4)


def everything(p):
    p.open()
    source, pi = p.ready()
    p.attach()
    p.do(source, 'wincmd l', 'edit src/send.txt', '120', 'vsplit src/retry.txt', '80', 'tabnew src/queue.txt', '33', 'badd src/other.txt')
    p.do(source, 'call setline(34, "an edit that was never saved")', 'tabfirst')
    p.do(source, "lua vim.fn.win_gotoid(vim.fn.bufwinid('src/send.txt'))")
    # A conversation with a reply, a second tab with a name, an unsent draft and staged source, and a third that was never sent.
    p.mx('select-window', '-t', f'={p.name}:=main')
    p.mx('select-pane', '-t', pi)
    p.keys(source, 'Space', 'p', 'a')
    p.see(pi, '1 staged')
    p.type(pi, 'first question')
    p.keys(pi, 'C-y')
    p.see(pi, 'Completed in the background.')
    p.keys(pi, 'Escape', 'Space', 't', 'o')
    second = p.until('second tab', lambda: (now := p.panes()['PI']) != pi and now)
    p.see(second, 'INSERT')
    p.keys(second, 'Escape', 'Space', 't', 'e')
    p.see(second, 'Rename tab')
    p.keys(second, *'tests', 'Enter')
    p.see(second, 'To pi:tests')
    p.keys(source, 'Space', 'p', 'a')
    p.see(second, '1 staged')
    p.keys(second, 'i')
    p.type(second, 'a draft for later')
    p.keys(second, 'Enter')
    p.type(second, 'on two lines')
    p.see(second, 'on two lines')
    # A shell below in another folder, and a window with a shell.
    shell = p.mx('split-window', '-d', '-v', '-l', '9', '-t', source, '-c', p.root / 'src', '-P', '-F', '#{pane_id}')
    p.mx('set-option', '-p', '-t', shell, 'remain-on-exit', 'off')
    p.mx('new-window', '-d', '-t', f'={p.name}:', '-n', 'Notes\\;', '-c', p.root / 'src')
    p.mx('set-option', '-w', '-t', f'={p.name}:2', '@sf-plain', '1')
    time.sleep(.5)
    before, shape = p.windows(source), p.shape()
    assert json.loads(before)[1][0][:2] == ['src/queue.txt', 33], before
    conversations = sorted(p.mx('list-panes', '-a', '-F', '#{@sf-tab-conversation}').split())
    # A second editor on the same file must not be asked, or lose anything.
    p.close('The rest comes back', absent=('Not saved', 'drafts are lost', 'without the files'))
    swaps = list((p.tmp / 'state/nvim-source-first/swap').glob('*queue*'))
    assert 'never saved' not in (p.root / 'src/queue.txt').read_text()

    p.open()
    source, pi = p.ready()
    p.until('files are back', lambda: 'src/queue.txt' in p.windows(source))
    time.sleep(.5)
    assert p.windows(source) == before, (p.windows(source), before)
    assert p.ask(source, 'getbufline("src/queue.txt", 34)[0]') == 'an edit that was never saved'
    assert p.ask(source, 'getbufvar("src/queue.txt","&modified").getbufvar("src/send.txt","&modified").buflisted("src/other.txt")') == '101'
    assert p.ask(source, 'expand("%")') == 'src/send.txt', p.ask(source, 'expand("%")')
    assert p.ask(source, 'getbufvar("src/queue.txt","sf_conflict")') in ('0', ''), 'nothing changed on disk'
    p.see(source, 'Files', 'send 120')
    if swaps:
        assert len(list((p.tmp / 'state/nvim-source-first/swap').glob('*queue*'))) == 1, 'an old recovery file would ask at the next open'
    assert p.shape() == shape, (p.shape(), shape)
    print('PASS: tabs, splits, places, open files, the unsaved edit and the pane layout are back')

    p.see(pi, 'To pi:tests', 'a draft for later', 'on two lines', '1 staged')
    assert sorted(p.mx('list-panes', '-a', '-F', '#{@sf-tab-conversation}').split()) == conversations
    p.mx('select-window', '-t', f'={p.name}:=main')
    p.mx('select-pane', '-t', pi)
    p.keys(pi, 'Escape', 'Space', 't', 'n')
    first = p.until('other tab', lambda: (now := p.panes()['PI']) != pi and now)
    p.see(first, 'To pi:main', 'first question', 'Completed in the background.')
    assert len(tabs.Provider.requests) == 1, 'reopening must not send anything'
    names = p.mx('list-windows', '-t', '=' + p.name, '-F', '#{window_name} #{window_active} #{pane_current_path}').splitlines()
    assert names[1] == f'Notes 0 {p.root}/src', names
    print('PASS: both conversations, the name, the unsent draft with its staged source, and the shell window are back')
    return source, first


def later(p, source, pi):
    # The file changes while the project is closed. The edit comes back, marked, and cannot overwrite it unasked.
    p.close('The rest comes back')
    queue = p.root / 'src/queue.txt'
    queue.write_text(queue.read_text() + 'written by someone else\n')
    p.terminal.close()
    p.terminal = e2e.Terminal(p.launcher, p.env, p.root)  # opened as you would, in a terminal of another height
    p.until('attached', lambda: p.pump() or p.mx('list-clients', '-F', '#{session_name}') == p.name)
    sizes = p.mx('display-message', '-pt', '=' + p.name + ':', '#{client_width}x#{client_height} #{window_width}x#{window_height} #{window_panes}')
    assert sizes == '160x46 160x45 3', sizes
    source, pi = p.ready()
    p.until('edit is back', lambda: p.ask(source, 'getbufline("src/queue.txt", 34)[0]') == 'an edit that was never saved')
    assert p.ask(source, 'getbufvar("src/queue.txt","sf_conflict")') == '1'
    print('PASS: an edit whose file changed meanwhile is marked')

    # Pi was selected before the client attached. Neovim may never receive an initial FocusLost.
    assert p.mx('list-clients', '-F', '#{@sf-role}') == 'PI'
    mauve = '48;2;203;166;247'
    def lit(pane):
        return mauve in p.mx('capture-pane', '-ept', pane, '-S', '0', '-E', '1')
    p.until('restored Pi alone appears focused', lambda: p.pump() or lit(pi) and not lit(source))
    p.mx('select-pane', '-t', source)
    p.until('Neovim alone appears focused', lambda: p.pump() or lit(source) and not lit(pi))
    p.mx('select-pane', '-t', pi)
    p.until('Pi alone appears focused again', lambda: p.pump() or lit(pi) and not lit(source))
    print('PASS: only the pane receiving keys is highlighted after restore and when switching')

    # Thrown away on purpose stays thrown away. Ctrl-S r is the same task again.
    p.keys(source, 'Escape', ':', 'q', 'a', '!', 'Enter')
    p.until('exited', lambda: p.mx('display-message', '-pt', source, '#{pane_dead}') == '1')
    p.mx('respawn-pane', '-t', source)
    p.ready()
    p.until('files are back', lambda: 'src/retry.txt' in p.windows(source))
    left = p.ask(source, "json_encode(map(filter(getbufinfo({'bufmodified':1}),{_,b->getbufvar(b.bufnr,'&buftype')==''}),{_,b->[b.name,getbufline(b.bufnr,34),getbufvar(b.bufnr,'&buftype')]}))")
    assert left == '[]', (left, [x.name for x in (p.tmp / 'state/nvim-source-first/swap').iterdir()], (p.tmp / f'state/source-first/restore/{p.name}.main/editor.json').read_text()[:300])
    names = [x.name for x in (p.tmp / 'state/nvim-source-first/swap').iterdir()]
    assert len(names) == len({x[:-4] for x in names}) and all(x.endswith('.swp') for x in names), names
    print('PASS: discarded edits stay discarded; a restarted Neovim shows its files again')

    # The power goes. Nobody asks Neovim or Pi anything.
    p.do(source, 'tabfirst', "lua vim.fn.win_gotoid(vim.fn.bufwinid('src/send.txt'))", 'call setline(1, "typed just before the crash")')
    time.sleep(3.2)
    p.until('noted', lambda: json.loads((p.tmp / f'state/source-first/restore/{p.name}.json').read_text())['windows'][0]['task'] == 'main')
    pids = p.mx('list-panes', '-a', '-F', '#{pane_pid}').split() + [p.mx('display-message', '-p', '#{pid}')]
    children = subprocess.run(['pgrep', '-P', ','.join(pids)], text=True, capture_output=True).stdout.split()
    subprocess.run(['kill', '-9', *pids, *children], capture_output=True)
    p.terminal.close()
    time.sleep(.5)
    p.open()
    source, pi = p.ready()
    p.until('typed text', lambda: p.ask(source, 'getbufline("src/send.txt", 1)[0]') == 'typed just before the crash')
    assert p.ask(source, 'mode()') == 'n', p.screen(source)
    p.see(pi, 'first question')
    p.do(source, 'undo')
    print('PASS: after a crash the files, the edit and the conversation are back, and nothing asks about recovery files')


def tasks(p):
    # Two tasks and an open Changes view. The view is not a file, and is not brought back as one.
    p.run(p.launcher, '--detach', '--task', 'retry-limits', p.root)
    other, helper = p.ready('retry-limits')
    p.do(other, 'wincmd l', 'edit src/queue.txt', '7')
    p.type(helper, 'only for this task')
    p.see(helper, 'only for this task')
    source, _ = p.ready()
    p.do(source, 'write! src/send.txt', 'edit! src/send.txt')
    p.keys(source, 'Escape', 'Space', 'g', 'd')
    p.see(source, 'src/send.txt')
    p.mx('select-window', '-t', f'={p.name}:=retry-limits')
    time.sleep(.5)
    p.attach()
    p.close('The rest comes back')
    p.open()
    source, _ = p.ready()
    other, helper = p.ready('retry-limits')
    names = p.mx('list-windows', '-t', '=' + p.name, '-F', '#{window_name}#{window_active}').split()
    assert names == ['main0', 'Notes0', 'retry-limits1'], names
    p.until('task file', lambda: 'src/queue.txt' in p.windows(other))
    assert p.ask(other, 'line(".")') == '7' and '/retry-limits' in p.ask(other, 'getcwd()')
    p.see(helper, 'only for this task')
    p.until('main file', lambda: 'src/send.txt' in p.windows(source))
    assert all(name == '' or name.startswith(('src/', 'NvimTree')) for tab in json.loads(p.windows(source)) for name, *_ in tab), p.windows(source)
    print('PASS: every task window is back with its own files and draft, and the one you were in is in front')


def damaged(p):
    server = int(p.mx('display-message', '-p', '#{pid}'))
    p.mx('kill-server')
    p.terminal.close()
    end = time.monotonic() + 10
    while subprocess.run(['kill', '-0', str(server)], capture_output=True).returncode == 0:
        assert time.monotonic() < end
        time.sleep(.05)
    keep = p.tmp / f'state/source-first/restore'
    (keep / f'{p.name}.main/editor.json').write_text('{"version":1,"session":"this is not a session","drafts":[7]}')
    (keep / f'{p.name}.main/window.json').write_text('{"version":1,"layout":"x; kill-server","panes":[{"role":"SOURCE"},{"role":"PI"},{"run":"rm"}],"tabs":[{"id":"$(touch pwned)"}]}')
    (keep / f'{p.name}.json').write_text('{"version":1,"root":"' + str(p.root) + '","windows":[{"task":"main"},{"task":"../x"},{"task":"gone"},{"name":"a","plain":{"panes":[]}},7]}')
    p.open()
    source, pi = p.ready()
    p.see(source, 'Files')
    p.see(pi, 'To pi:main')
    assert not list(p.tmp.rglob('pwned')) and not list((p.tmp / 'state/source-first/worktrees').glob('*/gone'))
    print('PASS: damaged files still open a usable project')


if __name__ == '__main__':
    tabs.Provider.release.set()
    with tempfile.TemporaryDirectory(prefix='sf-restore.', dir='/tmp', ignore_cleanup_errors=True) as temp:
        with ThreadingHTTPServer(('127.0.0.1', 0), tabs.Provider) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            project = Project(Path(temp).resolve(), server.server_port, e2e.installed_runtime(ROOT))
            try:
                source, pi = everything(project)
                later(project, source, pi)
                tasks(project)
                damaged(project)
            finally:
                subprocess.run(['tmux', '-S', str(project.sock), 'kill-server'], env=project.env, capture_output=True)
                server.shutdown()
