"""The snapshot before each message: exact, bounded, quick, and never a trace in the user's repository."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import resource
import subprocess
import sys
import tempfile
import time

from source_runtime import MISE_DATA

SOURCE = Path(__file__).resolve().parents[1] / 'source-first'
HELPER = SOURCE / 'run'
COMMAND = [str(HELPER), 'turns']
PAIR = 'a' * 32
GIT = ('git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false')


class Repo:
    def __init__(self, tmp, name, *options, commit=True):
        self.path = tmp / name
        self.path.mkdir()
        self.state = tmp / (name + '.state')
        self.env = {k: os.environ[k] for k in ('PATH', 'HOME', 'LANG', 'TMPDIR') if k in os.environ}
        self.env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1', XDG_STATE_HOME=str(self.state),
                        SOURCE_FIRST_PAIR=PAIR, PYTHONDONTWRITEBYTECODE='1', MISE_DATA_DIR=MISE_DATA,
                        HOME=str(tmp / 'disposable-home'))
        Path(self.env['HOME']).mkdir(exist_ok=True)
        self.home = self.state / 'source-first/turns' / PAIR
        self.git('init', '-q', *options)
        if commit:
            self.write(('a.txt', 'one\ntwo\n'), ('b.txt', 'b\n'), ('gone.txt', 'gone\n'))
            self.commit()

    def git(self, *args, cwd=None):
        return subprocess.run([*GIT, *args], cwd=cwd or self.path, env=self.env, check=True, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE).stdout

    def write(self, *files):
        for name, text in files:
            path = self.path / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(text if isinstance(text, bytes) else text.encode())

    def commit(self):
        self.git('add', '-A')
        self.git('commit', '-qm', 'x')

    def helper(self, *args, cwd=None, ok=True, **env):
        result = subprocess.run([*COMMAND, *args], cwd=cwd or self.path, env={**self.env, **env}, capture_output=True)
        assert (result.returncode == 0) == ok, (args, result.stderr.decode())
        if not ok:
            assert result.returncode == 1 and result.stderr == b'no snapshot of this checkout\n', result
        return result.stdout

    def trace(self):
        """Everything Git keeps, by content and modification time, and what it says about the files. Any Git command
        that meets an object it has already renews the time of that object, which only protects it from pruning."""
        kept = {}
        for path in sorted((self.path / '.git').rglob('*')):
            info = path.lstat()
            kept[str(path)] = ('objects' not in path.parts and info.st_mtime_ns, path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest())
        return kept, self.git('--no-optional-locks', 'status', '--porcelain', '-z'), self.git('count-objects', '-v')

    def quietly(self, *args, **more):
        before = self.trace()
        out = self.helper(*args, **more)
        after = self.trace()
        assert after == before, ('the repository was touched', set(before[0].items()) ^ set(after[0].items()), before[1:], after[1:])
        return out

    def mark(self, **more):
        self.quietly('mark', **more)

    def changes(self, *scope, **more):
        out = self.quietly('changes', *scope, **more)
        head, body = out.split(b'\n', 1)
        head = json.loads(head)

        def cut(at):
            return at and body[at[0]:at[0] + at[1]].decode(errors='surrogateescape')
        head['files'] = {cut(f['path']): dict(f, old=cut(f['old']), texts=f['texts'] and [cut(t) for t in f['texts']]) for f in head['files']}
        return head

    def brief(self, *scope, **more):
        return {path: f['status'] + ' ' + f['kind'] for path, f in self.changes(*scope, **more)['files'].items()}

    def count(self):
        return self.quietly('count').decode().strip()


def basics(tmp):
    r = Repo(tmp, 'basics')
    assert r.count() == '' and r.changes()['scope'] == 'all' and r.changes()['at'] is None
    r.write(('a.txt', 'one\nold draft\n'), ('kept.txt', 'untracked before\n'), ('.gitignore', '*.log\n'), ('x.log', 'ignored'))
    r.mark()
    assert r.count() == '0' and r.brief() == {}
    # Committed, changed, deleted, new and renamed since. Older work and ignored files stay out.
    r.write(('b.txt', 'B\n'), ('c.txt', 'c\n'), ('y.log', 'ignored'))
    r.git('mv', 'gone.txt', 'moved.txt')
    r.commit()
    (r.path / 'kept.txt').unlink()
    head = r.changes()
    assert head['scope'] == 'asked' and abs(head['at'] - time.time()) < 60 and head['left'] == dict(large=0, nested=0, many=False), head
    assert r.brief() == {'b.txt': 'M text', 'c.txt': 'A text', 'moved.txt': 'R text', 'kept.txt': 'D text'}, r.brief()
    assert head['files']['b.txt']['texts'] == ['b\n', 'B\n'] and head['files']['moved.txt']['old'] == 'gone.txt'
    assert head['files']['c.txt']['texts'] == ['', 'c\n'] and head['files']['kept.txt']['texts'][1] == ''
    assert r.count() == '4' and (r.home / 'changed').read_text() == '4'
    assert r.brief('all') == {'kept.txt': 'D text'} and r.changes('all')['at'] == head['at']
    # A new mark starts over; the previous one stays for whoever reads it, older ones go.
    for _ in range(3):
        r.mark()
    assert r.brief() == {} and not (r.home / 'changed').exists()
    kept = [entry for entry in r.home.iterdir() if entry.is_dir()]
    assert len(kept) == 2 and all(entry.stat().st_mode & 0o777 == 0o700 for entry in (*kept, r.home, r.home.parent)), kept
    # Reading leaves nothing behind.
    assert [entry.name for entry in r.home.parent.iterdir()] == [PAIR]
    print('PASS: committed and uncommitted changes since the mark, both scopes, nothing written to the repository')


def checkpoints(tmp):
    r = Repo(tmp, 'review')
    r.write(('b.txt', 'draft on disk\n'), ('new', 'before\n'), ('big', b'X' * 2100000))
    r.mark()
    r.write(('a.txt', 'committed\n'), ('b.txt', 'after\n'), ('new', 'after\n'))
    r.git('commit', '-qam', 'replace', '--amend')
    turn = r.changes()
    assert not turn['review'] and turn['asked']
    r.quietly('checkpoint', turn['asked'], '-')
    pinned = r.changes('review')
    assert pinned['review'] and pinned['at'] == turn['at'] and pinned['files'] == turn['files']
    assert pinned['files']['b.txt']['texts'] == ['draft on disk\n', 'after\n']
    assert pinned['files']['new']['texts'] == ['before\n', 'after\n']
    # Asking another question only moves the turn. Even deleting its pair must not invalidate review.
    r.mark()
    assert r.count() == '0' and not r.brief('asked') and r.changes()['scope'] == 'review'
    r.quietly('checkpoint', turn['asked'], pinned['review'], ok=False)
    r.env['SOURCE_FIRST_PAIR'] = 'b' * 32
    r.mark()
    os.utime(r.home, (time.time() - 15 * 86400,) * 2)
    assert r.count() == '0' and not r.home.exists()
    # The original tracked blob was only in the repository. Drop it there too.
    r.git('reflog', 'expire', '--expire=now', '--all')
    r.git('gc', '--prune=now', '-q')
    assert not r.git('rev-parse', '--disambiguate=' + pinned['files']['a.txt']['oids'][0])
    r.write(('big', 'now small\n'))
    after = r.changes(SOURCE_FIRST_PAIR='')
    assert after['files'] == pinned['files'] and after['left']['large'] == 1 and not after['asked']
    assert after['files']['a.txt']['texts'] == ['one\ntwo\n', 'committed\n']
    # A separate worktree gets its own checkpoint, even with the same pair and state home.
    other = tmp / 'other'
    r.git('worktree', 'add', '-q', '--detach', str(other))
    assert r.changes(cwd=other)['scope'] == 'all'
    r.quietly('checkpoint', 'disk', '-', cwd=other)
    assert r.changes(cwd=other)['scope'] == 'review' and not r.brief(cwd=other)
    assert r.changes()['review'] == pinned['review']
    print('PASS: pinned pre-message disk and repository blobs survive later messages, pair expiry, pruning and worktree switches')


def advance(tmp):
    r = Repo(tmp, 'advance')
    r.env.pop('SOURCE_FIRST_PAIR')
    r.write(('a.txt', 'staged only\n'))
    r.git('add', 'a.txt')
    r.write(('a.txt', 'saved version\n'))
    r.quietly('checkpoint', 'disk', '-')
    first = r.changes()['review']
    assert first and not r.brief()
    r.write(('a.txt', 'later\n'))
    assert r.changes()['files']['a.txt']['texts'] == ['saved version\n', 'later\n']
    r.quietly('checkpoint', 'disk', first)
    second = r.changes()['review']
    assert first != second and not r.brief() and r.brief('all') == {'a.txt': 'M text'}
    r.write(('a.txt', 'not reviewed\n'))
    r.quietly('checkpoint', 'disk', first, ok=False)
    # Fail after capturing disk but before publishing the replacement.
    git = tmp / 'git'
    git.write_text('#!/bin/sh\ncase " $* " in *" pack-objects "*) exit 1;; esac\nexec ' + shutil.which('git') + ' "$@"\n')
    git.chmod(0o755)
    r.quietly('checkpoint', 'disk', second, ok=False, PATH=f'{tmp}:{r.env["PATH"]}')
    still = r.changes()
    assert still['review'] == second and still['files']['a.txt']['texts'] == ['later\n', 'not reviewed\n']
    home, = (r.state / 'source-first/reviews').iterdir()
    assert [d.name for d in home.iterdir() if d.is_dir()] == [second]
    assert all(d.stat().st_mode & 0o777 == 0o700 for d in (home, home / second))
    print('PASS: disk-only advance, bounded private storage, stale and failed replacements preserve the last checkpoint')


def staged_only(tmp):
    r = Repo(tmp, 'staged-only')
    r.mark()
    r.write(('a.txt', 'staged text\n'), ('b.txt', 'also staged\n'), ('deep/added.txt', 'only in index\n'))
    r.git('add', '.')
    r.write(('a.txt', 'one\ntwo\n'), ('b.txt', 'worktree version\n'))
    (r.path / 'deep/added.txt').unlink()
    assert r.brief() == {'b.txt': 'M text'}
    files = r.changes('all')['files']
    assert set(files) == {'a.txt', 'b.txt', 'deep/added.txt'}, files
    assert files['a.txt']['staged_only'] and files['a.txt']['texts'] == ['one\ntwo\n', 'staged text\n']
    assert not files['b.txt']['staged_only'] and files['b.txt']['texts'] == ['b\n', 'worktree version\n']
    assert files['deep/added.txt']['staged_only'] and files['deep/added.txt']['texts'] == ['', 'only in index\n']
    print('PASS: staged-only paths appear in Uncommitted without affecting the disk comparison')


def names(tmp):
    r = Repo(tmp, 'names')
    odd = ('with space.txt', 'quo"te\'s.txt', 'new\nline.txt', 'tab\there.txt', '-dash', ':(top)x', 'a[1]*.txt', 'é界.txt', 'back\\slash', 'deep/er/f')
    if sys.platform != 'darwin':  # APFS rejects non-UTF-8 directory entries.
        odd += (os.fsdecode(b'bad-\xff-\xed\xa0\x80'),)
    r.write(*((name, 'before\n') for name in odd[:5]))
    r.commit()
    (r.path / 'link').symlink_to('../outside')
    (tmp / 'outside').write_text('secret\n')
    (r.path / 'folder').symlink_to(tmp)
    r.mark()
    r.write(*((name, 'after\n') for name in odd))
    (r.path / 'link').unlink()
    (r.path / 'link').symlink_to('elsewhere')
    (r.path / 'folder').unlink()
    r.write(('folder/now', 'real\n'))
    os.chmod(r.path / 'b.txt', 0o755)
    head = r.changes()
    assert set(head['files']) == {*odd, 'link', 'folder', 'folder/now', 'b.txt'}, sorted(head['files'])
    assert head['files']['link']['texts'] == ['../outside', 'elsewhere'], head['files']['link']
    assert head['files']['b.txt']['kind'] == 'same' and head['files']['b.txt']['modes'] == ['100644', '100755']
    # From a directory below, with the same answer.
    assert r.brief(cwd=r.path / 'deep/er') == r.brief()
    r.mark(cwd=r.path / 'deep')
    assert r.brief() == {}
    print('PASS: odd names, symbolic links never followed, modes, sub-directories')


def shapes(tmp):
    new = Repo(tmp, 'unborn', commit=False)
    new.mark()
    new.write(('first.txt', '1\n'))
    assert new.brief() == new.brief('all') == {'first.txt': 'A text'}
    new.git('add', '-N', 'first.txt')
    assert new.brief() == new.brief('all') == {'first.txt': 'A text'}

    sha = Repo(tmp, 'sha256', '--object-format=sha256')
    sha.mark()
    sha.write(('a.txt', 'one\n2\n'))
    sha.commit()
    assert sha.brief() == {'a.txt': 'M text'} and sha.brief('all') == {}

    r = Repo(tmp, 'shapes')
    r.git('checkout', '-q', '--detach')
    nested = r.path / 'nested'
    nested.mkdir()
    r.git('init', '-q', cwd=nested)
    (nested / 'inside').write_text('x')
    r.write(('bin', b'a\0b'), ('big', b'x\n' * 1100000), ('tracked-big', 'small\n'), ('grows', 'small\n'), ('later.txt', 'l\n'))
    r.git('add', 'tracked-big')
    r.mark()
    r.write(('a.txt', 'detached\n'), ('bin', b'a\0c'), ('big', b'y\n' * 1100000), ('tracked-big', b'x\n' * 1100000), ('grows', b'x\n' * 1100000),
            ('.gitignore', 'later.txt\n'))
    head = r.changes()
    # Too large to record, or ignored from now on, is not the same as deleted.
    assert r.brief() == {'a.txt': 'M text', 'bin': 'M binary', 'tracked-big': 'M large', '.gitignore': 'A text'}, r.brief()
    assert head['left'] == dict(large=2, nested=1, many=False), head['left']
    # What was too large before is not new once it is small, or committed.
    r.write(('big', 'small\n'))
    assert 'big' not in r.brief() and r.brief('all')['big'] == 'A text'
    # A file that had to be left out does not look new because someone committed it.
    os.mkfifo(r.path / 'pipe')
    (r.path / 'secret').write_text('x')
    os.chmod(r.path / 'secret', 0)
    os.chmod(r.path / 'b.txt', 0)
    try:
        assert not {'pipe', 'secret', 'b.txt'} & set(r.brief())
    finally:
        os.chmod(r.path / 'b.txt', 0o644)
        os.chmod(r.path / 'secret', 0o644)
    os.unlink(r.path / 'pipe')
    shutil.rmtree(nested)

    module = Repo(tmp, 'module')
    r.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', str(module.path), 'module')
    r.commit()
    r.mark()
    module.write(('a.txt', 'more\n'))
    r.git('commit', '-q', '--allow-empty', '-m', 'y', cwd=r.path / 'module')
    assert r.brief() == {'module': 'M submodule'}, r.brief()

    c = Repo(tmp, 'conflict')
    c.git('checkout', '-qb', 'other')
    c.write(('a.txt', 'one\ntheirs\n'))
    c.commit()
    c.git('checkout', '-q', '-')
    c.write(('a.txt', 'one\nours\n'))
    c.commit()
    c.mark()
    subprocess.run([*GIT, 'merge', '-q', 'other'], cwd=c.path, env=c.env, capture_output=True)
    head = c.changes()
    assert head['files']['a.txt']['conflict'] and '<<<<<<<' in head['files']['a.txt']['texts'][1]
    print('PASS: no commit yet, SHA-256, detached HEAD, nested repositories, submodules, conflicts, binary, large and unreadable files')


def bounds(tmp):
    r = Repo(tmp, 'bounds')
    r.write(*((f'many/{i}', f'{i}\n') for i in range(5001)))
    r.mark()
    r.write(('a.txt', 'x\n'), ('many/new', 'n\n'))
    (r.path / 'many/7').unlink()
    head = r.changes()
    assert list(head['files']) == ['a.txt'] and head['left']['many'], head['left']
    # Crossing the limit later does not turn the files into deleted ones.
    (r.path / 'many/8').unlink()
    (r.path / 'many/9').unlink()
    r.mark()
    r.write(*((f'more/{i}', f'{i}\n') for i in range(20)))
    assert r.brief() == {} and r.changes()['left']['many']
    print('PASS: more than 5000 untracked files are left out, and it says so')


def hostile(tmp):
    """Filters, hooks and monitors are programs. None may run, and none may store anything."""
    r = Repo(tmp, 'hostile')
    ran = tmp / 'ran'
    r.write(('.gitattributes', '*.dat filter=store\n'), ('x.dat', 'pointer\n'))
    r.commit()
    for key, value in (('filter.store.clean', f'touch {ran}; cat'), ('filter.store.required', 'true'), ('core.fsmonitor', f'touch {ran}; false'),
                       ('core.splitIndex', 'true'), ('core.untrackedCache', 'true')):
        r.git('config', key, value)
    r.git('update-index', '--split-index')
    for hook in ('post-index-change', 'pre-commit'):
        r.write((f'.git/hooks/{hook}', f'#!/bin/sh\ntouch {ran}\n'))
        os.chmod(r.path / '.git/hooks' / hook, 0o755)
    ran.unlink(missing_ok=True)
    shared = next((r.path / '.git').glob('sharedindex.*'))
    info = shared.stat()
    r.write(('x.dat', 'raw\n'), ('a.txt', 'changed\n'))
    for args in (('mark',), ('count',), ('changes',), ('changes', 'all'), ('checkpoint', 'disk', '-'), ('changes', 'review')):
        r.helper(*args)
        assert not ran.exists(), args
        assert len(list((r.path / '.git').glob('sharedindex.*'))) == 1 and shared.read_bytes() and shared.stat().st_size == info.st_size
    assert not (r.path / '.git/index.lock').exists()
    # Someone else holding the lock does not matter.
    r.write(('.git/index.lock', ''))
    r.helper('mark')
    (r.path / '.git/index.lock').unlink()
    # An edit in the same instant as the index, with the same size, still counts.
    s = Repo(tmp, 'racy')
    for i in range(20):
        s.write(('a.txt', f'{i:04}\n'))
        s.git('add', 'a.txt')
        s.write(('a.txt', f'{i:03}x\n'))
        assert s.changes('all')['files']['a.txt']['texts'][1] == f'{i:03}x\n', i
    print('PASS: no filter, hook or monitor runs; locks and split indexes are left alone; same-instant edits are seen')


def failures(tmp):
    r = Repo(tmp, 'failures')
    r.mark()
    assert (r.home / 'mark').exists()
    # Late or impossible: no snapshot, and never the earlier one.
    r.quietly('mark', str(time.time() - 1), ok=False)
    assert not (r.home / 'mark').exists() and r.count() == '' and r.changes()['scope'] == 'all'
    future = str(int(time.time() + 60))
    for deadline in ('inf', '+Infinity', 'NaN', future[0] + '_' + future[1:]):
        r.quietly('mark', deadline)
    before = (r.home / 'mark').read_bytes()
    for deadline in ('', 'not-a-time', '1__2', '0x123'):
        r.helper('mark', deadline, ok=False)
        assert (r.home / 'mark').read_bytes() == before
    r.write(('.git/index', b'broken'))
    r.helper('mark', ok=False)
    assert not (r.home / 'mark').exists()
    assert not [e for e in r.home.iterdir() if e.is_dir() and not (e / 'index').exists()]
    # A slow Git is given up on in time.
    slow = tmp / 'slow'
    slow.mkdir()
    (slow / 'git').write_text('#!/bin/sh\nexec sleep 20\n')
    (slow / 'git').chmod(0o755)
    started = time.monotonic()
    r.helper('mark', ok=False, PATH=f'{slow}:{r.env["PATH"]}')
    assert time.monotonic() - started < 2.5
    plain = tmp / 'plain'
    plain.mkdir()
    for args in (('mark',), ('changes',)):
        r.helper(*args, cwd=plain, ok=False)
    for name in ('', 'A' * 32, '../' + 'a' * 29):
        r.helper('mark', ok=False, SOURCE_FIRST_PAIR=name)
    # Another checkout with the same pair, which cannot happen, is not compared.
    s = Repo(tmp, 'pairs')
    s.mark()
    assert json.loads(r.helper('changes', cwd=s.path, XDG_STATE_HOME=s.env['XDG_STATE_HOME']).split(b'\n')[0])['scope'] == 'asked'
    assert r.helper('count', cwd=tmp / 'pairs.state', ok=False, XDG_STATE_HOME=s.env['XDG_STATE_HOME']) == b''
    # Old pairs go; a closed reader leaves nothing.
    old, fresh = s.home.parent / ('b' * 32), s.home.parent / ('c' * 32)
    for home in (old, fresh):
        home.mkdir()
    os.utime(old, (time.time() - 15 * 86400,) * 2)
    s.count()
    assert not old.exists() and fresh.exists() and s.home.exists()
    reader = subprocess.Popen([*COMMAND, 'changes'], cwd=s.path, env=s.env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    time.sleep(.08)
    reader.send_signal(signal.SIGTERM)
    reader.communicate()
    assert not list(s.home.parent.glob('view-*'))
    print('PASS: late, broken and impossible marks leave none; old pairs are dropped')


def legacy(tmp):
    """Build the previous Python JSON/private-object layout independently of the port."""
    r = Repo(tmp, 'legacy')
    r.write(('a.txt', 'Python-era disk\n'), ('new', 'old untracked\n'))
    ident = '01700000000000000000'
    directory = r.home / ident
    (directory / 'objects').mkdir(parents=True)
    shutil.copy2(r.path / '.git/index', directory / 'index')
    env = dict(r.env, GIT_INDEX_FILE=str(directory / 'index'), GIT_OBJECT_DIRECTORY=str(directory / 'objects'),
               GIT_ALTERNATE_OBJECT_DIRECTORIES=str(r.path / '.git/objects'))

    def private(*args, data=None):
        return subprocess.run([*GIT, *args], cwd=r.path, env=env, input=data, check=True, capture_output=True).stdout

    private('add', '-A')
    tree = private('write-tree').decode().strip()
    excluded = 'old-large-é' if sys.platform == 'darwin' else os.fsdecode(b'old-large-\xff')
    mark = dict(id=ident, at=1700000000.125, root=str(r.path), tree=tree,
                left=dict(large=[excluded], nested=['nested/'], many=False))
    # Python used ensure_ascii=True and spaces, including surrogateescaped names.
    (r.home / 'mark').write_text(json.dumps(mark))
    r.write(('a.txt', 'now\n'), ('new', 'later\n'), (excluded, 'small now\n'))
    assert r.count() == '2'
    head = r.changes()
    assert head['at'] == mark['at'] and head['asked'] == ident
    assert head['left'] == dict(large=1, nested=1, many=False)
    assert head['files']['a.txt']['texts'] == ['Python-era disk\n', 'now\n']
    # The retained format stores the whole reachable tree, with no private index.
    review = r.state / 'source-first/reviews' / hashlib.sha256(os.fsencode(r.path)).hexdigest()
    pack = review / ident / 'objects/pack'
    pack.mkdir(parents=True)
    private('pack-objects', '--revs', '--window=0', '--threads=1', str(pack / 'pack'), data=(tree + '\n').encode())
    (review / 'mark').write_text(json.dumps(mark))
    shutil.rmtree(r.home)
    assert r.changes()['files'] == head['files'] and r.changes()['review'] == ident
    r.quietly('checkpoint', 'disk', ident)
    assert not r.brief() and r.changes()['review'] != ident
    print('PASS: reads Python-era marks and retained review packs, including escaped filenames, and advances them')


def resources(tmp):
    r = Repo(tmp, 'resources')
    # Both versions count against the 16MiB text budget; no file exceeds 2MiB.
    r.write(*((f'text-{i:02}', bytes([65 + i]) * (1024 * 1024)) for i in range(10)))
    r.commit()
    r.mark()
    r.write(*((f'text-{i:02}', bytes([97 + i]) * (1024 * 1024)) for i in range(10)))
    files = r.changes()['files']
    assert sum(f['kind'] == 'text' for f in files.values()) == 8
    assert sum(f['kind'] == 'large' for f in files.values()) == 2
    closed = subprocess.Popen([*COMMAND, 'changes'], cwd=r.path, env=r.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    closed.stdout.close()
    assert closed.wait(timeout=5) == 1 and closed.stderr.read() == b'no snapshot of this checkout\n'
    assert not list(r.home.parent.glob('view-*'))
    # Verify the file-size limit inherited by Git, without writing 256MiB.
    probe = tmp / 'probe'
    probe.mkdir()
    git = probe / 'git'
    git.write_text('#!' + sys.executable + '\nimport os, resource, sys\n'
                   'if "pack-objects" in sys.argv:\n'
                   '    with open(os.environ["CAPTURE"], "w") as out: out.write(str(resource.getrlimit(resource.RLIMIT_FSIZE)[0]))\n'
                   '    sys.exit(1)\n'
                   f'os.execv({shutil.which("git")!r}, [{shutil.which("git")!r}, *sys.argv[1:]])\n')
    git.chmod(0o755)
    capture = tmp / 'limit'
    r.helper('checkpoint', 'disk', '-', ok=False, PATH=f'{probe}:{r.env["PATH"]}', CAPTURE=str(capture))
    soft, _ = resource.getrlimit(resource.RLIMIT_FSIZE)
    expected = min(256 * 1024 * 1024, soft) if soft != resource.RLIM_INFINITY else 256 * 1024 * 1024
    assert int(capture.read_text()) == expected, capture.read_text()
    # Force a blocked read after a view directory exists, then terminate it.
    ready = tmp / 'ready'
    git.write_text('#!/bin/sh\ncase " $* " in *" ls-files "*) touch "$READY"; exec sleep 20;; esac\nexec ' + shutil.which('git') + ' "$@"\n')
    reader = subprocess.Popen([*COMMAND, 'changes'], cwd=r.path,
                              env=dict(r.env, PATH=f'{probe}:{r.env["PATH"]}', READY=str(ready)),
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        until = time.monotonic() + 3
        while not ready.exists() and time.monotonic() < until:
            time.sleep(.01)
        assert ready.exists() and list(r.home.parent.glob('view-*'))
        reader.send_signal(signal.SIGTERM)
        reader.communicate(timeout=2)
        assert reader.returncode == 1 and not list(r.home.parent.glob('view-*'))
    finally:
        if reader.poll() is None:
            reader.kill()
            reader.communicate()
    print('PASS: 16MiB text budget, inherited checkpoint file-size cap, and interrupted readers clean private state')


def safety(tmp):
    r = Repo(tmp, 'safety')
    r.mark()
    original = (r.home / 'mark').read_text()
    mark = json.loads(original)
    sentinel = tmp / 'sentinel'
    sentinel.mkdir()
    (sentinel / 'keep').write_text('untouched')
    for bad in (dict(mark, id='../../sentinel'), dict(mark, id=3), dict(mark, tree='--help'),
                dict(mark, left={'many': False}), {'root': str(r.path)}, []):
        (r.home / 'mark').write_text(json.dumps(bad))
        assert r.count() == '' and r.changes()['scope'] == 'all'
    assert (sentinel / 'keep').read_text() == 'untouched'
    (r.home / 'mark').write_text(original)
    r.quietly('checkpoint', 'disk', '-')
    review, = (r.state / 'source-first/reviews').iterdir()
    first = r.changes()['review']
    # Nonblocking kernel flock must remain held for the entire async operation.
    with (review / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        started = time.monotonic()
        r.helper('checkpoint', 'disk', first, ok=False)
        assert time.monotonic() - started < 1
    assert r.changes()['review'] == first
    slow = tmp / 'slow-pack'
    slow.mkdir()
    ready, release = tmp / 'ready', tmp / 'release'
    git = slow / 'git'
    git.write_text('#!/bin/sh\ncase " $* " in *" pack-objects "*) touch "$READY"; while [ ! -e "$RELEASE" ]; do sleep .01; done;; esac\nexec ' + shutil.which('git') + ' "$@"\n')
    git.chmod(0o755)
    advancing = subprocess.Popen([*COMMAND, 'checkpoint', 'disk', first], cwd=r.path,
                                 env=dict(r.env, PATH=f'{slow}:{r.env["PATH"]}', READY=str(ready), RELEASE=str(release)),
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        until = time.monotonic() + 3
        while not ready.exists() and time.monotonic() < until:
            time.sleep(.01)
        assert ready.exists()
        r.helper('checkpoint', 'disk', first, ok=False)
        assert r.changes()['review'] == first
        release.touch()
        _, stderr = advancing.communicate(timeout=3)
        assert advancing.returncode == 0, stderr
    finally:
        release.touch()
        if advancing.poll() is None:
            advancing.kill()
            advancing.communicate()
    first = r.changes()['review']
    # Do not follow an attacker-supplied lock symlink or overwrite a corrupt review.
    (review / 'lock').unlink()
    (review / 'lock').symlink_to(sentinel / 'keep')
    r.helper('checkpoint', 'disk', first, ok=False)
    assert (sentinel / 'keep').read_text() == 'untouched'
    (review / 'lock').unlink()
    (review / 'mark').write_text('{broken')
    r.helper('checkpoint', 'disk', '-', ok=False)
    assert (review / 'mark').read_text() == '{broken' and (review / first).is_dir()
    print('PASS: unsafe or malformed IDs/trees are not used; review locks do not block or follow symlinks; corrupt reviews survive')


def speed(tmp):
    r = Repo(tmp, 'speed', commit=False)
    r.write(*((f'd{i // 100}/f{i}', f'line {i}\n' * 20) for i in range(20000)))
    r.commit()
    r.write(('d1/f101', 'edited\n'), ('new', 'n\n'))
    took = {}
    for args in (('mark',), ('count',), ('changes',), ('changes', 'all')):
        times = []
        for _ in range(5):
            started = time.monotonic()
            r.helper(*args)
            times.append((time.monotonic() - started) * 1000)
        took[' '.join(args)] = sorted(times)[2]
    assert took['mark'] < 1000, took
    print('PASS: 20,000 tracked files, median of 5: ' + ', '.join(f'{name} {ms:.0f} ms' for name, ms in took.items()))


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='sf-turns.', dir='/tmp') as temp:
        # Real adapter packaging: no source checkout, package.json, node_modules,
        # Python runtime helper, or parent-directory imports are available here.
        adapter = Path(temp) / 'installed adapter'
        for name in ('run', 'bootstrap.ts', 'bunfig.toml', 'mise.toml', 'core/turns.ts', 'core/lock.ts', 'core/turns-private.ts',
                     'core/activity.ts', 'core/history.ts', 'core/history-store.ts', 'core/projects.ts', 'core/system.ts', 'core/worktrees.ts'):
            target = adapter / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(SOURCE / name, target)
        COMMAND = [str(adapter / 'run'), 'turns']
        for check in (basics, checkpoints, advance, staged_only, names, shapes, bounds, hostile, failures, legacy, resources, safety, speed):
            base = Path(temp).resolve() / check.__name__
            base.mkdir()
            check(base)
