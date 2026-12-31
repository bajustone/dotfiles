"""Real Pi in private tmux: moving, searching, selecting and yanking in the conversation with Vim's keys."""

import importlib.util
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import re
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('look', ROOT / 'tests/source-look.py')
look = importlib.util.module_from_spec(spec)
spec.loader.exec_module(look)

ASK = 'Read the retry loop and tell me what repeats the charge. Name the caller, please, and say whether the server sees one request or two.'
PARAGRAPH = ('The retry loop repeats a charge when the first response is lost. The caller in src/pay.ts:3 never sees the first '
             'receipt, so it asks again and the customer pays twice.')
ITEM = '- src/pay.ts:3 calls it, with an explanation long enough to continue on the next row of this pane, twice if needed'
CODE = ('const receipt = await loadReceipt("acme/42");\nif (receipt === null) {\n'
        '  return show("a long line of code that certainly wraps in an eighty column pane, as code sometimes does");\n}\n')
QUOTE = 'A quote that is long enough to wrap in this pane as well, because it goes on until it has said what it had to say.'
COMMAND = 'cd src && printf "%s\\n" one two three | sort --reverse | head -2 && echo "a command that does not fit on one row"\necho done'
ADDED = 'two, and this line is long enough to wrap in the pane because it goes on and on for a while, does it not'
look.FILE = look.FILE.replace('line 8', 'audit: folded-only-47 missing record')
look.TURNS['Read'] = ([
    ('read', dict(path='src/pay.ts')),
    ('edit', dict(path='src/pay.ts', edits=[dict(oldText='line 2\nline 3\n', newText=ADDED + '\n')])),
    ('bash', dict(command=COMMAND))],
    f'{PARAGRAPH.replace("src/pay.ts:3", "`src/pay.ts:3`")}\n\n{ITEM}\n- It sends one `GET`, 漢字 and 👩‍💻 included.\n\n```ts\n{CODE}```\n\n> {QUOTE}\n\n'
    '| Case | Result |\n|---|---|\n| 404 | null |\n\nNothing else changed.')
look.TURNS['› Letters'] = ([], 'π is a letter, and here π is text.\n\n› typed by hand\n\nπ is first again.\n\nSeen it.')
# The real clipboard belongs to whoever runs this.
look.EXTENSION = look.EXTENSION.replace('export default function (pi) {', """
import { getNativeClipboard } from "@earendil-works/pi-tui";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const native = getNativeClipboard(), home = process.env.HOME;
if (process.platform === "linux") process.env.WAYLAND_DISPLAY = "source-first-test";
if (native) native.setText = async text => {
  if (existsSync(home + "/no-clipboard")) throw new Error("no clipboard");
  writeFileSync(home + "/clipboard", text);
  appendFileSync(home + "/changes", "+");
};
export default function (pi) {""")


class Reading(look.Stage):
    def __init__(self, tmp, port):
        # Stub Pi's platform fallbacks as well as the native API. Even a failed
        # copy must not reach the real clipboard of whoever runs this test.
        tools = tmp / 'tools'
        tools.mkdir()
        for name in ('pbcopy', 'wl-copy', 'xclip', 'xsel', 'termux-clipboard-set'):
            command = tools / name
            command.write_text('#!/bin/sh\n[ ! -f "$HOME/no-clipboard" ] || exit 1\n'
                               'printf + >> "$HOME/changes"\nexec cat > "$HOME/clipboard"\n')
            command.chmod(0o755)
        # Reading is stubbed too: p must not paste what the person who runs this has copied.
        for name in ('pbpaste', 'wl-paste'):
            (tools / name).write_text('#!/bin/sh\nprintf r >> "$HOME/reads"\ncat "$HOME/clipboard" 2>/dev/null\n')
        (tools / 'osascript').write_text('#!/bin/sh\nprintf s >> "$HOME/stamps"\ncat "$HOME/changes" 2>/dev/null; echo\n')
        for name in ('pbpaste', 'wl-paste', 'osascript'):
            (tools / name).chmod(0o755)
        path, os.environ['PATH'] = os.environ['PATH'], f'{tools}:{os.environ["PATH"]}'
        try:
            super().__init__(tmp, port)
        finally:
            os.environ['PATH'] = path

    @property
    def clip(self):
        return self.tmp / 'home/clipboard'

    def copy(self, text):
        """Something else copies, such as a yank in Neovim."""
        self.clip.write_text(text)
        with open(self.tmp / 'home/changes', 'a') as changes:
            changes.write('+')

    def yank(self, *keys):
        self.clip.unlink(missing_ok=True)
        self.keys(*keys)
        end = time.monotonic() + 3
        while not self.clip.exists():
            assert time.monotonic() < end, f'{keys} yanked nothing:\n{self.screen()}'
            time.sleep(.03)
        self.wait('Yanked')
        return self.clip.read_text()

    def find(self, text):
        self.keys('/')
        self.mx('send-keys', '-t', self.pane, '-l', text)
        time.sleep(.15)
        self.keys('Enter')

    def cursor(self):
        """The row with the current-line colour and the text under the block cursor."""
        for y, row in enumerate(self.screen('-e').split('\n')):
            if '48;2;64;53;84' in row:
                under = re.search(r'48;2;203;166;247m(?:\x1b\[[\d;]*m)*([^\x1b]+)', row)
                return y, under and under[1]
        raise AssertionError('no cursor:\n' + self.screen())

    def badge(self):
        return next(row for row in self.rows() if re.match(r' (CHAT|INSERT|NORMAL) ', row + ' ')).strip()


