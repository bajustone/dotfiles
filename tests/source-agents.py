"""Real Pi and Neovim observing a synthetic pi-subagents RPC; nothing may reach a model."""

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
calls = []

# Answers the public in-process RPC from control.json, and records every request
# before looking at its method so a send, steer or stop could not go unnoticed.
FIXTURE = """
import { appendFileSync, readFileSync } from "node:fs";
const root = ROOT;
const rpc = "subagents:rpc:v1:";
const log = entry => appendFileSync(root + "/log.jsonl", JSON.stringify(entry) + "\\n");
const read = () => readFileSync(root + "/control.json", "utf8");
export default function(pi) {
  let id, timer, seen = read();
  pi.on("session_start", (_, ctx) => {
    id = ctx.sessionManager.getSessionId();
    timer = setInterval(() => {
      const next = read();
      if (next === seen) return;
      seen = next;
      pi.events.emit(JSON.parse(next).event, {});
    }, 50);
  });
  pi.on("session_shutdown", () => clearInterval(timer));
  pi.on("input", () => log({ submitted: "input" }));
  pi.on("before_agent_start", () => log({ submitted: "agent" }));
  pi.events.on(rpc + "request", r => {
    log({ version: r.version, method: r.method, id: typeof r.requestId, params: r.params });
    const { session, entries, runs } = JSON.parse(read());
    const data = {
      ping: { version: 1, session: { sessionId: session || id }, capabilities: { fleetStatus: { version: 1 } } },
      status: { fleet: { version: 1, totalActive: entries.length, omitted: 0, entries }, asyncSnapshot: { version: 1, runs } },
    }[r.method];
    pi.events.emit(rpc + "reply:" + r.requestId, { version: 1, requestId: r.requestId, success: !!data, data });
  });
}
"""


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        calls.append(self.path)
        self.send_error(500)


def child(name, role, goal, activity):
    return dict(key='fixture:' + name, agent=name, role=role, goal=goal, activity=activity,
                model='loopback/' + name + '-model', effort='high', startedAt=1)


SCOUT = child('scout-kid', 'explorer', 'Map the fixture', 'reading demo')
WORKER = child('worker-kid', 'builder', 'Patch the fixture', 'editing demo')
CRITIC = child('critic-kid', 'reviewer', 'Judge the fixture', 'comparing demo')


