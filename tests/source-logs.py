"""The diagnostic log after real trouble: a frozen Pi, a killed tab, a broken editor. Nothing private may be in it."""
from http.server import ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / f'tests/source-{name}.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


tabs = load('tabs')
e2e = tabs.e2e


class Provider(tabs.Provider):
    """A model behind a proxy: the proxy accepts, starts a message and pings long before the model says anything."""
    accept, rest = threading.Event(), threading.Event()

    def do_POST(self):
        def send(delta, reason=None):
            body = dict(id='sf', model='no-send-fixture', object='chat.completion.chunk', choices=[dict(index=0, delta=delta, finish_reason=reason)])
            self.wfile.write(f'data: {json.dumps(body)}\n\n'.encode())
            self.wfile.flush()
        self.requests.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        self.started.set()
        self.accept.wait(35)
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        self.wfile.write(b': ping\n\n')
        send(dict(role='assistant', content=''))
        self.release.wait(35)
        send(dict(content='Completed in '))
        self.rest.wait(35)
        send(dict(content='the background.'))
        send({}, 'stop')
        self.wfile.write(b'data: [DONE]\n\n')


# tmux wakes a stopped program at once, so block Pi's event loop from inside instead.
FREEZE = '''import { existsSync } from "node:fs";
export default () => { setInterval(() => { while (existsSync(PATH)); }, 50).unref(); };
'''
# Like the real extension for a moment after a session change: it still reports for the one before.
AGENTS = '''export default pi => {
  const rpc = "subagents:rpc:v1:";
  let session = "before";
  pi.on("session_start", (_, ctx) => { setTimeout(() => { session = ctx.sessionManager.getSessionId(); pi.events.emit(rpc + "ready", {}); }, 700); });
  pi.events.on(rpc + "request", r => pi.events.emit(rpc + "reply:" + r.requestId, { version: 1, requestId: r.requestId, success: true, data: r.method === "ping"
    ? { version: 1, session: { sessionId: session }, capabilities: { fleetStatus: { version: 1 } } }
    : { fleet: { version: 1, totalActive: 0, omitted: 0, entries: [] } } }));
};
'''
SECRETS = ('canary', 'checkout', '/tmp', str(Path.home()), 'demo.txt', 'no-send-fixture', 'loopback')


