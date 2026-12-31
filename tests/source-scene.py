"""Play the design's Receipts scene in real tmux, Neovim and Pi, and photograph it.

Usage: python3 tests/source-scene.py OUTDIR [--startup] [--size 170x48] [--keys STEP=KEYS ...]
A loopback model reads and edits one file, then answers. Everything is disposable.
Each picture is OUTDIR/NAME.png, with the same screen as text in NAME.txt.
--startup starts at Files and Start instead, without opening a file or sending a message.
--keys adds your own steps after the standard ones: tmux key names sent to Pi,
separated by spaces, for example --keys agents=F7 --keys tools='Escape C-M-t'.
Prefix a step with nvim: to send its keys to Neovim, for example --keys nvim:refs='g r r', or
with tmux: to press them as you would, for example --keys tmux:sessions='C-s s'.
"""

import argparse
import html
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('e2e', ROOT / 'tests/source-e2e.py')
e2e = importlib.util.module_from_spec(spec)
spec.loader.exec_module(e2e)
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
BEFORE = '''import { send } from "../http/send";

export type Receipt = { id: string; total: number };

export function receiptPath(id: string) {
  return "/receipts/" + id;
}
'''
AFTER = BEFORE + '''
export async function loadReceipt(id: string) {
  return send({
    method: "GET",
    url: receiptPath(id),
  });
}
'''
STEPS = [('read', dict(path='src/api/receipts.ts')),
         ('edit', dict(path='src/api/receipts.ts', edits=[dict(
             oldText='  return "/receipts/" + id;\n}\n', newText=AFTER[AFTER.index('  return "/receipts/"'):])])),
         ('bash', dict(command='printf "2 passed\\n"; exit 0')),
         ('bash', dict(command='echo "receipt not found" >&2; exit 3'))]
ANSWER = ('The lookup is ready. I’m checking the URL in the test.\n\n'
          '- `src/api/receipts.ts:9` adds **loadReceipt()**\n- It sends one `GET` and never retries.')


