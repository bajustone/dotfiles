"""Shared, terminal-native project/session picker. No commands come from row text."""

from collections import Counter
import os
from pathlib import Path
import shutil
import subprocess
import sys
import unicodedata


RESET = '\x1b[0m'
COLORS = ('fg:#cdd6f4,bg:#181825,fg+:#cdd6f4,bg+:#39304e,'
          'hl:#89b4fa,hl+:#89b4fa,prompt:#cba6f7,pointer:#cba6f7,'
          'gutter:#181825,header:#cba6f7,header-bg:#27273b,header-border:#27273b,footer:#bac2de,'
          'border:#cba6f7,input-border:#45475a,footer-border:#45475a,'
          'query:#cdd6f4,ghost:#bac2de')


def safe(text):
    # Paths and external labels must not inject terminal escapes or bidi controls.
    return ''.join(ascii(char)[1:-1] if unicodedata.category(char).startswith('C') else char
                   for char in str(text))


def cell_width(char):
    return 0 if unicodedata.combining(char) else 2 if unicodedata.east_asian_width(char) in 'WF' else 1


def width(text):
    return sum(map(cell_width, text))


def fit(text, cells):
    if cells <= 0:
        return ''
    if width(text) <= cells:
        return text
    result, used = '', 0
    for char in text:
        size = cell_width(char)
        if used + size > cells - 1:
            break
        result += char
        used += size
    return result + '…'


def columns():
    # stdout carries the selected ID, not the terminal. fzf also opens /dev/tty.
    try:
        with open('/dev/tty', 'rb', buffering=0) as tty:
            return os.get_terminal_size(tty.fileno()).columns
    except OSError:
        return 96


def room():
    # What fits between the frame, its padding, fzf's pointer and an equal margin.
    return max(12, columns() - 9)


