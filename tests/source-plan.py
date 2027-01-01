"""The plan of a task: it opens in its own tab, saves itself, comes back and leaves nothing once discarded.
Pi gets it one step at a time, and its reports are drawn beside the steps."""
from http.server import ThreadingHTTPServer
import importlib.util
import json
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('restore', ROOT / 'tests/source-restore.py')
restore = importlib.util.module_from_spec(spec)
spec.loader.exec_module(restore)
e2e, Provider = restore.e2e, restore.tabs.Provider


class Planner(Provider):
    """Answers from a script: a report on the step it was given last, a pause until `go`, or plain words."""
    script, go, paused = [], threading.Event(), threading.Event()

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.requests.append(body)
        steps = re.findall(r'handoff ([0-9a-f]{8}):', json.dumps(body['messages'], ensure_ascii=False))
        act = self.script.pop(0) if self.script else 'Completed in the background.'
        if act == 'pause':
            self.paused.set()
            self.go.wait(40)
            self.go.clear()
            self.paused.clear()
            act = self.script.pop(0)
        if isinstance(act, dict):
            act = ('plan_propose', act)
        if isinstance(act, str):
            deltas = [(dict(role='assistant', content=act), None), ({}, 'stop')]
        else:
            call = len(act) == 2 and isinstance(act[1], dict)  # any other tool, with its arguments
            name, (status, note, *other) = 'plan_update', ('', '') if call else act
            args = dict(handoff=other[0] if other else steps[-1] if steps else '', status=status, note=note)
            if call:
                name, args = act
            deltas = [(dict(role='assistant', tool_calls=[dict(index=0, id=f'c{len(self.requests)}', type='function',
                       function=dict(name=name, arguments=json.dumps(args)))]), None), ({}, 'tool_calls')]
        try:
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.end_headers()
            for delta, finish in deltas:
                chunk = dict(id='sf', model='no-send-fixture', object='chat.completion.chunk',
                             choices=[dict(index=0, delta=delta, finish_reason=finish)])
                self.wfile.write(f'data: {json.dumps(chunk)}\n\n'.encode())
            self.wfile.write(b'data: [DONE]\n\n')
        except OSError:
            pass  # stopped with F8


# pi-subagents, as far as Pi asks it how many agents are active. The number is in a file.
AGENTS = '''import { readFileSync } from "node:fs";
const rpc = "subagents:rpc:v1:";
export default function (pi) {
  let id;
  pi.on("session_start", (_, ctx) => { id = ctx.sessionManager.getSessionId(); });
  pi.events.on(rpc + "request", r => {
    let n = 0;
    try { n = Number(readFileSync(process.env.PI_CODING_AGENT_DIR + "/active", "utf8")); } catch {}
    const entries = Array.from({ length: n }, (_, i) => ({ key: "a" + i, agent: "worker" }));
    const data = r.method === "ping"
      ? { version: 1, session: { sessionId: id }, capabilities: { fleetStatus: { version: 1 } } }
      : { fleet: { version: 1, totalActive: n, omitted: 0, entries }, asyncSnapshot: { version: 1, runs: [] } };
    pi.events.emit(rpc + "reply:" + r.requestId, { version: 1, requestId: r.requestId, success: true, data });
  });
}
'''
SECRET = 'zebrafish'  # in every version of the plan, and nowhere else


