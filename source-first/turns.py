"""What a checkout looked like before your last message or at your review checkpoint.

Snapshots are Git trees, made with a private index and object directory. The repository
is only read: no refs, index writes, objects, locks, hooks or filters.

  mark [DEADLINE]      before a message starts a run; DEADLINE is in Unix seconds
  count                files that differ from the mark, or nothing without one
  changes [asked|all|review]  compare a message, HEAD or checkpoint to disk, with both texts
  checkpoint disk|MARK PREVIOUS  save disk or the indicated message baseline; - if none yet
"""

import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time


TURNS = Path(os.environ.get('XDG_STATE_HOME') or Path.home() / '.local/state').resolve() / 'source-first/turns'
LARGE, MANY, TOTAL = 2 * 1024 * 1024, 5000, 16 * 1024 * 1024
MAX_REVIEW = 256 * 1024 * 1024
WAIT, KEPT = 1.5, 14 * 86400
QUIET = ('core.fsmonitor=false', 'core.untrackedCache=false', 'core.splitIndex=false', 'core.hooksPath=/dev/null',
         'core.safecrlf=false', 'core.looseCompression=0', 'core.quotePath=false')


class Unavailable(Exception):
    pass


class Checkout:
    def __init__(self, deadline):
        self.deadline = deadline
        self.env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_') or k.startswith('GIT_CONFIG_')}
        self.env.update(GIT_OPTIONAL_LOCKS='0', GIT_NO_LAZY_FETCH='1', GIT_TERMINAL_PROMPT='0', GIT_LITERAL_PATHSPECS='1')
        self.cwd, self.options = os.getcwd(), [part for option in QUIET for part in ('-c', option)]
        filters = self.start('config', '--name-only', '-z', '--get-regexp', r'^filter\.')
        paths = os.fsdecode(self.git('rev-parse', '--show-toplevel', '--git-path', 'index', '--git-path', 'objects')).split('\n')
        if len(paths) != 4 or not paths[0]:
            raise Unavailable()
        # Filters are programs, and Git LFS stores what it cleans inside the repository.
        for name in {os.fsdecode(key).rpartition('.')[0] for key in self.finish(filters, 1).split(b'\0') if key}:
            for setting in ('clean=', 'process=', 'required=false'):
                self.options += ['-c', name + '.' + setting]
        self.index, self.objects = (os.path.join(self.cwd, path) for path in paths[1:3])
        self.root = self.cwd = paths[0]

    def start(self, *args, feed=False):
        return subprocess.Popen(['git', '--no-optional-locks', '--no-replace-objects', *self.options, *args], cwd=self.cwd, env=self.env,
                                stdin=subprocess.PIPE if feed else subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def finish(self, process, allowed=0, data=None):
        try:
            out, _ = process.communicate(data, max(0.001, self.deadline - time.time()))
        except BaseException:
            process.kill()
            process.wait()
            raise
        if process.returncode not in (0, allowed):
            raise Unavailable()
        return out

    def git(self, *args, allowed=0, data=None):
        return self.finish(self.start(*args, feed=data is not None), allowed, data)

    def use(self, directory, *alternates):
        """Write to this directory only, and read the repository's own objects beside it."""
        (directory / 'objects').mkdir()
        self.env.update(GIT_INDEX_FILE=str(directory / 'index'), GIT_OBJECT_DIRECTORY=str(directory / 'objects'),
                        GIT_ALTERNATE_OBJECT_DIRECTORIES=':'.join(
                            '"' + str(path).replace('\\', '\\\\').replace('"', '\\"') + '"' for path in (self.objects, *alternates)))
        with contextlib.suppress(FileNotFoundError), open(self.index, 'rb') as index:
            info = os.fstat(index.fileno())
            with open(directory / 'index', 'wb') as copy:
                shutil.copyfileobj(index, copy)
            # Git rereads files as new as the index. A younger copy would trust them instead.
            os.utime(directory / 'index', ns=(info.st_atime_ns, info.st_mtime_ns))

    def snapshot(self, untracked=True, strict=False):
        """The files on disk as a tree, and what had to be left out of it."""
        left = dict(large=[], nested=[], many=not untracked)
        others = self.start('ls-files', '--others', '--exclude-standard', '-z') if untracked else None
        # One pack for all, as for big files. A file for each object takes seconds when there are thousands.
        pack = ('-c', 'core.bigFileThreshold=1')
        self.git(*pack, 'add', '-u', '--ignore-errors', allowed=0 if strict else 1)
        paths = self.finish(others).split(b'\0')[:-1] if others else []
        if len(paths) > MANY:
            paths, left['many'] = [], True
        wanted = []
        for path in paths:
            if path.endswith(b'/'):
                left['nested'].append(os.fsdecode(path))
                continue
            full = os.path.join(os.fsencode(self.root), path)
            try:
                info = os.lstat(full)
                if stat.S_ISREG(info.st_mode) and info.st_size > LARGE:
                    left['large'].append(os.fsdecode(path))
                elif stat.S_ISLNK(info.st_mode) or stat.S_ISREG(info.st_mode) and (strict or os.access(full, os.R_OK)):
                    wanted.append(path)
            except OSError:
                if strict:
                    raise
        if wanted:
            self.git(*pack, 'update-index', '--add', '--remove', '--replace', '-z', '--stdin', data=b'\0'.join(wanted) + b'\0')
        return self.git('write-tree', '--missing-ok').decode().strip(), left

    def head(self):
        tree = self.git('rev-parse', '--verify', '--quiet', 'HEAD^{tree}', allowed=1)
        return (tree or self.git('hash-object', '-t', 'tree', '--stdin')).decode().strip()

    @staticmethod
    def paths(raw):
        fields = raw.split(b'\0')
        files, i = [], 0
        while i + 1 < len(fields):
            old_mode, mode, old_oid, oid, status = fields[i].decode().lstrip(':').split(' ')
            renamed = status[0] in 'RC'
            path, old = fields[i + 1 + renamed], fields[i + 1] if renamed else None
            i += 2 + renamed
            files.append(dict(status=status[0], path=path, old=old, modes=(old_mode, mode), oids=(old_oid, oid)))
        return files

    def compare(self, before, after, left=None):
        """Files that differ. left is what the first tree could not include, if it came from disk."""
        files = self.paths(self.git('diff-tree', '-r', '-z', '-M', '--raw', '--no-abbrev', '--no-ext-diff', before, after))
        return [f for f in files if self.known(f, left)] if left else files

    def staged(self, head):
        return self.paths(self.git('diff-index', '--cached', '-z', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', head))

    def known(self, f, left):
        """Whether it really changed. A file that is still there was too large or is ignored by now, and one
        that was too large before is not new."""
        def there(path):
            full = os.path.join(os.fsencode(self.root), path)
            with contextlib.suppress(OSError):
                return not stat.S_ISDIR(os.lstat(full).st_mode)
            return False
        if f['old'] and there(f['old']):
            f.update(status='A', old=None, modes=('000000', f['modes'][1]), oids=('0' * len(f['oids'][0]), f['oids'][1]))
        if f['status'] in 'AR' and os.fsdecode(f['path']) in left['large']:
            if not f['old']:
                return False
            f.update(status='D', path=f['old'], old=None, modes=(f['modes'][0], '000000'), oids=(f['oids'][0], '0' * len(f['oids'][1])))
        return f['status'] != 'D' or not there(f['path'])

    def texts(self, files):
        """Add both versions of each file, or the reason why there is none to show."""
        wanted = {oid for f in files for mode, oid in zip(f['modes'], f['oids']) if mode not in ('000000', '160000')}
        listed = self.git('cat-file', '--batch-check', data='\n'.join(wanted).encode() + b'\n').decode().split('\n') if wanted else []
        sizes = {row[0]: int(row[2]) for row in map(str.split, listed) if len(row) == 3 and row[1] == 'blob'}
        room, chosen = TOTAL, []
        for f in files:
            oids = [oid for oid in f['oids'] if oid.strip('0')]
            if '160000' in f['modes']:
                f['kind'] = 'submodule'
            elif f['oids'][0] == f['oids'][1] and not f['old']:
                f['kind'] = 'same'
            elif any(oid not in sizes for oid in oids):
                f['kind'] = 'missing'
            elif any(sizes[oid] > LARGE for oid in oids) or sum(sizes[oid] for oid in oids) > room:
                f['kind'] = 'large'
            else:
                f['kind'] = 'text'
                room -= sum(sizes[oid] for oid in oids)
                chosen += oids
        chosen, found, at = list(dict.fromkeys(chosen)), {}, 0
        raw = self.git('cat-file', '--batch', data='\n'.join(chosen).encode() + b'\n') if chosen else b''
        for oid in chosen:
            start = raw.index(b'\n', at) + 1
            at = start + sizes[oid] + 1
            found[oid] = raw[start:at - 1]
        for f in files:
            if f['kind'] == 'text':
                f['texts'] = [found.get(oid, b'') for oid in f['oids']]
                if any(b'\0' in text[:8000] for text in f['texts']):
                    f['kind'] = 'binary'


def pair():
    name = os.environ.get('SOURCE_FIRST_PAIR', '')
    return TURNS / name if re.fullmatch('[0-9a-f]{32}', name) else None


def publish(path, value):
    """Readers see all of it or none."""
    new = tempfile.NamedTemporaryFile('w', dir=path.parent, prefix='new-', delete=False)
    try:
        with new:
            json.dump(value, new)
        os.replace(new.name, path)
    except BaseException:
        Path(new.name).unlink(missing_ok=True)
        raise


def marked(home, root):
    """The saved baseline, unless there is none or it is from another checkout."""
    with contextlib.suppress(OSError, ValueError, TypeError, KeyError):
        mark = json.loads((home / 'mark').read_text())
        if mark['root'] == root and re.fullmatch('[0-9]+', mark['id']) and (home / mark['id'] / 'objects').is_dir():
            return mark


def record(home, deadline):
    TURNS.mkdir(mode=0o700, parents=True, exist_ok=True)
    home.mkdir(mode=0o700, exist_ok=True)
    for name in ('mark', 'changed'):
        with contextlib.suppress(FileNotFoundError):
            (home / name).unlink()
    checkout = Checkout(deadline)
    older = sorted(entry for entry in home.iterdir() if entry.name.isdigit())
    now = time.time()
    # Zero-padded, so names sort by age. Someone may still be reading the previous one.
    directory = home / f'{time.time_ns():020}'
    directory.mkdir(mode=0o700)
    try:
        checkout.use(directory)
        tree, left = checkout.snapshot()
        if time.time() > deadline:
            raise Unavailable()  # the run may have begun
        publish(home / 'mark', dict(id=directory.name, at=now, root=checkout.root, tree=tree, left=left))
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise
    for entry in older[:-1]:
        shutil.rmtree(entry, ignore_errors=True)


@contextlib.contextmanager
def reading(checkout, home, mark):
    """A private index and temporary objects, optionally reading a saved baseline too."""
    TURNS.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=TURNS, prefix='view-') as directory:
        checkout.use(Path(directory), *([home / mark['id'] / 'objects'] if mark else []))
        yield


def review_home(root):
    # Worktrees have independent checkpoints. Neither Pi's pair ID nor its expiry applies.
    return TURNS.parent / 'reviews' / hashlib.sha256(os.fsencode(root)).hexdigest()


def checkpoint(home, source, previous):
    checkout = Checkout(time.time() + 20)
    review = review_home(checkout.root)
    review.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (review / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        current = marked(review, checkout.root)
        if not current and (review / 'mark').exists():
            raise Unavailable()  # unreadable is not the same as absent
        if previous != (current['id'] if current else '-'):
            raise Unavailable()  # another editor advanced it after the list opened
        mark = None
        if source != 'disk':
            mark = home and marked(home, checkout.root)
            if not mark or mark['id'] != source:
                raise Unavailable()  # never pin a newer message in place of the one on screen
        for old in review.iterdir():
            if old.name.isdigit() and old.name != previous:
                shutil.rmtree(old)  # interrupted replacement
        directory = review / f'{time.time_ns():020}'
        directory.mkdir(mode=0o700)
        try:
            with reading(checkout, home, mark):
                if not mark:
                    at = time.time()
                    tree, left = checkout.snapshot(strict=True)
                    mark = dict(at=at, root=checkout.root, tree=tree, left=left)
                # Even unchanged files can disappear from the repository on prune. Pack
                # the complete tree, not its history or just this snapshot's new objects.
                pack = directory / 'objects/pack'
                pack.mkdir(parents=True)
                checkout.git('pack-objects', '--revs', '--window=0', '--threads=1', '--max-pack-size=0', str(pack / 'pack'),
                             data=(mark['tree'] + '\n').encode())
                if sum(p.stat().st_size for p in pack.iterdir()) > MAX_REVIEW or time.time() > checkout.deadline:
                    raise Unavailable()
            publish(review / 'mark', dict(mark, id=directory.name))
        except Exception:
            shutil.rmtree(directory, ignore_errors=True)
            raise
        if current:
            shutil.rmtree(review / previous, ignore_errors=True)


def since(checkout, mark):
    after, left = checkout.snapshot(untracked=not mark['left']['many'])
    left = {key: sorted({*left[key], *mark['left'][key]}) if key != 'many' else left[key] for key in left}
    return checkout.compare(mark['tree'], after, mark['left']), left


def count(home):
    if not home or not (home / 'mark').exists():
        return
    checkout = Checkout(time.time() + 20)
    mark = marked(home, checkout.root)
    if not mark:
        return
    with reading(checkout, home, mark):
        files, _ = since(checkout, mark)
    # Neovim offers Space gd from this, also when everything is committed.
    if marked(home, checkout.root) == mark:
        publish(home / 'changed', len(files))
        print(len(files))
    for entry in TURNS.iterdir():
        with contextlib.suppress(OSError):
            if entry != home and entry.stat().st_mtime < time.time() - KEPT:
                shutil.rmtree(entry, ignore_errors=True)


def changes(home, scope):
    checkout = Checkout(time.time() + 20)
    asked = home and marked(home, checkout.root)
    directory = review_home(checkout.root)
    review = marked(directory, checkout.root)
    scope = scope or ('review' if review else 'asked')
    if scope == 'review':
        home, mark = directory, review
    else:
        mark = asked if scope == 'asked' else None
    with reading(checkout, home, mark):
        conflicts = {row.partition(b'\t')[2] for row in checkout.git('ls-files', '--unmerged', '-z').split(b'\0')}
        if mark:
            files, left = since(checkout, mark)
        else:
            scope = 'all'
            head = checkout.head()
            staged = checkout.staged(head)
            after, left = checkout.snapshot()
            files = checkout.compare(head, after)
            on_disk = {path for f in files for path in (f['path'], f['old'])}
            for f in staged:
                if f['path'] not in on_disk and f['status'] != 'U':
                    f['staged_only'] = True
                    files.append(f)
            files.sort(key=lambda f: f['path'])
        checkout.texts(files)
    # A line of JSON, then every name and text exactly as it is, located by offset and length.
    body, end = [], 0

    def put(data):
        nonlocal end
        body.append(data)
        end += len(data)
        return [end - len(data), len(data)]
    head = dict(scope=scope, at=mark['at'] if mark else asked and asked['at'], asked=asked and asked['id'], review=review and review['id'],
                left={key: value if key == 'many' else len(value) for key, value in left.items()}, files=[
        dict(status=f['status'], kind=f['kind'], modes=f['modes'], path=put(f['path']), old=f['old'] and put(f['old']),
             oids=[oid[:9] for oid in f['oids']], conflict=f['path'] in conflicts,
             staged_only=f.get('staged_only', False), texts=[put(text) for text in f['texts']] if f['kind'] == 'text' else None) for f in files])
    sys.stdout.buffer.write(json.dumps(head).encode() + b'\n' + b''.join(body))


def main(args):
    home = pair()
    if args[:1] == ['mark'] and home:
        record(home, min(time.time() + WAIT, float(args[1]) if args[1:] else float('inf')))
    elif args == ['count']:
        count(home)
    elif len(args) == 3 and args[0] == 'checkpoint':
        # Limit temporary packs too. Only this explicit helper process and its Git children inherit the cap.
        soft, hard = resource.getrlimit(resource.RLIMIT_FSIZE)
        if soft == resource.RLIM_INFINITY or soft > MAX_REVIEW:
            resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_REVIEW, hard))
        checkpoint(home, args[1], args[2])
    elif args[:1] == ['changes']:
        changes(home, args[1] if args[1:] else None)
    else:
        raise Unavailable()


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))  # so that temporary directories go
    try:
        main(sys.argv[1:])
    except (Unavailable, OSError, ValueError, subprocess.SubprocessError):
        sys.exit('no snapshot of this checkout')
