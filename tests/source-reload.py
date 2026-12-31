"""Ctrl-S R: tmux, Neovim and Pi load their current version in place, and wait for a Pi that works."""
from http.server import ThreadingHTTPServer
import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('restore', ROOT / 'tests/source-restore.py')
restore = importlib.util.module_from_spec(spec)
spec.loader.exec_module(restore)
e2e, Provider = restore.e2e, restore.tabs.Provider


# What an MCP server looks like from outside: a process of its own under Pi, for as long as Pi runs.
HELPER = '''import { spawn } from "node:child_process";
export default function (pi) {
  let child;
  pi.on("session_start", () => { child ??= spawn("sleep", ["987"], { detached: true, stdio: "ignore" }); });
  pi.on("session_shutdown", () => { child?.kill(); child = undefined; });
}
'''


def exercise(p):
    (p.tmp / 'agent/extensions').mkdir()
    (p.tmp / 'agent/extensions/helper.ts').write_text(HELPER)
    p.open()
    source, pi = p.ready()
    p.terminal = e2e.Terminal(p.launcher, p.env, p.root)
    p.until('attached', lambda: p.pump() or p.mx('list-clients', '-F', '#{session_name}') == p.name)

    def pid(pane):
        return p.mx('display-message', '-pt', pane, '#{pane_pid}')

    def reload(*expected):
        p.terminal.output = b''
        p.terminal.press(e2e.PREFIX, 'R')
        end = time.monotonic() + 15
        while not all(word in p.terminal.tail() for word in expected):
            assert time.monotonic() < end, (expected, p.terminal.tail())
            p.pump()

    def replaced(pane, old):
        p.until('replaced', lambda: p.pump() or pid(pane) != old and p.mx('display-message', '-pt', pane, '#{@sf-pid}#{pane_dead}') == pid(pane) + '0')

    p.until('a helper runs under Pi', lambda: subprocess.run(['pgrep', '-P', pid(pi), 'sleep'], capture_output=True).returncode == 0)
    p.do(source, 'wincmd l', 'edit src/send.txt', '120', 'vsplit src/retry.txt', '80', 'call setline(81, "not saved yet")')
    p.mx('select-pane', '-t', pi)
    p.type(pi, 'first question')
    p.keys(pi, 'C-y')
    p.see(pi, 'Completed in the background.')
    p.keys(pi, 'Escape', 'Space', 't', 'o')
    second = p.until('second tab', lambda: (now := p.panes()['PI']) != pi and now)
    p.see(second, 'INSERT')
    p.keys(source, 'Space', 'p', 'a')
    p.see(second, '1 staged')
    p.type(second, 'a draft that stays')
    p.see(second, 'a draft that stays')
    time.sleep(.6)

    # A newer Pi prompt is waiting to be installed, and a tmux setting was changed.
    profile = next((p.tmp / 'data/source-first').glob('pi-vim-*/profile-*'))
    profile.rename(profile.with_name('profile-of-an-older-version'))
    p.mx('set-option', '-g', 'status-interval', '77')
    features = p.mx('show-options', '-s', 'terminal-features')
    ids = lambda: sorted(p.mx('list-panes', '-a', '-F', '#{s/.*://:@sf-tab-owner} #{@sf-tab-name} #{@sf-tab-conversation}').splitlines())
    before = p.windows(source), p.shape(), ids(), {x: pid(x) for x in (source, pi, second)}
    reload('Reloaded tmux, Neovim and Pi.')
    for pane in (pi, second):
        replaced(pane, before[3][pane])
    p.ready()
    p.until('files are back', lambda: p.windows(source) == before[0])
    p.see(second, 'a draft that stays', '1 staged')
    assert pid(source) != before[3][source] and (p.shape(), ids()) == before[1:3], (p.shape(), ids(), before)
    assert p.ask(source, 'getbufline("src/retry.txt", 81)[0]') == 'not saved yet' and p.ask(source, 'mode()') == 'n'
    assert profile.is_dir() and p.mx('show-options', '-gv', 'status-interval') == '3'
    assert p.mx('show-options', '-s', 'terminal-features') == features, 'loading tmux.conf twice adds up'
    p.keys(second, 'Escape', 'Space', 't', 'p')
    p.until('tabs still switch', lambda: p.panes()['PI'] == pi)
    p.see(pi, 'first question', 'Completed in the background.')
    assert len(Provider.requests) == 1
    print('PASS: all three load again in their places; files, edits, tabs, drafts and staged source stay')

    # A Pi that works finishes first. Neovim does not wait for it.
    Provider.release.clear()
    Provider.started.clear()
    p.keys(pi, 'i')
    p.type(pi, 'a long task')
    p.keys(pi, 'C-y')
    p.until('request', Provider.started.is_set)
    p.see(pi, 'a long task')
    p.until('working', lambda: p.mx('display-message', '-pt', pi, '#{@sf-state}') == 'working')
    busy, idle, editor = pid(pi), pid(second), pid(source)
    reload('Reloaded tmux', 'Pi is working, so it reloads when it is done.')
    replaced(second, idle)
    assert pid(pi) == busy and pid(source) != editor
    time.sleep(2)
    assert pid(pi) == busy
    Provider.release.set()
    replaced(pi, busy)
    p.until('told', lambda: p.pump() or 'Finished reloading this window.' in p.terminal.tail())
    p.see(pi, 'a long task', 'Completed in the background.')
    p.until('no longer waiting', lambda: not p.mx('display-message', '-pt', pi, '#{@sf-reload}'))
    print('PASS: a working Pi is left alone and reloads when its answer is complete')

    # A user shell command inside Pi is not a model turn, but is still work.
    p.see(pi, 'INSERT')
    p.type(pi, '!touch shell-started; while [ ! -f shell-release ]; do sleep .1; done; echo shell-done')
    p.keys(pi, 'C-y')
    p.until('shell is running', lambda: (p.root / 'shell-started').exists())
    old = pid(pi)
    reload('Pi is working, so it reloads when it is done.')
    assert pid(pi) == old
    (p.root / 'shell-release').touch()
    replaced(pi, old)
    p.until('no longer waiting', lambda: not p.mx('display-message', '-pt', pi, '#{@sf-reload}'))
    print('PASS: a shell command inside Pi finishes before reload; a helper process of an extension does not hold it up')

    # A Pi from before it could tell the two apart is not killed, and says why it refuses what is new.
    p.ready()
    p.mx('set-option', '-pu', '-t', pi, '@sf-shell')
    p.mx('set-option', '-p', '-t', pi, '@sf-adapter', 'profile-older')
    old = pid(pi)
    reload('too old to say what runs in it')
    assert pid(pi) == old
    p.ready()
    p.do(source, 'messages clear', r'lua SourceFirstPi.send({ kind = "plan", name = "", text = "x" })')
    p.until('another version', lambda: 'this Pi runs another version. Ctrl-S R updates it' in p.ask(source, 'execute("messages")'))
    p.mx('set-option', '-p', '-t', pi, '@sf-shell', '0')
    print('PASS: an older Pi with a process under it is left alone; a request it cannot understand names the cause')

    # What would be lost is not replaced.
    p.ready()
    p.do(source, 'enew', 'setlocal buftype=acwrite modified')
    editor = pid(source)
    reload('Neovim has edits that cannot be restored')
    assert pid(source) == editor
    p.do(source, 'bwipeout!')
    p.do(source, 'terminal sleep 60')
    editor = pid(source)
    p.see(pi, 'INSERT')
    p.type(pi, 'from an older version')
    p.until('draft known', lambda: p.mx('display-message', '-pt', pi, '#{@sf-tab-draft}') == '1')
    p.mx('set-option', '-pu', '-t', pi, '@sf-keeps')
    old = pid(pi)
    reload('Neovim runs a check or a terminal.', 'too old to keep its draft')
    assert (pid(source), pid(pi)) == (editor, old)
    p.see(pi, 'from an older version')
    print('PASS: a running terminal and a draft that cannot be kept are left alone, with the reason')

    # From a shell, also when Neovim has exited.
    p.mx('set-option', '-p', '-t', pi, '@sf-keeps', '1')
    p.do(source, 'bwipeout!', 'silent! wqa')
    p.keys(source, 'Escape', ':', 'q', 'a', '!', 'Enter')
    p.until('exited', lambda: p.mx('display-message', '-pt', source, '#{pane_dead}') == '1')
    shell = p.mx('split-window', '-v', '-l', '9', '-t', source, '-P', '-F', '#{pane_id}')
    p.mx('unbind-key', 'R')  # a server that was already running before the key was added
    p.type(shell, 'source-first --reload')
    p.keys(shell, 'Enter')
    replaced(pi, old)
    p.until('editor runs', lambda: p.mx('display-message', '-pt', source, '#{pane_dead}') == '0')
    p.see(pi, 'from an older version')
    assert '--reload' in p.mx('list-keys', '-T', 'prefix', 'R')
    assert p.mx('display-message', '-pt', shell, '#{pane_dead}') == '0'
    print('PASS: source-first --reload works from a shell and starts an exited Neovim')


if __name__ == '__main__':
    Provider.release.set()
    with tempfile.TemporaryDirectory(prefix='sf-reload.', dir='/tmp', ignore_cleanup_errors=True) as temp:
        with ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            project = restore.Project(Path(temp).resolve(), server.server_port, e2e.installed_runtime(ROOT))
            try:
                exercise(project)
            finally:
                subprocess.run(['tmux', '-S', str(project.sock), 'kill-server'], env=project.env, capture_output=True)
                server.shutdown()
