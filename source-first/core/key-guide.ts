// Read-only keyboard guide for the tmux popup.
import subprocess from 'node:child_process';
import { readSync } from 'node:fs';
import { terminalSize } from './terminal.ts';
import { fit, width, rgb } from './picker.ts';

export const SECTIONS: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
  [
    "Workspace",
    [
      [
        "Ctrl-E",
        "Pick a project"
      ],
      [
        "Ctrl-H/J/K/L",
        "Move between splits and panes"
      ],
      [
        "Ctrl-S | / v",
        "Open to the right"
      ],
      [
        "Ctrl-S - / o",
        "Open below / in a new window"
      ],
      [
        "Ctrl-S f / m",
        "Fleet / zoom"
      ],
      [
        "Ctrl-S s / t",
        "Open sessions / task"
      ],
      [
        "Ctrl-S p / n",
        "Previous / next window"
      ]
    ]
  ],
  [
    "Changes",
    [
      [
        "Space gd",
        "Review changes from Neovim or Pi Normal"
      ],
      [
        "j/k · ]h/[h",
        "Next / previous change across files"
      ],
      [
        "S",
        "Switch comparison scope"
      ],
      [
        "P / A",
        "Pin pre-message files / checkpoint disk"
      ],
      [
        "Enter / Esc",
        "Open here / restore your place"
      ]
    ]
  ],
  [
    "Supervision",
    [
      [
        "Space pt",
        "Follow agents of this task in Neovim"
      ],
      [
        "T / H",
        "In Agents: hold / release new lead tools"
      ],
      [
        "F7 / F8",
        "Pi: inspect / stop lead, not background"
      ],
      [
        "Space gu / ww",
        "Compare draft / save if disk unchanged"
      ],
      [
        "Space gt",
        "Checks: r compare, R rerun"
      ]
    ]
  ],
  [
    "Pi conversation",
    [
      [
        "Space m / r",
        "Pick model / reasoning effort in Normal"
      ],
      [
        "Shift-Tab",
        "Cycle reasoning effort"
      ],
      [
        "Insert Ctrl-Y",
        "Send now; Shift-Enter previews"
      ],
      [
        "Esc, Space c",
        "Leave the prompt and read the chat"
      ],
      [
        "hjkl · [[/]]",
        "Move / jump between messages"
      ],
      [
        "/ · n/N",
        "Find shown text / repeat the search"
      ],
      [
        "Ctrl-Alt-T",
        "Search recorded tool results too"
      ],
      [
        "v/V · y",
        "Select characters or lines, then yank"
      ],
      [
        "Esc / i",
        "Return to Normal / Insert in the prompt"
      ]
    ]
  ]
];
export type Line = string | [string, string | null];
export function* lines(cols: number): Generator<Line> {
  for (const [section, entries] of SECTIONS) {
    yield ''; yield [section, '#cba6f7'];
    for (const [key, label] of entries) {
      if (width(label) > cols - 16) {
        yield ['  ' + key, '#89b4fa'];
        let row = '    ';
        for (const word of label.split(/\s+/)) {
          if (width(row) + word.length + 1 > cols && row.trim()) { yield [row, null]; row = '    '; }
          row += (row.trim() ? ' ' : '') + word;
        }
        yield [row, null];
      } else yield ['  ' + key.padEnd(14) + label, null];
    }
  }
}
export function show(): void {
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    console.log('Source First keys');
    console.log(Array.from(lines(96), line => typeof line === 'string' ? line : line[0]).join('\n'));
    return;
  }
  const saved = subprocess.spawnSync('stty', ['-g'], { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' });
  if (saved.error || saved.status !== 0) throw new Error('source-first: cannot read terminal settings');
  function draw(line: Line, cols: number): string {
    if (typeof line === 'string') return fit(line, cols);
    const [text, color] = line;
    return color ? `\x1b[38;2;${rgb(color)}m${fit(text, cols)}\x1b[39m` : fit(text, cols);
  }
  let at = 0, last = '';
  try {
    // Timed reads allow resize redraws without busy-waiting. Read signals as keys
    // so cancellation always passes through the terminal restoration below.
    const mode = subprocess.spawnSync('stty', ['-icanon', '-echo', '-isig', 'min', '0', 'time', '2'], { stdio: 'inherit' });
    if (mode.error || mode.status !== 0) throw new Error('source-first: cannot configure terminal');
    process.stdout.write('\x1b[?1049h\x1b[?25l');
    const buffer = Buffer.alloc(64);
    while (true) {
      const [cols, rows] = terminalSize(0);
      const cells = Math.max(1, cols - 1), page = Math.max(1, rows - 2), body = Array.from(lines(cells));
      at = Math.max(0, Math.min(body.length - page, at));
      const position = `${cols},${rows},${at}`;
      if (last !== position) {
        const footer = ' Esc close' + (body.length > page ? '  ·  j/k scroll' : '');
        const screen: Line[] = [[' Source First keys', '#cba6f7'], ...body.slice(at, at + page)];
        while (screen.length < page + 1) screen.push('');
        screen.push([footer, '#bac2de']);
        process.stdout.write('\x1b[H\x1b[2J' + screen.map(line => draw(line, cells)).join('\r\n'));
        last = position;
      }
      const count = readSync(0, buffer, 0, buffer.length, null);
      if (!count) continue; // VTIME expiration, not EOF on this terminal.
      const key = buffer.toString('utf8', 0, count);
      if (['\x1b', 'q', '\r', '\n', '\x04', '\x03'].includes(key)) break;
      at += ({ j: 1, k: -1, '\x1b[A': -1, '\x1b[B': 1, f: page, ' ': page, b: -page, '\x1b[5~': -page, '\x1b[6~': page } as Record<string, number>)[key] ?? 0;
    }
  } finally {
    try {
      const restored = subprocess.spawnSync('stty', [saved.stdout.trim()], { stdio: 'inherit' });
      if (restored.error || restored.status !== 0) throw new Error('source-first: cannot restore terminal settings');
    }
    finally { process.stdout.write('\x1b[?25h\x1b[?1049l'); }
  }
}
export function main(_args: string[]): void { show(); }
