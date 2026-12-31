"""Drive the task fleet on a disposable server with stub applications; no network."""

import fcntl
import json
import os
from pathlib import Path
import pty
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

repo = Path(__file__).resolve().parents[1]
launcher = repo / 'scripts/.local/bin/source-first'
sys.dont_write_bytecode = True
from source_runtime import BUN, MISE_DATA
PAIR = 'ab' * 16


class Client:
    """A real attached terminal, needed to observe popups and switch-client."""

    def __init__(self, args, env):
        self.pid, self.fd = pty.fork()
        if not self.pid:
            os.execvpe(args[0], args, env)
        self.resize(150, 40)
        self.seen = b''

    def resize(self, cols, rows):
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))

    def read(self, seconds=.05):
        while select.select([self.fd], [], [], seconds)[0]:
            try:
                data = os.read(self.fd, 65536)
            except OSError:
                return
            if not data:
                return
            self.seen += data

    def wait(self, *texts):
        end = time.monotonic() + 30
        while time.monotonic() < end:
            self.read()
            if all(text in self.seen for text in texts):
                seen, self.seen = self.seen, b''
                return seen
        raise AssertionError(f'{texts!r} not shown; got {self.seen[-1500:]!r}')

    def press(self, data):
        os.write(self.fd, data)

    def close(self):
        # A stuck picker must fail the test, not hang its cleanup.
        os.kill(self.pid, signal.SIGKILL)
        os.close(self.fd)
        os.waitpid(self.pid, 0)


