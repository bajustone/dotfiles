"""Pi asks before it plans: real tmux and Pi. A question never takes a key, a key only chooses, and Enter answers."""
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
spec = importlib.util.spec_from_file_location('plan', ROOT / 'tests/source-plan.py')
plan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plan)
restore, Planner, Provider = plan.restore, plan.Planner, plan.Provider


def question(id, topic, text, *options, **more):
    return dict(dict(id=id, topic=topic, question=text, why='It decides the first step.',
                     facts=[dict(at='src/send.txt:12', says='send.txt sends one request.')],
                     options=[dict(label=label, means=means) for label, means in options]), **more)


FIRST = question('first', 'First', 'What must work first?',
                 ('Failed refunds are in a list', 'You see which refunds failed. Someone must still repeat them.'),
                 ('A failed refund runs again', 'Most refunds pass without help. The code must prevent a second payment.'),
                 suggest=dict(options=[1], because='It is the smallest result.'))
WHICH = question('which', 'Failures', 'Which failures must run again?',
                 ('The service is down', 'It answers 502 or 503.'), ('The answer is late', 'The refund can be complete already.'),
                 ('The bank refused the card', 'A second try rarely helps.'), several=True,
                 suggest=dict(options=[1, 2], because='They pass after some minutes.'))
STOP = question('stop', 'The end', 'When must it stop?', ('After 3 tries', 'It stops within a minute.'), ('After 1 day', 'It needs a place to store refunds.'))


