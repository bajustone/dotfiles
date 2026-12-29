"""Explicit, read-only checkout evidence. Stdout is a digest, never source text.

Hash raw worktree bytes, not filtered diffs or Git's stat cache. This scans even
clean tracked files; it is not an atomic snapshot of concurrent writers. The
32 MiB limit sums staged blobs and differing raw worktree/untracked payloads;
clean filtered/CRLF files can therefore count as differing raw payloads.
"""

import hashlib
import os
import re
import stat
import subprocess
import sys


LIMIT = 32 * 1024 * 1024


class Unavailable(Exception):
    pass


class Checkout:
    def __init__(self):
        self.env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        self.env.update(GIT_OPTIONAL_LOCKS='0', GIT_NO_LAZY_FETCH='1',
                        GIT_TERMINAL_PROMPT='0')
        self.root = None
        if self.git('rev-parse', '--is-inside-work-tree') != b'true\n':
            raise Unavailable()
        self.root = os.path.realpath(os.fsdecode(self.git('rev-parse', '--show-toplevel')[:-1]))
        settings = self.git('config', '--get-regexp',
                            r'^(extensions\.partialclone|remote\..*\.promisor|core\.sparsecheckout|index\.sparse)$',
                            missing=True)
        if any(line.rsplit(b' ', 1)[-1].lower() not in (b'false', b'0')
               for line in settings.splitlines()):
            raise Unavailable()
        self.algorithm = self.git('rev-parse', '--show-object-format').strip().decode('ascii')
        if self.algorithm not in ('sha1', 'sha256'):
            raise Unavailable()
        self.used = 0
        self.digest = hashlib.sha256()

    def git(self, *args, missing=False, data=None):
        result = subprocess.run(
            ['git', '--no-optional-locks', '--no-replace-objects',
             '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
             *args], cwd=self.root, env=self.env, input=data,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30)
        if result.returncode and not (missing and result.returncode == 1):
            raise Unavailable()
        return result.stdout

    def head(self):
        oid = self.git('rev-parse', '--verify', '--quiet', 'HEAD', missing=True).strip()
        if oid:
            if (not re.fullmatch(b'[0-9a-f]{' + str(hashlib.new(self.algorithm).digest_size * 2).encode() + b'}', oid)
                    or self.git('cat-file', '-t', oid.decode()) != b'commit\n'):
                raise Unavailable()
            return oid
        ref = self.git('symbolic-ref', '--quiet', 'HEAD').strip()
        if not ref.startswith(b'refs/heads/') or self.git(
                'rev-parse', '--verify', '--quiet', ref.decode(), missing=True):
            raise Unavailable()
        return b'unborn:' + ref

    def add(self, *fields):
        for field in fields:
            self.digest.update(len(field).to_bytes(8, 'big'))
            self.digest.update(field)

    def charge(self, size):
        self.used += size
        if self.used > LIMIT:
            raise Unavailable()

    @staticmethod
    def directory(root_fd, parts):
        current = os.dup(root_fd)
        try:
            for part in parts:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current)
                os.close(current)
                current = child
            return current
        except BaseException:
            os.close(current)
            raise

    def listing(self):
        index = self.git('ls-files', '--stage', '-v', '-z', '--full-name')
        tracked = {entry.partition(b'\t')[2] for entry in index.split(b'\0')[:-1]}
        pending, untracked = [b''], []
        root_fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            while pending:
                candidates = {}
                for directory in pending:
                    fd = self.directory(root_fd, directory.split(b'/') if directory else [])
                    try:
                        with os.scandir(fd) as children:
                            for child in children:
                                name = os.fsencode(child.name)
                                if name == b'.git':
                                    if directory:
                                        raise Unavailable()
                                    continue
                                path = directory + b'/' + name if directory else name
                                mode = child.stat(follow_symlinks=False).st_mode
                                if path not in tracked:
                                    candidates[path + (b'/' if stat.S_ISDIR(mode) else b'')] = mode
                    finally:
                        os.close(fd)
                ignored = set(self.git('check-ignore', '--no-index', '-z', '--stdin',
                                       data=b'\0'.join(candidates) + b'\0',
                                       missing=True).split(b'\0')) if candidates else set()
                pending = []
                for path, mode in candidates.items():
                    if path in ignored:
                        continue
                    if stat.S_ISDIR(mode):
                        pending.append(path[:-1])
                    elif stat.S_ISREG(mode) or stat.S_ISLNK(mode):
                        untracked.append(path)
                    else:
                        raise Unavailable()
        finally:
            os.close(root_fd)
        return index, b''.join(path + b'\0' for path in sorted(untracked))

    def staged_size(self, head):
        args = ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames',
                '--no-ext-diff', '--no-textconv', '-z']
        if not head.startswith(b'unborn:'):
            args.append(head.decode())
        rows = self.git(*args, '--').split(b'\0')[:-1]
        if len(rows) % 2:
            raise Unavailable()
        oids = []
        for record in rows[::2]:
            fields = record.split()
            if len(fields) != 5 or fields[-1] not in (b'A', b'D', b'M', b'T'):
                raise Unavailable()
            if fields[1] != b'000000':
                if fields[1] not in (b'100644', b'100755', b'120000'):
                    raise Unavailable()
                oids.append(fields[3])
        if oids:
            rows = self.git('cat-file', '--batch-check', data=b'\n'.join(oids) + b'\n').splitlines()
            if len(rows) != len(oids):
                raise Unavailable()
            for oid, row in zip(oids, rows):
                fields = row.split()
                if len(fields) != 3 or fields[:2] != [oid, b'blob']:
                    raise Unavailable()
                self.charge(int(fields[2]))

    def file(self, root_fd, path, untracked=False):
        parts = path.split(b'/')
        if any(p in (b'', b'.', b'..') or p.lower() == b'.git' for p in parts):
            raise Unavailable()
        parent = None
        try:
            parent = self.directory(root_fd, parts[:-1])
            name = parts[-1]
            before = os.stat(name, dir_fd=parent, follow_symlinks=False)
            if untracked and before.st_size > LIMIT - self.used:
                raise Unavailable()
            content = hashlib.sha256()
            blob = hashlib.new(self.algorithm)
            blob.update(b'blob ' + str(before.st_size).encode() + b'\0')
            if stat.S_ISLNK(before.st_mode):
                target = os.readlink(name, dir_fd=parent)
                content.update(target)
                blob.update(target)
                mode = b'120000'
            elif stat.S_ISREG(before.st_mode):
                fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
                with os.fdopen(fd, 'rb') as stream:
                    if self.signature(before) != self.signature(os.fstat(stream.fileno())):
                        raise Unavailable()
                    while True:
                        chunk = stream.read(1024 * 1024)
                        if not chunk:
                            break
                        content.update(chunk)
                        blob.update(chunk)
                    if self.signature(before) != self.signature(os.fstat(stream.fileno())):
                        raise Unavailable()
                mode = b'100755' if before.st_mode & 0o111 else b'100644'
            else:
                raise Unavailable()
            if self.signature(before) != self.signature(os.stat(name, dir_fd=parent, follow_symlinks=False)):
                raise Unavailable()
            return mode, blob.hexdigest().encode(), content.digest(), before.st_size, str(stat.S_IMODE(before.st_mode)).encode()
        except FileNotFoundError:
            return b'missing', b'', b'', 0, b''
        finally:
            if parent is not None:
                os.close(parent)

    @staticmethod
    def signature(info):
        return (info.st_dev, info.st_ino, info.st_mode, info.st_size,
                info.st_mtime_ns, info.st_ctime_ns)

    def evidence(self):
        head = self.head()
        index, untracked = self.listing()
        entries = {}
        for entry in index.split(b'\0')[:-1]:
            metadata, path = entry.split(b'\t', 1)
            flag, mode, oid, stage = metadata.split()
            if flag != b'H' or stage != b'0' or mode not in (b'100644', b'100755', b'120000'):
                raise Unavailable()
            entries[path] = (mode, oid)
        self.staged_size(head)
        self.add(b'source-first-evidence-v1', os.fsencode(self.root), head, index)
        root_fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            for path in sorted(set(entries) | set(untracked.split(b'\0')[:-1])):
                mode, oid, content, size, permissions = self.file(root_fd, path, untracked=path not in entries)
                if path not in entries or (mode != b'missing' and (mode, oid) != entries[path]):
                    self.charge(size)
                if path not in entries and mode == b'missing':
                    raise Unavailable()
                self.add(b'tracked' if path in entries else b'untracked', path, mode, permissions, content)
        finally:
            os.close(root_fd)
        if head != self.head() or (index, untracked) != self.listing():
            raise Unavailable()
        return self.digest.hexdigest()


if __name__ == '__main__':
    try:
        if os.name != 'posix' or len(sys.argv) != 1:
            raise Unavailable()
        print(Checkout().evidence())
    except (Unavailable, OSError, ValueError, subprocess.SubprocessError):
        sys.exit('checkout evidence unavailable')