class Model(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        done = sum(m['role'] == 'tool' for m in payload['messages'])
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def chunk(delta, finish=None, **more):
            body = dict(id='scene', object='chat.completion.chunk', model=payload['model'],
                        choices=[dict(index=0, delta=delta, finish_reason=finish)], **more)
            self.wfile.write(f'data: {json.dumps(body)}\n\n'.encode())
        chunk(dict(role='assistant'))
        if done < len(STEPS):
            name, arguments = STEPS[done]
            chunk(dict(tool_calls=[dict(index=0, id=f'call_{done}', type='function',
                                        function=dict(name=name, arguments=json.dumps(arguments)))]))
            chunk({}, 'tool_calls')
        else:
            chunk(dict(content=ANSWER))
            chunk({}, 'stop', usage=dict(prompt_tokens=23000, completion_tokens=120, total_tokens=23120))
        self.wfile.write(b'data: [DONE]\n\n')


# Answers like pi-subagents, so the agent row and its pop-up have something to show.
AGENTS = '''const rpc = "subagents:rpc:v1:";
export default function (pi) {
  let id;
  pi.on("session_start", (_, ctx) => { id = ctx.sessionManager.getSessionId(); });
  pi.events.on(rpc + "request", r => {
    const data = {
      ping: { version: 1, session: { sessionId: id }, capabilities: { fleetStatus: { version: 1 } } },
      status: { fleet: { version: 1, totalActive: 1, entries: [{ key: "k", agent: "reviewer", model: "gpt-6.3-astra", effort: "high",
        goal: "Inspect loadReceipt()", activity: "Open the relevant source.", startedAt: 1, tokens: { total: 1200 } }] },
        asyncSnapshot: { version: 1, runs: [] } },
    }[r.method];
    pi.events.emit(rpc + "reply:" + r.requestId, { version: 1, requestId: r.requestId, success: true, data });
  });
}
'''
PALETTE = ['#45475a', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#cba6f7', '#94e2d5', '#a6adc8',
           '#8e93ad', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#cba6f7', '#94e2d5', '#bac2de']


def color(number):
    if number < 16:
        return PALETTE[number]
    if number > 231:
        return '#' + f'{8 + (number - 232) * 10:02x}' * 3
    number -= 16
    return '#' + ''.join(f'{(0, 95, 135, 175, 215, 255)[n]:02x}' for n in (number // 36, number // 6 % 6, number % 6))


# Ghostty draws these itself, to the pixel. Edges: left, top, right and bottom, in CSS pixels.
EDGES = {'▏': (1, 0, 0, 0), '▎': (2, 0, 0, 0), '▍': (3, 0, 0, 0), '▕': (0, 0, 1, 0), '▔': (0, 2, 0, 0), '▁': (0, 0, 0, 2),
         '🭽': (1, 2, 0, 0), '🭾': (0, 2, 1, 0), '🭼': (1, 0, 0, 2), '🭿': (0, 0, 1, 2)}
LINES = {'│': '1px 100%', '─': '100% 1px'}


def cell(char):
    if ord(char) < 127:
        return html.escape(char)
    css = ''
    if char in EDGES:
        left, top, right, bottom = EDGES[char]
        css = ','.join(f'inset {x}px {y}px 0 0 currentColor' for x, y in ((left, 0), (0, top), (-right, 0), (0, -bottom)) if x or y)
        css = 'box-shadow:' + css
    elif char in LINES:
        css = f'background:linear-gradient(currentColor,currentColor) center/{LINES[char]} no-repeat'
    return f'<i style="{css}">&nbsp;</i>' if css else f'<i>{html.escape(char)}</i>'


def page(screen):
    """Turn a captured screen into HTML on a fixed cell grid."""
    rows, style = [], {}
    for line in screen.split('\n'):
        out = []
        for part in re.split(r'(\x1b\[[0-9;:]*m|\x1b\]8;.*?(?:\x1b\\|\x07)|[\x0e\x0f]|\x1b\([B0])', line):
            sgr = re.fullmatch(r'\x1b\[([0-9;:]*)m', part)
            if sgr:
                codes = [int(c or 0) for c in re.split('[;:]', sgr[1] or '0')]
                while codes:
                    c = codes.pop(0)
                    if c == 0:
                        style = {}
                    elif c in (38, 48, 58):  # 58 is the underline's own colour
                        kind = codes.pop(0)
                        value = color(codes.pop(0)) if kind == 5 else '#%02x%02x%02x' % tuple(codes.pop(0) for _ in range(3))
                        style[{38: 'fg', 48: 'bg', 58: 'ul'}[c]] = value
                    elif c in (39, 49):
                        style.pop('fg' if c == 39 else 'bg', None)
                    elif 30 <= c <= 37 or 90 <= c <= 97:
                        style['fg'] = PALETTE[c - 30 if c < 90 else c - 82]
                    elif 40 <= c <= 47 or 100 <= c <= 107:
                        style['bg'] = PALETTE[c - 40 if c < 100 else c - 92]
                    elif c in (1, 2, 3, 4, 7, 9):
                        style[c] = True
                        if c == 4 and codes and codes[0] == 0 and ':' in sgr[1]:
                            codes.pop(0)
                            style.pop(4, None)
                    elif c == 22:
                        style.pop(1, None)
                        style.pop(2, None)
                    elif c in (23, 24, 27, 29):
                        style.pop(c - 20, None)
                continue
            if not part or part[0] in '\x1b\x0e\x0f':
                continue
            fg, bg = style.get('fg', '#cdd6f4'), style.get('bg', '#1e1e2e')
            if 7 in style:
                fg, bg = bg, fg
            css = f'color:{fg};background:{bg}' + ';font-weight:700' * (1 in style) + ';opacity:.6' * (2 in style) + \
                ';font-style:italic' * (3 in style) + f';text-decoration:underline {style.get("ul", "")}' * (4 in style)
            out.append(f'<span style="{css}">{"".join(map(cell, part))}</span>')
        rows.append('<div>' + ''.join(out) + '</div>')
    # Menlo at this size is exactly 8 pixels wide, as in Ghostty at 13 pt.
    return ('<meta charset=utf-8><style>body{margin:0;padding:6px 8px;background:#11111b;font:13.288px Menlo}'
            'div{height:18px;line-height:18px;white-space:pre}span{display:inline-block;height:18px;vertical-align:top}'
            'i{display:inline-block;width:8px;height:18px;font-style:inherit;overflow:visible;vertical-align:top}</style>' + ''.join(rows))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('out', type=Path)
    parser.add_argument('--size', default='170x48')
    parser.add_argument('--keys', action='append', default=[])
    parser.add_argument('--startup', action='store_true')
    args = parser.parse_args()
    cols, lines = map(int, args.size.split('x'))
    args.out.mkdir(parents=True, exist_ok=True)
    model = ThreadingHTTPServer(('127.0.0.1', 0), Model)
    threading.Thread(target=model.serve_forever, daemon=True).start()
    launcher = ROOT / e2e.LAUNCHER
    with tempfile.TemporaryDirectory(prefix='sf-scene.', dir='/tmp') as temp:
        tmp = Path(temp).resolve()
        env = e2e.environment(tmp, launcher, model.server_port)
        config = json.loads((tmp / 'agent/models.json').read_text())
        config['providers']['loopback']['models'] = [
            dict(id=name, reasoning=True, contextWindow=100000) for name in ('claude-sonnet-5-6', 'gpt-6.3-astra')]
        (tmp / 'agent/models.json').write_text(json.dumps(config))
        (tmp / 'agent/settings.json').write_text(json.dumps(dict(
            defaultProvider='loopback', defaultModel='claude-sonnet-5-6', defaultThinkingLevel='medium', quietStartup='header')))
        (tmp / 'agent/extensions').mkdir()
        if not args.startup:
            (tmp / 'agent/extensions/subagents.ts').write_text(AGENTS)
        runtime = sorted((Path.home() / '.local/share/nvim-source-first').glob('runtime-*'))
        data = tmp / 'data/nvim-source-first'
        data.mkdir(parents=True)
        for folder in runtime:
            (data / folder.name).symlink_to(folder)
        project = tmp / 'billing-api'
        (project / 'src/api').mkdir(parents=True)
        (project / 'src/http').mkdir()
        source = project / 'src/api/receipts.ts'
        source.write_text(BEFORE)
        (project / 'src/http/send.ts').write_text('export async function send(req: { method: string; url: string }) {\n  return fetch(req.url, req);\n}\n')

        def run(*argv, **kw):
            return subprocess.run(list(map(str, argv)), env=env, cwd=project, check=True, capture_output=True, text=True, **kw).stdout.rstrip('\n')
        for argv in (('init', '-q', '-b', 'feat/receipts'), ('add', '.'),
                     ('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base')):
            run('git', *argv)
        run(launcher, '--setup-pi')
        inner = ['tmux', '-S', tmp / 'state/source-first/tmux.sock']
        outer = ['tmux', '-S', tmp / 'outer.sock', '-f', '/dev/null']
        # A second tmux is the terminal, so the picture includes the bar, borders and pop-ups.
        run(*outer, 'new-session', '-d', '-x', cols, '-y', lines, 'env', '-u', 'TMUX', '-u', 'TMUX_PANE',
            'TERM=xterm-256color', launcher, project, ';', 'set', '-g', 'status', 'off')
        end = time.monotonic() + 15
        while not (inner[2].exists() and subprocess.run([*map(str, inner), 'list-clients'], env=env, capture_output=True).stdout):
            assert time.monotonic() < end, run(*outer, 'capture-pane', '-p')
            time.sleep(.1)
        try:
            panes = dict(reversed(row.split()) for row in run(*inner, 'list-panes', '-a', '-F', '#{pane_id} #{@sf-role}').split('\n'))
            pi, nvim = panes['PI'], panes['SOURCE']

            def shoot(name):
                screen = run(*outer, 'capture-pane', '-epN')
                (args.out / f'{name}.txt').write_text(run(*outer, 'capture-pane', '-pN') + '\n')
                web = args.out / f'{name}.html'
                web.write_text(page(screen))
                if Path(CHROME).exists():
                    # Some Chrome builds never exit after the picture is written.
                    picture = args.out / f'{name}.png'
                    picture.unlink(missing_ok=True)
                    browser = subprocess.Popen([CHROME, '--headless', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2',
                                                f'--user-data-dir={tmp}/chrome', f'--screenshot={picture}',
                                                f'--window-size={cols * 8 + 16},{lines * 18 + 12}', web.as_uri()],
                                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    end = time.monotonic() + 20
                    while browser.poll() is None and not picture.exists() and time.monotonic() < end:
                        time.sleep(.1)
                    time.sleep(.3)
                    browser.kill()
                    browser.wait()
                    web.unlink()
                print(args.out / f'{name}.png')

            def until(text, pane, seconds=20):
                end = time.monotonic() + seconds
                while text not in run(*inner, 'capture-pane', '-pt', pane):
                    assert time.monotonic() < end, f'{text!r} missing:\n' + run(*inner, 'capture-pane', '-pt', pane)
                    time.sleep(.1)

            def extra_steps():
                for step in args.keys:
                    name, keys = step.split('=', 1)
                    to = name.partition(':')[0]
                    for key in keys.split():
                        run(*(outer if to == 'tmux' else inner), 'send-keys', *({'nvim': ('-t', nvim), 'tmux': ()}.get(to, ('-t', pi))), key)
                        time.sleep(.15)
                    time.sleep(1.2)
                    shoot(name.removeprefix('nvim:').removeprefix('tmux:'))

            until('INSERT', pi)
            if args.startup:
                until('Find file', nvim)
                time.sleep(.5)
                shoot('start')
                extra_steps()
                return
            run(*inner, 'send-keys', '-t', nvim, ':e src/api/receipts.ts', 'Enter')
            until('receiptPath', nvim)
            time.sleep(1.5)
            run(*inner, 'select-pane', '-t', pi)
            time.sleep(.5)
            shoot('start')
            run(*inner, 'send-keys', '-t', pi, '-l', 'Add receipt lookup by ID.')
            time.sleep(.4)
            shoot('draft')
            run(*inner, 'send-keys', '-t', pi, '-H', *'1b 5b 31 33 3b 32 75'.split())  # Shift-Enter
            time.sleep(.6)
            shoot('review')
            run(*inner, 'send-keys', '-t', pi, 'C-y')
            until('never retries', pi)
            time.sleep(2)
            shoot('done')
            run(*inner, 'send-keys', '-t', pi, 'C-o')
            time.sleep(.6)
            shoot('expanded')
            run(*inner, 'send-keys', '-t', pi, 'C-o')
            time.sleep(.4)
            extra_steps()
        finally:
            for server in (outer, inner):
                subprocess.run([*map(str, server), 'kill-server'], env=env, capture_output=True)
            model.shutdown()
            time.sleep(.5)


if __name__ == '__main__':
    main()