def exercise(p):
    (p.tmp / 'agent/extensions').mkdir()
    (p.tmp / 'agent/extensions/agents.ts').write_text(AGENTS)
    p.open()
    source, pi = p.ready()
    p.attach()
    folder = p.tmp / f'state/source-first/restore/{p.name}.main'
    plan = folder / 'plan.md'

    def plans():
        return p.ask(source, "len(filter(getwininfo(), {_,w -> bufname(w.bufnr) =~ 'plan.md$'}))")

    def leader(*keys):
        p.keys(source, 'Escape', 'Space', *keys)

    def traces():
        return subprocess.run(['grep', '-rl', SECRET, str(p.tmp)], text=True, capture_output=True).stdout.split()

    # Looking is not making: a plan exists from the first edit.
    p.do(source, 'wincmd l', 'edit src/send.txt', '120')
    alone = p.windows(source)
    leader('p', 'n')
    p.see(source, 'Plan', '1.1', 'Done when:')
    assert p.screen(source).splitlines()[0].split() == ['2', 's/send.txt', 'Plan', 'X'], p.screen(source)
    assert 'send 120' not in p.screen(source) and p.ask(source, "tabpagenr('$').winnr('$')") == '21', p.windows(source)
    leader('p', 'n')
    p.until('hidden', lambda: plans() == '0')
    assert p.windows(source) == alone and p.ask(source, 'expand("%")') == 'src/send.txt' and not plan.exists()
    # Back to the tab you came from, not the one beside it. From elsewhere the key goes to the open plan.
    p.do(source, 'tabnew src/queue.txt', 'tabnew src/retry.txt', 'tabfirst')
    leader('p', 'n')
    p.until('open', lambda: plans() == '1')
    p.do(source, 'tablast')
    leader('p', 'n')
    p.until('went to it', lambda: p.ask(source, 'expand("%:t")') == 'plan.md' and plans() == '1')
    leader('p', 'n')
    p.until('hidden', lambda: plans() == '0')
    assert p.ask(source, 'expand("%")') == 'src/retry.txt', p.windows(source)
    p.do(source, 'tabonly', 'tabnew src/send.txt', '120', 'tabonly')
    leader('p', 'D')
    p.see(source, 'this task has none')
    print('PASS: Space pn opens a page to fill in and hides it again; nothing is kept until you type')

    # Saved while still in Insert mode, as one change to undo, with no other copy.
    leader('p', 'n')
    p.until('open', lambda: plans() == '1')
    p.keys(source, 'A')
    p.type(source, f'Refunds {SECRET}')
    p.until('saved while typing', lambda: plan.exists() and SECRET in plan.read_text())
    p.type(source, ' and more')
    p.until('saved again', lambda: 'and more' in plan.read_text())
    assert p.ask(source, 'mode()') == 'i' and p.ask(source, 'getline(1)') == f'# Refunds {SECRET} and more'
    assert 'unsaved' not in p.screen(source)
    p.keys(source, 'Escape', 'u')
    left = p.ask(source, 'json_encode(getline(1))')
    assert left == '"# "', 'saving split the undo step: ' + left
    p.keys(source, 'C-r')
    assert p.ask(source, 'getline(1)') == f'# Refunds {SECRET} and more'
    assert plan.stat().st_mode & 0o777 == 0o600 and folder.stat().st_mode & 0o777 == 0o700
    p.until('settled', lambda: p.ask(source, '&modified') == '0')
    time.sleep(2.5)
    assert traces() == [str(plan)], traces()
    assert not p.run('git', '-C', p.root, 'status', '--porcelain')
    print('PASS: it saves while you type, keeps undo whole, is private and outside the repository, and has one copy')

    # The last words before each kind of ending.
    p.do(source, 'call setline(2, "before a close")')
    def places():  # the tree is drawn again, so it has no place to compare
        return [[w for w in tab if 'NvimTree' not in w[0]] for tab in json.loads(p.windows(source))]

    before = places()
    p.close('The rest comes back', absent=('Not saved',))
    assert 'before a close' in plan.read_text()
    p.open()
    source, pi = p.ready()
    p.until('plan is back', lambda: plans() == '1')
    time.sleep(.8)
    assert places() == before, (places(), before)
    assert p.ask(source, 'getbufline(bufnr("plan.md"), 2)[0]') == 'before a close'
    assert p.ask(source, 'getbufvar("plan.md","&swapfile").getbufvar("plan.md","&undofile").getbufvar("plan.md","sf_plan")') == '00v:true'
    p.do(source, 'call setbufline("plan.md", 2, "before qa!")')
    p.keys(source, 'Escape', ':', 'q', 'a', '!', 'Enter')
    p.until('exited', lambda: p.mx('display-message', '-pt', source, '#{pane_dead}') == '1')
    assert 'before qa!' in plan.read_text()
    p.mx('respawn-pane', '-t', source)
    p.ready()
    p.until('open again', lambda: plans() == '1')
    p.do(source, 'call setbufline("plan.md", 2, "before a crash")')
    p.until('noted', lambda: 'before a crash' in plan.read_text())
    subprocess.run(['kill', '-9', p.ask(source, 'getpid()')])
    p.until('exited', lambda: p.mx('display-message', '-pt', source, '#{pane_dead}') == '1')
    p.mx('respawn-pane', '-t', source)
    p.ready()
    p.until('open after a crash', lambda: plans() == '1')
    assert p.ask(source, 'getbufline(bufnr("plan.md"), 2)[0]') == 'before a crash' and p.ask(source, 'mode()') == 'n'
    print('PASS: closing, :qa! and a crash keep it, in the same tab')

    # A disk that refuses is said, and the text stays.
    plan.unlink()
    folder.chmod(0o500)
    p.do(source, 'call setbufline("plan.md", 2, "kept in memory")')
    p.see(source, 'not saved')
    folder.chmod(0o700)
    p.do(source, 'call setbufline("plan.md", 3, "and written later")')
    p.until('written later', lambda: plan.exists() and 'kept in memory' in plan.read_text())
    print('PASS: a failed save is reported and tried again')

    # Another task has its own.
    p.run(p.launcher, '--detach', '--task', 'other-task', p.root)
    other, _ = p.ready('other-task')
    p.keys(other, 'Escape', 'Space', 'p', 'n')
    p.see(other, 'Done when:')
    assert SECRET not in p.screen(other)
    p.mx('select-window', '-t', f'={p.name}:=main')
    print('PASS: each task has its own plan')

    # Discard: anything but the letter keeps it, the letter leaves nothing.
    p.do(source, 'let @a = ""')
    leader('p', 'D')
    p.see(source, 'Delete this task')
    p.keys(source, 'Enter')
    assert plan.exists() and plans() == '1'
    p.do(source, 'call setbufline("plan.md", 4, "typed just before")')
    leader('p', 'D')
    p.see(source, 'Delete this task')
    p.keys(source, 'd')
    p.until('gone', lambda: plans() == '0' and not plan.exists())
    assert p.ask(source, "tabpagenr('$')") == '1' and p.ask(source, 'expand("%")') == 'src/send.txt', p.windows(source)
    time.sleep(3)
    assert traces() == [] and not list(p.tmp.rglob('*plan.md*')), (traces(), list(p.tmp.rglob('*plan.md*')))
    assert 'plan.md' not in (folder / 'editor.json').read_text()
    p.close('The rest comes back')
    p.open()
    source, pi = p.ready()
    p.until('source is back', lambda: 'src/send.txt' in p.windows(source))
    assert plans() == '0' and not plan.exists() and traces() == []
    leader('p', 'n')
    p.see(source, 'Done when:')
    assert SECRET not in p.screen(source)
    print('PASS: discard asks, then leaves no copy, also after opening the project again')


