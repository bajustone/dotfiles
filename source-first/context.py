"""Send one explicit Neovim snapshot to the lead in this exact tmux window."""

import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys

import projects


STATE = Path(os.environ.get('XDG_STATE_HOME') or Path.home() / '.local/state').resolve() / 'source-first'
FIELDS = ('session_name', 'window_id', '@sf-project', '@sf-task', '@sf-root', 'pane_id',
          'pane_pid', 'pane_dead', '@sf-role', '@sf-context')


READS = ('inspect', 'places', 'engine')  # answered with data; nothing changes in Pi
SETTINGS = ('model', 'effort', 'hold', 'release')


def tmux(*args):
    return subprocess.check_output(['tmux', '-S', str(STATE / 'tmux.sock'), *args], text=True,
                                   stderr=subprocess.DEVNULL, timeout=1).rstrip('\n')


def panes(source, request):
    fmt = '\t'.join('#{' + field + '}' for field in FIELDS)
    rows = tmux('list-panes', '-t', source, '-F', fmt).splitlines()
    records = [dict(zip(FIELDS, row.split('\t'))) for row in rows]
    editors = [p for p in records if p['@sf-role'] == 'SOURCE']
    leads = [p for p in records if p['@sf-role'] == 'PI']
    if len(editors) == 1 and not leads:
        sys.exit('conversation pane is closed; Ctrl-S | then p reopens it')
    if len(editors) != 1 or len(leads) != 1:
        sys.exit('missing or ambiguous Source First pair')
    editor, lead = editors[0], leads[0]
    if (editor['pane_id'] != source or os.getppid() != request['pid']
            or int(editor['pane_pid']) not in (request['pid'], request['parent'])
            or editor['pane_dead'] != '0' or lead['pane_dead'] != '0'):
        sys.exit('source or lead is no longer live')
    return editor, lead


def send(request):
    pair = os.environ.get('SOURCE_FIRST_PAIR', '')
    source = os.environ.get('TMUX_PANE', '')
    if not re.fullmatch('[a-f0-9]{32}', pair) or not re.fullmatch(r'%\d+', source):
        sys.exit('not a paired workspace; open a new Source First task')
    editor, lead = panes(source, request)
    request['pid'] = int(editor['pane_pid'])
    task, project = lead['@sf-task'], lead['@sf-project']
    if not Path(lead['@sf-root']).is_absolute():
        sys.exit('missing project metadata')
    root = Path(lead['@sf-root']).resolve(strict=True)
    if (project != lead['session_name'] or projects.identity(root) != project
            or not re.fullmatch('[a-z][a-z0-9_-]{0,31}', task)):
        sys.exit('workspace identity changed')
    target = lead['pane_id']
    token = lead['@sf-context']
    match = re.fullmatch(pair + ':' + lead['pane_pid'] + r':([a-zA-Z0-9]{6})', token)
    if not match:
        sys.exit('paired lead unavailable; check the Pi adapter and task')
    directory = Path('/tmp/sf-ctx-' + match[1])
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        sys.exit('unsafe context directory')
    if request['kind'] == 'focus':
        # Recheck focus in the same tmux command queue; a delayed request must
        # never take the user back to a project they have already left.
        condition = '#{&&:#{window_active},#{&&:#{pane_active},#{==:#{window_id},' + editor['window_id'] + '}}}'
        result = tmux('if-shell', '-F', '-t', source, condition,
                      'select-pane -Z -t ' + target, 'display-message -p cancelled')
        if result:
            sys.exit('source is no longer active')
        print('focused ' + task)
        return

    checkout = projects.checkout(root, task, STATE / 'worktrees', os.environ, create=False)
    if request['kind'] not in READS + SETTINGS:
        path = Path(request['path'])
        if not path.is_absolute() or any(
                not candidate.is_relative_to(checkout) or '.git' in candidate.relative_to(checkout).parts
                for candidate in (path, path.resolve())):
            sys.exit('file outside this checkout or in Git metadata')
        if request['kind'] not in ('code', 'patch') and not path.is_file():
            sys.exit('save the file first or attach a code snapshot')
        request['path'] = str(path.relative_to(checkout))
    request.update(cwd=str(checkout), project=project,
                   task=task, source=source, target=target, token=token, window=lead['window_id'])
    # Never put source text into argv, the tmux buffer, or a file.
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(3.5 if request['kind'] in READS + SETTINGS else 1.5)
        sock.connect(str(directory / 'lead.sock'))
        sock.sendall(json.dumps(request, ensure_ascii=False).encode() + b'\n')
        response = json.loads(sock.makefile('rb').readline(256 * 1024))
    if not response.get('ok'):
        sys.exit(response['message'])
    if request['kind'] in READS:
        print(json.dumps(response['lines']))
    else:
        print(response['message'] + ' · ' + task + ' · ' + response['session'])


if __name__ == '__main__':
    try:
        send(json.load(sys.stdin))
    except (KeyError, ValueError, OSError, subprocess.SubprocessError):
        sys.exit('context link unavailable; check the paired Pi draft before retrying')