def exercise(s):
    s.focus(True)
    s.keys('Escape', 'Space', 'c')
    assert s.badge().startswith('NORMAL'), s.screen()  # nothing to read yet
    s.keys('i')
    s.send(ASK)
    s.wait('Nothing else changed.')
    s.mx('send-keys', '-t', s.pane, '-l', 'my draft')
    s.keys('Escape')
    s.wait('Space c chat')
    s.keys('Space')
    s.wait('Space… t tabs')
    assert 'Space… t tabs c chat gd changes ph history m model r effort ? keys' in ' '.join(s.badge().split()), s.badge()
    s.keys('p')
    s.wait('Space p… ph history')
    s.keys('Escape')
    s.wait('i insert')
    s.keys('Space', 'c')
    s.wait(' CHAT ', 'Draft · not sent', 'my draft')
    row, under = s.cursor()
    assert s.screen().split('\n')[row].startswith('█π The retry loop') and under == 'T', (row, under, s.screen())
    assert '\x1b[38;2;140;122;181m█' in s.screen('-e'), s.screen('-e')
    assert '🭽' not in s.screen(), s.screen()  # the prompt has no frame while you read
    # None of these may reach the draft, and none of them exists here.
    s.keys('x', 'd', 'd', 'c', 'p', 'P', 'u', 'r', 'z', ':', 's', '~', 'C-r', 'BTab')
    assert s.badge().startswith('CHAT') and '▍  my draft\n' in s.screen(), s.screen()
    print('PASS: Space c, block cursor at the last reply, the draft stays')

    # Wrapped rows come back as the line they were, without margins, marks or line numbers.
    assert s.yank('y', 'y') == PARAGRAPH + '\n'
    assert s.yank('y', 'j') == PARAGRAPH + '\n\n'
    s.find('explanation')
    assert s.yank('y', 'y') == ITEM + '\n'
    assert s.yank('y', 'i', 'w') == 'explanation' and s.yank('y', '$') == ITEM[ITEM.index('explanation'):]
    s.find('acme')
    assert s.yank('y', 'i', 'c') == CODE
    s.find('acme')
    assert s.yank('y', 'i', '"') == 'acme/42' and s.yank('y', 'a', '(') == '("acme/42")'
    s.find('certainly')
    assert s.yank('y', 'y') == CODE.split('\n')[2] + '\n'
    assert s.yank('V', 'k', 'k', 'y') == '\n'.join(CODE.split('\n')[:3]) + '\n'
    s.find('A quote')
    assert s.yank('y', 'y') == QUOTE + '\n'
    s.find('Case')
    assert s.yank('y', 'y') == '│ Case │ Result │\n'
    s.keys('g', 'g')
    assert s.yank('y', 'y') == ASK + '\n'
    s.find('printf')
    assert s.yank('y', 'y') == COMMAND + '\n' and 'Yanked the command' in s.badge()
    assert s.yank('y', '$') == COMMAND[COMMAND.index('printf'):]
    s.keys('0', 'k')
    assert s.yank('y', 'y') == 'src/pay.ts\n' and s.yank('2', 'y', 'w') == 'edit      src'
    s.keys('Enter')
    s.wait('2 + two, and')
    s.find('two, and')
    assert s.yank('y', 'y') == ADDED + '\n'
    s.keys('[', '[')
    assert s.yank('y', 'y') == ASK + '\n'
    s.keys(']', ']')
    whole = s.yank('y', 'i', 'm')
    assert whole.startswith(PARAGRAPH + '\n\n' + ITEM + '\n') and f'```ts\n{CODE}```\n\n{QUOTE}\n' in whole and whole.endswith('\nNothing else changed.\n'), whole
    # Up to a target on another line stops at the end of the text before it.
    s.keys('$', 'b')
    assert s.yank('y', 'w') == 'twice' or s.yank('y', 'w') == 'twice.'
    s.find('漢字')
    assert s.yank('y', 'l') == '漢' and s.yank('v', 'l', 'y') == '漢字'
    s.find('👩‍💻')
    assert s.yank('y', 'l') == '👩‍💻'
    print('PASS: yanks are exact: paragraphs, lists, code, quotes, tables, commands, diffs, messages, wide characters')

    s.keys('g', 'g', 'v', 'e')
    s.wait(' CHAT ', 'y yank   o other end   Esc cancel', '4 characters')
    s.keys('V')
    s.wait('1 line')
    s.keys('}', '}')
    s.wait(' lines')
    assert '48;2;67;56;95' in s.screen('-e')
    s.keys('Escape')
    s.gone('y yank')
    assert s.badge().startswith('CHAT')
    s.keys('g', 'g')
    assert s.yank('v', '$', 'y') == ASK
    # What was yanked is ready for p in the message.
    s.keys('Escape', '$', 'p')
    s.wait('my draftRead the retry loop')
    s.keys('u')
    s.gone('my draftRead')
    s.keys('Space', 'c')
    (s.tmp / 'home/no-clipboard').touch()
    s.keys('y', 'i', 'w')
    s.wait('No clipboard here')
    (s.tmp / 'home/no-clipboard').unlink()
    print('PASS: Visual, lines, counts of what is selected, p in the message, no clipboard')

    # In the message p pastes what is newest: what was copied elsewhere, or the last change here.
    def pastes(expected, *keys):
        s.keys(*keys)
        s.wait(expected)
    s.keys('Escape')
    s.copy('from Neovim 漢字')
    pastes('my draftfrom Neovim 漢字', '$', 'p')
    s.keys('u')
    s.gone('from Neovim')
    pastes('my dratf', '$', 'h', 'x', 'p')  # at once, before the clipboard was looked at
    time.sleep(.6)
    pastes('my dratff', '$', 'p')  # and later: this delete is newer than the copy
    assert s.clip.read_text() == 'from Neovim 漢字', 'a delete left Pi'
    if sys.platform == 'darwin':
        s.copy('from Neovim 漢字')  # the same text again is still newer
        pastes('my dratfffrom Neovim 漢字', '$', 'p')
        s.keys('u')
    s.copy('')  # an image, for example: there is no text to paste
    pastes('my dratfff', '$', 'p') if sys.platform == 'darwin' else None
    looked = (s.tmp / 'home/stamps')
    before = len(looked.read_text()) if looked.exists() else 0
    s.keys(*'xxxx')
    time.sleep(.6)
    assert not looked.exists() or len(looked.read_text()) <= before + 4
    s.keys('c', 'c')
    s.mx('send-keys', '-t', s.pane, '-l', 'my draft')
    s.wait('my draft')
    s.keys('Escape')
    print('PASS: p pastes the newest of the clipboard and your own change; deletes stay in Pi')
    s.keys('Space', 'c')

    s.keys('g', 'g', '/')
    s.mx('send-keys', '-t', s.pane, '-l', 'receipt')
    s.wait('/receipt', '1 of 4')
    s.keys('Enter')
    s.wait('n N next', '/receipt  1 of 4')
    assert len(re.findall('48;2;93;79;138', s.screen('-e'))) >= 3, s.screen('-e')
    s.keys('n', 'n')
    s.wait('3 of 4')
    s.keys('N', 'N', 'N')
    s.wait('4 of 4')
    s.find('next row of this pane, twice')  # continues on the next row
    s.wait('1 of 1')
    s.find('Receipt')  # a capital asks for exactly this
    s.wait('1 of 1')
    s.find('nowhere')
    s.wait('Not found: nowhere')
    s.keys('*')
    s.keys('/')
    s.mx('send-keys', '-t', s.pane, '-l', 'xyz')
    s.wait('not in shown text')
    s.keys('Escape')
    s.gone('xyz')
    print('PASS: search as you type, both directions, across rows, capitals, not found, cancel')

    # The read stays folded. Carry a search into recorded results without losing it or the selection.
    assert 'folded-only-47' not in s.screen(), s.screen()
    s.keys('g', 'g', 'v', 'e', '/')
    s.mx('send-keys', '-t', s.pane, '-l', 'folded-only-47')
    s.wait('not in shown text', 'Ctrl-Alt-T results')
    s.keys('C-M-t')
    s.wait('› folded-only-47', 'read src/pay.ts', 'Result · audit: folded-only-47', 'Ctrl-U clear')
    s.keys('Enter')
    s.wait('Tool call  read', 'Result match', 'audit: folded-only-47 missing record')
    s.keys('Escape', 'C-u')
    s.wait('Filter calls, recorded results')
    s.mx('send-keys', '-t', s.pane, '-l', 'read FOLDED-ONLY-47')
    s.wait('Result · audit: folded-only-47', '1 shown')
    s.keys('Escape')
    s.wait('/folded-only-47', 'not in shown text', 'my draft')
    s.keys('Escape')
    s.wait('y yank', '4 characters')
    assert 'folded-only-47' not in s.screen() and s.yank('y') == 'Read'
    print('PASS: folded read result via Ctrl-Alt-T, mixed filter, search, selection and draft restored')

    # Moving through a page that is longer than the pane.
    s.size(80, 30)
    s.keys('g', 'g')
    # Only the title remains above the conversation; model and checkout moved to the prompt.
    assert s.rows()[2].startswith(' › Read the retry loop'), s.screen()
    s.keys('G')
    row, _ = s.cursor()
    assert 'Nothing else changed.' in s.rows()[row]
    s.keys('C-u')
    assert s.cursor()[0] == row and 'Nothing else changed.' not in s.screen(), s.screen()
    s.keys('C-d')
    assert 'Nothing else changed.' in s.rows()[s.cursor()[0]], s.screen()
    s.keys('H')
    top = s.cursor()[0]
    s.keys('L')
    assert top < 8 < 12 < s.cursor()[0]
    s.keys('g', 'g')
    for _ in range(4):
        s.mx('send-keys', '-t', s.pane, '-l', '\x1b[<65;5;10M')  # the wheel takes the cursor along
        time.sleep(.1)
    assert s.cursor()[0] == 4 and '›' not in s.screen(), s.screen()
    s.keys('g', 'g', 'PageDown')
    assert '›' not in s.screen()
    s.size(80, 100)
    print('PASS: pages, halves, screen positions, wheel')

    # Calls open and close under the cursor, which stays where it is.
    s.find('cd src')
    row, _ = s.cursor()
    s.wait('Enter open')
    s.keys('Enter')
    s.wait('▎ two', 'Enter close')
    assert s.cursor()[0] == row, s.screen()
    s.keys('j', 'j', 'j', 'j')
    s.keys('Enter')
    s.gone('▎ two')
    assert s.cursor()[0] == row, s.screen()
    s.keys('C-o')
    s.wait('Tool output: expanded')
    held = s.cursor()[0]
    assert 'cd src' in s.rows()[held], s.screen()
    s.keys('C-o')
    s.wait('Tool output: collapsed')
    assert 'cd src' in s.rows()[s.cursor()[0]], s.screen()
    # Pop-ups open above it and give the keys back.
    s.keys('F9')
    s.wait('Code mentioned')
    s.keys('j', 'Escape')
    s.gone('Code mentioned')
    assert s.badge().startswith('CHAT') and 'cd src' in s.rows()[s.cursor()[0]], s.screen()
    s.keys('C-M-t')
    s.wait('bash cd src', 'Ctrl-U clear')
    s.keys('Escape')
    s.gone('Ctrl-U clear')
    s.focus(False)
    assert '48;2;64;53;84' not in s.screen('-e') and s.badge().startswith('CHAT')
    s.focus(True)
    s.keys('Escape')
    s.wait('NORMAL')
    s.keys('Space', 'c')
    s.wait('CHAT')
    s.keys('i')
    s.wait('INSERT')
    s.keys('End', 'BSpace', 't')
    s.wait('my draft')
    print('PASS: calls open in place, pop-ups above it, focus, i goes on writing')

    # Text arrives while you read: nothing moves, and Esc at the end follows it again.
    s.size(80, 40)
    s.keys('Escape', 'd', 'd', 'i')
    s.send('slow please')
    s.wait('Running echo compiling')
    s.keys('Escape', 'Space', 'c', '[', '[', '[', '[')
    row, _ = s.cursor()
    before = s.rows()[2:row + 1]
    assert 'Read the retry loop' in before[-1] or 'retry loop repeats' in before[-1], s.screen()
    s.gone('New below')
    (s.project / 'go').touch()
    s.wait('↓ New below G')
    s.keys('v', 'e')
    s.wait('y yank')
    s.keys('C-M-g')
    time.sleep(1)
    after = s.rows()
    assert after[2:row] == before[:-1] and 'y yank' in s.screen(), s.screen()
    s.keys('Escape', 'G')
    s.wait('Slow work is over.')
    s.gone('New below')
    s.keys('Escape', 'i')
    s.send('Look again')
    s.wait('Seen it.')
    print('PASS: reading while text arrives, following again from the end')

    # The signs before a message are not text, but the same signs in its words are.
    s.send('› Letters please')
    s.wait('π is first again.')
    s.keys('Escape', 'Space', 'c')
    for text, count in (('π is', 3), ('π', 3), ('›', 2), ('› Letters', 1), ('› typed', 1)):
        s.keys('g', 'g')
        s.find(text)
        s.wait(f'/{text}  1 of {count}')
        assert s.cursor()[1] == text[0], s.screen()
    s.find('π is first')
    assert s.yank('y', 'y') == 'π is first again.\n'
    s.keys('Escape', 'i')
    print('PASS: a literal π or › is found, the signs of the conversation are not')

    s.keys('Escape', 'Space', 'c', 'g', 'g')
    for columns, rows in ((46, 40), (24, 40), (80, 16), (80, 12), (80, 9), (80, 100)):
        s.size(columns, rows)
        assert ' CHAT ' in s.screen() and all(len(row) <= columns for row in s.rows()), (columns, rows, s.screen())
        s.keys('j', 'k')
        s.cursor()
    s.keys('g', 'g')
    assert s.yank('y', 'y') == ASK + '\n'
    s.keys('G', 'k', 'k')
    s.send('/compact')  # typed keys go nowhere from here, so this must not run
    assert 'Compacted from' not in s.screen()
    s.keys('Escape', 'Escape', 'Escape')
    s.wait('NORMAL')
    s.keys('i')
    s.send('/compact')
    s.keys('Escape', 'Space', 'c', 'g', 'g')
    s.wait('Compacted from')
    s.keys('G', 'g', 'g', 'y', 'y')
    s.wait('CHAT')
    s.keys('Escape', 'i')
    s.send('/new')
    s.wait('Ask about the code.')
    print('PASS: narrow and short panes, compaction and a new session')

    s.restart('--continue', '--tui-mode', 'regular')
    s.wait('Seen it.')
    s.keys('Escape', 'Space', 'c')
    assert s.mx('display-message', '-pt', s.pane, '#{pane_in_mode}') == '1', s.screen()
    s.mx('send-keys', '-t', s.pane, '-X', 'cancel')
    # Another way of drawing the conversation must not break the prompt.
    reader = next((s.tmp / 'data/source-first').rglob('reader.ts'))
    reader.write_text(reader.read_text().replace('const chat = page.children.at(-1) as Container;', 'const chat = undefined as unknown as Container;', 1))
    s.restart('--continue')
    s.wait('Seen it.')
    s.keys('Escape', 'Space', 'c')
    s.wait('cannot be read in this version')
    s.keys('i')
    s.mx('send-keys', '-t', s.pane, '-l', 'still typing')
    s.wait('INSERT', 'still typing')
    print('PASS: regular screen mode uses tmux, a changed Pi is reported and harmless')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='sf-reader-test.', dir='/tmp') as temp:
        with ThreadingHTTPServer(('127.0.0.1', 0), look.Model) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stage = None
            try:
                stage = Reading(Path(temp).resolve(), server.server_port)
                exercise(stage)
            finally:
                if stage:
                    stage.close()
                server.shutdown()