def exercise(tmp, port):
    agent, project = tmp / 'agent', tmp / 'project'
    project.mkdir()
    (project / 'sample.txt').write_text('fixture\n')
    (agent / 'extensions').mkdir(parents=True)
    fixture = agent / 'extensions/subagents.ts'
    fixture.write_text(FIXTURE.replace('ROOT', json.dumps(str(tmp))))
    log = tmp / 'log.jsonl'
    log.touch()
    provider = dict(baseUrl=f'http://127.0.0.1:{port}/v1', api='openai-completions',
                    apiKey='mock', models=[dict(id='fixture-a', reasoning=True)])
    (agent / 'models.json').write_text(json.dumps(dict(providers=dict(loopback=provider))))
    (agent / 'settings.json').write_text(json.dumps(dict(defaultProvider='loopback',
                                                        defaultModel='fixture-a', defaultThinkingLevel='low')))
    env = {k: os.environ[k] for k in ('PATH', 'HOME', 'LANG', 'SHELL', 'TMPDIR') if k in os.environ}
    env.update(XDG_STATE_HOME=str(tmp / 'state'), XDG_DATA_HOME=str(tmp / 'data'),
               XDG_CACHE_HOME=str(tmp / 'cache'), XDG_CONFIG_HOME=str(tmp / 'config'),
               PI_CODING_AGENT_DIR=str(agent), PI_OFFLINE='1', npm_config_offline='true',
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1')
    sock = tmp / 'state/source-first/tmux.sock'

    def history():
        out = subprocess.check_output([launcher, '--history', '--json'], cwd=project, env=env, text=True)
        return json.loads(out)['rows']

    def control(*entries, session=None, event="subagent:jobs-changed", recent=()):
        # Replace atomically: the fixture polls this file.
        runs = list(recent)
        (tmp / 'control.next').write_text(json.dumps(dict(session=session, entries=entries, event=event, runs=runs)))
        (tmp / 'control.next').replace(tmp / 'control.json')

    def mx(*args):
        return subprocess.check_output(['tmux', '-S', str(sock), *args], env=env, text=True).rstrip()

    def screen(target):
        return mx('capture-pane', '-pt', target)

    def until(check, what, timeout=8):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if check():
                return
            time.sleep(.07)
        raise AssertionError(f'{what}\nPI\n{screen(pane)}\nSOURCE\n{screen(source)}\n{log.read_text()}')

    def wait(expected, target=None):
        until(lambda: expected in screen(target or pane), f'Missing: {expected}')

    def chosen(label):
        until(lambda: selected(mx('capture-pane', '-ept', pane), label), f'Not selected: {label}')

    def gone(text, target=None):
        until(lambda: text not in screen(target or pane), f'Still shown: {text}')

    def keys(*data, target=None):
        mx('send-keys', '-t', target or pane, *data)
        time.sleep(.15)

    def option(name):
        return mx('display-message', '-pt', pane, '#{@sf-' + name + '}')

    def children(expected):
        until(lambda: option('children') == expected, f'@sf-children is not {expected}')
        assert option('state') == 'idle', option('state')
        assert option('owner') and option('owner') == option('context'), option('owner')

    def logged():
        return [json.loads(line) for line in log.read_text().splitlines()]

    def observed_only():
        for entry in logged():
            assert entry.get('method') in ('ping', 'status'), entry
            assert entry == dict(version=1, method=entry['method'], id='string', params={}), entry
        assert not calls, calls

    def focused():
        return mx('list-panes', '-t', pane, '-f', '#{pane_active}', '-F', '#{pane_id}')

    def reload():
        previous = option('context')
        keys('C-c')
        keys('-l', '/reload')
        wait('/reload')
        keys('S-Enter')
        wait('Slash input → pi:main')
        keys('C-y')
        until(lambda: option('context') not in ('', previous), 'No new endpoint after reload')
        until(lambda: option('owner') == option('context'), 'Stale state owner after reload')

    client = None
    # Already finished when the adapter opened. Do not log as a new completion.
    control(SCOUT, WORKER, recent=[dict(id='old-run', state='complete', agent='secret-name')])
    try:
        for arg in (['--setup-pi'], ['--detach', project]):
            subprocess.run([launcher, *arg], env=env, check=True)
        source, pane = mx('list-panes', '-a', '-F', '#{pane_id}').splitlines()
        wait('To pi:main')
        children('2')
        # An unfocused pane shows no key hints; F7 carries the live count.
        assert 'F7 agents' not in screen(pane)
        assert [r['method'] for r in logged()[:2]] == ['ping', 'status'], logged()
        listing = subprocess.check_output([launcher, '--fleet'], env=env, text=True)
        assert listing.splitlines()[1].split()[:3] == ['idle', '2', 'main'], listing
        print('PASS: idle lead publishes owner and numeric child count through --fleet')

        mx('select-pane', '-t', source)
        keys('-l', 'unsent draft')
        wait('unsent draft')
        keys('F7')
        wait('Agents  2 active')
        wait('Reporting to pi:main, now idle')
        chosen('scout-kid · explorer')
        wait('Map the fixture')
        wait('  worker-kid · builder')
        assert 'unsent draft' in screen(pane)
        keys('j')
        chosen('worker-kid')
        keys('k')
        chosen('scout-kid')
        keys('j', 'Enter')
        wait('Goal: Patch the fixture')
        wait('editing demo')
        wait('Reports to pi:main')
        wait('Inspecting a child does not redirect')
        wait('loopback/worker-kid-model · high')
        assert 'scout-kid' not in screen(pane)
        # None of the prompt's submit, confirm or interrupt keys may act here.
        keys('S-Enter', 'M-Enter', 'C-y', 'F8', 'C-q', 'x')
        wait('Goal: Patch the fixture')
        keys('Escape')
        chosen('worker-kid')
        gone('Goal:')
        keys('Escape')
        wait('unsent draft')
        gone('Agents  ')
        keys('-l', ' kept')
        wait('unsent draft kept')
        assert 'Ctrl-Y send' not in screen(pane) and focused() == source
        observed_only()
        print('PASS: F7 list, j/k, detail, Esc Esc; draft and Insert mode preserved')

        keys(':e sample.txt', 'Enter', target=source)
        keys('Space', 'p', 't', target=source)
        wait('Agents   Checks', source)
        for text in ('scout-kid · explorer', 'worker-kid · builder', '2 active'):
            wait(text, source)
        assert 'Goal Map the fixture' in ' '.join(screen(source).split())
        assert focused() == source and 'unsent draft kept' in screen(pane)
        assert 'Agents  ' not in screen(pane)
        # A control client makes the window visible without feeding either TUI.
        client = subprocess.Popen(['tmux', '-S', sock, '-C', 'attach-session', '-f', 'ignore-size'],
                                  env=env, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL)
        keys('j', target=source)
        until(lambda: 'Goal Patch the fixture' in ' '.join(screen(source).split()), 'worker details')
        # An editor hidden by another task should not keep sampling children.
        here = mx('display-message', '-pt', source, '#{window_id}')
        other = mx('new-window', '-P', '-F', '#{window_id}', 'sleep 60')
        before = len(logged())
        time.sleep(2.3)
        assert len(logged()) == before
        mx('select-window', '-t', here)
        mx('kill-window', '-t', other)
        # No event: the live drawer must rediscover changes on its own, and
        # follow an opaque identity rather than a row number after a reorder.
        control(WORKER, CRITIC, event='fixture:silent')
        until(lambda: 'critic-kid' in screen(source), 'no live refresh', 5)
        assert 'Goal Patch the fixture' in ' '.join(screen(source).split())
        keys('T', target=source)
        wait('Take over:', source)
        keys('Enter', target=source)  # safe default is cancel
        wait('T take over', source)
        assert 'Lead tools held' not in screen(pane)
        keys('T', target=source)
        wait('Take over:', source)
        keys('y', target=source)
        wait('Lead tools held')
        wait('H hand back', source)
        wait('2 active', source)
        assert 'unsent draft kept' in screen(pane) and focused() == source
        keys('H', target=source)
        wait('Hand back:', source)
        keys('y', target=source)
        gone('Lead tools held')
        wait('T take over', source)
        assert 'unsent draft kept' in screen(pane)
        control(event='fixture:silent')
        until(lambda: 'No active children reported' in screen(source), 'no completion', 5)
        control(SCOUT, session='different', event='fixture:silent')
        until(lambda: 'Child status unavailable' in screen(source), 'not unknown', 5)
        assert '? active' in screen(source) and 'No active' not in screen(source)
        control(SCOUT, WORKER, event='fixture:silent')
        until(lambda: 'worker-kid' in screen(source), 'no recovery', 5)
        keys('q', target=source)
        gone('T take over', source)
        before = len(logged())
        time.sleep(2.4)
        assert len(logged()) == before, 'drawer kept polling'
        assert 'fixture' in screen(source) and focused() == source
        observed_only()
        print('PASS: live drawer follows identity across reorder, completion, unknown, recovery; q stops polling')
        print('PASS: confirmed lead-only hold and handback preserve children, focus and draft; no submissions')

        rows = history()
        assert [r['state'] for r in rows if r['kind'] == 'tools'] == ['released', 'held'], rows
        assert any(r['kind'] == 'fleet' and r['state'] == 'unknown' and 'count' not in r for r in rows), rows
        assert any(r['kind'] == 'fleet' and r.get('count') == 0 for r in rows), rows
        children_seen = [r for r in rows if r['kind'] == 'child']
        assert len({r['ref'] for r in children_seen}) == 3 and all(r['state'] == 'active' for r in children_seen)
        recent = [dict(id='finished-run', state='failed', agent='private-name', progressText='raw tool output')]
        control(SCOUT, WORKER, recent=recent)
        until(lambda: any(r['kind'] == 'child' and r['state'] == 'failed' for r in history()), 'no terminal event')
        control(WORKER, SCOUT, recent=recent)
        keys('F7')
        wait('private-name')
        control(SCOUT, WORKER, recent=recent)
        chosen('scout-kid')
        rows = history()
        assert len([r for r in rows if r['kind'] == 'child' and r['state'] == 'failed']) == 1, rows
        assert all(s not in json.dumps(rows) for s in ('scout-kid', 'fixture:', 'raw tool output', 'finished-run',
                                                      'private-name', 'unsent draft', 'Patch the fixture'))
        assert focused() == source and 'unsent draft kept' in screen(pane)
        print('PASS: only observed outcomes, no refresh duplicates, no child names, goals, output or draft in history')
        keys('Escape')
        control(SCOUT, WORKER)
        keys('F7')
        chosen('scout-kid')
        keys('j')
        chosen('worker-kid')
        keys('Enter')
        wait('Goal: Patch the fixture')
        control(SCOUT, CRITIC, child('extra-kid', 'helper', 'Extra', 'waiting'))
        children('3')
        wait('no longer listed')
        assert 'critic-kid' not in screen(pane)
        keys('Escape')
        wait('critic-kid · reviewer')
        gone('worker-kid')
        # An open inspector in Pi does not block, or get replaced by, the drawer.
        keys('Space', 'p', 't', target=source)
        wait('critic-kid · reviewer', source)
        assert 'Agents  3 active' in screen(pane) and focused() == source
        keys('q', target=source)
        gone('Agents   Checks', source)
        keys('Escape')
        wait('unsent draft kept')
        observed_only()
        print('PASS: live child changes, removed detail stays pinned to its identity')

        control(event='subagent:foreground-complete')
        children('0')
        keys('F7')
        wait('Agents  0 active')
        wait('No agents here yet')
        keys('Escape')
        control(SCOUT, event='subagent:slash:started')
        children('1')
        control(SCOUT, CRITIC, event='subagent:slash:update')
        children('2')
        control(event='subagent:slash:response')
        children('0')
        print('PASS: slash launch from idle, live changes and foreground completion')

        before = len(logged())
        control(SCOUT, session='another-session')
        children('?')  # revalidate even before a reload
        reload()
        until(lambda: any(r['method'] == 'ping' for r in logged()[before:]), 'No ping after reload')
        before = len(logged())
        keys('F7')
        wait('Child status unavailable')
        assert 'scout-kid' not in screen(pane)
        children('?')
        until(lambda: len(logged()) > before, 'Opening the inspector did not retry')
        keys('Space', 'p', 't', target=source)
        wait('Child status unavailable', source)
        assert 'scout-kid' not in screen(source)
        keys('q', target=source)
        assert {r['method'] for r in logged()[before:]} == {'ping'}, logged()[before:]
        control(CRITIC)
        wait('critic-kid')
        children('1')
        keys('Escape')
        observed_only()
        print('PASS: another session is never queried for children; matching session recovers')

        # A confirmation cannot silently retarget after Pi gets a new adapter.
        keys('Space', 'p', 't', target=source)
        wait('critic-kid', source)
        keys('T', target=source)
        wait('Take over:', source)
        reload()
        keys('y', target=source)
        wait('Lead changed', source)
        assert 'Lead tools held' not in screen(pane)
        keys('q', target=source)
        print('PASS: no takeover replay into a reloaded session')
        fixture.unlink()
        before = len(logged())
        reload()
        keys('F7')
        wait('Child status unavailable')
        assert 'critic-kid' not in screen(pane)
        children('?')
        keys('Space', 'p', 't', target=source)
        wait('Child status unavailable', source)
        assert 'critic-kid' not in screen(source) and focused() == source
        keys('q', target=source)
        keys('Escape')
        keys('-l', 'still editable')
        wait('still editable')
        assert len(logged()) == before
        observed_only()
        print('PASS: missing pi-subagents reported as unknown, editor still usable')
    finally:
        if sock.exists():
            # Wait for netrw history and shutdown hooks before deleting XDG roots.
            pids = mx('list-panes', '-a', '-F', '#{pane_pid}').splitlines()
            subprocess.run(['tmux', '-S', sock, 'kill-server'], env=env, check=False)
            if client:
                client.communicate(timeout=4)
            end = time.monotonic() + 3
            for pid in pids:
                while time.monotonic() < end:
                    try:
                        os.kill(int(pid), 0)
                    except ProcessLookupError:
                        break
                    time.sleep(.05)


with tempfile.TemporaryDirectory(prefix='sf-agents.', dir='/tmp') as temp:
    with ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            exercise(Path(temp).resolve(), server.server_port)
        finally:
            server.shutdown()
