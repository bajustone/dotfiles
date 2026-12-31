"""The plan of a task: it opens in its own tab, saves itself, comes back, leaves nothing once discarded, and is handed to Pi one step at a time."""
from http.server import ThreadingHTTPServer
import importlib.util
import json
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
SECRET = 'zebrafish'  # in every version of the plan, and nowhere else


def exercise(p):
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
    assert sent == ('go ahead\n\n[Source context]\n\nPlan step: 1.1 Retry failed refunds\nDo only this step, then stop and report what its '
                    '“Done when” check showed. If it is too big or unclear, stop and say so.\n````\n' + step + '\n````'), sent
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


if __name__ == '__main__':
    Provider.release.set()
    with tempfile.TemporaryDirectory(prefix='sf-plan.', dir='/tmp', ignore_cleanup_errors=True) as temp:
        with ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            project = restore.Project(Path(temp).resolve(), server.server_port, e2e.installed_runtime(ROOT))
            try:
                exercise(project)
                handover(project)
            finally:
                subprocess.run(['tmux', '-S', str(project.sock), 'kill-server'], env=project.env, capture_output=True)
                server.shutdown()