def exercise(tmp):
    stubs = tmp / 'bin'
    stubs.mkdir()
    for name in ('pi', 'nvim', 'open', 'ghostty'):
        script = 'exec cat' if name in ('pi', 'nvim') else f'printf "%s\\n" "$@" > {tmp}/gui'
        (stubs / name).write_text(f'#!/bin/sh\n{script}\n')
        (stubs / name).chmod(0o755)
    env = {k: os.environ[k] for k in ('PATH', 'LANG', 'SHELL', 'TMPDIR') if k in os.environ}
    env.update(PATH=f'{stubs}:{launcher.parent}:{env["PATH"]}', TERM='xterm-256color',
               HOME=str(tmp / 'home'), MISE_DATA_DIR=MISE_DATA,
               XDG_STATE_HOME=str(tmp / 'state'), XDG_DATA_HOME=str(tmp / 'data'),
               XDG_CACHE_HOME=str(tmp / 'cache'), XDG_CONFIG_HOME=str(tmp / 'config'),
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1',
               # A caller's fzf defaults must not be able to accept a row or run a command.
               FZF_DEFAULT_OPTS=f'--select-1 --exit-0 --bind=start:execute-silent(touch\\ {tmp}/pwned)+accept')
    sock = tmp / 'state/source-first/tmux.sock'
    project = tmp / 'héllo #{session_name} $(touch pwned)'
    project.mkdir()

    def run(*args, **extra):
        return subprocess.check_output(args, cwd=tmp, env={**env, **extra}, text=True).strip()

    def mx(*args):
        return run('tmux', '-u', '-S', sock, *args)

    def fails(message, *args, **extra):
        result = subprocess.run([launcher, *args], cwd=tmp, env={**env, **extra}, text=True,
                                stdin=subprocess.DEVNULL, capture_output=True)
        assert result.returncode and message in result.stderr, result

    def shape():
        return mx('list-panes', '-a', '-F', '#{session_id}#{window_id}#{pane_id}#{pane_pid}')

    def fleet(**extra):
        """Map task to (state, children)."""
        lines = run(launcher, '--fleet', **extra).splitlines()[1:]
        return {line.split()[2]: tuple(line.split()[:2]) for line in lines}

    def report(pane, state, children='0', **override):
        token = f'{PAIR}:{mx("display-message", "-pt", pane, "#{pane_pid}")}:aB3xYz'
        values = {'context': token, 'owner': token, 'state': state, 'children': children,
                  'window': '', 'pid': '', **override}
        for name, value in values.items():
            mx('set-option', '-p', '-t', pane, '@sf-' + name, value)

    def fzf(script):
        """Put a scripted fzf first on PATH for one invocation."""
        folder = Path(tempfile.mkdtemp(prefix='fzf.', dir=tmp))
        # The script sees one task per line. The picker gets an empty query and an ID.
        (folder / 'fzf').write_text('#!/bin/bash\nout=$(tr "\\n\\0" " \\n" | { ' + script + '\n}) || exit\n'
                                    'printf "\\0%s\\0" "$(head -1 <<< "$out" | cut -f1)"\n')
        (folder / 'fzf').chmod(0o755)
        return {'PATH': f'{folder}:{env["PATH"]}'}

    # Reading must not create a state directory or start a server.
    assert run(launcher, '--fleet') == 'No live Source First tasks.'
    fails('no live tasks', '--pick-agent')
    fails('only lists tasks', '--fleet', '--detach')
    fails('not allowed with', '--fleet', '--pick-agent')
    assert not (tmp / 'state').exists()
    print('PASS: empty fleet starts nothing')

    run('git', 'init', '-q', project)
    run('git', '-C', project, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid',
        'commit', '-q', '--allow-empty', '-m', 'base')
    try:
        name = run(launcher, '--detach', project, PI_PACKAGE_DIR='/stale')
        assert 'PI_PACKAGE_DIR' not in mx('show-environment', '-g')
        for task in ('retry', 'docs'):
            run(launcher, '--detach', '--task', task, project)
        panes = dict(row.split('|') for row in
                     mx('list-panes', '-a', '-F', '#{@sf-task}:#{@sf-role}|#{pane_id}').splitlines())
        main, retry, docs = (panes[task + ':PI'] for task in ('main', 'retry', 'docs'))

        # An old window without metadata must not disappear without a warning.
        mx('set-option', '-wu', '-t', main, '@sf-project')
        listing = subprocess.run([launcher, '--fleet'], env=env, text=True, capture_output=True, check=True)
        assert '1 older or unrecognised' in listing.stderr and 'Ctrl-S w' in listing.stderr, listing
        mx('set-option', '-w', '-t', main, '@sf-project', name)
        # Only an owner matching the live context and pane PID may supply telemetry.
        assert set(fleet().values()) == {('unavailable', '-')}
        for state in ('idle', 'working', 'waiting', 'done', 'error', 'stopped'):
            report(retry, state, '3')
            assert fleet() == {'main': ('unavailable', '-'), 'retry': (state, '3'), 'docs': ('unavailable', '-')}
        assert fleet(LC_ALL='C')['retry'] == ('stopped', '3')
        assert run(launcher, '--fleet').splitlines()[0].split()[:3] == ['LEAD', 'ACTIVE', 'TASK']
        for state, count, compact, lead in (
            ('stopped', '1', '1 active · lead stopped', 'lead stopped'), ('done', '2', '2 active · lead done', 'lead done'),
            ('waiting', '3', 'waiting for you · 3 active', 'needs you'), ('error', '4', 'error · 4 active', 'error'),
            ('idle', '2', '2 active · lead idle', 'lead idle'), ('done', '?', '? active · lead done', 'lead done'),
        ):
            report(retry, state, count)
            # Accept either layout according to the invoking terminal width.
            active = '[?]' if count == '?' else count
            pattern = f'{compact.replace("?", "[?]")}|{lead} +.* / retry +{active} +[[:xdigit:]]{{4}} ·'
            match = f'''sed -E $'s/\x1b\\\\[[0-9;]*m//g' | grep -E '{pattern}' '''
            assert run(launcher, '--detach', '--pick-agent', **fzf(match)) == name + ':retry'
        for count in ('?', '1private', '10000', '00'):
            report(retry, 'working', count)
            assert fleet()['retry'] == ('working', '-')
        print('PASS: fleet separates lead and active entries; picker shows attention, remaining work and unknown counts')
        stale = f'{PAIR}:1:aB3xYz'
        for override in ({'owner': ''}, {'owner': stale}, {'context': stale, 'owner': stale},
                         {'context': '', 'owner': ''}, {'context': 'junk', 'owner': 'junk'},
                         {'window': '@99'}, {'pid': '1'}, {'state': 'winning'}, {'state': '#{session_name}'}):
            report(retry, **{'state': 'working', **override})
            assert fleet()['retry'] == ('unavailable', '-'), override
        window, pid = mx('display-message', '-pt', retry, '#{window_id} #{pane_pid}').split()
        report(retry, 'done', window=window, pid=pid)
        assert fleet()['retry'] == ('done', '0')
        # An embedded newline cannot add a row or impersonate another task.
        report(retry, 'idle\n$0\t@0\tforged\tidle')
        assert fleet() == {'main': ('unavailable', '-'), 'retry': ('missing', '-'), 'docs': ('unavailable', '-')}
        report(retry, 'waiting', '2')
        assert repr(str(project)) in run(launcher, '--fleet')
        print('PASS: owned telemetry only, malformed and stale values rejected, literal paths')

        # Selection returns the task without creating, focusing or typing.
        before = shape()
        active = mx('list-windows', '-a', '-F', '#{window_id}#{window_active}')
        choose = fzf('grep -m1 retry')
        assert run(launcher, '--detach', '--pick-agent', **choose) == name + ':retry'
        for code in (1, 130):
            assert run(launcher, '--detach', '--pick-agent', **fzf(f'exit {code}')) == ''
        fails('unknown task selection', '--detach', '--pick-agent', **fzf('echo "99\tidle"'))
        fails('originating client or pane changed', '--pick-agent', '--origin', '/dev/none|$0|@0|%0', **choose)
        # Enter can overtake the search. The typed name decides, not the old highlight.
        hasty = 'case "$*" in *--filter=*) exec ' + shutil.which('fzf') + ' "$@";; esac; printf "retry\\0000\\000"'
        folder = fzf('')['PATH'].split(':')[0]
        (Path(folder) / 'fzf').write_text('#!/bin/sh\n' + hasty + '\n')
        assert run(launcher, '--detach', '--pick-agent', PATH=f'{folder}:{env["PATH"]}') == name + ':retry'
        (Path(folder) / 'fzf').write_text('#!/bin/sh\n' + hasty.replace('retry', 'nothing-like-it') + '\n')
        assert run(launcher, '--detach', '--pick-agent', PATH=f'{folder}:{env["PATH"]}') == ''
        # Telemetry may move while the picker is open. Identity may not.
        tm = f'tmux -S {sock}'
        assert run(launcher, '--detach', '--pick-agent',
                   **fzf(f'{tm} set -p -t {retry} @sf-state done; grep retry')) == name + ':retry'
        fails('changed; reopen', '--detach', '--pick-agent',
              **fzf(f'{tm} set -p -t {retry} @sf-context {stale}; grep retry'))
        report(retry, 'waiting', '2')
        fails('changed; reopen', '--detach', '--pick-agent',
              **fzf(f'{tm} set -w -t {retry} @sf-task other; grep retry'))
        mx('set-option', '-w', '-t', retry, '@sf-task', 'retry')
        work = tmp / 'state/source-first/worktrees' / name / 'retry'
        branch = f'sf/{name[-12:]}/retry'
        run('git', '-C', work, 'branch', '-m', 'moved')
        fails('inspect before resuming', '--detach', '--pick-agent', **choose)
        run('git', '-C', work, 'branch', '-m', branch)
        assert shape() == before and mx('list-windows', '-a', '-F', '#{window_id}#{window_active}') == active
        print('PASS: exact selection, cancellation, branch and identity rechecks; nothing created')

        mx('swap-pane', '-d', '-s', main, '-t', retry)
        assert {fleet()[task][0] for task in ('main', 'retry')} == {'ambiguous'}
        fails('ambiguous Pi pane', '--detach', '--pick-agent', **choose)
        mx('swap-pane', '-d', '-s', main, '-t', retry)
        mx('set-option', '-w', '-t', docs, '@sf-task', 'retry')
        assert fleet() == {'main': ('unavailable', '-'), 'retry': ('ambiguous', '-')}
        fails('ambiguous Pi pane', '--detach', '--pick-agent', **choose)
        mx('set-option', '-w', '-t', docs, '@sf-task', 'docs')
        assert shape() == before
        print('PASS: swapped panes and duplicate tasks refused')

        # Real terminal, the Ctrl-S f binding and fzf. Keep a draft and Pi focus in retry.
        mx('send-keys', '-t', retry, '-l', 'unsent draft')
        mx('select-pane', '-t', retry)
        client = Client(['tmux', '-S', str(sock), 'attach-session', '-t', '=' + name + ':=main'], env)
        other = Client(['tmux', '-S', str(sock), 'attach-session', '-t', '=' + name + ':=main'], env)
        terminals = [client, other]
        try:
            def focus():
                for terminal in terminals:
                    terminal.read()
                return mx('display-message', '-pt', '=' + name + ':', '#{window_name} #{pane_id}')

            def wait_focus(expected):
                end = time.monotonic() + 30
                while focus() != expected:
                    assert time.monotonic() < end, (focus(), expected, client.seen[-1500:])

            client.wait(b'main')
            home = focus()
            assert home == 'main ' + panes['main:SOURCE']
            client.press(b'\x13f')
            seen = client.wait(b'Agent fleet', b'Project / task', b'Active', b'Enter go there', b'Switches task, sends nothing')
            assert b'Ghostty  /  ' not in seen
            time.sleep(.3)
            assert focus() == home and not (tmp / 'pwned').exists()
            client.press(b'\x1b')
            # Match this server's clients only, not a picker the user has open.
            ttys = '|'.join(mx('list-clients', '-F', '#{client_name}').splitlines())
            end = time.monotonic() + 30
            while subprocess.run(['pgrep', '-f', f'pick-agent --origin ({ttys})[|]'],
                                 stdout=subprocess.DEVNULL).returncode == 0:
                focus()
                assert time.monotonic() < end
            time.sleep(.3)
            assert focus() == home
            client.resize(78, 24)
            time.sleep(.3)
            client.press(b'\x13f')
            client.wait(b'agent fleet', b'Enter choose', b'Ctrl-S f')
            client.press(b'retry')
            time.sleep(.4)
            assert focus() == home
            client.press(b'\r')
            wait_focus('retry ' + retry)
            assert 'unsent draft' in mx('capture-pane', '-pt', retry)
            assert shape() == before
            client.resize(150, 40)
            print('PASS: wide and compact popups need Enter; Esc cancels and switching keeps the Pi pane and draft')

            # Two clients show this pane, so an unnamed caller is ambiguous.
            inside = {'TMUX': f'{sock},1,0', 'TMUX_PANE': retry}
            fails('cannot identify the current client', '--pick-agent', **inside, **fzf('grep docs'))
            terminals.pop().close()
            end = time.monotonic() + 30
            while len(mx('list-clients').splitlines()) > 1 and time.monotonic() < end:
                time.sleep(.05)
            run(launcher, '--pick-agent', **inside, **fzf('grep docs'))
            wait_focus('docs ' + panes['docs:SOURCE'])
            # The origin moved while its picker was open.
            tty = mx('list-clients', '-F', '#{client_name}|#{session_id}|#{window_id}|#{pane_id}')
            fails('originating client or pane changed', '--pick-agent', '--origin', tty,
                  **fzf(f'{tm} select-window -t {main}; grep retry'))
            wait_focus(home)
            print('PASS: unnamed or moved clients refused')

            # The last check runs inside tmux, after every TypeScript check has passed.
            direct = ['tmux', '-S', str(sock)]
            def bun(code):
                return json.loads(run(str(BUN), '--no-install', '--no-env-file', '-e',
                                      f"import * as fleet from {str(repo / 'source-first/core/fleet.ts')!r};" + code))
            agent = bun(f'console.log(JSON.stringify(fleet.agents({json.dumps(direct)}, '
                        f'{json.dumps(str(sock.parent / "worktrees"))}, process.env).find(a => a.task === "retry")));')
            tty = tty.split('|')[0]
            for change in ({'pid': '1'}, {'pane': '%99'}, {'task': 'main'}, {'window': '@99'}, {'dead': '1'},
                           {'context': agent['context'][:-1] + '0'}):
                changed = {**agent, **change}
                error = bun(f'try {{ fleet.switchAgent({json.dumps(direct)}, '
                            f'Object.setPrototypeOf({json.dumps(changed)}, fleet.Agent.prototype), '
                            f'{json.dumps(tty)}, process.env); console.log(JSON.stringify("accepted")); }} '
                            'catch (error) { console.log(JSON.stringify(error.message)); }')
                assert 'changed; reopen' in error, (change, error)
                assert focus() == home
            bun(f'fleet.switchAgent({json.dumps(direct)}, '
                f'Object.setPrototypeOf({json.dumps(agent)}, fleet.Agent.prototype), '
                f'{json.dumps(tty)}, process.env); console.log("null");')
            wait_focus('retry ' + retry)
            mx('select-window', '-t', main)
            print('PASS: stale switches refused in the tmux command queue')
        finally:
            for terminal in terminals:
                terminal.close()

        # From a plain terminal, attach; from an unrelated tmux, open the GUI profile.
        outside = Client([str(launcher), '--pick-agent'], env)
        outside.wait(b'Enter go there')
        outside.press(b'retry')
        time.sleep(.4)
        outside.press(b'\r')
        outside.wait(b'unsent draft')
        outside.close()
        run(launcher, '--pick-agent', TMUX='/tmp/unrelated,1,0', TMUX_PANE='%0', **choose)
        target = mx('display-message', '-pt', retry, '#{session_id}:#{window_id}')
        assert (tmp / 'gui').read_text().splitlines()[-3:] == ['attach-session', '-t', target]
        assert shape() == before
        print('PASS: attach from a plain terminal and open a separate GUI from other tmux servers')

        # Exited panes stay visible; a respawn invalidates the old telemetry.
        report(docs, 'working')
        mx('respawn-pane', '-k', '-t', docs, 'exit 3')
        end = time.monotonic() + 30
        while mx('display-message', '-pt', docs, '#{pane_dead}') != '1' and time.monotonic() < end:
            time.sleep(.05)
        assert fleet()['docs'] == ('exited', '-')
        assert run(launcher, '--detach', '--pick-agent', **fzf('grep docs')) == name + ':docs'
        fails('changed; reopen', '--detach', '--pick-agent',
              **fzf(f'{tm} respawn-pane -t {docs} cat; grep docs'))
        assert fleet()['docs'] == ('unavailable', '-')
        mx('kill-pane', '-t', docs)
        assert fleet()['docs'] == ('missing', '-')
        fails('missing Pi pane', '--detach', '--pick-agent', **fzf('grep docs'))
        print('PASS: exited, restarted and missing Pi panes')

        mx('set-option', '-g', '@source-first-profile', '0')
        fails('unrelated or incompatible', '--fleet')
        mx('set-option', '-g', '@source-first-profile', '1')
    finally:
        if sock.exists():
            subprocess.run(['tmux', '-S', sock, 'kill-server'], env=env, check=False)
    end = time.monotonic() + 30
    while subprocess.run(['tmux', '-N', '-S', sock, 'list-sessions'], env=env,
                         capture_output=True).returncode == 0:
        assert time.monotonic() < end
        time.sleep(.05)
    assert run(launcher, '--fleet') == 'No live Source First tasks.'
    assert not list(tmp.rglob('pwned'))
    print('PASS: stopped and unrelated servers')


subprocess.run([BUN, 'test', 'core/fleet.test.ts'], cwd=repo / 'source-first', check=True)

with tempfile.TemporaryDirectory(prefix='sf-fleet.', dir='/tmp') as temp:
    exercise(Path(temp).resolve())
