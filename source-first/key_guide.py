"""Read-only keyboard guide for the Source First tmux popup."""

import os
import select
import sys
import termios
import tty

from picker import fit, width


SECTIONS = (
    ('Workspace', (
        ('Ctrl-E', 'Pick a project'),
        ('Ctrl-H/J/K/L', 'Move between splits and panes'),
        ('Ctrl-S | / v', 'Open to the right'),
        ('Ctrl-S - / o', 'Open below / in a new window'),
        ('Ctrl-S f / m', 'Fleet / zoom'),
        ('Ctrl-S s / t', 'Open sessions / task'),
        ('Ctrl-S p / n', 'Previous / next window'),
    )),
    ('Changes', (
        ('Space gd', 'Review changes from Neovim or Pi Normal'),
        ('j/k · ]h/[h', 'Next / previous change across files'),
        ('S', 'Switch comparison scope'),
        ('P / A', 'Pin pre-message files / checkpoint disk'),
        ('Enter / Esc', 'Open here / restore your place'),
    )),
    ('Supervision', (
        ('Space pt', 'Follow agents of this task in Neovim'),
        ('T / H', 'In Agents: hold / release new lead tools'),
        ('F7 / F8', 'Pi: inspect / stop lead, not background'),
        ('Space gu / ww', 'Compare draft / save if disk unchanged'),
        ('Space gt', 'Checks: r compare, R rerun'),
    )),
    ('Pi conversation', (
        ('Space m / r', 'Pick model / reasoning effort in Normal'),
        ('Shift-Tab', 'Cycle reasoning effort'),
        ('Insert Ctrl-Y', 'Send now; Shift-Enter previews'),
        ('Esc, Space c', 'Leave the prompt and read the chat'),
        ('hjkl · [[/]]', 'Move / jump between messages'),
        ('/ · n/N', 'Find shown text / repeat the search'),
        ('Ctrl-Alt-T', 'Search recorded tool results too'),
        ('v/V · y', 'Select characters or lines, then yank'),
        ('Esc / i', 'Return to Normal / Insert in the prompt'),
    )),
)


def lines(cols):
    for section, entries in SECTIONS:
        yield ''
        yield section, '#cba6f7'
        for key, label in entries:
            room = cols - 16
            if width(label) > room:
                # Keep both the entire chord and its description on narrow screens.
                yield '  ' + key, '#89b4fa'
                words = label.split()
                row = '    '
                for word in words:
                    if width(row) + len(word) + 1 > cols and row.strip():
                        yield row, None
                        row = '    '
                    row += ('' if not row.strip() else ' ') + word
                yield row, None
            else:
                yield f'  {key:<14}{label}', None


def show():
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        print('Source First keys')
        print('\n'.join(line if isinstance(line, str) else line[0] for line in lines(96)))
        return

    def draw(line, cols):
        if isinstance(line, str):
            return fit(line, cols)
        line, color = line
        if color:
            rgb = ';'.join(str(int(color[i:i + 2], 16)) for i in (1, 3, 5))
            return f'\x1b[38;2;{rgb}m{fit(line, cols)}\x1b[39m'
        return fit(line, cols)

    fd = sys.stdin.fileno()
    settings = termios.tcgetattr(fd)
    at, last = 0, None
    try:
        tty.setcbreak(fd)
        sys.stdout.write('\x1b[?1049h\x1b[?25l')
        while True:
            cols, rows = os.get_terminal_size(fd)
            cells, page = max(1, cols - 1), max(1, rows - 2)
            body = list(lines(cells))
            at = max(0, min(len(body) - page, at))
            if last != (cols, rows, at):
                footer = ' Esc close'
                if len(body) > page:
                    footer += '  ·  j/k scroll'
                screen = [(' Source First keys', '#cba6f7'), *body[at:at + page]]
                screen.extend([''] * (page + 1 - len(screen)))
                screen.append((footer, '#bac2de'))
                sys.stdout.write('\x1b[H\x1b[2J' + '\r\n'.join(draw(line, cells) for line in screen))
                sys.stdout.flush()
                last = cols, rows, at
            if select.select([fd], [], [], .25)[0]:
                key = os.read(fd, 64)
                if not key or key in (b'\x1b', b'q', b'\r', b'\n', b'\x04'):
                    break
                at += {b'j': 1, b'k': -1, b'\x1b[A': -1, b'\x1b[B': 1,
                       b'f': page, b' ': page, b'b': -page,
                       b'\x1b[5~': -page, b'\x1b[6~': page}.get(key, 0)
    finally:
        termios.tcsetattr(fd, termios.TCSANOW, settings)
        sys.stdout.write('\x1b[?25h\x1b[?1049l')
        sys.stdout.flush()
