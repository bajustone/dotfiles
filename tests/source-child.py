"""Real Pi 1.12 lead with live pi-subagents children, on a synthetic loopback model.

Optional and macOS-only: needs the managed Pi 1.12.0 release, pi-subagents and the
pinned pi-vim package already installed. sandbox-exec denies writes to the home
directory, reads of the user's Pi credentials, and any network except loopback.
Run with --takeover to interrupt the lead and let a background writer finish.
"""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from source_runtime import MISE_DATA, selected
import shutil
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = ROOT / 'scripts/.local/bin/source-first'
USER_PI = Path.home() / '.pi/agent'
PI = USER_PI / 'install/releases/1.12.0/node_modules/@earendil-works/pi-coding-agent'
SUBAGENTS = USER_PI / 'npm/node_modules/pi-subagents'
PI_VIM = Path.home() / '.local/share/source-first/pi-vim-0.16.0/package'
PRIVATE = ('auth.json', 'mcp-auth.json', 'settings.json', 'models.json', 'mcp.json', 'trust.json', 'sessions')
requests = []

PROBE = """
import { appendFileSync } from "node:fs";
const log = process.env.SF_PROBE_LOG;
const RPC = "subagents:rpc:v1:";
export default function(pi) {
  const write = record => appendFileSync(log, JSON.stringify({ at: Date.now(), ...record }) + "\\n");
  for (const name of [RPC + "ready", "subagent:jobs-changed", "subagent:async-started",
                      "subagent:child-status", "subagent:async-complete", "subagent:process-terminal"])
    pi.events.on(name, () => write({ event: name }));
  let serial = 0;
  function call(ctx, method) {
    const requestId = "sf-probe-" + ++serial;
    const session = ctx.sessionManager.getSessionId();
    let emitting = true;
    pi.events.on(RPC + "reply:" + requestId, reply => write({ method, session, sync: emitting, reply }));
    pi.events.emit(RPC + "request", { version: 1, requestId, method, source: { extension: "sf-probe" } });
    emitting = false;
  }
  pi.on("session_start", (event, ctx) => write({ start: event.reason, session: ctx.sessionManager.getSessionId() }));
  pi.registerShortcut("ctrl+alt+p", { handler: ctx => { call(ctx, "ping"); call(ctx, "status"); } });
}
"""


class Provider(BaseHTTPRequestHandler):
    gate = None
    takeover = '--takeover' in sys.argv

    def log_message(self, *_):
        pass

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        model, role = payload['model'], payload['messages'][-1]['role']
        first = not any(seen == model for seen, _ in requests)
        requests.append((model, role))
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def chunk(delta, finish=None):
            body = dict(id='sf', object='chat.completion.chunk', model=model,
                        choices=[dict(index=0, delta=delta, finish_reason=finish)])
            self.wfile.write(f'data: {json.dumps(body)}\n\n'.encode())

        def tools(*calls):
            chunk(dict(tool_calls=[dict(index=i, id=f'sf_{model}_{i}', type='function',
                                        function=dict(name=name, arguments=json.dumps(args)))
                                   for i, (name, args) in enumerate(calls)]))
            chunk({}, 'tool_calls')

        try:
            chunk(dict(role='assistant'))
            if model == 'fixture-lead' and first:
                tools(('subagent', dict(agent='lane', task='BACKGROUND_TASK', label='Map login flow')),
                      ('subagent', dict(agent='lane', task='FOREGROUND_TASK', label='Check retries',
                                        model='loopback/fixture-fore', **{'async': False})))
            elif model != 'fixture-lead' and role != 'tool':
                # Hold each child inside a real tool until the test opens its gate.
                hold = f'n=0; while [ ! -e {self.gate}/{model} ] && [ $n -lt 600 ]; do sleep .1; n=$((n+1)); done'
                if self.takeover and model == 'fixture-back':
                    hold += f'; if [ -e {self.gate}/{model} ]; then echo background-later >> {self.gate.parent}/project/demo.txt; fi'
                tools(('bash', dict(command=hold)))
            else:
                chunk(dict(content='LEAD_DONE' if model == 'fixture-lead' else 'CHILD_DONE'))
                chunk({}, 'stop')
            self.wfile.write(b'data: [DONE]\n\n')
        except (BrokenPipeError, ConnectionResetError):
            pass


