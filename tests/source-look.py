"""Real Pi in private tmux: how tool calls, messages and the model row are drawn."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
from pathlib import Path
import re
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

EXTENSION = r"""
import { Container, MouseRegion, Text } from "@earendil-works/pi-tui";
const parameters = { type: "object", properties: { query: { type: "string" } } };
const say = text => ({ content: [{ type: "text", text }], details: {} });
export default function (pi) {
  const tool = (name, more) => pi.registerTool({ name, label: name, description: name, parameters,
    execute: async () => say(name + " result line one\nline two"), ...more });
  tool("plain");
  tool("archive", { execute: async () => say("early record\n" + "previous entry\n".repeat(2200)
    + "context before\nfound: \x1b[31mLateMarker\x1b[0m\u202e data\ncontext after\n" + "later entry\n".repeat(3000) + "outsidecap") });
  tool("dirty", { execute: async () => say("safe\u202egnp.exe \x1b]0;stolen title\x07end") });
  tool("picture", { renderResult: () => new Text("beside a picture\n\x1b_Ga=q,i=1;AAAA\x1b\\\x1b]0;stolen by a picture\x07\x1b[2J\x07", 0, 0) });
  tool("throws", {
    renderCall() { throw new Error("call renderer"); },
    renderResult() { throw new Error("result renderer"); },
  });
  // Pi would crash on this one: it draws outside the renderer call.
  tool("bursts", { renderResult: () => ({ invalidate() {}, render() { throw new Error("draw"); } }) });
  tool("worker", {
    renderCall: (args, theme) => new Text(theme.fg("toolTitle", "worker") + " scout · " + args.query, 0, 0),
    renderResult: (result, options, theme, context) => {
      const box = new Container();
      box.addChild(new Text(options.isPartial ? "◐ scout reading 3 files" : "scout finished", 0, 0));
      if (options.expanded) box.addChild(new MouseRegion(new Text(globalThis.clicked ? "button pressed" : "button", 0, 0), event => {
        if (event.type !== "click") return;
        globalThis.clicked = true;
        context.invalidate();
        return { handled: true };
      }));
      return box;
    },
    async execute(_id, _args, signal, update) {
      update(say("busy"));
      await new Promise(done => { const t = setInterval(() => { if (globalThis.release || signal?.aborted) { clearInterval(t); done(); } }, 50); });
      return say("scout answer");
    },
  });
  // How many listeners Pi's current screen has, to notice any we leave behind.
  let screen;
  pi.on("session_start", (_, ctx) => { ctx.ui.setWidget("probe", tui => { screen = tui; return { invalidate() {}, render: () => [] }; }); });
  pi.registerShortcut("ctrl+alt+l", { handler: ctx => { ctx.ui.notify("listeners " + screen.inputListeners.size + " end"); } });
  pi.registerShortcut("ctrl+alt+g", { handler: () => { globalThis.release = true; } });
  pi.registerShortcut("ctrl+alt+d", { handler: async ctx => { await ctx.ui.select("Pick one", ["Yes", "No"]); } });
}
"""
FILE = ''.join(f'line {i}\n' for i in range(1, 9))
LONG = 'Explain why the retry loop repeats a charge when the first response is lost, and name the caller. ' * 2
SOURCE = 'Look at this.\n\n[Source context]\n\nSnapshot: src/pay.ts:2–4 (unsaved)\n````\nalpha\n```\nomega\n````\n\nReference: docs/notes.md'
TURNS = {
    'tools': ([('read', dict(path='src/pay.ts', offset=2, limit=3)),
               ('edit', dict(path='src/pay.ts', edits=[dict(oldText='line 2\nline 3\n', newText='two\n')])),
               ('write', dict(path='src/new.ts', content='one\ntwo\n')),
               ('bash', dict(command='printf "first\\nsecond\\n"')),
               ('bash', dict(command='echo starting; echo "receipt not found" >&2; echo tail; exit 3')),
               ('plain', dict(query='needle')), ('throws', dict(query='haystack')),
               ('bursts', dict(query='x')), ('dirty', dict(query='y')),
               ('picture', dict(query='z'))],
              '# Finished\n\nAll **done**.\n\n- a list\n\n```ts\nconst x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |'),
    'slow': ([('bash', dict(command='echo compiling; echo "step 7 of 9"; while [ ! -e go ]; do sleep .1; done; echo built')),
              ('worker', dict(query='trace callers'))], 'Slow work is over.'),
    'Archive': ([('archive', dict(query='trace'))], 'Checked the archive.'),
    'Explain': ([], 'A long answer. ' * 12),
    'Look': ([], 'Seen it.'),
    'Headings': ([], '### Small title\n\n````md\n```\n### kept in code\n```\n````\n\n1. Run:\n   ```sh\n   ### kept in a list\n   ```\n\n#### Smaller title\n\n    ### kept when indented\n\n#hash'
                 '\n\n<pre>\n### kept in HTML\n</pre>\n\n   ```text\n    ```\n### kept after a false end\n   ```'),
}


class Model(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        messages = payload['messages']
        last = max(i for i, m in enumerate(messages) if m['role'] == 'user')
        text = messages[last]['content']
        text = text if isinstance(text, str) else ''.join(p.get('text', '') for p in text)
        steps, answer = next((turn for key, turn in TURNS.items() if text.startswith(key)), ([], 'Summary of the work.'))
        done = sum(m['role'] == 'tool' for m in messages[last:])
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def chunk(delta, finish=None, **more):
            body = dict(id='look', object='chat.completion.chunk', model=payload['model'],
                        choices=[dict(index=0, delta=delta, finish_reason=finish)], **more)
            self.wfile.write(f'data: {json.dumps(body)}\n\n'.encode())
        chunk(dict(role='assistant'))
        if done < len(steps):
            chunk(dict(reasoning_content='Planning the next call'))
            name, arguments = steps[done]
            chunk(dict(tool_calls=[dict(index=0, id=f'call_{last}_{done}', type='function',
                                        function=dict(name=name, arguments=json.dumps(arguments)))]))
            chunk({}, 'tool_calls')
        else:
            chunk(dict(content=answer))
            used = 85000 if text.startswith('Look') else 23000
            chunk({}, 'stop', usage=dict(prompt_tokens=used, completion_tokens=0, total_tokens=used))
        self.wfile.write(b'data: [DONE]\n\n')


class Stage:
    """One disposable checkout with real Pi in the launcher's tmux server."""

    def __init__(self, tmp, port):
        launcher = ROOT / e2e.LAUNCHER
        self.tmp, self.env = tmp, e2e.environment(tmp, launcher, port)
        agent = tmp / 'agent'
        (agent / 'extensions').mkdir()
        (agent / 'extensions/fixtures.ts').write_text(EXTENSION)
        config = json.loads((agent / 'models.json').read_text())
        config['providers']['loopback']['models'] = [
            dict(id=name, reasoning=True, contextWindow=100000) for name in ('claude-sonnet-5-6', 'other-model')]
        (agent / 'models.json').write_text(json.dumps(config))
        (agent / 'settings.json').write_text(json.dumps(dict(
            defaultProvider='loopback', defaultModel='claude-sonnet-5-6', defaultThinkingLevel='medium', quietStartup='header',
            hideThinkingBlock=True, compaction=dict(enabled=False, keepRecentTokens=50))))
        self.project = tmp / 'checkout'
        (self.project / 'src').mkdir(parents=True)
        (self.project / 'src/pay.ts').write_text(FILE)
        for args in ((launcher, '--setup-pi'), (launcher, '--detach', self.project)):
            subprocess.run(args, env=self.env, check=True, capture_output=True)
        self.sock = tmp / 'state/source-first/tmux.sock'
        rows = self.mx('list-panes', '-a', '-F', '#{@sf-role} #{pane_id}').splitlines()
        self.pane = dict(map(str.split, rows))['PI']
        self.mx('kill-pane', '-t', dict(map(str.split, rows))['SOURCE'])
        self.command = self.mx('display-message', '-pt', self.pane, '#{pane_start_command}')
        self.size(80, 100)
        self.wait('INSERT')

    def mx(self, *args):
        return subprocess.check_output(['tmux', '-S', str(self.sock), *map(str, args)], env=self.env, text=True).rstrip('\n')

    def size(self, columns, rows):
        self.mx('resize-window', '-t', self.pane, '-x', columns, '-y', rows)
        time.sleep(.5)

    def screen(self, *flags):
        return self.mx('capture-pane', '-p', *flags, '-t', self.pane)

    def rows(self):
        return [re.sub('[│┃]$', '', line).rstrip() for line in self.screen().split('\n')]  # without the scrollbar

    def wait(self, *expected, timeout=15):
        end = time.monotonic() + timeout
        while missing := [text for text in expected if text not in self.screen()]:
            assert time.monotonic() < end, f'Missing {missing}:\n{self.screen()}'
            time.sleep(.07)

    def gone(self, text, timeout=5):
        end = time.monotonic() + timeout
        while text in self.screen():
            assert time.monotonic() < end, f'Still there: {text}\n{self.screen()}'
            time.sleep(.07)

    def focus(self, on):
        """What the terminal reports when the keys come to this pane, or leave it."""
        self.mx('send-keys', '-t', self.pane, '-H', '1b', '5b', '49' if on else '4f')
        end = time.monotonic() + 5
        while self.rows()[0].startswith('▎') != on:
            assert time.monotonic() < end, self.screen()
            time.sleep(.07)

    def listeners(self):
        self.keys('C-M-l')
        self.wait('listeners ')
        return re.search(r'listeners (\d+) end', self.screen())[1]

    def keys(self, *keys):
        for key in keys:
            self.mx('send-keys', '-t', self.pane, key)
            time.sleep(.15)

    def send(self, text):
        self.mx('set-buffer', text)
        self.mx('paste-buffer', '-p', '-t', self.pane)
        time.sleep(.3)
        self.mx('send-keys', '-t', self.pane, '-H', *'1b 5b 31 33 3b 32 75'.split())  # Shift-Enter
        time.sleep(.4)
        self.keys('C-y')

    def click(self, pattern):
        row = find(self.rows(), pattern) + 1
        for end in 'Mm':
            self.mx('send-keys', '-t', self.pane, '-l', f'\x1b[<0;5;{row}{end}')
        time.sleep(.2)

    def restart(self, *flags):
        self.mx('respawn-pane', '-k', '-t', self.pane, ' '.join([self.command.strip('"').replace('\\"', '"'), *flags]))
        self.wait('INSERT')

    def close(self):
        subprocess.run(['tmux', '-S', self.sock, 'kill-server'], env=self.env, capture_output=True)
        time.sleep(.5)