def exercise(p):
    p.open()
    source, pi = p.ready()
    size = lambda: p.mx('display-message', '-pt', pi, '#{pane_width}x#{pane_height}')

    def send(words, *script):
        Planner.script[:] = script
        p.keys(pi, 'Escape', 'i', 'C-u')
        p.type(pi, words)
        p.keys(pi, 'C-y')

    def told():
        return [m for m in Provider.requests[-1]['messages'] if m['role'] == 'tool'][-1]['content']

    def answers(*words):
        p.until(f'Pi was told {words}', lambda: Provider.requests[-1]['messages'][-1]['role'] == 'tool' and all(w in str(told()) for w in words))

    def gone(*words):
        p.until(f'gone {words}', lambda: not any(w in p.screen(pi) for w in words))

    state = lambda: p.mx('display-message', '-pt', pi, '#{@sf-state}')
    p.mx('resize-window', '-t', f'={p.name}:=main', '-x', '180', '-y', '50')

    # What a person cannot use goes back to Pi. Nothing is shown.
    bad = question('Bad Id', 'x' * 15, 'How do we do this; and what about that? Is it robust?', ('Other', 'something'), ('Fast', 'word ' * 17 + 'end'))
    # Nothing was read yet, so nothing can be asked. Afterwards a fact must be a line that Pi saw, as it is now.
    look = lambda path: ('read', dict(path=path))
    fact = lambda *facts: ('plan_ask', dict(questions=[dict(FIRST, facts=[dict(at=at, says='It sends one request.') for at in facts])]))
    send('/steps make refunds reliable', fact(), fact('src/send.txt:12'), ('bash', dict(command='ls src')), fact('src/send.txt:12'), look('src/send.txt'),
         fact('src/send.txt:12', 'src/retry.txt:3', 'src/gone.txt:1', 'src/send.txt:999', '../web-app', '/etc/hosts:1'), ('plan_ask', dict(questions=[bad])),
         ('plan_ask', dict(questions=[FIRST], next=['The end'])), 'Thank you.')
    p.see(pi, 'What must work first?', 'Planning  ◆┄┄◌', 'Maybe: The end', '1  Failed refunds are in a list',
          'Someone must still repeat', 'Pi suggests option 1.', 'o  Write your own answer', 'd  Let Pi decide', 'e  End the questions', 'Choose an option.')
    results = [str(m['content']) for m in Provider.requests[-1]['messages'] if m['role'] == 'tool']
    assert 'has no facts' in results[0], results[0]
    assert all('src/send.txt:12 is not in what you read' in results[i] for i in (1, 3)), results
    many = results[5]
    for fault in ('fact 2 src/retry.txt:3 is not in what you read', 'src/gone.txt:1 does not exist', 'has no line 999', '../web-app must be a file and a line',
                  '/etc/hosts:1 is not in this checkout', 'more than 3 facts'):
        assert fault in many, (fault, many)
    assert 'fact 1' not in many, many
    p.see(pi, 'src/send.txt:12  send.txt sends one request.')
    print('PASS: a question needs facts; a list of files, a guess and another folder are not facts')
    first = results[6]
    for fault in ('id must have', 'topic is longer than 12', 'has a semicolon', 'one question mark', 'is not needed'):
        assert fault in first, (fault, first)
    assert 'ste-explain' in json.dumps(Provider.requests[0]['messages'])
    p.until('needs you', lambda: state() == 'waiting')
    assert 'Running plan_ask' not in p.screen(pi)
    sent = len(Provider.requests)
    print('PASS: a question with faults goes back to Pi; a good one shows each consequence, the suggestion and the progress')

    # It takes no key. A held Enter goes in and stops there; any other word clears the choice.
    p.type(pi, 'a draft 1')
    p.see(pi, 'a draft 1', 'Esc Space pq open')
    p.keys(pi, 'Enter', 'Enter')
    assert len(Provider.requests) == sent and 'Choose an option.' in p.screen(pi)
    p.keys(pi, 'C-u', 'BSpace', 'C-u', 'BSpace', 'C-u')
    gone('a draft')
    p.keys(pi, 'Enter', 'Enter', 'Enter')
    p.see(pi, 'CHOOSE', 'Choose an option.')
    p.keys(pi, '2')
    p.see(pi, 'Enter answers with option 2')
    p.keys(pi, 'z')
    p.see(pi, 'Choose an option.')
    p.keys(pi, 'i')
    p.see(pi, 'Choose an option before')
    p.keys(pi, 'j', 'j')
    p.see(pi, 'Enter answers with option 2')
    assert len(Provider.requests) == sent
    p.keys(pi, 'i')
    p.see(pi, 'INSERT', 'Enter keeps your text')
    p.type(pi, 'only under 500 euro, 1 2 3 d e')
    p.keys(pi, 'Enter')
    p.see(pi, 'Note: only under 500 euro, 1 2 3 d e', 'Enter answers with option 2 and your note')
    p.keys(pi, 'Enter')
    answers('first (What must work first?): A failed refund runs again', 'Note: only under 500 euro, 1 2 3 d e')
    p.see(pi, 'Thank you.')
    gone('Planning')
    p.until('no longer waiting', lambda: state() == 'done')
    print('PASS: a draft keeps its keys, Enter alone never answers, a number chooses, and a note goes with the answer')

    # Three at once: which are done, and how many are left.
    send('go on', ('plan_ask', dict(questions=[WHICH, STOP, dict(FIRST, id='again', topic='Again')])), 'Good.')
    p.see(pi, 'Planning  ✓━━◆━━○━━○', '◆ Failures', '○ The end', '○ Again', '✓ First', 'Mark each option', '[ ] The service is down')
    p.keys(pi, 'Enter', '1', '3', '3', '2')
    p.see(pi, '[x] The service is down', '[x] The answer is late', '[ ] The bank refused', 'Enter answers with options 1 and 2')
    p.keys(pi, 'Enter')
    p.see(pi, 'Planning  ✓━━✓━━◆━━○', '✓ Failures', '◆ The end', 'When must it stop?', 'Choose an option.')
    p.keys(pi, 'l')
    p.see(pi, 'Planning  ✓━━✓━━○━━◆', '◆ Again')
    p.keys(pi, 'h', 'h')
    p.see(pi, '[x] The answer is late', 'your answer', 'Planning  ✓━━◆━━○━━○', '◆ Failures', '○ The end')
    p.keys(pi, '2', 'Enter')
    p.see(pi, '◆ The end')
    p.keys(pi, 'o')
    p.type(pi, 'when support stops it, or is that too late?')
    p.keys(pi, 'Escape')
    p.see(pi, 'when support stops it')
    p.keys(pi, 'Enter')
    p.see(pi, 'Planning  ✓━━✓━━✓━━◆', '✓ The end', 'Pi suggests option 1')
    p.keys(pi, 'd')
    p.see(pi, 'Pi uses option 1', 'Enter lets Pi decide')
    p.keys(pi, 'Enter')
    answers('which (Which failures must run again?): The service is down\n', "stop (When must it stop?): The user wrote: “when support stops it, or is that too late?”",
            'again (What must work first?): The user lets you decide. You suggested: Failed refunds are in a list')
    p.see(pi, 'Good.')
    print('PASS: three questions show what is done and what is left; h and l go to each; an answer can change before the last')

    # Put aside, and a message instead. Neither loses an answer.
    send('more', ('plan_ask', dict(questions=[dict(STOP, id='s2'), dict(FIRST, id='f2')])), 'About the cost.', )
    p.see(pi, '◆ The end')
    p.keys(pi, 'Enter', '1', 'Enter')
    p.see(pi, 'Planning  ✓━━✓━━✓━━✓━━✓━━◆', 'What must work first?')
    p.keys(pi, '2', 'Escape')
    gone('Pi suggests')
    p.see(pi, '? Planning  ✓━━✓━━✓━━✓━━✓━━◆  First', 'Enter open')
    p.keys(pi, 'Enter')
    p.see(pi, 'Enter answers with option 2')
    p.keys(pi, 'Escape', 'Escape', 'i')
    p.type(pi, 'what does it cost?')
    p.keys(pi, 'C-y')
    p.until('message sent', lambda: 'what does it cost?' in json.dumps(Provider.requests[-1]['messages']))
    text = json.dumps(Provider.requests[-1]['messages'])
    assert 'The user sent a message' in text and 'After 3 tries' in text and 'Not answered: f2' in text, text[-1500:]
    p.see(pi, 'About the cost.')
    send('stop here', ('plan_ask', dict(questions=[dict(STOP, id='s3')])), 'I decide the rest.')
    p.see(pi, 'When must it stop?')
    p.keys(pi, 'Enter', 'e')
    p.see(pi, 'Enter ends the questions')
    p.keys(pi, 'Enter')
    answers('The user ended the questions', 'Not answered: s3')
    p.see(pi, 'I decide the rest.')
    send('last', ('plan_ask', dict(questions=[dict(STOP, id='s4')])), 'never')
    p.see(pi, 'When must it stop?')
    p.keys(pi, 'Enter', 'F8')
    p.until('stopped', lambda: state() == 'stopped')
    gone('When must it stop?')
    p.see(pi, 'Pi stopped', 'Enter continue')
    # It goes on where it was. The last answer starts Pi.
    count = len(Provider.requests)
    Planner.script[:] = ['Going on.']
    p.keys(pi, 'Enter')
    p.see(pi, 'When must it stop?', 'Pi stopped. After your last answer, Pi continues.')
    p.keys(pi, '2', 'Enter')
    p.see(pi, 'Going on.')
    said = json.dumps(Provider.requests[-1]['messages'][-1], ensure_ascii=False)
    assert len(Provider.requests) == count + 1 and 'answered after an interruption' in said and 's4 (When must it stop?): After 1 day' in said, said
    Planner.script[:] = []
    print('PASS: Esc puts it aside, a message goes first, e ends the questions, F8 stops; the answers stay')

    # More about an option, then about the question. Nothing is answered, and your choices are still there.
    two = ('plan_ask', dict(questions=[dict(WHICH, id='e1'), dict(FIRST, id='e2', topic='Result')], next=['more']))
    send('explain', two, 'pause', 'never')
    p.see(pi, '◆ Failures', '? explains the question')
    # The facts open in Neovim like other code that Pi names, and the question stays.
    p.keys(pi, 'F9')
    p.see(pi, 'Code mentioned', 'src/send.txt:12')
    p.keys(pi, 'Escape')
    p.keys(pi, 'Enter', '1', 'Enter')
    p.see(pi, 'What must work first?')
    p.keys(pi, '2', 'i')
    p.type(pi, 'really?')
    p.keys(pi, 'Enter')
    p.see(pi, 'option 2 and your note')
    p.keys(pi, '?')
    p.see(pi, 'Pi explains option 2 in the chat')
    told_last = lambda: next(str(m['content']) for m in reversed(Provider.requests[-1]['messages']) if m['role'] == 'tool')
    p.until('asked to explain', lambda: 'more about option 2 (A failed refund runs again)' in told_last())
    assert 'This is not an answer' in told_last() and 'e1 (Which failures' in told_last() and 'Not answered: e2' in told_last(), told_last()
    Planner.script[:] = [('plan_ask', dict(questions=[dict(FIRST, id='e2', topic='Result')], next=['more'])), 'pause', 'never']
    assert 'for: e2.' in told_last(), told_last()
    count = len(Provider.requests)
    Planner.go.set()
    p.until('asks again', lambda: 'Note: really?' in p.screen(pi))
    p.mx('send-keys', '-t', pi, 'Enter', 'Enter', 'Enter')  # meant for something else
    p.see(pi, 'What must work first?', 'Note: really?', 'Enter answers with option 2 and your note')
    assert len(Provider.requests) == count, ('an early Enter answered', len(Provider.requests) - count)
    p.keys(pi, 'z')
    p.see(pi, '? explains the question')
    p.keys(pi, '?')
    p.see(pi, 'Pi explains the question in the chat')
    p.until('asked about the question', lambda: 'more about the question “What must work first?”' in told_last())
    Planner.script[:] = ['Explained.']
    Planner.go.set()
    p.see(pi, 'Explained.')
    # Pi did not ask again. The question and the note are still there.
    p.see(pi, 'Pi stopped', 'Enter continue')
    p.keys(pi, 'Enter')
    p.see(pi, 'What must work first?', 'Pi stopped. After your last answer')
    p.keys(pi, 'Escape')
    print('PASS: ? explains the chosen option or the question, answers nothing, and the question comes back with the choice and the note')

    # A fact is current, or it is not a fact.
    path = p.root / 'src/send.txt'
    path.write_text(path.read_text().replace('send 12\n', 'send 12 twice\n'))
    send('again', fact('src/send.txt:12'), look('src/send.txt'), fact('src/send.txt:12'), 'Current.')
    p.see(pi, 'What must work first?')
    assert any('changed since' in str(m['content']) for m in Provider.requests[-1]['messages'][-6:]), Provider.requests[-1]['messages'][-6:]
    p.keys(pi, 'Enter', 'd', 'Enter')
    p.see(pi, 'Current.')
    print('PASS: a line that changed after Pi read it must be read again')

    # A new interview counts from zero.
    send('/steps something else', ('plan_ask', dict(questions=[dict(FIRST, id='new')])), 'New.')
    p.see(pi, 'Planning  ◆ ')
    p.keys(pi, 'Enter', '1', 'Enter')
    p.see(pi, 'New.')

    # A long interview folds what is done, but never what is left.
    module = next((p.tmp / 'data/source-first').glob('pi-vim-*/profile-*/interview.ts')).read_text()
    code = module[module.index('export function stepper'):]
    code = code[:code.index('\n}\n') + 3].replace('export ', '').replace('marks: string[], maybe: number, room: number', 'marks, maybe, room')
    cases = [('✓✓◆○', 1, 27), ('✓' * 9 + '◆○○', 0, 60), ('✓' * 9 + '◆○○', 0, 27), ('✓' * 9 + '◆○○', 3, 27), ('✓' * 9 + '◆○○', 1, 20), ('✓✓✓✓✓◆○', 1, 10), ('◆', 0, 5)]
    drawn = p.run('node', '-e', code + 'for (const [m, n, r] of ' + json.dumps(cases) + ') console.log(stepper([...m], n, r))').splitlines()
    assert drawn == ['✓━━✓━━◆━━○┄┄◌', '━━'.join('✓' * 9 + '◆○○'), '━'.join('✓' * 9 + '◆○○'), '✓9◆○○┄◌◌◌', '✓9◆○○┄◌', '✓✓✓✓✓◆○┄◌', '◆'], drawn
    print('PASS: the stepper grows, shortens its lines and folds what is done')

    # An answer of an earlier round changes. What builds on it is checked by Pi, and nothing else goes away.
    ids = lambda q, id, topic, **more: dict(q, id=id, topic=topic, **more)
    summary = lambda *decided, **more: ('plan_summary', dict(dict(decided=[dict(topic=t, what=w, why='The code has one caller.') for t, w in decided],
                                                                 later=['A retry after one day'], undecided=['Who reads the list?']), **more))
    propose = ('plan_propose', dict(title='Refunds', objective='No refund is lost.', steps=[dict(title='List', result='A list is there', done_when='test list passes')]))
    last = lambda: next(str(m['content']) for m in reversed(Provider.requests[-1]['messages']) if m['role'] == 'tool')
    send('/steps refunds', ('plan_ask', dict(questions=[ids(FIRST, 'a', 'Result')])),
         ('plan_ask', dict(questions=[ids(STOP, 'x', 'Wrong', depends_on=['nobody'])])),
         ('plan_ask', dict(questions=[ids(WHICH, 'b', 'Causes', depends_on=['a'])])),
         ('plan_ask', dict(questions=[ids(STOP, 'c', 'Limit', depends_on=['b']), ids(STOP, 'd', 'Alert')])), 'pause', 'never')
    p.see(pi, 'Planning  ◆ ')
    p.keys(pi, 'Enter', '2', 'Enter')
    p.see(pi, 'Which failures must run again?', 'Planning  ✓━━◆')
    assert any('depends_on names nobody' in str(m['content']) for m in Provider.requests[-1]['messages'] if m['role'] == 'tool')
    p.keys(pi, '1', 'Enter')
    p.see(pi, 'Planning  ✓━━✓━━◆━━○')
    p.keys(pi, '1', 'Enter')
    p.see(pi, 'Planning  ✓━━✓━━✓━━◆')
    # Looking, trying and leaving changes nothing. The same answer again is no change.
    count = len(Provider.requests)
    p.keys(pi, 'h', 'h', 'h')
    p.see(pi, 'Planning  ◆━━✓━━✓━━○', 'your answer', 'If you change this answer, Pi checks', '“Causes”', '“Limit”', 'Enter keeps your answer', 'Esc back')
    assert 'End the questions' not in p.screen(pi)
    p.keys(pi, '1')
    p.see(pi, 'Enter changes your answer')
    p.keys(pi, 'Escape')
    p.see(pi, 'Planning  ✓━━✓━━✓━━◆', 'A failed refund runs again')
    p.keys(pi, 'h', 'h', 'h', 'Enter')
    p.see(pi, 'Planning  ✓━━✓━━✓━━◆')
    assert len(Provider.requests) == count
    p.keys(pi, 'h', 'h', 'h', '1', 'Enter')
    p.see(pi, 'Planning  ✓━━?━━? ', '✓ Result', 'new', '? Causes', 'to check', 'Pi checks each answer')
    p.until('told', Planner.paused.is_set)
    for word in ('The user changed a (What must work first?) to: Failed refunds are in a list', 'because they depend on it: b, c.', 'removed the unanswered questions', 'Not answered: d.'):
        assert word in last(), (word, last())
    print('PASS: h opens an answer of an earlier round; only another answer changes it, and what builds on it is to check')

    # Pi must settle each doubtful answer. Then the summary: what Pi decided is there, and no steps before you accept.
    Planner.script[:] = [summary(), ('plan_ask', dict(questions=[ids(STOP, 'd', 'Alert')], checked=[dict(id='b', verdict='not_needed')])),
                         ('plan_ask', dict(questions=[ids(STOP, 'd', 'Alert')], checked=[dict(id='b', verdict='not_needed'), dict(id='c', verdict='keep')])),
                         propose, summary(), summary(('Alert', 'After 3 tries'), ('Names', 'Refund numbers only'), later=['Retry; and more']),
                         summary(('Alert', 'After 3 tries'), ('Names', 'Refund numbers only')), 'pause', 'never']
    Planner.go.set()
    p.see(pi, 'Planning  ✓━━⊖━━✓━━◆', '⊖ Causes', 'not needed', 'When must it stop?')
    results = [str(m['content']) for m in Provider.requests[-1]['messages'] if m['role'] == 'tool'][-2:]
    assert 'check b, c after the change' in results[0] and 'check c after the change' in results[1], results
    p.keys(pi, 'd', 'Enter')
    p.see(pi, 'Summary  ✓━━⊖━━✓━━✓', 'Your answers', 'Result  Failed refunds are in a list', 'Limit   After 3 tries', 'Pi decided', 'by request', 'no question',
          'Later', 'A retry after one day', 'Undecided', 'Who reads the list?', 'p  Let Pi propose the steps', 'PLANNING', 'Choose an option.')
    assert 'Causes' not in p.screen(pi).split('Summary  ')[1]
    results = [str(m['content']) for m in Provider.requests[-1]['messages'] if m['role'] == 'tool'][-3:]
    assert 'has not accepted a summary' in results[0] and 'does not have “Alert”' in results[1] and 'later 1 has a semicolon' in results[2], results
    assert not list((p.tmp / 'state').rglob('plan-proposal.json'))
    print('PASS: Pi settles each doubtful answer; the summary has every decision; steps are refused before it')

    # From the summary: read a reason, open an answer and return, change one, write what is wrong, accept.
    count = len(Provider.requests)
    p.keys(pi, 'Enter', 'j', 'j', 'j', 'j')
    p.see(pi, 'The code has one caller.', 'Enter opens the text field')
    p.keys(pi, 'k')
    p.see(pi, 'Enter opens this question')
    p.keys(pi, 'Enter')
    p.see(pi, 'When must it stop?', 'Enter keeps your answer')
    p.keys(pi, 'Escape')
    p.see(pi, 'Your answers')
    p.keys(pi, 'Escape')
    p.see(pi, '? Planning  ✓━━⊖━━✓━━✓  Summary')
    p.keys(pi, 'Enter')
    p.see(pi, 'Your answers')
    assert len(Provider.requests) == count
    p.keys(pi, 'o')
    p.type(pi, 'p d 1 the names are wrong')
    p.keys(pi, 'Enter')
    p.see(pi, 'p d 1 the names are wrong', 'Enter sends your text to Pi')
    p.keys(pi, 'Enter')
    p.until('told', Planner.paused.is_set)
    assert 'did not accept the summary, and wrote: “p d 1 the names are wrong”' in last(), last()
    Planner.script[:] = [summary(('Alert', 'After 3 tries')), 'pause', 'never']
    Planner.go.set()
    p.see(pi, 'Your answers')
    p.keys(pi, 'j', 'j', 'Enter', '2', 'Enter')
    p.until('told', Planner.paused.is_set)
    assert 'The user changed c (When must it stop?) to: After 1 day' in last(), last()
    Planner.script[:] = [summary(('Alert', 'After 3 tries')), propose, 'Read the steps.']
    Planner.go.set()
    p.see(pi, 'Limit   After 1 day')
    p.keys(pi, 'p')
    p.see(pi, 'You read the steps in Neovim', 'Enter lets Pi propose the steps')
    p.keys(pi, 'Enter')
    p.see(pi, 'Read the steps.', 'plan_summary', '1 by Pi', 'Accepted')
    found = list((p.tmp / 'state').rglob('plan-proposal.json'))
    assert len(found) == 1 and 'The user accepted the summary' in json.dumps(Provider.requests[-1]['messages'])
    found[0].unlink()
    print('PASS: the summary opens, changes and corrects answers; accepting it lets Pi propose the steps')

    # Killed, closed and opened again: the questions wait with everything you did, and nothing is sent by itself.
    store = lambda: list((p.tmp / 'state').rglob('plan-interview-*'))
    assert not store(), store()
    def back():  # Ctrl-S R opens the same conversation in an exited pane
        p.run(p.launcher, '--reload', p.mx('display-message', '-pt', pi, '#{window_id}'))
        p.until('runs again', lambda: p.mx('display-message', '-pt', pi, '#{pane_dead}') == '0')
    def again():
        nonlocal source, pi
        source, pi = p.ready()
        p.until('needs you', lambda: state() == 'waiting')
    send('/steps survive', ('plan_ask', dict(questions=[ids(FIRST, 'a', 'Result')])),
         ('plan_ask', dict(questions=[ids(WHICH, 'b', 'Causes', depends_on=['a']), ids(STOP, 'c', 'Limit')], next=['Alert'])), 'never')
    p.see(pi, 'What must work first?')
    p.keys(pi, 'Enter', '2', 'Enter')
    p.see(pi, '◆ Causes')
    p.keys(pi, '1', '2', 'l', 'o')
    p.type(pi, 'half a thou')
    time.sleep(.8)
    assert len(store()) == 1 and store()[0].stat().st_mode & 0o777 == 0o600 and 'half a thou' in store()[0].read_text()
    count = len(Provider.requests)
    subprocess.run(['kill', '-9', p.mx('display-message', '-pt', pi, '#{pane_pid}')])
    p.until('exited', lambda: p.mx('display-message', '-pt', pi, '#{pane_dead}') == '1')
    path.write_text(path.read_text().replace('send 12 twice\n', 'send 12 thrice\n'))
    back()
    again()
    p.see(pi, 'Planning  ✓━━○━━◆┄┄◌', '✓ Result', 'These questions are from', 'half a thou', 'This line changed.', 'Maybe: Alert')
    p.keys(pi, 'Enter', 'Enter')
    p.see(pi, 'Enter answers with your text')
    p.keys(pi, 'h')
    p.see(pi, '[x] The service is down', '[x] The answer is late', 'Enter answers with options 1 and 2')
    p.keys(pi, 'Enter')
    p.see(pi, '✓ Causes')
    p.attach()
    p.close('The rest comes back')
    p.open()
    again()
    p.mx('resize-window', '-t', f'={p.name}:=main', '-x', '180', '-y', '50')
    p.see(pi, 'Planning  ✓━━✓━━◆┄┄◌', 'half a thou')
    assert len(Provider.requests) == count
    Planner.script[:] = [summary(), 'never']
    p.keys(pi, 'Enter', 'o')
    p.type(pi, 'ght')
    p.keys(pi, 'Enter')
    time.sleep(1)
    p.keys(pi, 'Enter')
    p.see(pi, 'Your answers', 'half a thought')
    said = json.dumps(Provider.requests[count]['messages'][-1], ensure_ascii=False)
    for word in ('b (Which failures must run again?): The service is down; The answer is late', 'half a thought', 'src/send.txt:12. Read them again'):
        assert word in said, (word, said)
    print('PASS: after a crash and after closing the project, answers, marks and half-typed text are there; the last answer starts Pi')

    # The summary survives too. /reload, then another message: Pi does that, and knows what it has.
    p.keys(pi, 'F8')
    p.see(pi, 'Pi stopped')
    p.keys(pi, 'Escape', 'i', 'C-u')
    p.type(pi, '/reload')
    p.keys(pi, 'C-y')
    again()
    p.see(pi, 'Your answers', 'After you accept the')
    Planner.script[:] = ['Something else done.']
    p.keys(pi, 'Escape', 'i', 'C-u')
    p.type(pi, 'do something else')
    p.keys(pi, 'C-y')
    p.see(pi, 'Something else done.')
    gone('Your answers')
    assert 'Only if it continues the planning, call plan_summary again' in json.dumps(Provider.requests[-1]['messages'])
    p.until('not waiting', lambda: state() == 'done')
    print('PASS: a summary survives F8 and /reload; another message puts the questions away')

    # A damaged file is not shown, and /steps starts clean. An accepted interview leaves no file.
    send('/steps damaged', look('src/send.txt'), ('plan_ask', dict(questions=[ids(FIRST, 'a', 'Result')])), 'never')
    p.see(pi, 'What must work first?')
    p.keys(pi, 'F8')
    p.see(pi, 'Pi stopped')
    p.keys(pi, 'C-d')
    p.until('exited', lambda: p.mx('display-message', '-pt', pi, '#{pane_dead}') == '1')
    broken = json.loads(store()[0].read_text())
    broken['asked'][0]['options'] = 7
    store()[0].write_text(json.dumps(broken))
    back()
    source, pi = p.ready()
    p.see(pi, 'To pi:main')
    time.sleep(1)
    assert 'Planning' not in p.screen(pi).splitlines()[-20:] and not store() and state() != 'waiting', p.screen(pi)
    send('/steps clean', ('plan_ask', dict(questions=[ids(FIRST, 'a', 'Result')])), summary(), propose, 'Proposed.')
    p.see(pi, 'What must work first?')
    p.keys(pi, 'Enter', '1', 'Enter')
    p.see(pi, 'Your answers')
    p.keys(pi, 'Enter', 'p', 'Enter')
    p.see(pi, 'Proposed.')
    assert not store(), store()
    for found in (p.tmp / 'state').rglob('plan-proposal.json'):
        found.unlink()
    print('PASS: a damaged file is put away; a finished interview leaves none')

    # A summary without any question is kept as well, and still needs your word.
    send('/steps clear request', summary(('Scope', 'The prompt only')), 'never')
    p.see(pi, 'The prompt only')
    time.sleep(.6)
    subprocess.run(['kill', '-9', p.mx('display-message', '-pt', pi, '#{pane_pid}')])
    p.until('exited', lambda: p.mx('display-message', '-pt', pi, '#{pane_dead}') == '1')
    back()
    again()
    p.see(pi, 'The prompt only', 'After you accept the')
    Planner.script[:] = [propose, 'Steps are ready.']
    p.keys(pi, 'Enter', 'p', 'Enter')
    p.see(pi, 'Steps are ready.')
    assert not store() and list((p.tmp / 'state').rglob('plan-proposal.json'))
    for found in (p.tmp / 'state').rglob('plan-proposal.json'):
        found.unlink()
    print('PASS: a summary without questions survives a crash')

    # A long summary in small panes: nothing is cut off without a word, and what Enter does stays.
    for width, height in ((57, 32), (57, 20), (41, 24)):
        p.mx('resize-window', '-t', f'={p.name}:=main', '-x', '180', '-y', str(height))
        p.mx('resize-pane', '-t', pi, '-x', str(width))
        time.sleep(.6)
        many = [ids(FIRST, f'm{i}', f'Topic {i}') for i in range(1, 7)]
        send('/steps many', ('plan_ask', dict(questions=many[:3])), ('plan_ask', dict(questions=many[3:])),
             summary(*((f'Choice {i}', 'A decision with quite a long text') for i in range(1, 9))), 'Long.')
        for i in range(6):
            p.until('asks', lambda: f'◆ Topic {i + 1}' in p.screen(pi) or i % 3 == 2 and ('What must' in p.screen(pi) or '? Planning' in p.screen(pi)) or '? Planning' in p.screen(pi))
            p.keys(pi, *(('Enter', '1', 'Enter') if not i or 'CHOOSE' not in p.screen(pi) and 'PLANNING' not in p.screen(pi) else ('1', 'Enter')))
            time.sleep(.5)
        p.until('summary', lambda: 'Summary' in p.screen(pi))
        if 'PLANNING' not in p.screen(pi):
            p.keys(pi, 'Enter')
        p.see(pi, 'Topic 1', 'propose', 'Choose an option.')
        for _ in range(14):
            p.keys(pi, 'j')
        p.see(pi, 'Choice 8', 'The code has one caller.' if width > 45 else 'The code', 'Enter opens the text')
        if '-v' in sys.argv:
            print(p.screen(pi))
        assert len(p.screen(pi).splitlines()) <= height, p.screen(pi)
        p.keys(pi, 'p', 'Enter')
        p.see(pi, 'Long.')
    print('PASS: a summary of 14 entries scrolls with the choice in panes of 57 by 32, 57 by 20 and 41 by 24')
    p.mx('resize-window', '-t', f'={p.name}:=main', '-x', '180', '-y', '50')

    # Small panes keep the question, every option, the consequence of the choice and what Enter does.
    for width, height in ((57, 32), (57, 20), (41, 24)):
        p.mx('resize-window', '-t', f'={p.name}:=main', '-x', '180', '-y', str(height))
        p.mx('resize-pane', '-t', pi, '-x', str(width))
        time.sleep(.6)
        send('small', ('plan_ask', dict(questions=[dict(WHICH, id=f'w{width}{height}'), dict(FIRST, id=f'x{width}{height}')], next=['more'])), 'Fine.')
        # A short pane shows one row until you open it.
        p.until('asks', lambda: '? Planning' in p.screen(pi) if height <= 24 else 'Which failures must run again?' in p.screen(pi))
        p.keys(pi, 'Enter', '2')
        p.see(pi, '1  [ ] The service', '2  [x] The answer is late', '3  [ ] The bank refused', 'Enter answers with option 2')
        assert re.search(r'Planning  (✓\d*━*)+◆━*○┄*◌', p.screen(pi)) and 'The refund can be' in p.screen(pi), p.screen(pi)
        drawn = p.screen(pi).splitlines()
        assert len(drawn) <= height, (size(), p.screen(pi))
        if '-v' in sys.argv:
            print(p.screen(pi))
        p.keys(pi, 'Enter', 'd', 'Enter')
        p.see(pi, 'Fine.')
    print('PASS: panes of 57 by 32, 57 by 20 and 41 by 24 keep the question, the options, the choice and the last line')


if __name__ == '__main__':
    Provider.release.set()
    with tempfile.TemporaryDirectory(prefix='sf-ask.', dir='/tmp', ignore_cleanup_errors=True) as temp:
        with ThreadingHTTPServer(('127.0.0.1', 0), Planner) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            project = restore.Project(Path(temp).resolve(), server.server_port, plan.e2e.installed_runtime(ROOT))
            try:
                exercise(project)
            finally:
                subprocess.run(['tmux', '-S', str(project.sock), 'kill-server'], env=project.env, capture_output=True)
                server.shutdown()