def sides(left, right, cells):
    right = fit(right, max(0, cells // 2))
    left = fit(left, max(0, cells - width(right) - 2))
    return left + ' ' * max(0, cells - width(left) - width(right)) + right


def path_label(path):
    try:
        return safe('~/' + str(path.relative_to(Path.home())))
    except ValueError:
        return safe(path)


def activity(agents):
    counts = Counter(agent.state for agent in agents)
    if not counts:
        return 'status unavailable', '#bac2de'
    # Counts are active entries, not leads. A partial sum is only a lower bound.
    known = [int(agent.children) for agent in agents if agent.children != '-']
    active = sum(known)
    partial = len(known) != len(agents)
    labels = []
    for state in ('error', 'waiting'):
        if count := counts.pop(state, 0):
            label = 'waiting for you' if state == 'waiting' else state
            labels.append(label if len(agents) == 1 else f'{count} {label}')
    color = '#fab387' if labels else '#94e2d5'
    if active:
        labels.append(f'{active}{"+" if partial else ""} active')
    elif partial and (labels or any(state in counts for state in ('working', 'stopped', 'done', 'idle'))):
        labels.append('? active')
    for state in ('working', 'exited', 'stopped', 'done', 'idle'):
        if count := counts.pop(state, 0):
            label = state
            if (active or partial) and state in ('stopped', 'done', 'idle'):
                label = f'lead{"s" if count != 1 else ""} {state}'
            labels.append(label if len(agents) == 1 else f'{count} {label}')
    if counts:
        labels.append('status unavailable')
    return ' · '.join(labels), color


def row(title, status, color, detail, cells):
    """Two lines. Only the status is colored, not the identity or the padding."""
    line = sides(title, status, cells)
    status = fit(status, max(0, cells // 2))
    if status:
        line = line[:-len(status)] + f'\x1b[38;2;{rgb(color)}m{status}{RESET}'
    return line + '\n\x1b[38;2;186;194;222m' + fit(detail, cells) + RESET


def entries(roots, agents, cells):
    rows = []
    for path, state in roots.items():
        tasks = [agent for agent in agents if agent.root == path]
        status, color = activity(tasks) if state == 'open' else ('not open', '#bac2de')
        if tasks:
            names = ' / '.join(safe(agent.task) for agent in tasks)
            detail = f'{len(tasks)} task{"s" if len(tasks) != 1 else ""} · {names} · {path_label(path)}'
        else:
            detail = ('Task details unavailable' if state == 'open' else 'Git checkout') + ' · ' + path_label(path)
        rows.append(row(safe(path.name or str(path)), status, color, detail, cells))
    return rows


def rgb(color):
    return ';'.join(str(int(color[index:index + 2], 16)) for index in (1, 3, 5))


MATCHING = ['--read0', '--print0', '--ansi', '--delimiter=\t', '--tiebreak=begin,index']


def search(options, rows, env, *, close=False, at=0):
    """Show the rows in fzf and return the index of the one meant, or exit quietly.

    The second value says whether Ctrl-X, offered with close, chose it.

    Enter accepts whatever is highlighted, even before the last keys have been
    searched for. Typing a name and Enter in one go could then open another row, so
    unless you moved to a row yourself, the best match for the final text wins.
    """
    lines = '\0'.join(f'{index}\t{row}' for index, row in enumerate(rows)) + '\0'

    def fzf(*args):
        result = subprocess.run(['fzf', *MATCHING, *args], input=lines, stdout=subprocess.PIPE, env=env, encoding='utf-8')
        if result.returncode in (1, 130):
            sys.exit(0)
        result.check_returncode()
        return result.stdout.removesuffix('\0').split('\0')

    moves = {'up': 'up ctrl-k ctrl-p scroll-up', 'down': 'down ctrl-j ctrl-n scroll-down', 'page-up': 'page-up',
             'page-down': 'page-down', 'ignore': 'left-click'}
    binds = ['change:first+print(typed)'] + [
        f'{key}:{action}+print(moved)' for action, keys in moves.items() for key in keys.split()]
    if close:
        binds += ['enter:print(open)+accept', 'ctrl-x:print(close)+accept-non-empty', f'load:pos({at + 1})']
    query, *events, selected = fzf('--print-query', '--with-nth=2..', '--bind=double-click:ignore,' + ','.join(binds), *options)
    steps = [event for event in events if event in ('typed', 'moved')]
    if query and steps[-1:] != ['moved']:
        # The same rules without a screen, so there is nothing to race with. Old
        # versions print only the searched part unless it is chosen with --nth.
        selected = fzf('--nth=2..', '--filter=' + query)[0]
    index = selected.split('\t')[0]
    return int(index) if index in map(str, range(len(rows))) else None, events[-1:] == ['close']


def modal(title, hint, action, ghost, env, escape='Esc close'):
    """The one popup design: title strip, search line, two-line rows and a footer."""
    cells = room()
    close = fit(escape, cells // 2)
    header = sides('Ghostty  /  ' + title, close, cells).removesuffix(close)
    header = f'\x1b[1;38;2;203;166;247m{header}\x1b[22;38;2;186;194;222m{close}'
    # Ignore global defaults, including executable bindings, auto-accept and a
    # user's own preview. Never interpolate labels into a shell command.
    clean = {key: value for key, value in env.items()
             if key not in ('FZF_DEFAULT_OPTS', 'FZF_DEFAULT_OPTS_FILE')}
    options = [
        '--reverse',
        # The frame of Pi's own pop-ups: thin lines on the outer edge, and a raised title.
        '--style=minimal', '--border=thinblock', '--highlight-line', '--gap=1', '--gap-line=',
        '--no-scrollbar', '--no-hscroll', '--no-multi', '--info=hidden',
        '--header-first', '--header=' + header, '--header-border=thinblock',
        '--prompt=› ', '--ghost=' + ghost, '--input-border=bottom',
        '--footer=' + sides(hint, action, cells), '--footer-border=top', '--pointer=▎',
        '--color=' + COLORS,
    ]
    return options, clean


def pick(title, hint, ghost, rows, env, *, action='↑ ↓ move · ↵ choose', **how):
    """Return the index of the chosen row, or None for an answer that is not one."""
    options, clean = modal(title, hint, action, ghost, env)
    return search(options, rows, clean, **how)


def ask(title, note, hint, ghost, env):
    """One line of text in the same popup; '' when cancelled."""
    options, clean = modal(title, hint, '↵ open', ghost, env)
    answer = subprocess.run(['fzf', '--disabled', '--read0', *options, '--gap=0', '--pointer= ', '--color=bg+:#181825',
                             '--bind=enter:print-query'], input=note, stdout=subprocess.PIPE, env=clean, encoding='utf-8')
    if answer.returncode not in (0, 1):
        return ''
    return answer.stdout.rstrip('\n')


def confirm(title, name, place, lines, env):
    """Ask in the same popup. Only y agrees; Enter does nothing, in case it was meant for the list."""
    cells = room()
    options, clean = modal(title, 'y close it', 'Esc keep it', '', env, 'Esc back')
    note = [' ', f'\x1b[1m{fit(name, cells)}{RESET}\n\x1b[38;2;186;194;222m{fit(place, cells)}{RESET}', ' ']
    note += [f'\x1b[38;2;{rgb(color)}m{fit(line, cells)}{RESET}' for color, line in lines]
    answer = subprocess.run(['fzf', '--no-input', '--read0', '--ansi', *options, '--gap=0', '--pointer= ',
                             '--color=bg+:#181825', '--bind=y:accept,enter:ignore,double-click:ignore'],
                            input='\0'.join(note), stdout=subprocess.PIPE, env=clean, encoding='utf-8')
    return answer.returncode == 0


def choose(roots, agents, env, *, sessions=False, at=0):
    """Return the chosen checkout and whether to close its session instead of opening it."""
    if not shutil.which('fzf'):
        sys.exit('source-first: project/session search needs fzf; Ctrl-S w opens the tmux tree')
    cells = room()
    hint = 'Ctrl-S s · restores source, draft and recipient' if sessions else 'Ctrl-E · open or resume a project'
    if cells < (84 if sessions else 76):
        hint = 'Ctrl-S s · resume project' if sessions else 'Ctrl-E · open project'
    more = {}
    if sessions:
        more = dict(action=('↑ ↓ move · ' if cells >= 76 else '') + '↵ choose · Ctrl-X close', close=True, at=at)
    chosen, close = pick('tmux sessions' if sessions else 'projects', hint, 'Switch project…', entries(roots, agents, cells), env, **more)
    if chosen is None:
        sys.exit('source-first: unknown project selection')
    return list(roots)[chosen], close
