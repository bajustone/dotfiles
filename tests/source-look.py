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
  tool("deploy_to_staging_cluster", { execute: async () => { throw new Error("cannot connect\n" + "at a step\n".repeat(100)); } });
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
  pi.registerShortcut("ctrl+alt+j", { handler: () => {
    pi.sendMessage({ customType: "subagent", content: "Worker notice", display: true });
  } });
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
    'Deploy': ([('deploy_to_staging_cluster', dict(query='now'))], 'It failed.'),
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
        # Without the scrollbar, the pole of the pane with the keys and the icons.
        return [re.sub('^[▍▌█]', ' ', re.sub('[│┃]$', '', re.sub('[\ue000-\uf8ff]', '*', line))).rstrip() for line in self.screen().split('\n')]

    def info(self):
        """The one row with the place, the model and the context use. It touches the prompt."""
        rows = self.rows()
        found = [i for i, row in enumerate(rows) if re.match(r' {1,2}\* {2}\S', row) and re.search(r'(%|\?)( of |/)100k', row)]
        assert len(found) == 1, self.screen()
        return found[0], rows[found[0]].strip()

    def place(self, pattern, timeout=5):
        end = time.monotonic() + timeout
        while not any(re.search(r'^ {1,2}\*  ' + pattern, row) for row in self.rows()):
            assert time.monotonic() < end, f'No {pattern!r}:\n{self.screen()}'
            time.sleep(.07)

    def git(self, *args):
        return subprocess.run(['git', '-C', self.project, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', *args],
                              env=self.env, check=True, capture_output=True, text=True).stdout.strip()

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
        while ('48;2;203;166;247' in self.screen('-e').split('\n')[0]) != on:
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
    # Opening: who this is, two hints, the model row above the prompt, and none of Pi's logo or key list.
    first = s.rows()
    assert first[0] == ' π pi:main', first[:3]
    assert first[1:4] == ['', '   Ask about the code.', '   In Neovim, Space pa attaches the current line.'], '\n'.join(first[:6])
    # Outside Git the folder says where it works. No branch is made up.
    at, info = s.info()
    assert re.fullmatch(r'\*  …/checkout  claude-sonnet-5-6  ·  medium +─{14}  0% of 100k', info) and len(first[at]) == 78, first[at]
    assert '🭽' in first[at + 1] and s.screen().count('claude') == 1, s.screen()
    for on in (False, True, False, True):
        s.focus(on)
        # One pane has the pole, the framed prompt, the lit badge and the keys. Without them the prompt is still there.
        shown, plain = s.screen('-e'), s.screen()
        assert ('🭽' in plain) == ('▍' in plain) == ('Ctrl-Y send' in plain) == ('48;2;205;214;244' in shown) == on, (on, plain, shown)
        assert ('48;2;42;42;63' if on else '48;2;30;30;46') in shown and 'To pi:main' in plain and ' INSERT' in plain, plain
    s.keys('Space', 'Space')
    s.focus(False)
    s.wait('Ask pi:main…')
    assert 'Draft · not sent' not in s.screen(), s.screen()
    s.focus(True)
    s.keys('x')
    s.wait('Draft · not sent')
    assert any('▏   x' in line for line in s.rows()), s.screen()  # two spaces survived
    s.keys('C-u')
    s.gone('Draft · not sent')
    listeners = s.listeners()
    assert 'full startup help' not in s.screen() and 'interrupt' not in s.screen(), s.screen()
    s.keys('BTab')
    s.wait('claude-sonnet-5-6  ·  high')
    s.keys('C-p')
    s.wait('other-model  ·  medium')
    s.keys('C-p')
    s.wait('claude-sonnet-5-6  ·  medium')
    print('PASS: fixed title, model row above the prompt, opening hints, model and effort changes')

    s.send('tools please')
    s.wait('dirty     y', '│ 1 ')
    s.gone('Ask about the code.')
    rows = s.rows()
    at = find(rows, r'^   \*  read')
    calls = rows[at:at + 11]
    wanted = [r'^   \*  read      src/pay\.ts:2-4 +▸$', r'^   \*  edit      src/pay\.ts +\+1 −2  ▸$', r'^   \*  write     src/new\.ts +\+2  ▸$',
              r'^   \*  bash      printf "first\\nsecond\\n" +exit 0  ▸$', r'^   ✗  bash      echo starting; .*…  exit 3  ▸$',
              r'^                receipt not found · 2 more lines$', r'^   \*  plain     needle +▸$', r'^   \*  throws    haystack +▸$',
              r'^   \*  bursts    x +▸$', r'^   \*  dirty     y +▸$', r'^   \*  picture   z +▸$']
    for row, pattern in zip(calls, wanted):  # adjacent calls touch
        assert re.search(pattern, row), (pattern, '\n'.join(calls))
    you = find(rows, r'^ › tools please$')
    assert rows[you - 1] == ' ' + '▄' * 79 and rows[you + 1] == ' ' + '▀' * 79 and rows[at - 1] == '', rows[you - 1:at]
    reply = find(rows, r'^ π Finished$')
    assert rows[reply - 1] == '' and sum(row.startswith(' π') for row in rows[1:]) == 1, '\n'.join(rows)
    assert '   All done.' in rows and '   - a list' in rows and find(rows, r'^   │ a ') and find(rows, r'const x = 1;'), '\n'.join(rows)
    colours = s.screen('-e')
    assert re.search(r'38;2;148;226;213m(?:\x1b\[[\d;]*m)*read', colours), 'a call of Pi is not teal'
    assert re.search(r'38;2;148;226;213m(?:\x1b\[[\d;]*m)*π', colours), 'Pi is not teal'
    assert '48;2;35;52;56' not in colours and '48;2;59;40;56' not in colours, 'full green or red block'
    print('PASS: collapsed calls, failure line, edit counts, touching rows, one π, Markdown')

    s.keys('C-o')
    s.wait('Tool output: expanded')
    rows = s.rows()
    shown = '\n'.join(rows)
    for pattern in (r'^   \*  read      src/pay\.ts:2-4 +▾$', r'^   ▎ line 2$', r'^   ▎  2 − line 2$', r'^   ▎  2 \+ two$', r'^   ▎ two$', r'^   ▎ second$',
                    r'^   ▎ starting$', r'^   ▎ tail$', r'^   ▎ Command exited with code 3$', r'^   ▎ query: needle$', r'^   ▎ plain result line one$',
                    r'^   ▎ throws result line one$', r'^   ▎ bursts result line one$', r'^   ▎ safe gnp\.exe end$', r'^   ▎ beside a picture$'):
        assert re.search(pattern, shown, re.M), (pattern, shown)
    assert '\u202e' not in shown and 'stolen' not in s.mx('display-message', '-pt', s.pane, '#{pane_title}'), shown
    assert '48;2;24;24;37' in s.screen('-e'), 'no inset'
    # An open call keeps its distance from the next one.
    assert rows[find(rows, r'^   \*  edit') - 1] == '' and re.search(r'48;2;35;52;56.*two', s.screen('-e')) and re.search(r'48;2;59;40;56.*line 2', s.screen('-e'))
    s.keys('C-o')
    s.wait('Tool output: collapsed')
    # A click opens one call, also when it touches the call above.
    s.click(r'^   \*  plain')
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
    s.wait('bash      echo compiling', 'step 7 of 9 · 1 more line', '◐ working', 'Running echo compiling', 's total', 'F8 stop', 'Ctrl-Y steer')
    time.sleep(1)
    rows = s.rows()
    assert re.search(r'^   [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]  bash .* \d+s  ▸$', rows[find(rows, 'bash      echo compiling')]), s.screen()
    doing = find(rows, r'^ [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Running echo compiling.* · \d+s +\d+s total$')
    assert rows[doing + 1] == '' and s.info()[0] == doing + 2 and '🭽' in rows[doing + 3], s.screen()
    assert 'Working...' not in s.screen(), s.screen()
    (s.project / 'go').touch()
    s.wait('Running worker trace callers', 'worker    scout · trace callers', '▎ ◐ scout reading 3 files')
    assert find(s.rows(), r'^   \*  bash      echo compiling.*exit 0 ')
    s.keys('C-M-d')
    s.wait('Pick one', 'claude-sonnet-5-6  ·  ')
    assert ' INSERT ' not in s.screen(), s.screen()  # the dialog has the keys
    # It took the prompt's place, and where Pi works stays above it.
    assert s.info()[1].startswith('*  …/checkout  ') and s.info()[0] < find(s.rows(), 'Pick one'), s.screen()
    s.keys('Escape')
    s.keys('C-M-g')
    s.wait('worker    scout · trace callers', 'π Slow work is over.')
    s.gone('Running ')
    assert 'F8 stop' not in s.screen() and find(s.rows(), r'^   \*  worker'), s.screen()
    s.gone('◐ scout')
    s.gone('scout finished')
    s.click(r'^   \*  worker')
    s.wait('▎ scout finished', '▎ button')
    s.click(r'^   ▎ button$')  # the extension's own control, not our fold
    s.wait('▎ button pressed')
    s.click(r'^   ▎ scout finished$')
    s.gone('scout finished')
    print('PASS: running shell and extension progress, dialog above a fixed row')

    s.send(LONG.strip())
    s.wait('A long answer')
    s.size(46, 60)
    rows = s.rows()
    at = find(rows, r'^ › Explain why')
    assert rows[at + 1].startswith('   ') and rows[at + 1][3] != ' ', rows[at:at + 4]
    at = find(rows, r'^ π A long answer')
    assert rows[at + 1].startswith('   ') and rows[at + 1][3] != ' ', rows[at:at + 3]
    assert all(len(row) <= 46 for row in rows)
    # What is left of each fact, and always where, how full and of what size.
    for columns, height, title, info in (
            (36, 60, ' π pi:main   ● done', r'\*  …/checkout  claude…  23% of 100k'),
            (24, 60, ' π pi:main   ● done', r'\*  …/checkout  23%/100k'),
            (80, 18, ' π pi:main   ● done', r'\*  …/checkout  claude-sonnet-5-6  ·  medium +23% of 100k'),
            (80, 12, ' π pi:main   ● done', r'\*  …/checkout  claude-sonnet-5-6  ·  medium +23% of 100k')):
        s.size(columns, height)
        assert s.rows()[0] == title and re.fullmatch(info, s.info()[1]), (columns, height, s.screen())
        assert 'To pi:main' in s.screen() and s.screen().count('100k') == 1, s.screen()
    s.size(80, 7)  # no row to spare, so the bottom bar has it
    s.wait('…/checkout  ', '23% of 100k', 'To pi:main')
    assert 'π pi:main' not in s.screen() and s.screen().count('100k') == 1 and '…/checkout  ' in s.rows()[-1 if s.rows()[-1] else -2], s.screen()
    s.size(80, 100)
    s.wait('…/checkout  claude-sonnet-5-6  ·  medium')
    print('PASS: narrow and short panes')

    s.send(SOURCE)
    s.wait('Seen it.', '85% of 100k · 15k left')
    rows = s.rows()
    at = find(rows, r'^ › Look at this\.$')
    assert re.fullmatch(r'   \*  code  src/pay\.ts:2–4 \(unsaved\)  3 lines +▸', rows[at + 1]) and rows[at + 2] == '   *  path  docs/notes.md', rows[at:at + 4]
    assert '[Source context]' not in s.screen()
    s.size(36, 100)
    s.wait('code  …')
    s.size(80, 100)
    assert re.search(r'38;2;250;179;135m(?:\x1b\[[\d;]*m)*85%', s.screen('-e')), 'context use above 80% is not peach'
    s.keys('C-o')
    s.wait('[Source context]', 'omega')
    s.keys('C-o')
    s.gone('omega')
    print('PASS: attached source folds and unfolds, context warning colour')

    drawn = lambda: [row for row in s.rows()[1:] if re.match(r' +[*✗π›▎] ', row)]
    before = drawn()
    s.send('/reload')
    s.wait('Reloaded keybindings', '…/checkout  claude-sonnet-5-6')
    assert s.screen().count('…/checkout  claude') == 1 and s.screen().count('π pi:main') == 1 and s.rows()[1] == ' ' + '▄' * 79, s.screen()
    assert drawn() == before, s.screen()
    s.restart('--continue')
    s.wait('dirty     y', 'Seen it.', '85% of 100k')
    after = drawn()
    assert after == before, '\n'.join(after)
    assert 'Ask about the code.' not in s.screen() and 'Running ' not in s.screen() and '●' not in s.screen()
    # Pi finds prompts by marks in the drawn lines, so its jump keys prove they survived.
    s.size(80, 41)
    s.keys('C-Up')
    assert s.rows()[1:3] == ['', ' π Finished'], s.screen()
    s.keys('C-Up')
    assert s.rows()[1].startswith(' ▄▄▄') and s.rows()[2] == ' › tools please', s.screen()
    s.restart('--continue', '--tui-mode', 'regular')
    # No fixed rows there, so the bottom bar says where it works, with what and how full it is.
    regular = re.compile(r'INSERT .*…/checkout  claude\S*  ·  medium  85% of 100k')
    s.wait('Seen it.', '85% of 100k')
    assert regular.search(s.screen()) and s.screen().count('85% of') == 1 and 'π pi:main' not in s.screen() and '▍' not in s.screen(), s.screen()
    s.keys('C-M-d')
    s.wait('Pick one', '…/checkout  claude-sonnet-5-6  ·  medium  85% of 100k')
    s.keys('Escape')
    s.gone('Pick one')
    # Changing the mode while running swaps the whole screen. Starting regular, then there and back.
    s.size(80, 60)
    for mode in ('fullscreen', 'regular', 'fullscreen'):
        s.send('/settings')
        s.wait('to search')
        s.mx('send-keys', '-t', s.pane, '-l', 'tui mode')
        s.wait('TUI mode')
        s.keys('Enter', 'Escape')
        if mode == 'regular':
            s.wait('To pi:main', '85% of 100k')
            assert regular.search(s.screen()) and s.screen().count('85% of') == 1, s.screen()
        else:
            s.wait('π pi:main', '…/checkout  claude-sonnet-5-6')
            for on in (False, True):
                s.focus(on)
    print('PASS: reload, resume, prompt marks, regular screen mode, changing modes')

    s.restart('--continue')
    s.wait('Seen it.')
    s.send('/compact')
    s.wait('Compacted from', '? of 100k', '› Look at this.')
    s.keys('C-M-j')
    s.wait('Worker notice', 'Compacted from')
    for on in (True, False, True):
        s.focus(on)
        rows = s.screen().splitlines()
        start = next(i for i, row in enumerate(rows) if '[compaction]' in row)
        end = next(i for i, row in enumerate(rows) if 'Worker notice' in row)
        assert start < end and all(row.startswith('▍') == on for row in rows[start:end+1]), rows[start:end+1]
    s.send('/new')
    s.wait('Ask about the code.', '0% of 100k')
    assert s.screen().count('…/checkout  claude') == 1 and '›' not in s.screen(), s.screen()
    # Changing conversations doesn't change which task owns this pane.
    s.wait('To pi:main')
    task = 'retry-idempotency-keys-for-every-provider-that-can-answer-503'
    s.command, changed = re.subn(r'(checkout-[0-9a-f]{12})/main\b', rf'\1/{task}', s.command)
    assert changed == 2, s.command  # pane identity and Pi's initial --name
    s.restart()
    s.wait(f'To pi:{task}')
    s.send('Headings please')
    s.wait('π Small title', '  Smaller title', '### kept in code', '### kept in a list', '### kept when indented', '#hash',
           '### kept in HTML', '### kept after a false end')
    assert '# Small' not in s.screen(), s.screen()
    print('PASS: headings without their marks, code untouched')
    # The end of a long name gives way in the title, before the state. The prompt never cuts it.
    s.send('/name a different conversation title')
    s.wait('Session name set')
    s.wait(f'To pi:{task}')
    s.mx('send-keys', '-t', s.pane, '-l', 'draft')
    for columns, height in ((57, 40), (57, 18), (57, 16), (36, 16), (80, 100)):
        s.size(columns, height)
        title, boxed = s.rows()[0], re.sub('[ ▏▕\n]', '', '\n'.join(s.rows()))
        assert title.startswith(' π pi:retry') and '● done' in title and '100k' not in title and s.info(), (columns, height, s.screen())
        assert 'Topi:' + task in boxed and 'Draft·notsent' in boxed, (columns, height, s.screen())
    s.keys('C-u')
    s.gone('Draft · not sent')
    print('PASS: a long task name keeps its state, recipient and draft')
    # A long tool name leaves little room beside it. How much more a failure said still fits, whole.
    s.send('Deploy please')
    s.wait('It failed.', 'cannot connect · 100 more lines')
    s.size(24, 60)
    rows = s.rows()
    at = find(rows, r'^ ✗ deploy_to…')
    assert [row.strip() for row in rows[at + 1:at + 5]] == ['cannot', 'connect', '100 more', 'lines'], s.screen()
    s.size(80, 100)
    print('PASS: a failed call with a long name fits a narrow pane')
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
    assert re.search(r'48;2;93;79;138m(?:\x1b\[[\d;]*m)*LateMarker', s.screen('-e')), s.screen()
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
    located(s)
    # If our drawing breaks, Pi's own must appear, never a crash or an empty call.
    s.send('tools please')
    s.wait('dirty     y', '│ 1 ')
    s.size(80, 130)
    look = next((s.tmp / 'data/source-first').rglob('look.ts'))
    look.write_text(look.read_text().replace('private title() {', 'private title(): any { throw Error("broken");', 1))
    s.restart('--continue')
    s.wait('$ printf "first', 'second', 'write src/new.ts', 'plain result line one', 'π Finished')
    assert 'bash      printf' not in s.screen(), s.screen()
    s.mx('set-option', '-p', '-t', s.pane, 'remain-on-exit', 'on')
    s.keys('C-d')
    s.wait('Exited (0)')
    print('PASS: compaction, new session, Pi drawing as fallback, exit')


def located(s):
    """The branch or worktree of Pi's own checkout: what is true now, never what was."""
    s.size(100, 40)
    s.place(r'\S*/checkout  claude')
    s.git('init', '-q', '-b', 'main')
    s.git('add', '.')
    s.git('commit', '-qm', 'base')
    s.place(r'main  loopback  claude-sonnet-5-6  ·  medium +─+  0% of 100k')
    # Pi is idle and nothing else redraws, so it has to notice by itself.
    s.git('switch', '-qc', 'sf/3fa1b2c87444/retry-idempotency-keys')
    s.place(r'sf/3fa1b2c87444/retry-idempotency-keys  loopback  claude-sonnet-5-6  ·  medium ')
    s.size(80, 40)
    s.place(r'sf/…/retry-idempotency-keys  claude-sonnet-5-6  ·  medium ')
    s.focus(False)
    s.place(r'sf/…/retry-idempotency-keys  ')
    s.focus(True)
    s.size(57, 40)
    s.place(r'…/checkout  claude\S*  ·  medium ')  # too long a branch: the folder has the name
    s.size(30, 40)
    s.place(r'…/checkout  .*0%/100k')
    s.size(100, 40)
    # Text from Git can't reorder or restyle the row.
    s.git('switch', '-qc', 'ev\u202eil/x\u200by')
    s.place('ev il/xy  loopback  ')
    # Another worktree with the same end is told from this one.
    s.git('switch', '-qc', 'sf/3fa1b2c87444/a-long-name-for-a-task')
    s.size(80, 40)
    s.place(r'sf/…/a-long-name-for-a-task  ')
    s.git('worktree', 'add', '-qb', 'sf/other/a-long-name-for-a-task', s.tmp / 'twin/checkout')
    s.place(r'…/checkout [0-9a-f]{12}  ')
    s.git('worktree', 'remove', '--force', s.tmp / 'twin/checkout')
    s.place(r'sf/…/a-long-name-for-a-task  ')
    s.size(100, 40)
    commit = s.git('rev-parse', 'HEAD')
    s.git('switch', '-q', '--detach')
    s.place(rf'…/checkout  ·  detached @ {commit[:8]}  ')
    s.git('switch', '-q', 'main')
    s.place('main  loopback  ')
    # A lookup that fails says so. The last answer doesn't stay.
    head = s.project / '.git/HEAD'
    kept = head.read_text()
    head.write_text('not a ref\n')
    s.place('checkout unknown  ')
    assert '\n main ' not in s.screen() and 'main  loopback' not in s.screen(), s.screen()
    head.write_text(kept)
    s.place('main  loopback  ')
    subprocess.run(['rm', '-rf', s.project / '.git'], check=True)
    s.place(r'\S*/checkout  claude')
    print('PASS: branch, long names, detached HEAD, twin worktrees, failed lookup and no Git, followed live')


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