def exercise(tmp, port):
    launcher = ROOT / e2e.LAUNCHER
    env = e2e.environment(tmp, launcher, port)
    freeze = tmp / 'freeze'
    (tmp / 'agent/extensions').mkdir()
    (tmp / 'agent/extensions/freeze.ts').write_text(FREEZE.replace('PATH', json.dumps(str(freeze))))
    (tmp / 'agent/extensions/agents.ts').write_text(AGENTS)
    project = tmp / 'checkout'
    project.mkdir()
    (project / 'demo.txt').write_text('canary source line\n')
    sock = tmp / 'state/source-first/tmux.sock'
    logs = tmp / 'state/source-first/logs'

    def run(*args, ok=True, **more):
        result = subprocess.run(list(map(str, args)), cwd=project, env={**env, **more}, text=True, stdin=subprocess.DEVNULL, capture_output=True, timeout=30)
        assert (result.returncode == 0) == ok, (args, result)
        return result.stdout.rstrip()

    def mx(*args):
        return run('tmux', '-S', sock, *args)

    def panes(role='PI'):
        rows = [row.split() for row in mx('list-panes', '-a', '-F', '#{@sf-role} #{pane_id} #{pane_pid} #{pane_dead}').splitlines()]
        return [(row[1], int(row[2])) for row in rows if row[0] == role and row[3] == '0']

    def screen(pane):
        return mx('capture-pane', '-pt', pane)

    def until(what, predicate, timeout=20):
        end = time.monotonic() + timeout
        while not (found := predicate()):
            assert time.monotonic() < end, f'{what}\n{screen(source)}\n{screen(panes()[0][0])}\n{run(launcher, "--logs")}'
            time.sleep(.1)
        return found

    def keys(pane, *seq):
        for key in seq:
            mx('send-keys', '-t', pane, key)
            time.sleep(.12)

    def diagnose(*args):
        return json.loads(run(launcher, '--diagnose', '--json', *args))

    def problems(report):
        return {p['code'] for p in report['problems']}

    def entries(*args):
        return [json.loads(line) for line in run(launcher, '--logs', '--json', '--limit', '5000', *args).splitlines()]

    run('git', 'init', '-q', '-b', 'canary-branch')
    run('git', 'add', '.')
    run('git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base')
    first = diagnose()
    assert first['recording'] == 'none' and 'not running' in first['now'] and first['gaps'], first
    run(launcher, '--setup-pi')
    try:
        run(launcher, '--detach', project)
        window = mx('display-message', '-p', '#{window_id}')
        mx('resize-window', '-t', window, '-x', 200, '-y', 50)
        source = panes('SOURCE')[0][0]
        pi, pid = panes()[0]
        until('Pi ready', lambda: 'To pi:main' in screen(pi))
        keys(source, ':edit', 'Space', 'demo.txt', 'Enter')
        until('open file', lambda: 'canary source' in screen(source))
        keys(source, 'Space', 'p', 'a')
        until('staged', lambda: '1 staged' in screen(pi))

        until('agents seen', lambda: [e['code'] for e in entries() if e['code'].startswith('agents.')] == ['agents.mismatch', 'agents.ok'])
        report = diagnose()
        assert any('agents.mismatch was over' in note for note in report['notes']), report['notes']
        assert {p['from'] for p in report['now']} == {'pi', 'nvim'} and all(isinstance(p['answer'], (int, float)) for p in report['now']), report['now']
        assert not report['gaps'] and not report['problems'] and not report['unfinished'], report
        sent = next(e for e in entries() if e['code'] == 'bridge.sent' and e['kind'] == 'code')
        story = [(e['from'], e['code']) for e in entries('--op', sent['op'])]
        assert sorted(story) == [('nvim', 'bridge.ok'), ('nvim', 'bridge.sent'), ('pi', 'bridge.answered'), ('pi', 'bridge.received')], story
        here = entries('--here')
        assert len(here) == len(entries()), entries()
        print('PASS: one action is followed across Neovim and Pi; a healthy workspace has no problems')

        # Several Pis log at once. One is closed by its user, one is killed.
        mx('select-pane', '-t', pi)
        keys(pi, 'Escape')
        for total in (2, 3):
            keys(panes()[0][0], 'Escape', 'Space', 't', 'o')
            until(f'{total} tabs', lambda: len(panes('PI-PARKED')) == total - 1 and 'INSERT' in screen(panes()[0][0]))
        shown = panes()[0][0]
        keys(shown, 'Escape', 'Space', 't', 'x')
        until('asks', lambda: 'Close pi:' in screen(shown))
        keys(shown, 'y')
        until('closed', lambda: len(panes('PI-PARKED')) == 1)
        until('goodbye', lambda: any(e['code'] == 'session.ended' for e in entries()))
        assert len([e for e in entries() if e['code'] == 'tab.closed']) == 1, entries()
        assert not {'tab.vanished', 'process.died'} & problems(diagnose()), diagnose()
        victim = panes('PI-PARKED')[0]
        if victim[0] == pi:
            keys(panes()[0][0], 'Escape', 'Space', 't', '1')
            until('first tab', lambda: panes()[0][0] == pi)
            victim = panes('PI-PARKED')[0]
        os.kill(victim[1], signal.SIGKILL)
        until('exit noticed', lambda: any(e['code'] == 'tab.exited' for e in entries()))
        report = diagnose()
        assert {'process.died', 'tab.exited'} <= problems(report), report['problems']
        assert any(p['pid'] == victim[1] and p['answer'] == 'exited' and p.get('exit') in ('signal KILL', 'signal 9') for p in report['now']), report['now']
        print('PASS: a killed Pi is reported with its signal, a tab closed by you is not')

        # The provider does not answer. This is what "Pi stopped responding" often is.
        mx('select-pane', '-t', pi)
        keys(pi, 'i')
        mx('send-keys', '-t', pi, '-l', 'canary prompt')
        keys(pi, 'C-y')
        until('request', Provider.started.is_set)
        time.sleep(2.2)

        def waiting():
            return {u['code']: u['note'] for u in diagnose()['unfinished']}
        assert waiting()['provider.sent'] == 'nothing has come back from the provider' and 'run.started' in waiting(), waiting()
        Provider.accept.set()
        until('accepted', lambda: any(e['code'] == 'provider.responded' for e in entries()))
        time.sleep(.5)
        assert 'no output from the model' in waiting()['provider.sent'], waiting()
        assert 'source-first-diagnose' in json.dumps(Provider.requests[0]), 'Pi was not told about the skill'
        Provider.release.set()
        until('first words', lambda: 'the model began' in waiting().get('provider.sent', ''))
        Provider.rest.set()
        until('answered', lambda: 'Completed in the background.' in screen(pi))
        until('run ended', lambda: any(e['code'] == 'run.done' for e in entries()))
        assert not [u for u in diagnose()['unfinished'] if u['who'] == f'Pi {pid}'], diagnose()
        print('PASS: a silent provider, a proxy without a model and a model that stopped halfway are told apart')

        # A frozen process logs nothing, so Neovim and --diagnose have to say it.
        freeze.touch()
        try:
            time.sleep(.3)
            keys(source, 'Escape', 'Space', 'p', 'a')
            until('timeout shown', lambda: 'context link unavailable' in ' '.join(screen(source).split()))
            report = diagnose()
            assert next(p for p in report['now'] if p['pid'] == pid)['answer'] == 'none', report['now']
            timeout = next(p for p in report['problems'] if p['code'] == 'bridge.timeout')
            assert timeout['ops'] and 'Whether Pi carried out' in timeout['unknown'], timeout
            text = run(launcher, '--diagnose')
            assert 'DOES NOT ANSWER' in text and 'source-first --explain bridge.timeout' in text, text
            time.sleep(1.5)
        finally:
            freeze.unlink()
        paused = until('pause', lambda: next((e for e in entries() if e['code'] == 'pi.paused' and e['pid'] == pid), None))
        assert paused['cpu'] > paused['ms'] * .5, paused
        keys(source, 'Enter')
        print('PASS: a frozen Pi is found from outside, with the action that waited for it')

        # A configuration that stops halfway still says so. This is how a new Neovim breaks it.
        broken = 'lua vim.keymap.set = function() error("canary error") end'
        subprocess.run(['nvim', '--headless', '-i', 'NONE', '-n', '--cmd', broken, '-u', str(ROOT / 'source-first/nvim/init.lua'),
                        '-c', 'lua vim.defer_fn(function() vim.cmd("qa!") end, 200)'],
                       cwd=project, env={**env, 'SOURCE_FIRST_PAIR': 'cd' * 16, 'NVIM_APPNAME': 'nvim-source-first'}, capture_output=True, timeout=20)
        run(ROOT / 'source-first/run', 'cli', '--doctor', ok=False, MISE_DATA_DIR=tmp / 'no-bun')
        run(launcher, '--detach', tmp / 'canary-missing', ok=False)
        assert {'editor.config_failed', 'launcher.missing_bun', 'launcher.failed'} <= problems(diagnose()), diagnose()['problems']
        print('PASS: a broken editor configuration, a missing Bun and a failed launch are recorded')

        written = ''.join(path.read_text() for path in logs.iterdir())
        assert written and not [word for word in SECRETS if word in written], [word for word in SECRETS if word in written]
        assert logs.stat().st_mode & 0o777 == 0o700 and all(path.stat().st_mode & 0o777 == 0o600 for path in logs.iterdir())
        report = run(launcher, '--diagnose')
        assert 'canary' not in report and len(report) < 12000, report
        print('PASS: no prompt, source, path, branch, model or error text in the log or the report')

        run(launcher, '--logs', 'off')
        size = len(entries())
        keys(source, 'Space', 'p', 'a')
        # The request that timed out did arrive in the end, as the report warned.
        until('still works', lambda: 'Already staged' in screen(source))
        assert len(entries()) == size and diagnose()['recording'] == 'off'
        run(launcher, '--logs', 'clear', ok=False)
        run(launcher, '--logs', 'clear', '--yes')
        assert not entries() and [path.name for path in logs.iterdir()] == ['off']
        run(launcher, '--logs', 'on')
        assert any('has no log' in gap for gap in diagnose()['gaps']), diagnose()['gaps']
        print('PASS: off, clear and on; a program without a log is reported as unknown')
    finally:
        for event in (Provider.accept, Provider.release, Provider.rest):
            event.set()
        processes = subprocess.run(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{pane_pid}'], env=env, capture_output=True, text=True)
        pids = [int(pid) for pid in processes.stdout.split() if pid.isdigit()]
        subprocess.run(['tmux', '-S', sock, 'kill-server'], env=env, capture_output=True)
        end = time.monotonic() + 5
        while any(e2e.alive(pid) for pid in pids) and time.monotonic() < end:
            time.sleep(.05)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='sf-logs.', dir='/tmp') as temp, ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            exercise(Path(temp).resolve(), server.server_port)
        finally:
            server.shutdown()