def sandbox():
    denied = '\n'.join(f'(deny file-read* (subpath "{USER_PI / name}"))' for name in PRIVATE)
    return f"""(version 1)(allow default)
(deny network-outbound (remote ip))
(allow network-outbound (remote ip "localhost:*"))
(deny file-write* (subpath "{Path.home()}"))
{denied}"""


def exercise(tmp, port):
    agent, project, tools = tmp / 'agent', tmp / 'project', tmp / 'bin'
    log = tmp / 'probe.jsonl'
    for path in (agent / 'extensions', agent / 'agents', project, tools, tmp / 'home', tmp / 't', Provider.gate):
        path.mkdir(parents=True)
    (project / 'demo.txt').write_text('local-fixture\n')
    (agent / 'extensions/probe.ts').write_text(PROBE)
    (agent / 'agents/lane.md').write_text(
        '---\nname: lane\ndescription: Loopback fixture\ntools: bash\n'
        'model: loopback/fixture-back\nthinking: low\n---\nFollow the fixture.\n')
    provider = dict(baseUrl=f'http://127.0.0.1:{port}/v1', api='openai-completions', apiKey='mock',
                    models=[dict(id=name, reasoning=True)
                            for name in ('fixture-lead', 'fixture-back', 'fixture-fore')])
    (agent / 'models.json').write_text(json.dumps(dict(providers=dict(loopback=provider))))
    (agent / 'settings.json').write_text(json.dumps(dict(
        defaultProvider='loopback', defaultModel='fixture-lead', defaultThinkingLevel='low',
        extensions=[str(SUBAGENTS / 'index.js')])))

    # Pin the release: an inherited PI_PACKAGE_DIR silently redirects Pi to another
    # version, so nothing is copied from the caller's environment except locale.
    (tools / 'pi').symlink_to(PI / 'dist/bundle/cli.js')
    for name in ('node', 'nvim', 'tmux', 'git'):
        (tools / name).symlink_to(os.path.realpath(shutil.which(name)))
    env = dict(MISE_DATA_DIR=MISE_DATA, PATH=f'{tools}:/usr/bin:/bin:/usr/sbin:/sbin', HOME=str(tmp / 'home'), SHELL='/bin/sh',
               LANG=os.environ.get('LANG', 'en_US.UTF-8'), TMPDIR=str(tmp / 't'),
               XDG_STATE_HOME=str(tmp / 'state'), XDG_DATA_HOME=str(tmp / 'data'),
               XDG_CACHE_HOME=str(tmp / 'cache'), XDG_CONFIG_HOME=str(tmp / 'config'),
               PI_CODING_AGENT_DIR=str(agent), PI_SUBAGENTS_TEMP_ROOT=str(tmp / 'runs'),
               PI_OFFLINE='1', npm_config_offline='true', SF_PROBE_LOG=str(log))
    if Provider.takeover:
        env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1')
        for args in (['init', '-q'], ['add', 'demo.txt'],
                     ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', 'base']):
            subprocess.run([tools / 'git', *args], cwd=project, env=env, check=True)
    version = subprocess.check_output([tools / 'pi', '--version'], env=env, text=True).strip()
    assert version == '1.12.0', version
    shutil.copytree(PI_VIM, tmp / 'data/source-first/pi-vim-0.16.0/package')
    sock = tmp / 'state/source-first/tmux.sock'

    def mx(*args):
        return subprocess.check_output(['tmux', '-S', str(sock), *args], env=env, text=True).rstrip()

    def screen():
        return mx('capture-pane', '-pt', pane)

    def records():
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def history():
        raw = subprocess.check_output([LAUNCHER, '--history', '--json'], cwd=project, env=env, text=True)
        assert not any(w in raw for w in ('BACKGROUND_TASK', 'FOREGROUND_TASK', str(tmp), 'Map login flow'))
        return json.loads(raw)['rows']

    def until(check, what, timeout=20):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            value = check()
            if value:
                return value
            time.sleep(.1)
        raise AssertionError(f'Missing: {what}\n{screen()}\nRequests: {requests}\nProbe: {records()[-6:]}')

    def wait(text, timeout=20):
        until(lambda: text in screen(), text, timeout)

    def keys(*data):
        mx('send-keys', '-t', pane, *data)
        time.sleep(.13)

    def confirm(text):
        keys('-l', text)
        wait(text)
        keys('S-Enter')
        wait('Ctrl-Y send')
        keys('C-y')

    def poll():
        """Ping and status replies for one shortcut press."""
        seen = len(records())
        keys('C-M-p')

        def pair():
            found = {r['method']: r for r in records()[seen:] if 'method' in r}
            return found if len(found) == 2 else None
        found = until(pair, 'RPC replies')
        assert all(r['reply']['success'] for r in found.values()), found
        return found['ping'], found['status']

    def fleet_when(check, what, timeout=20):
        def attempt():
            status = poll()[1]
            return status if check(status['reply']['data']['fleet']) else None
        return until(attempt, what, timeout)

    try:
        for arg in (['--setup-pi'], ['--detach', project]):
            subprocess.run(['sandbox-exec', '-p', sandbox(), LAUNCHER, *arg], env=env, check=True)
        pane = mx('list-panes', '-a', '-F', '#{pane_id}').splitlines()[1]
        wait('To pi:main')
        ping, status = poll()
        data = ping['reply']['data']
        assert data['capabilities']['fleetStatus'] == {'version': 1}, data
        assert data['session']['sessionId'] == ping['session'], ping
        assert status['reply']['data']['fleet']['totalActive'] == 0, status
        assert not requests
        lead = ping['session']
        print('PASS: Pi', version, 'idle ping/status; reply during emit: ping', ping['sync'], 'status', status['sync'])

        confirm('start the fixture children')
        status = fleet_when(lambda f: f['totalActive'] == 2 and all(e.get('activity') for e in f['entries']),
                            'two live children running a tool', 40)
        assert status['session'] == lead, status
        fleet = status['reply']['data']['fleet']
        print('LIVE FLEET:', json.dumps(fleet, indent=1))
        entries = {e['model'].split('/')[-1].split(':')[0]: e for e in fleet['entries']}
        assert set(entries) == {'fixture-back', 'fixture-fore'}, fleet
        assert all(e['agent'] == 'lane' and 'bash' in e['activity'] for e in entries.values()), fleet
        assert len({e['key'] for e in entries.values()}) == 2 and fleet['omitted'] == 0, fleet
        assert not any(w in json.dumps(fleet) for w in ('BACKGROUND_TASK', 'FOREGROUND_TASK', str(tmp))), fleet
        assert {m for m, _ in requests} == {'fixture-lead', 'fixture-back', 'fixture-fore'}, requests
        until(lambda: len({r['ref'] for r in history() if r['kind'] == 'child' and r['state'] == 'active'
                           and r['session'] == lead}) >= 2, 'two observed active child identities')
        print('PASS: live background and foreground children in data.fleet, metadata only in history')

        # Match whole panel rows: pi-subagents' own widget also prints the label.
        keys('-l', 'unsent draft')
        wait('unsent draft')
        keys('F7')
        wait('Agents  2 active')
        wait('now working')
        wait('lane · Map login flow')
        for _ in range(2):
            keys('k')
        keys('j')
        until(lambda: selected(mx('capture-pane', '-ept', pane), 'lane · Map login flow'), 'Selected child')
        keys('Enter')
        wait('Esc back')
        wait('loopback/fixture-back · low')
        wait('bash')
        keys('Escape')
        wait('Esc close')
        keys('Escape')
        until(lambda: 'Agents  ' not in screen(), 'F7 closed by Escape')
        wait('unsent draft')
        keys('C-c')
        assert poll()[1]['reply']['data']['fleet']['totalActive'] == 2
        print('PASS: F7 rows and child details; Escape goes back, then restores the draft; children keep running')

        if Provider.takeover:
            source = mx('list-panes', '-a', '-F', '#{pane_id}').splitlines()[0]

            def nvim(*seq):
                mx('send-keys', '-t', source, *seq)
                time.sleep(.15)

            def shown(text):
                until(lambda: text in mx('capture-pane', '-pt', source), text, 8)

            nvim(':e demo.txt', 'Enter')
            nvim('A', '-my-unsaved-change', 'Escape')
            keys('-l', 'pending question')
            nvim('Space', 'p', 't')
            shown('2 active')
            nvim('T')
            shown('Take over:')
            nvim('y')
            wait('Lead tools held')
            shown('Wait for the lead')
            assert 'H hand back' not in mx('capture-pane', '-pt', source)
            nvim('H')
            shown('Wait for the lead')
            wait('Lead tools held')
            keys('F8')
            until(lambda: mx('display-message', '-pt', pane, '#{@sf-state} #{@sf-children}') == 'stopped 1',
                  'one background child remains after F8')
            wait('1 still active')
            wait('pending question')
            nvim('r')
            shown('1 active')
            shown('Map login flow')
            shown('not a lock')
            shown('H hand back')
            nvim('q')
            (Provider.gate / 'fixture-back').touch()
            disk = project / 'demo.txt'
            late = 'local-fixture\nbackground-later\n'
            until(lambda: disk.read_text() == late, 'background tool finished after F8')
            nvim('Space', 'w', 'w')
            shown('Disk changed')
            assert disk.read_text() == late
            nvim('Space', 'g', 'u')
            shown('background-later')
            shown('my-unsaved-change')
            wait('pending question')
            wait('Lead tools held')
            fleet_when(lambda f: f['totalActive'] == 0, 'child finished')
            print('PASS: real background writer survives a held/interrupted lead; guarded save protects both edits and draft')
            return

        keys_before = {name: e['key'] for name, e in entries.items()}
        (Provider.gate / 'fixture-fore').touch()
        status = fleet_when(lambda f: f['totalActive'] == 1, 'foreground child finished')
        entry = status['reply']['data']['fleet']['entries'][0]
        assert entry['key'] == keys_before['fixture-back'], (entry, keys_before)
        (Provider.gate / 'fixture-back').touch()
        fleet_when(lambda f: f['totalActive'] == 0, 'background child finished')
        until(lambda: any(r.get('event') == 'subagent:async-complete' for r in records()), 'async completion')
        wait('LEAD_DONE')
        keys('F7')
        wait('complete')
        keys('Escape')
        until(lambda: 'Agents  ' not in screen(), 'F7 closed by Escape')
        until(lambda: any(r['kind'] == 'child' and r['state'] == 'complete' and r['session'] == lead
                          for r in history()), 'observed completion on the original session')
        print('PASS: children leave the fleet as they finish; F7 and history include the observed outcome')

        time.sleep(1)
        confirm('/new')
        until(lambda: any(r.get('start') == 'new' for r in records()), 'new session')
        wait('To pi:main')
        ping, status = poll()
        assert ping['session'] != lead, ping
        assert ping['reply']['data']['session']['sessionId'] == status['session'] == ping['session'], ping
        assert status['reply']['data']['fleet']['totalActive'] == 0, status
        print('PASS: /new changes the session ID; ping follows it and the fleet is empty')
        counts = {}
        for record in records():
            if 'event' in record:
                counts[record['event']] = counts.get(record['event'], 0) + 1
        print('EVENTS:', json.dumps(counts))
    finally:
        for name in ('fixture-fore', 'fixture-back'):
            (Provider.gate / name).touch()
        if sock.exists():
            pids = mx('list-panes', '-a', '-F', '#{pane_pid}').splitlines()
            subprocess.run(['tmux', '-S', sock, 'kill-server'], env=env, check=False)
            end = time.monotonic() + 5
            for pid in pids:
                while time.monotonic() < end:
                    try:
                        os.kill(int(pid), 0)
                    except ProcessLookupError:
                        break
                    time.sleep(.05)


if __name__ == '__main__':
    missing = [str(p) for p in (PI / 'package.json', SUBAGENTS / 'index.js', PI_VIM / 'index.ts') if not p.is_file()]
    if missing or not shutil.which('sandbox-exec'):
        sys.exit(f'source-child: skipped, missing {missing or "sandbox-exec"}')
    with tempfile.TemporaryDirectory(prefix='sf-child-test.', dir='/tmp') as temp:
        Provider.gate = Path(temp).resolve() / 'gate'
        with ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                exercise(Path(temp).resolve(), server.server_port)
            finally:
                server.shutdown()