def handover(p):
    # A plan with things that look like steps but are not.
    source, pi = p.ready()
    lines = ['# Refund retries', 'Objective: no refund is lost', '', '```', '## 9.9 not a step', '```', '',
             '## 1.1 Retry failed refunds', 'Result: tried up to 5 times', '**Done when:**', '- retry tests pass', '```md', '## 8.8 an example', '```', '',
             '## 1.2 Wire in/out charges', 'Result: ', 'Done when: ', '',
             '## Later', 'secret idea']
    p.do(source, 'call setline(1, ' + json.dumps(lines) + ')', '10')
    text = lambda: p.ask(source, 'json_encode(getline(1,"$"))')
    before = text(), p.ask(source, 'json_encode([getpos("."),undotree().seq_cur,getreg("\\"")])')

    def leader(*keys):
        p.keys(source, 'Escape', 'Space', *keys)

    leader('p', 'r')
    p.see(pi, 'STEP  1.1 Retry failed refunds', '1 staged')
    assert before == (text(), p.ask(source, 'json_encode([getpos("."),undotree().seq_cur,getreg("\\"")])'))
    p.keys(pi, 'Escape', 'i')
    p.type(pi, 'go ahead')
    p.keys(pi, 'S-Enter')
    p.see(pi, 'Do only this step', 'no refund is lost', 'tried up to 5 times')
    assert '1.2 Wire' not in p.screen(pi) and 'secret idea' not in p.screen(pi), p.screen(pi)
    p.keys(pi, 'Escape')
    assert not Provider.requests
    print('PASS: Space pr stages one step with the title and objective, changes nothing in the plan and sends nothing')

    # What is not ready is refused, with the reason.
    for row, change, said in [
        (17, None, 'step 1.2 has no "Result:" yet'),
        (17, 'Result: charges retry', 'step 1.2 has no "Done when:" yet'),
        (16, '## 1.2', 'step 1.2 has no name yet'),
        (16, '## 1.1 Again', 'more than one step is numbered 1.1'),
        (21, None, 'no step here'),
        (18, '```', 'the code block on line 18 has no end'),
    ]:
        p.do(source, 'messages clear', str(row))
        if change:
            p.do(source, f'call setline({row}, {json.dumps(change)})')
        leader('p', 'r')
        p.until(said, lambda: said in p.ask(source, 'execute("messages")'), 6)
        if row == 16:
            p.do(source, 'call setline(16, "## 1.2 Wire in/out charges")')
    p.do(source, 'call setline(18, "Done when: ")', 'messages clear')
    leader('p', 'a')
    p.until('pointed to pr', lambda: 'Space pr stages' in p.ask(source, 'execute("messages")'))
    assert '1 staged' in p.screen(pi)
    print('PASS: a step without a name, result or check, a double number and an open code block are refused')

    # Changed before sending: one copy, the newer one. The whole plan is separate, also with the plan hidden.
    p.do(source, 'call setline(9, "Result: tried up to 7 times")', '9')
    leader('p', 'r')
    p.until('replaced', lambda: 'Replaced the staged step 1.1' in p.ask(source, 'execute("messages")'))
    leader('p', 'n')
    leader('p', 'R')
    p.see(pi, 'STEP  1.1 Retry failed refunds', 'PLAN  Refund retries', '2 staged')
    p.keys(pi, 'F6')
    p.see(pi, 'Staged source', 'step', 'plan')
    p.keys(pi, 'd', 'Escape')
    p.see(pi, '1 staged')
    p.keys(pi, 'C-y')
    p.until('sent', lambda: Provider.requests)
    sent = [m for m in Provider.requests[0]['messages'] if m['role'] == 'user'][-1]['content']
    sent = sent if isinstance(sent, str) else ''.join(part.get('text', '') for part in sent)
    step = '\n'.join([*lines[:6], '', *lines[7:8], 'Result: tried up to 7 times', *lines[9:14]])
    handoff = re.search(r'handoff ([0-9a-f]{8}):', sent)[1]
    assert sent == ('go ahead\n\n[Source context]\n\nPlan step: 1.1 Retry failed refunds\nDo only this step, then stop. Report with plan_update, '
                    f'handoff {handoff}: done with what the “Done when” check showed, too_big with smaller steps to take instead, or blocked '
                    'with what you need.\n````\n' + step + '\n````'), sent
    p.see(pi, 'step  1.1 Retry failed refunds', 'Completed in the background.')
    assert len(Provider.requests) == 1
    print('PASS: Pi receives exactly the newest text of that step; restaging replaces, F6 removes, the chat folds it')

    # Staged but not sent, then Pi exits: the plan file stays the only copy.
    leader('p', 'R')
    p.see(pi, 'PLAN  Refund retries')
    p.keys(pi, 'Escape', 'i')
    p.type(pi, 'unsent words')
    p.see(pi, 'unsent words')
    p.close('The rest comes back')
    kept = list((p.tmp / f'state/source-first/restore/{p.name}.main').glob('pi-*.json'))
    assert kept and 'unsent words' in kept[0].read_text() and 'secret idea' not in kept[0].read_text(), kept
    assert not p.run('git', '-C', p.root, 'status', '--porcelain')
    print('PASS: a staged plan leaves no copy when Pi exits; the draft itself is kept')


