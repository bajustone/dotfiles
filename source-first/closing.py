"""Close one project session, after naming whatever would be lost with it."""

import glob
import json
import os
import re
import subprocess
import tempfile

import fleet
import picker


SHELLS = ('zsh', 'bash', 'sh', 'fish', 'login')
UNSAVED = 'json_encode(map(filter(getbufinfo({"bufmodified":1}),{_,b->index(["","acwrite"],getbufvar(b.bufnr,"&buftype"))>=0}),{_,b->b.name}))'


def descendants(pids):
    table = {}
    for line in subprocess.check_output(['ps', '-axo', 'pid=,ppid='], text=True).splitlines():
        pid, parent = line.split()
        table.setdefault(parent, []).append(pid)
    found = list(pids)
    for pid in found:
        found += table.get(pid, [])
    return found


def unsaved(tools, pids, env):
    """Names of files with unsaved edits, and how many Neovims did not answer."""
    names, silent = [], 0
    # Neovim names its socket <app>.<pid>.<n>. The one in a pane belongs to a child.
    base = glob.escape(env.get('XDG_RUNTIME_DIR', '')) or os.path.join(glob.escape(tempfile.gettempdir()), 'nvim.*', '*')
    for pid in descendants(pids):
        for socket in glob.glob(os.path.join(base, f'*.{pid}.0')):
            try:
                # Blocked on a prompt, it would otherwise keep us waiting.
                answer = subprocess.run([tools['nvim'], '--server', socket, '--remote-expr', UNSAVED], env=env, timeout=2,
                                        stdin=subprocess.DEVNULL, capture_output=True, encoding='utf-8', errors='replace')
                names += [os.path.basename(name) or 'unnamed buffer' for name in json.loads(answer.stdout or answer.stderr)]
            except (subprocess.TimeoutExpired, ValueError):
                silent += 1
    return names, silent


def losses(tmux, tools, sid, root, store, env):
    """Lines for the question, most serious first. Empty when nothing is running."""
    fmt = '#{pane_dead}\t#{pane_pid}\t#{@sf-role}\t#{pane_current_command}'
    rows = subprocess.check_output([*tmux, '-N', 'list-panes', '-s', '-t', sid, '-F', fmt], env=env, text=True)
    live = [row.split('\t')[1:] for row in rows.splitlines() if row.startswith('0\t')]
    if not live:
        return []
    lines = []
    names, silent = unsaved(tools, [pid for pid, *_ in live], env)
    if names:
        lines.append(('#fab387', 'Not saved: ' + picker.safe(', '.join(names))))
    if silent:
        lines.append(('#fab387', 'Neovim did not answer, so it may have unsaved files'))
    for agent in fleet.agents(tmux, store, env):
        if agent.session == sid and agent.state in ('working', 'waiting'):
            doing = 'working' if agent.state == 'working' else 'waiting for you'
            active = f' · {agent.children} active' if agent.children not in ('-', '0') else ''
            lines.append(('#fab387', f'Stops Pi, {doing} in {agent.task}{active}'))
    others = sorted({command for _, role, command in live if role not in ('PI', 'SOURCE') and command not in SHELLS})
    if others:
        lines.append(('#cdd6f4', 'Also stops: ' + picker.safe(', '.join(others))))
    return lines + [('#bac2de', 'Unsent Pi drafts are lost. Conversations, branches and saved files stay.')]


def close(tmux, tools, sid, root, store, env, *, name, here, last):
    """Return whether the session was closed."""
    asked = None
    # Ask again if the answer was given to an older question.
    while (lines := losses(tmux, tools, sid, root, store, env)) and lines != asked:
        asked = lines
        where = []
        if here:
            where = [('#bac2de', 'You are in this session. ' + ('It is the last one, so this window leaves Source First.' if last else
                                                                 'This window moves to another open one.'))]
        if not picker.confirm('close session', picker.safe(root.name), picker.path_label(root), lines + where, env):
            return False
    if not re.fullmatch('[a-zA-Z0-9_-]+', name):
        raise SystemExit('source-first: unsupported session name')
    # Windows showing it move to the latest other session instead of detaching.
    result = subprocess.check_output([
        *tmux, '-N', 'if-shell', '-F', '-t', sid + ':', '#{==:#{session_name},' + name + '}',
        f"set-option -t '{sid}:' detach-on-destroy off ; kill-session -t '{sid}'", 'display-message -p stale',
    ], env=env, text=True)
    if result:
        raise SystemExit('source-first: session changed; reopen the picker')
    return True
