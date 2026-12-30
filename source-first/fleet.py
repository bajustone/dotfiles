"""List live task leads and switch to one without creating or typing anything."""

from collections import Counter
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
from typing import NamedTuple

import picker
import projects


STATES = ('idle', 'working', 'waiting', 'done', 'error', 'stopped')
FIELDS = ('session_id', 'window_id', 'session_name', '@sf-project', '@sf-task', '@sf-root', '@sf-role',
          'pane_id', 'pane_pid', 'pane_dead', 'pane_start_path',
          '@sf-context', '@sf-owner', '@sf-window', '@sf-pid', '@sf-state', '@sf-children', '@sf-plain')


class Agent(NamedTuple):
    session: str
    window: str
    project: str
    task: str
    root: Path
    pane: str = ''
    pid: str = ''
    dead: str = ''
    context: str = ''
    state: str = 'missing'
    children: str = '-'

    @property
    def target(self):
        return f'{self.session}:{self.window}'

    @property
    def identity(self):
        # Telemetry can change while the picker is open; everything else must not.
        return self._replace(state='', children='')


def valid_context(token, pid):
    match = re.fullmatch('[0-9a-f]{32}:([0-9]+):[a-zA-Z0-9]{6}', token)
    return bool(match) and match[1] == pid


def panes(tmux, env):
    # Pane options are writable by anything running in that pane. Fence each row
    # with a nonce so an embedded newline or tab cannot forge another pane.
    nonce = secrets.token_hex(16)
    fmt = '\t'.join([nonce, *('#{' + field + '}' for field in FIELDS), nonce])
    # -N never starts a server; -u keeps tabs and paths intact in a C locale.
    result = subprocess.run([*tmux, '-N', '-u', 'show-options', '-gqv', '@source-first-profile',
                             ';', 'list-panes', '-a', '-F', fmt], env=env,
                            encoding='utf-8', errors='surrogateescape',
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode:
        if result.stderr.startswith('no server running'):
            return []
        sys.exit(f'source-first: cannot read the task server: {result.stderr.strip()!r}')
    profile, *rows = result.stdout.split('\n')
    if profile != '1':
        sys.exit('source-first: refusing to read an unrelated or incompatible server')
    records = []
    for row in rows:
        first, *values = row.split('\t')
        if first == nonce and len(values) == len(FIELDS) + 1 and values[-1] == nonce:
            records.append(dict(zip(FIELDS, values)))
    return records


def lead(agent, records, store):
    leads = [p for p in records if p['@sf-role'] == 'PI']
    if len(leads) != 1:
        return agent._replace(state='ambiguous') if leads else agent
    pane = leads[0]
    agent = agent._replace(pane=pane['pane_id'], pid=pane['pane_pid'], dead=pane['pane_dead'],
                           context=pane['@sf-context'], state='unavailable')
    # A swapped pane still has a valid context, but belongs to another checkout.
    checkout = agent.root if agent.task == 'main' else store / agent.project / agent.task
    if pane['pane_start_path'] != str(checkout):
        return agent._replace(state='ambiguous')
    if agent.dead != '0':
        return agent._replace(state='exited')
    if (pane['@sf-owner'] == agent.context and valid_context(agent.context, agent.pid)
            # Published by newer adapters; older ones leave both empty.
            and pane['@sf-window'] in ('', agent.window) and pane['@sf-pid'] in ('', agent.pid)
            and pane['@sf-state'] in STATES):
        children = pane['@sf-children']
        return agent._replace(state=pane['@sf-state'],
                              children=children if re.fullmatch('[0-9]{1,4}', children) else '-')
    return agent


def agents(tmux, store, env, warn=False):
    windows = {}
    skipped = set()
    for pane in panes(tmux, env):
        root, project, task = Path(pane['@sf-root']), pane['@sf-project'], pane['@sf-task']
        if (root.is_absolute() and projects.identity(root) == project == pane['session_name']
                and re.fullmatch('[a-z][a-z0-9_-]{0,31}', task)):
            agent = Agent(pane['session_id'], pane['window_id'], project, task, root)
            windows.setdefault(agent, []).append(pane)
        elif pane['@sf-plain'] != '1':  # a shell or tool window from Ctrl-S o
            skipped.add(pane['window_id'])
    if warn and skipped:
        print(f'source-first: {len(skipped)} older or unrecognised window(s) not shown; inspect with Ctrl-S w',
              file=sys.stderr)
    found = [lead(agent, records, store) for agent, records in windows.items()]
    count = Counter((agent.project, agent.task) for agent in found)
    return [agent if count[agent.project, agent.task] == 1 else agent._replace(state='ambiguous', children='-')
            for agent in found]


def rows(found):
    width = max(len(agent.task) for agent in found)
    # repr escapes terminal controls and bidirectional overrides in a checkout path.
    return [f'{agent.state:11}  {agent.children:>4}  {agent.task:{width}}  '
            f'{agent.project[-4:]}  {str(agent.root)!r}' for agent in found]


def show(found):
    if not found:
        print('No live Source First tasks.')
        return
    print('STATE        LIVE  TASK · CHECKOUT · PROJECT')
    print('\n'.join(rows(found)))


def pick(found, env):
    if not shutil.which('fzf'):
        sys.exit('source-first: task search needs fzf; use --fleet to list tasks')
    if not found:
        sys.exit('source-first: no live tasks; open a project first')
    # Whoever is waiting for you comes first; otherwise keep the server's order.
    found = sorted(found, key=lambda agent: agent.state not in ('waiting', 'error'))
    cells = max(12, picker.columns() - 5)
    lines = []
    for agent in found:
        status, color = picker.activity([agent])
        if agent.state in ('ambiguous', 'missing'):
            status = agent.state + ' Pi pane'
        elif agent.children not in ('-', '0'):
            status += f' · {agent.children} active'
        lines.append(picker.row(f'{agent.task} · {picker.safe(agent.root.name)}', status, color,
                                f'{agent.project[-4:]} · {picker.path_label(agent.root)}', cells))
    chosen, _ = picker.pick('agent fleet', 'Ctrl-S f · switches task, sends nothing' if cells >= 76 else 'Ctrl-S f · switch task',
                            'Switch task…', lines, env)
    if chosen is None:
        sys.exit('source-first: unknown task selection')
    agent = found[chosen]
    if agent.state in ('ambiguous', 'missing'):
        sys.exit(f'source-first: {agent.state} Pi pane for task {agent.task}; inspect it with Ctrl-S w')
    return agent


def verify(tmux, agent, store, env):
    if not agent.root.is_dir():
        sys.exit(f'source-first: missing checkout for live task {agent.task}')
    projects.checkout(agent.root, agent.task, store, env, create=False)
    current = [other for other in agents(tmux, store, env) if other.window == agent.window]
    if (len(current) != 1 or current[0].identity != agent.identity
            or current[0].state in ('ambiguous', 'missing')):
        sys.exit('source-first: task or Pi pane changed; reopen the picker')


def switch(tmux, agent, client, env):
    if not re.fullmatch('[a-zA-Z0-9/_.-]+', client):
        sys.exit('source-first: unsupported tmux client name')
    # Recheck in the same tmux command queue as the switch. Only generated IDs and
    # validated names may enter this format; verify() has already compared the rest.
    expected = {'session_id': agent.session, 'window_id': agent.window, 'pane_id': agent.pane,
                'pane_pid': agent.pid, 'pane_dead': agent.dead, '@sf-role': 'PI',
                '@sf-project': agent.project, '@sf-task': agent.task}
    if valid_context(agent.context, agent.pid):
        expected['@sf-context'] = agent.context
    condition = '1'
    for field, value in expected.items():
        condition = '#{&&:' + condition + ',#{==:#{' + field + '},' + value + '}}'
    # A window target keeps the task's own active pane and zoom.
    result = subprocess.check_output([
        *tmux, '-N', 'if-shell', '-F', '-t', f'{agent.target}.{agent.pane}', condition,
        f"switch-client -c '{client}' -t '{agent.target}'", 'display-message -p stale',
    ], env=env, text=True)
    if result:
        sys.exit('source-first: task or Pi pane changed; reopen the picker')