def progress(p):
    p.open()
    source, pi = p.ready()
    folder = p.tmp / f'state/source-first/restore/{p.name}.main'
    steps = folder / 'plan-steps'
    lines = ['# Refund retries', '']
    for n in (1, 2, 3):
        lines += [f'## 1.{n} Part {n}', f'Result: part {n} works', f'Done when: test {n} passes', '']
    if p.ask(source, "expand('%:t')") != 'plan.md':
        p.keys(source, 'Escape', 'Space', 'p', 'n')
    p.until('plan', lambda: p.ask(source, "expand('%:t')") == 'plan.md')
    p.do(source, '%delete _', 'call setline(1, ' + json.dumps(lines) + ')')
    p.keys(pi, 'Escape', 'i', 'C-u')
    before = len(Provider.requests)

    def drawn():
        return p.ask(source, "luaeval('vim.json.encode(vim.tbl_map(function(m) return { m[2] + 1, m[4].virt_text[1][1] .. m[4].virt_text[2][1] } end,"
                     " vim.api.nvim_buf_get_extmarks(0, vim.api.nvim_create_namespace(\"SourceFirstProgress\"), 0, -1, { details = true })))')")

    def shows(row, *words):
        p.until(f'{row} {words}', lambda: any(r == row and all(w in text for w in words) for r, text in json.loads(drawn() or '[]')), 12)

    def hand(row, *keys):
        p.do(source, str(row))
        p.keys(source, 'Escape', 'Space', 'p', 'r')
        p.until('staged', lambda: '1 staged' in p.screen(p.panes()['PI']))
        p.keys(p.panes()['PI'], *(keys or ('C-y',)))

    def told(text):
        p.until(text, lambda: text in json.dumps(Provider.requests[-1]['messages'], ensure_ascii=False))

    # Reports arrive while you write the next step. Nothing of yours changes.
    Planner.script[:] = [('working', 'reading the retry code'), 'pause', ('done', 'test 1 passes'), 'All good.']
    p.type(pi, 'go')
    hand(3)
    shows(3, '◐ working', 'reading the retry code')
    p.until('paused', Planner.paused.is_set)
    p.see(source, '0/3 done · 1.1 working')
    time.sleep(1.2)
    p.do(source, '8')
    p.keys(source, 'A')
    p.type(source, ' and more')
    mine = "json_encode([mode(),getpos('.'),getline(1,'$'),undotree().seq_cur,len(undotree().entries),getreg('\"'),winsaveview().topline,win_getid()])"
    was = p.ask(source, mine)
    assert json.loads(was)[0] == 'i'
    Planner.go.set()
    shows(3, '✓ done', 's  test 1 passes')
    assert p.ask(source, mine) == was, (p.ask(source, mine), was)
    p.keys(source, 'Escape', 'u')
    assert json.loads(p.ask(source, 'json_encode(getline(8))')) == lines[7]
    p.see(source, '1/3 done')
    p.see(pi, 'All good.', 'plan_update done · test 1 passes')
    told('Stop here. The user decides what is next.')
    record = [json.loads(x.read_text()) for x in steps.glob('*.json')]
    record = next(r for r in record if r.get('note') == 'test 1 passes')
    assert 1000 < record['spent'] < 60000 and 'since' not in record, record
    assert steps.stat().st_mode & 0o777 == 0o700 and all(x.stat().st_mode & 0o777 == 0o600 for x in steps.iterdir())
    print('PASS: working, then done with the check and the time, drawn while you type; text, cursor, mode and undo stay')

    # The result belongs to the text that was handed over, not to a number or a place.
    p.do(source, 'call setline(4, "Result: something else")')
    shows(3, '↶ stale · was done')
    p.see(source, '0/3 done')
    p.do(source, 'undo')
    shows(3, '✓ done')
    p.do(source, 'call append(1, "Objective: added later")', 'call setline(4, "## 2.7 Part 1")')
    shows(4, '✓ done')
    p.do(source, 'silent undo 0', '%delete _', 'call setline(1, ' + json.dumps(lines) + ')')
    shows(3, '✓ done')
    p.do(source, '3')
    p.keys(source, 'K')
    p.see(source, 'Last change')
    p.keys(source, 'j')
    print('PASS: a changed step is stale, a moved or renumbered one keeps its result; K shows the whole report')

    # A step that waits in the queue has not started. A step without a report is not done.
    Planner.script[:] = ['pause', 'I forgot to report.', 'pause', ('too_big', 'split it: 1.3a parse, 1.3b store'), 'Stopped.']
    p.type(pi, 'next')
    hand(7)
    shows(7, '◐ working')
    p.until('paused', Planner.paused.is_set)
    p.type(pi, 'then')
    hand(11, 'M-Enter')
    p.see(pi, 'Follow-up → pi:main')
    p.keys(pi, 'C-y')
    p.see(pi, 'Follow-up: then')
    time.sleep(2.5)
    assert '[11,' not in drawn(), drawn()
    Planner.go.set()
    shows(11, '◐ working')
    shows(7, '? no report')
    p.until('paused again', Planner.paused.is_set)
    Planner.go.set()
    shows(11, '! too big', 'split it')
    p.see(source, '1/3 done')
    print('PASS: the clock starts when a queued step reaches Pi; no report is never done; too big comes with a split')

    # Stopped by you, and taken up again in the same conversation.
    Planner.script[:] = ['pause', 'never seen']
    p.type(pi, 'again')
    hand(7)
    shows(7, '◐ working')
    p.until('paused', Planner.paused.is_set)
    p.keys(pi, 'F8')
    shows(7, '■ stopped')
    Planner.go.set()
    p.until('released', lambda: not Planner.paused.is_set())
    Planner.script[:] = [('blocked', 'which currency?'), ('done', 'wrong one', 'deadbeef'), 'Waiting.']
    p.keys(pi, 'Escape', 'i', 'C-u')
    p.type(pi, 'go on')
    p.keys(pi, 'C-y')
    shows(7, '! blocked', 'which currency?')
    told('This plan was discarded, so nothing was recorded')
    p.see(pi, 'Waiting.')
    print('PASS: F8 stops the clock, a later report continues it; an unknown handoff is refused')

    # The lead has answered, but its agents go on. The step ends when they have.
    active = p.tmp / 'agent/active'
    active.write_text('1')
    Planner.script[:] = ['The agents are on it.']
    p.type(pi, 'delegate')
    hand(11)
    p.see(pi, 'The agents are on it.')
    time.sleep(5)
    shows(11, '◐ working')
    active.write_text('0')
    shows(11, '? no report')
    print('PASS: a step goes on while agents of Pi work, after Pi itself has answered')

    # Finished in a tab that you left, then in a Pi that was killed.
    Planner.script[:] = ['pause', ('done', 'finished in the background'), 'Done.']
    p.type(pi, 'once more')
    hand(11)
    p.until('paused', Planner.paused.is_set)
    p.mx('select-window', '-t', f'={p.name}:=main')
    p.mx('select-pane', '-t', pi)
    p.keys(pi, 'Escape', 'Space', 't', 'o')
    second = p.until('second tab', lambda: (now := p.panes()['PI']) != pi and now)
    p.see(second, 'INSERT')
    Planner.go.set()
    shows(11, '✓ done', 'finished in the background')
    Planner.script[:] = ['pause', 'never seen']
    p.type(second, 'last')
    hand(7)
    shows(7, '◐ working')
    p.until('paused', Planner.paused.is_set)
    subprocess.run(['kill', '-9', p.mx('display-message', '-pt', second, '#{pane_pid}')])
    shows(7, '■ stopped')
    Planner.go.set()
    print('PASS: a parked tab still reports; a killed Pi does not look busy')

    # Everything is there again after a restart, and gone after a discard, also for a Pi that still works.
    p.keys(source, 'Escape', ':', 'q', 'a', '!', 'Enter')
    p.until('exited', lambda: p.mx('display-message', '-pt', source, '#{pane_dead}') == '1')
    p.mx('respawn-pane', '-t', source)
    p.mx('respawn-pane', '-t', second)
    p.ready()
    p.until('plan is back', lambda: 'plan.md' in p.windows(source))
    shows(3, '✓ done', 'test 1 passes')
    shows(7, '■ stopped')
    Planner.script[:] = ['pause', ('done', 'too late'), 'Reported.']
    p.see(second, 'To pi:')
    p.type(second, 'very last')
    hand(11)
    p.until('paused', Planner.paused.is_set)
    shows(11, '◐ working')
    p.keys(source, 'Escape', 'Space', 'p', 'D')
    p.see(source, 'Pi works on step 1.3 and goes on with it.')
    p.keys(source, 'd')
    p.until('gone', lambda: not steps.exists() and not (folder / 'plan.md').exists())
    Planner.go.set()
    told('This plan was discarded, so nothing was recorded')
    p.see(second, 'Reported.')
    time.sleep(3)
    assert not steps.exists() and not list(folder.glob('plan*')), list(folder.iterdir())
    assert len(Provider.requests) > before and not p.run('git', '-C', p.root, 'status', '--porcelain')
    print('PASS: reports survive a restart; discard removes them, and a late report does not bring them back')


