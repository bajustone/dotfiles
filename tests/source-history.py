"""History can outlive a process, but it can never control a process or run a recorded check."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

from source_runtime import BUN, MISE_DATA

ROOT = Path(__file__).resolve().parents[1]
SF = ROOT / 'source-first'
CLI = ROOT / 'scripts/.local/bin/source-first'
RUN = SF / 'run'


def exercise(tmp):
    home, state = tmp / 'home', tmp / 'state'
    home.mkdir()
    first, second = tmp / 'one/demo', tmp / 'two/demo'
    for d in (first, second):
        d.mkdir(parents=True)
    env = dict(HOME=str(home), PATH=os.environ['PATH'], LANG='en_US.UTF-8', MISE_DATA_DIR=MISE_DATA,
               XDG_STATE_HOME=str(state), XDG_CONFIG_HOME=str(tmp / 'config'), XDG_DATA_HOME=str(tmp / 'data'),
               XDG_CACHE_HOME=str(tmp / 'cache'), GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
               GIT_ALLOW_PROTOCOL='file', GIT_NO_LAZY_FETCH='1', GIT_TERMINAL_PROMPT='0',
               NVIM_APPNAME='nvim-source-first', SF_HISTORY=str(CLI), SOURCE_FIRST_PAIR='01' * 16,
               PI_OFFLINE='1', npm_config_offline='true')

    def run(*args, cwd=first, ok=True, data='', **changes):
        result = subprocess.run(args, cwd=cwd, env={**env, **changes}, input=data, capture_output=True,
                                timeout=25, text=True)
        assert (result.returncode == 0) == ok, (args, result.returncode, result.stdout, result.stderr)
        return result.stdout.strip()

    def read(*args, **kwargs):
        return json.loads(run(CLI, '--history', '--json', *args, **kwargs))

    def send(*events, **kw):
        return run(RUN, 'history', 'record', data=json.dumps([dict(at=int(time.time() * 1000), **e) for e in events]), **kw)

    def label(directory):
        return 'demo-' + hashlib.sha256(str(directory).encode()).hexdigest()[:12]

    history = state / 'source-first/history'
    assert read() == dict(enabled=True, total=0, rows=[])
    assert 'not live' in run(CLI, '--history')
    for bad in (['clear'], ['clear', '--yes', 'extra'], ['off', 'true'], ['--limit', '0'],
                ['--kind', 'run'], ['--compare', '--kind', 'lead'], ['--detach']):
        run(CLI, '--history', *bad, ok=False)
    assert not history.exists() and not (state / 'source-first/tmux.sock').exists()
    start = dict(kind='lead', state='working')
    send(start, SOURCE_FIRST_PAIR='')
    send(start, dict(start, text='no_private_task'))
    send(dict(start, project=label(second), task='wrong'))
    send(*([start] * 65))
    run(RUN, 'history', 'record', data=' ' * 65536 + '[]')
    assert not read()['rows']
    send(start, dict(kind='lead', state='done'))
    send(dict(kind='lead', state='stopped'), cwd=second)
    assert [r['state'] for r in read()['rows']] == ['stopped', 'done', 'working']
    assert [r['project'] for r in read('--here')['rows']] == [label(first)] * 2
    assert read('--limit', '1')['rows'][0]['project'] == label(second)
    print('PASS: no implicit workspace, strict metadata, deterministic order and same-name project isolation')

    run('git', 'init', '-q')
    (first / 'sample.txt').write_text('secret_file_body\n')
    (first / 'private_command.py').write_text(
        'with open("../runs","a") as f: print("ran", file=f)\nprint("PASS: private_test_output")\n')
    run('git', 'add', '.')
    run('git', '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
    managed = state / 'source-first/worktrees' / label(first) / 'bug'
    run('git', 'worktree', 'add', '-q', '--detach', managed, 'HEAD')
    send(dict(kind='tools', state='held'), cwd=managed)
    task = read('--here', cwd=managed)
    assert task['total'] == 1 and task['rows'][0]['task'] == 'bug' and task['rows'][0]['project'] == label(first)
    run(RUN, 'turns', 'checkpoint', 'disk', '-')
    receipt = read('--here', '--kind', 'review')['rows'][0]
    assert receipt['state'] == 'saved'
    mark = next((state / 'source-first/reviews').glob('*/mark'))
    assert receipt['ref'] == json.loads(mark.read_bytes())['id']
    run(RUN, 'turns', 'checkpoint', 'disk', '-', ok=False)
    assert read('--kind', 'review')['total'] == 1
    print('PASS: managed task attribution and only successful published checkpoints are recorded')

    run('nvim', '--headless', '-i', 'NONE', '-n', '-u', SF / 'nvim/init.lua', '-l', ROOT / 'tests/source-history.lua')
    original = read('--kind', 'check')['rows'][0]
    assert original['state'] == 'passed' and original['runner'] == 'python3' and original['count'] == 1, original
    assert 'digest' not in original and 'comparison' not in original and original['freshness'] == 'matched', original
    assert read('--compare')['rows'][0]['comparison'] == 'matched'
    assert read('--compare', cwd=second)['total'] == 0
    (first / 'sample.txt').write_text('changed\n')
    (first / 'src').mkdir()
    assert read('--compare', cwd=first / 'src')['rows'][0]['comparison'] == 'stale'
    assert read('--kind', 'check')['rows'] == [original]
    assert (first.parent / 'runs').read_text() == 'ran\n'
    print('PASS: real Neovim check, explicit fresh comparison after restart, no command replay or rewritten history')

    before = read()
    run(CLI, '--history', 'off')
    send(start)
    assert read() == dict(before, enabled=False)
    assert 'off' in run(CLI, '--history', 'status')
    raw = b''.join(f.read_bytes() for f in history.iterdir() if f.is_file())
    for secret in (b'private_command', b'private_argument', b'secret_file_body', b'private_test_output',
                   b'no_private_task', str(tmp).encode(), env['SOURCE_FIRST_PAIR'].encode()):
        assert secret not in raw, secret
    run(CLI, '--history', 'clear', '--yes')
    send(start)
    assert read() == dict(enabled=False, total=0, rows=[])
    assert mark.exists()
    assert 'sample.txt' in run(RUN, 'turns', 'changes', 'review')
    run(CLI, '--history', 'on')
    send(start)
    assert read()['total'] == 1 and 'working' in run(CLI, '--history')
    print('PASS: metadata only, persisted opt-out, explicit deletion preserves Git review, no action on reopen')


if __name__ == '__main__':
    subprocess.run([BUN, 'test', 'core/activity.test.ts', 'core/history-store.test.ts', 'core/timeline.test.ts'],
                   cwd=SF, check=True)
    with tempfile.TemporaryDirectory(prefix='sf-hist.', dir='/tmp') as temp:
        exercise(Path(temp).resolve())
