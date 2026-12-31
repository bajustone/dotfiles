"""Exercise actual Neovim -> Pi context routing; no external provider."""

import os
from pathlib import Path
import subprocess
import tempfile
import time

launcher = Path(__file__).resolve().parents[1] / 'scripts/.local/bin/source-first'


def exercise(tmp):
    env = {k: os.environ[k] for k in ('PATH', 'HOME', 'LANG', 'SHELL', 'TMPDIR') if k in os.environ}
    env.update(XDG_STATE_HOME=str(tmp / 'state'), XDG_DATA_HOME=str(tmp / 'data'),
               XDG_CACHE_HOME=str(tmp / 'cache'), XDG_CONFIG_HOME=str(tmp / 'config'),
               PI_CODING_AGENT_DIR=str(tmp / 'agent'), PI_OFFLINE='1', npm_config_offline='true',
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1')
    sock = tmp / 'state/source-first/tmux.sock'
    project = tmp / 'test checkout'
    project.mkdir()
    (tmp / 'agent').mkdir()
    (project / 'test.txt').write_text('héllo world\nkept on disk\n')

    def run(*args):
        return subprocess.check_output(args, cwd=project, env=env, text=True).strip()

    def mx(*args):
        return run('tmux', '-S', sock, *args)

    def keys(pane, *seq):
        mx('send-keys', '-t', pane, *seq)
        time.sleep(.16)

    def screen(pane):
        return mx('capture-pane', '-pt', pane)

    def wait(pane, expected):
        end = time.monotonic() + 8
        while time.monotonic() < end:
            if expected in screen(pane):
                return
            time.sleep(.07)
        raise AssertionError(f'{expected!r} missing from {pane}\n{screen(pane)}')

    def registration(pane, previous=None):
        # The first editor render can precede the socket listen callback.
        end = time.monotonic() + 5
        while time.monotonic() < end:
            token = mx('display-message', '-pt', pane, '#{@sf-context}')
            if token and token != previous:
                return token
            time.sleep(.05)
        raise AssertionError(f'No new context endpoint for {pane}\\n{screen(pane)}')

    def windows():
        rows = mx('list-panes', '-a', '-F', '#{@sf-task}:#{@sf-role}:#{pane_id}').splitlines()
        return {row.rsplit(':', 1)[0]: row.rsplit(':', 1)[1] for row in rows}

    run('git', 'init', '-q')
    run('git', 'add', 'test.txt')
    run('git', '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
    run(launcher, '--setup-pi')
    try:
        run(launcher, '--detach', '.')
        run(launcher, '--detach', '--task', 'review', '.')
        panes = windows()
        a, b = panes['main:SOURCE'], panes['review:SOURCE']
        lead, review = panes['main:PI'], panes['review:PI']
        for source, pi, name in ((a, lead, 'main'), (b, review, 'review')):
            wait(pi, f'To pi:{name}')
            assert registration(pi)
            keys(source, ':e test.txt', 'Enter')
        keys(lead, '-l', 'main draft')
        keys(review, '-l', 'task draft')
        keys(a, 'v', '2', 'l', 'Space', 'p', 'a')
        wait(lead, '1 staged')
        keys(lead, 'S-Enter')
        wait(lead, 'hél')
        assert 'héllo' not in screen(lead) and 'staged ·' not in screen(review)
        keys(lead, 'Escape')
        keys(a, 'Escape')
        keys(b, 'G', 'A', '-unsaved', 'Escape')
        keys(b, 'Space', 'p', 'a')
        wait(review, 'CODE  test.txt:2 (unsaved)')
        keys(review, 'S-Enter')
        wait(review, 'kept on disk-unsaved')
        keys(review, 'Escape')
        assert 'task draft' in screen(review) and 'main draft' in screen(lead)
        assert 'unsaved' not in screen(lead)
        print('PASS: Unicode character selection, independent main and task drafts and staged snapshots')

        mx('swap-pane', '-d', '-s', lead, '-t', review)
        keys(a, 'Space', 'p', 'b')
        wait(a, 'paired lead unavailable')
        assert all('1 staged' in screen(pi) for pi in (lead, review))
        mx('swap-pane', '-d', '-s', lead, '-t', review)
        mx('move-window', '-s', mx('display-message', '-pt', review, '#{window_id}'), '-t', ':7')
        keys(b, 'Space', 'p', 'b')
        wait(review, '2 staged')
        assert '1 staged' in screen(lead)
        print('PASS: swapped leads refused, renumbered task still reachable')

        saved = registration(lead)
        keys(lead, 'F6', 'd', 'C-c')
        keys(lead, 'C-d')
        wait(lead, 'Ctrl-S r restarts')
        keys(a, 'Space', 'p', 'l')
        wait(a, 'no longer live')
        mx('respawn-pane', '-t', lead)
        wait(lead, 'To pi:main')
        fresh = registration(lead, saved)
        assert fresh and fresh != saved and 'staged ·' not in screen(lead)
        mx('set-option', '-p', '-t', lead, '@sf-context', saved)
        keys(a, 'Space', 'p', 'b')
        wait(a, 'paired lead unavailable')
        mx('set-option', '-p', '-t', lead, '@sf-context', fresh)
        keys(a, 'Space', 'p', 'l')
        wait(lead, 'PATH  test.txt:1')
        assert '2 staged' in screen(review)
        print('PASS: dead and stale endpoints refused, fresh lead works, no context replay')
    finally:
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


with tempfile.TemporaryDirectory(prefix='sf-link.', dir='/tmp') as temp:
    exercise(Path(temp).resolve())