def planning(p):
    source, pi = p.ready()
    pi = p.panes()['PI']
    folder = p.tmp / f'state/source-first/restore/{p.name}.main'
    waiting, plan = folder / 'plan-proposal.json', folder / 'plan.md'

    def step(title, **more):
        return dict(dict(title=title, result=title + ' is there', done_when='test ' + title.lower() + ' passes'), **more)

    def ask(words, *script):
        Planner.script[:] = script
        p.keys(pi, 'Escape', 'i', 'C-u')
        p.type(pi, words)
        p.keys(pi, 'C-y')
        p.until('answered', lambda: not Planner.script)
        p.see(pi, script[-1])

    def said():
        return json.dumps(Provider.requests[-1]['messages'], ensure_ascii=False)

    def text():
        return json.loads(p.ask(source, 'json_encode(getline(1,"$"))'))

    def leader(*keys):
        p.keys(source, 'Escape', 'Space', *keys)

    # Vague steps go back to Pi with what is wrong. A sound proposal waits, and changes nothing.
    assert not plan.exists() and not waiting.exists()
    p.until('source', lambda: p.ask(source, 'expand("%:t")') != 'plan.md')
    was = p.windows(source)
    first = dict(title='Vim motions in zsh', objective='Move and select in the terminal as in Vim.',
                 steps=[step('1. Normal mode', not_included='Visual mode'), step('Select text', notes='In zsh/.zshrc')], later=['Search'], undecided=['Which paste key?'])
    ask('/steps add vim motions', dict(first, steps=[dict(title='Do it', result='it works correctly', done_when='')] * 11), 'Which mode first?')
    assert 'one result, one check, one diff to review' in said() and 'add vim motions' in said(), said()[-3000:]
    for reason in ('there are 11 steps', 'done_when is empty', 'says “works correctly”', 'same title as another'):
        assert reason in said(), reason
    assert not waiting.exists()
    ask('the first', first, 'Read it with Space pn.')
    assert waiting.stat().st_mode & 0o777 == 0o600 and not plan.exists() and p.windows(source) == was
    p.until('announced', lambda: 'Pi proposes 2 steps for the plan' in p.ask(source, 'execute("messages")'))
    assert 'Do not start on a step' in said()
    print('PASS: /steps loads the guide; vague steps are sent back; a proposal waits and opens nothing')

    # Read, leave, read again, accept, take back.
    leader('p', 'n')
    p.see(source, 'Pi proposes a plan · 2 steps', 'Objective: Move and select', '1.2 Select text', 'Not included: Visual mode', 'Undecided: Which paste key?', 'x decline')
    p.keys(source, 'Escape')
    assert text()[0] == '# ' and waiting.exists()
    leader('p', 'n')
    p.until('hidden', lambda: p.ask(source, 'expand("%:t")') != 'plan.md')
    leader('p', 'n')
    p.see(source, 'x decline')
    p.keys(source, 'a')
    whole = ['# Vim motions in zsh', '', 'Objective: Move and select in the terminal as in Vim.', '',
             '## 1.1 Normal mode', 'Result: 1. Normal mode is there', 'Done when: test 1. normal mode passes', 'Not included: Visual mode', '',
             '## 1.2 Select text', 'Result: Select text is there', 'Done when: test select text passes', 'Notes: In zsh/.zshrc', '',
             '## Later', '- Search', '- Undecided: Which paste key?']
    p.until('added', lambda: text() == whole)
    assert plan.read_text().splitlines() == whole and not waiting.exists() and p.ask(source, 'line(".")') == '5'
    p.keys(source, 'u')
    assert text()[0] == '# ' and len(text()) == 6
    p.keys(source, 'C-r')
    assert text() == whole
    sent = len(Provider.requests)
    p.do(source, '5')
    leader('p', 'r')
    p.see(pi, 'STEP  1.1 Normal mode', '1 staged')
    assert len(Provider.requests) == sent
    p.keys(pi, 'F6', 'd')
    print('PASS: a adds it as one change with the steps numbered, ready to hand over; Esc and u leave the plan as it was')

    # A plan that is there keeps your words: a step is split in its place, a phase goes after the last step.
    p.do(source, 'call setline(3, "Objective: my own words")')
    ask('split 1.1', dict(first, steps=[step('Move'), step('Count')], later=[], undecided=[], replaces='1.1'), 'Split it.')
    p.see(source, 'Pi proposes 2 steps')
    leader('p', 'n')
    p.see(source, 'in place of 1.1 Normal mode', '1.1.2 Count')
    assert 'Select text is there' not in p.screen(source).split('in place of')[1].split('x decline')[0]
    p.do(source, 'call setbufline("plan.md", 11, "Result: changed while you read")')
    p.keys(source, 'a')
    split = ['# Vim motions in zsh', '', 'Objective: my own words', '',
             '## 1.1.1 Move', 'Result: Move is there', 'Done when: test move passes', '',
             '## 1.1.2 Count', 'Result: Count is there', 'Done when: test count passes', '',
             '## 1.2 Select text', 'Result: changed while you read', 'Done when: test select text passes', 'Notes: In zsh/.zshrc', '',
             '## Later', '- Search', '- Undecided: Which paste key?']
    p.until('split', lambda: text() == split)
    ask('next phase', dict(first, steps=[step('Search')], later=['Marks'], undecided=[]), 'Next one.')
    leader('p', 'n')
    p.see(source, 'Pi proposes 1 step after 1.2')
    p.keys(source, 'a')
    grown = split[:17] + ['## 2.1 Search', 'Result: Search is there', 'Done when: test search passes', ''] + split[17:] + ['- Marks']
    p.until('grown', lambda: text() == grown)
    print('PASS: a step that is too big is split in its place, the next phase goes after the last step; your text stays')

    # Newer while you read, declined, and thrown away with the plan.
    ask('again', dict(first, steps=[step('Old idea')]), 'One idea.')
    leader('p', 'n')
    p.see(source, 'Old idea')
    ask('better', dict(first, steps=[step('New idea')]), 'A better idea.')
    p.keys(source, 'a')
    p.until('refused', lambda: 'Pi has changed its proposal' in p.ask(source, 'execute("messages")'))
    assert text() == grown
    leader('p', 'n')
    p.see(source, 'New idea')
    p.keys(source, 'x')
    p.until('declined', lambda: not waiting.exists())
    assert text() == grown
    ask('last', dict(first, steps=[step('Unread')]), 'Never read.')
    waiting.write_text(waiting.read_text().replace('Unread is there', 'x\\n## 9.9 smuggled'))
    leader('p', 'n')
    p.until('not offered', lambda: p.ask(source, 'expand("%:t")') != 'plan.md')
    leader('p', 'n')
    (folder / 'plan-interview-other.json').write_text('{}')  # questions of a conversation that is closed
    leader('p', 'D')
    p.see(source, 'Delete this task')
    p.keys(source, 'd')
    p.until('gone', lambda: not plan.exists())
    assert not list(folder.glob('plan*')) and not p.run('git', '-C', p.root, 'status', '--porcelain')
    print('PASS: only the proposal that you read is added; x and discard leave none; a damaged one is not shown')


if __name__ == '__main__':
    Provider.release.set()
    with tempfile.TemporaryDirectory(prefix='sf-plan.', dir='/tmp', ignore_cleanup_errors=True) as temp:
        with ThreadingHTTPServer(('127.0.0.1', 0), Planner) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            project = restore.Project(Path(temp).resolve(), server.server_port, e2e.installed_runtime(ROOT))
            try:
                exercise(project)
                handover(project)
                progress(project)
                planning(project)
            finally:
                subprocess.run(['tmux', '-S', str(project.sock), 'kill-server'], env=project.env, capture_output=True)
                server.shutdown()