def find(rows, pattern):
    found = [i for i, row in enumerate(rows) if re.search(pattern, row)]
    assert found, f'{pattern!r} not in:\n' + '\n'.join(rows)
    return found[0]


def exercise(s):
    # Opening: who this is, the model row, two hints, and none of Pi's logo or key list.
    first = s.rows()
    assert re.fullmatch(r'[▎ ]π pi:main', first[0]), first[:3]
    assert re.fullmatch(r' claude-sonnet-5-6 ▾   medium ▾ +0% ctx', first[1]) and len(first[1]) == 79, first[:3]
    assert first[2] == '─' * 80, first[2]
    s.wait('Ask about the code.', 'Ctrl-O tool output')
    for on in (False, True, False, True):
        s.focus(on)
        # The box is green only while typing lands in it.
        assert re.findall(r'38;2;([\d;]+)m', s.screen('-e').split('🭽')[0])[-1] == ('166;227;161' if on else '69;71;90'), s.screen('-e')
    listeners = s.listeners()
    assert 'full startup help' not in s.screen() and 'interrupt' not in s.screen(), s.screen()
    s.keys('BTab')
    s.wait('high ▾')
    s.keys('C-p')
    s.wait('other-model ▾')
    s.keys('C-p')
    s.wait('claude-sonnet-5-6 ▾')
    print('PASS: fixed title and model rows, opening hints, model and effort changes')

    s.send('tools please')
    s.wait('✓ dirty', '│ 1 ')
    s.gone('Ask about the code.')
    rows = s.rows()
    at = find(rows, r'^ ✓ read')
    calls = rows[at:at + 10]
    wanted = [r'^ ✓ read src/pay\.ts:2-4 +\+$', r'^ ✓ edit src/pay\.ts +\+1 −2  \+$', r'^ ✓ write src/new\.ts +\+2 lines  \+$',
              r'^ ✓ bash printf "first\\nsecond\\n" +\+$', r'^ ✗ bash echo starting; .* exit 3  \+$', r'^   receipt not found · 2 more lines$',
              r'^ ✓ plain needle +\+$', r'^ ✓ throws haystack +\+$', r'^ ✓ bursts x +\+$', r'^ ✓ dirty y +\+$', r'^ ✓ picture z +\+$']
    for row, pattern in zip(calls, wanted):  # adjacent calls touch
        assert re.search(pattern, row), (pattern, '\n'.join(calls))
    you = find(rows, r'▎ YOU   tools please$')
    assert rows[you - 1] == rows[you + 1] == ' ▎' and rows[at - 1] == '', rows[you - 1:at]
    reply = find(rows, r'^ π Finished$')
    assert rows[reply - 1] == '' and sum(row.startswith(' π') for row in rows) == 1, '\n'.join(rows)
    assert '   All done.' in rows and '   - a list' in rows and find(rows, r'^   │ a ') and find(rows, r'const x = 1;'), '\n'.join(rows)
    colours = s.screen('-e')
    assert re.search(r'38;2;148;226;213m(?:\x1b\[[\d;]*m)*read', colours), 'tool name is not teal'
    assert '48;2;35;52;56' not in colours and '48;2;59;40;56' not in colours, 'full green or red block'
    print('PASS: collapsed calls, failure line, edit counts, touching rows, one π, Markdown')

    s.keys('C-o')
    s.wait('Tool output: expanded')
    rows = s.rows()
    shown = '\n'.join(rows)
    for pattern in (r'^ ✓ read src/pay\.ts:2-4 +–$', r'^ ▎ line 2$', r'^ ▎ -2 line 2$', r'^ ▎ \+2 two$', r'^ ▎ two$', r'^ ▎ second$',
                    r'^ ▎ starting$', r'^ ▎ tail$', r'^ ▎ Command exited with code 3$', r'^ ▎ query: needle$', r'^ ▎ plain result line one$',
                    r'^ ▎ throws result line one$', r'^ ▎ bursts result line one$', r'^ ▎ safe gnp\.exe end$', r'^ ▎ beside a picture$'):
        assert re.search(pattern, shown, re.M), (pattern, shown)
    assert '\u202e' not in shown and 'stolen' not in s.mx('display-message', '-pt', s.pane, '#{pane_title}'), shown
    assert '48;2;21;21;32' in s.screen('-e'), 'no inset'
    s.keys('C-o')
    s.wait('Tool output: collapsed')
    # A click opens one call, also when it touches the call above.
    s.click(r'^ ✓ plain')
    s.wait('▎ query: needle')
    assert '▎ throws result' not in s.screen() and '▎ second' not in s.screen(), s.screen()
    s.keys('C-o', 'C-o')
    s.gone('▎ query: needle')
    assert 'Thinking' not in s.screen()
    s.keys('C-t')
    s.wait('Planning the next call')
    assert not re.search('π +Planning', s.screen()), s.screen()
    s.keys('C-t')
    s.gone('Planning')
    print('PASS: expanded results in one inset, throwing renderers, cleaned text, click')

    s.send('slow please')
    s.wait('● bash echo compiling', 'step 7 of 9 · 1 more line')
    s.wait('s  +')
    (s.project / 'go').touch()
    s.wait('✓ bash echo compiling', '● worker scout · trace callers', '▎ ◐ scout reading 3 files')
    s.keys('C-M-d')
    s.wait('Pick one', 'claude-sonnet-5-6 ▾')
    s.keys('Escape')
    s.keys('C-M-g')
    s.wait('✓ worker scout · trace callers', 'π Slow work is over.')
    s.gone('◐ scout')
    s.gone('scout finished')
    s.click(r'^ ✓ worker')
    s.wait('▎ scout finished', '▎ button')
    s.click(r'^ ▎ button$')  # the extension's own control, not our fold
    s.wait('▎ button pressed')
    s.click(r'^ ▎ scout finished$')
    s.gone('scout finished')
    print('PASS: running shell and extension progress, dialog above a fixed row')

    s.send(LONG.strip())
    s.wait('A long answer')
    s.size(46, 60)
    rows = s.rows()
    at = find(rows, r'^ ▎ YOU$')
    assert rows[at + 1].startswith(' ▎ Explain why') and rows[at + 2].startswith(' ▎ '), rows[at:at + 4]
    at = find(rows, r'^ π A long answer')
    assert rows[at + 1].startswith('   ') and rows[at + 1][3] != ' ', rows[at:at + 3]
    assert all(len(row) <= 46 for row in rows)
    s.size(36, 60)
    assert re.fullmatch(r' claude-sonnet-5-6 ▾ +23% ctx', s.rows()[1]), s.rows()[:2]
    s.size(24, 60)
    assert re.fullmatch(r'[▎ ]π pi:main  done', s.rows()[0]) and re.fullmatch(r' claude-\S*… ▾ +23% ctx', s.rows()[1]), s.rows()[:2]
    s.size(80, 16)  # one row for all of it
    assert re.fullmatch(r'[▎ ]π pi:main  done +claude-sonnet-5-6 · medium · 23%', s.rows()[0]) and '▾' not in s.screen(), s.screen()
    s.size(80, 7)  # no row to spare, so the bottom bar has the model
    s.wait('claude-sonnet-5-6 · medium · 23%')
    assert 'π pi:main' not in s.screen() and s.screen().count('claude-sonnet-5-6') == 1, s.screen()
    s.size(80, 100)
    s.wait('claude-sonnet-5-6 ▾')
    print('PASS: narrow and short panes')

    s.send(SOURCE)
    s.wait('Seen it.', '85% ctx')
    rows = s.rows()
    at = find(rows, r'▎ YOU   Look at this\. +\+$')
    assert rows[at + 1] == ' ▎       code src/pay.ts:2–4 (unsaved) · 3 lines' and rows[at + 2] == ' ▎       path docs/notes.md', rows[at:at + 4]
    assert '[Source context]' not in s.screen()
    s.size(40, 100)
    s.wait('code …/pay.ts:2–4 (unsaved)')
    s.size(80, 100)
    assert re.search(r'38;2;250;179;135m85% ctx', s.screen('-e')), 'context use above 80% is not peach'
    s.keys('C-o')
    s.wait('[Source context]', 'omega')
    s.keys('C-o')
    s.gone('omega')
    print('PASS: attached source folds and unfolds, context warning colour')

    before = [row for row in s.rows() if re.match(r' [✓✗π▎]', row)]
    s.send('/reload')
    s.wait('Reloaded keybindings', 'claude-sonnet-5-6 ▾')
    assert s.screen().count('▾') == 2 and s.screen().count('π pi:main') == 1 and s.rows()[3] == '', s.screen()
    assert [row for row in s.rows() if re.match(r' [✓✗π▎]', row)] == before, s.screen()
    s.restart('--continue')
    s.wait('✓ dirty', 'Seen it.', '85% ctx')
    after = [row for row in s.rows() if re.match(r' [✓✗π▎]', row)]
    assert after == before, '\n'.join(after)
    assert 'Ask about the code.' not in s.screen() and '●' not in s.screen()
    # Pi finds prompts by marks in the drawn lines, so its jump keys prove they survived.
    s.size(80, 41)
    s.keys('C-Up')
    assert s.rows()[3:5] == ['', ' π Finished'], s.screen()
    s.keys('C-Up')
    assert s.rows()[3:5] == [' ▎', ' ▎ YOU   tools please'], s.screen()
    s.restart('--continue', '--tui-mode', 'regular')
    # No fixed rows there, so the bottom bar names the model.
    s.wait('Seen it.', 'claude-sonnet-5-6 · medium · 85%')
    assert '▾' not in s.screen() and 'π pi:main' not in s.screen(), s.screen()
    # Changing the mode while running swaps the whole screen. Starting regular, then there and back.
    s.size(80, 60)
    for mode in ('fullscreen', 'regular', 'fullscreen'):
        s.send('/settings')
        s.wait('to search')
        s.mx('send-keys', '-t', s.pane, '-l', 'tui mode')
        s.wait('TUI mode')
        s.keys('Enter', 'Escape')
        if mode == 'regular':
            s.wait('To pi:main', 'claude-sonnet-5-6 · medium · 85%')
            assert '▾' not in s.screen(), s.screen()
        else:
            s.wait('▎π pi:main', 'claude-sonnet-5-6 ▾')
            for on in (False, True):
                s.focus(on)
    print('PASS: reload, resume, prompt marks, regular screen mode, changing modes')

    s.restart('--continue')
    s.wait('Seen it.')
    s.send('/compact')
    s.wait('Compacted from', '? ctx', 'YOU   Look at this.')
    s.send('/new')
    s.wait('Ask about the code.', '0% ctx')
    assert s.screen().count('▾') == 2 and 'YOU' not in s.screen(), s.screen()
    s.send('Headings please')
    s.wait('π Small title', '   Smaller title', '### kept in code', '### kept in a list', '### kept when indented', '#hash',
           '### kept in HTML', '### kept after a false end')
    assert '# Small' not in s.screen(), s.screen()
    print('PASS: headings without their marks, code untouched')
    # A match beyond the normal detail excerpt opens at the hit, not the first page of output.
    s.send('Archive please')
    s.wait('Checked the archive.')
    s.keys('C-M-t')
    s.wait('Filter calls, recorded results')
    s.mx('send-keys', '-t', s.pane, '-l', 'latemarker')
    s.wait('Partial results', 'first 64k per call', 'Result · found: LateMarker', 'archive trace')
    s.keys('Enter')
    s.wait('Result match · excerpt', 'context before', 'found: LateMarker', 'context after')
    assert '\u202e' not in s.screen() and 'early record' not in s.screen(), s.screen()
    assert re.search(r'\x1b\[7m(?:\x1b\[[\d;]*m)*LateMarker', s.screen('-e')), s.screen()
    s.keys('PageDown')
    s.gone('LateMarker')
    s.keys('PageUp')
    s.wait('LateMarker')
    s.keys('Escape', 'C-u')
    s.mx('send-keys', '-t', s.pane, '-l', 'outsidecap')
    s.wait('Partial results', 'No match in searched text.')
    s.keys('Escape')
    s.gone('LateMarker')
    print('PASS: bounded recorded output search, match context, scrolling and partial labels')
    s.send('/new')
    s.wait('Ask about the code.')
    assert s.listeners() == listeners, 'a closed session still listens'
    # If our drawing breaks, Pi's own must appear, never a crash or an empty call.
    s.send('tools please')
    s.wait('✓ dirty', '│ 1 ')
    s.size(80, 130)
    look = next((s.tmp / 'data/source-first').rglob('look.ts'))
    look.write_text(look.read_text().replace('private title() {', 'private title(): any { throw Error("broken");', 1))
    s.restart('--continue')
    s.wait('$ printf "first', 'second', 'write src/new.ts', 'plain result line one', 'π Finished')
    assert '✓ bash' not in s.screen(), s.screen()
    s.mx('set-option', '-p', '-t', s.pane, 'remain-on-exit', 'on')
    s.keys('C-d')
    s.wait('Exited (0)')
    print('PASS: compaction, new session, Pi drawing as fallback, exit')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='sf-look-test.', dir='/tmp') as temp:
        with ThreadingHTTPServer(('127.0.0.1', 0), Model) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stage = None
            try:
                stage = Stage(Path(temp).resolve(), server.server_port)
                exercise(stage)
            finally:
                if stage:
                    stage.close()
                server.shutdown()
