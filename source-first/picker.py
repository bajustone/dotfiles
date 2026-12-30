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
          'gutter:#181825,header:#cba6f7,header-bg:#242438,footer:#bac2de,'
          'border:#45475a,input-border:#45475a,footer-border:#45475a,'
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
    labels = []
    for state in ('error', 'waiting', 'working', 'exited', 'stopped', 'done', 'idle'):
        count = counts.pop(state, 0)
        if count:
            label = 'waiting for you' if state == 'waiting' else state
            labels.append(label if len(agents) == 1 else f'{count} {label}')
    if counts:
        labels.append('status unavailable')
    color = '#fab387' if any(a.state in ('waiting', 'error') for a in agents) else '#94e2d5'
    return ' · '.join(labels), color


def entries(roots, agents, cells):
    rows = []
    for path, state in roots.items():
        tasks = [agent for agent in agents if agent.root == path]
        status, color = activity(tasks) if state == 'open' else ('not open', '#bac2de')
        title = sides(safe(path.name or str(path)), status, cells)
        # Color only the status, not the selectable identity or the padding.
        status = fit(status, max(0, cells // 2))
        if status:
            title = title[:-len(status)] + f'\x1b[38;2;{rgb(color)}m{status}{RESET}'
        if tasks:
            names = ' / '.join(safe(agent.task) for agent in tasks)
            detail = f'{len(tasks)} task{"s" if len(tasks) != 1 else ""} · {names} · {path_label(path)}'
        else:
            detail = ('Task details unavailable' if state == 'open' else 'Git checkout') + ' · ' + path_label(path)
        rows.append(title + '\n\x1b[38;2;186;194;222m' + fit(detail, cells) + RESET)
    return rows


def rgb(color):
    return ';'.join(str(int(color[index:index + 2], 16)) for index in (1, 3, 5))


def search(options, matching, rows, env, end='\n'):
    """Run fzf and return the row meant by the final query, or exit quietly.

    Enter accepts whatever is highlighted, even before the last keys have been
    searched for. Typing a name and Enter in one go could then open another row.
    """
    choice = subprocess.run(['fzf', '--print-query', *matching, *options], input=end.join(rows) + end,
                            stdout=subprocess.PIPE, env=env, encoding='utf-8')
    if choice.returncode in (1, 130):
        sys.exit(0)
    choice.check_returncode()
    query, _, selected = choice.stdout.partition(end)
    selected = selected.removesuffix(end)
    if not query:
        return selected
    # The same matching rules without a screen, so there is nothing to race with.
    result = subprocess.run(['fzf', *matching, '--filter=' + query], input=end.join(rows) + end,
                            stdout=subprocess.PIPE, env=env, encoding='utf-8')
    if result.returncode == 1:
        sys.exit(0)
    result.check_returncode()
    matches = result.stdout.removesuffix(end).split(end)
    return selected if selected in matches else matches[0]


def choose(roots, agents, env, *, sessions=False):
    if not shutil.which('fzf'):
        sys.exit('source-first: project/session search needs fzf; Ctrl-S w opens the tmux tree')
    # Leave room for fzf's pointer and gutter inside the tmux popup border.
    cells = max(12, columns() - 5)
    title = 'Ghostty  /  tmux sessions' if sessions else 'Ghostty  /  projects'
    close = fit('Esc close', cells // 2)
    header = sides(title, close, cells)
    header = header.removesuffix(close) + '\x1b[0;38;2;186;194;222m' + close
    header = f'\n\x1b[1;38;2;203;166;247m{header}{RESET}\n'
    hint = 'Ctrl-S s · restores source, draft and recipient' if sessions else 'Ctrl-E · open or resume a project'
    if cells < 76:
        hint = 'Ctrl-S s · resume project' if sessions else 'Ctrl-E · open project'
    footer = sides(hint, '↑ ↓ move · ↵ choose', cells)
    lines = [f'{index}\t{row}' for index, row in enumerate(entries(roots, agents, cells))]
    # Ignore global defaults, including executable bindings, auto-accept and a
    # user's own preview. Never interpolate labels into a shell command.
    clean = {key: value for key, value in env.items()
             if key not in ('FZF_DEFAULT_OPTS', 'FZF_DEFAULT_OPTS_FILE')}
    selected = search([
        '--reverse',
        '--style=minimal', '--border=none', '--highlight-line', '--gap=1', '--gap-line=',
        '--no-scrollbar', '--no-hscroll', '--no-multi', '--info=hidden',
        '--header-first', '--header=' + header, '--header-border=none',
        '--prompt=› ', '--ghost=Switch project…', '--input-border=bottom',
        '--footer=' + footer, '--footer-border=top', '--pointer=▎',
        '--bind=double-click:ignore,ctrl-j:down,ctrl-k:up', '--color=' + COLORS,
    ], ['--read0', '--print0', '--ansi', '--no-sort', '--delimiter=\t', '--with-nth=2..', '--accept-nth=1'],
        lines, clean, '\0')
    # fzf returns only a generated numeric ID, never a path or a tmux command.
    ids = {str(index): path for index, path in enumerate(roots)}
    if selected not in ids:
        sys.exit('source-first: unknown project selection')
    return ids[selected]
