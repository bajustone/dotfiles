"""Read-only checkout evidence tests; every Git mutation is in a temp repo."""

import errno
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from source_runtime import MISE_DATA


SCRIPT = Path(__file__).resolve().parents[1] / 'source-first/run'
# Optional frozen pre-port implementation, used for differential validation.
REFERENCE = os.environ.get('SOURCE_EVIDENCE_REFERENCE')
LIMIT = 32 * 1024 * 1024


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='source-evidence-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.repo = self.base / 'checkout'
        self.repo.mkdir()
        self.env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        self.env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1',
                        HOME=str(self.base), XDG_CONFIG_HOME=str(self.base / 'config'),
                        MISE_DATA_DIR=MISE_DATA)
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.name', 'Evidence Test')
        self.git('config', 'user.email', 'evidence@example.invalid')
        self.git('config', 'core.filemode', 'true')

    def git(self, *args, data=None):
        return subprocess.check_output(['git', *args], cwd=self.repo, env=self.env,
                                       input=data, stderr=subprocess.DEVNULL)

    def write(self, name, data):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def commit(self):
        self.git('add', '.')
        self.git('commit', '-qm', 'fixture')

    def evidence(self, cwd=None, unavailable=False, env=None):
        result = subprocess.run([str(SCRIPT), 'evidence'], cwd=cwd or self.repo,
                                env=env or self.env, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=15)
        if REFERENCE:
            reference = subprocess.run([sys.executable, '-B', REFERENCE], cwd=cwd or self.repo,
                                       env=env or self.env, stdout=subprocess.PIPE,
                                       stderr=subprocess.PIPE, timeout=15)
            self.assertEqual((result.returncode, result.stdout, result.stderr),
                             (reference.returncode, reference.stdout, reference.stderr))
        if unavailable:
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, b'')
            self.assertEqual(result.stderr, b'checkout evidence unavailable\n')
            return None
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, b'')
        self.assertRegex(result.stdout, rb'^[0-9a-f]{64}\n$')
        return result.stdout

    def test_unborn_staged_and_first_commit(self):
        empty = self.evidence()
        self.assertEqual(empty, self.evidence())
        self.write('new', b'new\n')
        untracked = self.evidence()
        self.git('add', 'new')
        staged = self.evidence()
        self.git('commit', '-qm', 'first')
        committed = self.evidence()
        self.assertEqual(len({empty, untracked, staged, committed}), 4)

    def test_same_xy_same_size_restored_mtime_worktree_edits(self):
        path = self.write('tracked', b'aaaa\n')
        self.commit()
        clean = self.evidence()
        self.write('tracked', b'bbbb\n')
        xy = self.git('status', '--porcelain=v1')[:2]
        first = self.evidence()
        before = path.stat()
        self.write('tracked', b'cccc\n')
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        self.assertEqual(xy, self.git('status', '--porcelain=v1')[:2])
        second = self.evidence()
        self.assertEqual(len({clean, first, second}), 3)
        self.assertEqual(second, self.evidence())

    def test_staged_and_working_bytes_are_independent(self):
        self.write('tracked', b'aaaa\n')
        self.commit()
        self.write('tracked', b'bbbb\n')
        working = self.evidence()
        self.git('add', 'tracked')
        staged = self.evidence()
        self.write('tracked', b'cccc\n')
        both = self.evidence()
        xy = self.git('status', '--porcelain=v1')[:2]
        self.write('tracked', b'dddd\n')
        self.git('add', 'tracked')
        self.write('tracked', b'cccc\n')
        self.assertEqual(xy, self.git('status', '--porcelain=v1')[:2])
        changed_stage = self.evidence()
        self.assertEqual(len({working, staged, both, changed_stage}), 4)

    def test_untracked_bytes_names_modes_and_ignore(self):
        self.write('.gitignore', b'ignored*\n')
        self.write('tracked', b'base')
        self.commit()
        baseline = self.evidence()
        self.write('ignored-secret', b'not evidence')
        self.assertEqual(baseline, self.evidence())
        path = self.write('new\tfile\n', b'abcd')
        first = self.evidence()
        before = path.stat()
        path.write_bytes(b'efgh')
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        second = self.evidence()
        path.chmod(0o755)
        mode = self.evidence()
        path.rename(self.repo / 'renamed')
        renamed = self.evidence()
        self.assertEqual(len({baseline, first, second, mode, renamed}), 5)

    def test_tracked_names_modes_and_deletion(self):
        path = self.write('tracked', b'base')
        self.commit()
        baseline = self.evidence()
        path.chmod(0o600)
        permissions = self.evidence()
        path.chmod(0o755)
        executable = self.evidence()
        path.rename(self.repo / 'renamed')
        renamed = self.evidence()
        (self.repo / 'renamed').unlink()
        deleted = self.evidence()
        self.assertEqual(len({baseline, permissions, executable, renamed, deleted}), 5)

    def test_symlink_targets_not_external_contents(self):
        outside = self.base / 'outside-secret'
        outside.write_bytes(b'never read this')
        link = self.repo / 'link'
        link.symlink_to(outside)
        untracked = self.evidence()
        outside.write_bytes(b'external changed')
        self.assertEqual(untracked, self.evidence())
        self.commit()
        tracked = self.evidence()
        outside.unlink()
        self.assertEqual(tracked, self.evidence())
        link.unlink()
        link.symlink_to(self.base / 'different-target')
        self.assertNotEqual(tracked, self.evidence())

    def test_symlink_directory_and_special_files_fail_closed(self):
        self.write('directory/file', b'base')
        self.commit()
        (self.repo / 'directory/file').unlink()
        (self.repo / 'directory').rmdir()
        (self.base / 'outside').mkdir()
        (self.base / 'outside/file').write_bytes(b'secret')
        (self.repo / 'directory').symlink_to(self.base / 'outside', target_is_directory=True)
        self.evidence(unavailable=True)
        (self.repo / 'directory').unlink()
        os.mkfifo(self.repo / 'fifo')
        self.evidence(unavailable=True)

    def test_canonical_root_head_and_linked_checkout(self):
        self.write('tracked', b'base')
        self.write('.gitignore', b'ignored*\n')
        self.commit()
        self.write('ignored-secret', b'not evidence')
        self.write('subdirectory/ignored-secret', b'not evidence either')
        baseline = self.evidence()
        self.assertEqual(baseline, self.evidence(cwd=self.repo / 'subdirectory'))
        alias = self.base / 'alias'
        alias.symlink_to(self.repo, target_is_directory=True)
        self.assertEqual(baseline, self.evidence(cwd=alias))
        linked = self.base / 'linked'
        self.git('worktree', 'add', '--detach', str(linked), 'HEAD')
        self.assertNotEqual(baseline, self.evidence(cwd=linked))
        self.git('commit', '--allow-empty', '-qm', 'new head')
        self.assertNotEqual(baseline, self.evidence())

    def test_no_git_metadata_writes_or_external_helpers(self):
        self.write('tracked', b'base')
        self.commit()
        marker = self.base / 'helper-ran'
        helper = 'touch ' + str(marker)
        self.git('config', 'core.fsmonitor', helper)
        self.git('config', 'diff.external', helper)
        self.git('config', 'diff.evidence.textconv', helper)
        self.git('config', 'filter.evidence.clean', helper)
        self.write('.gitattributes', b'* diff=evidence filter=evidence\n')
        self.write('tracked', b'edit')

        def metadata():
            return {str(p.relative_to(self.repo)): (p.read_bytes(), p.stat().st_mtime_ns)
                    for p in (self.repo / '.git').rglob('*') if p.is_file()}

        before = metadata()
        self.evidence()
        self.assertEqual(before, metadata())
        self.assertFalse(marker.exists())

    def test_oversized_untracked_working_staged_and_combined(self):
        self.write('tracked', b'base')
        self.commit()
        large = self.repo / 'large'
        with large.open('wb') as stream:
            stream.truncate(LIMIT + 1)
        self.evidence(unavailable=True)
        self.git('add', 'large')
        self.evidence(unavailable=True)
        self.git('reset', '-q', 'HEAD', '--', 'large')
        large.unlink()
        with (self.repo / 'tracked').open('wb') as stream:
            stream.truncate(LIMIT + 1)
        self.evidence(unavailable=True)
        self.write('tracked', b'base')
        with large.open('wb') as stream:
            stream.truncate(12 * 1024 * 1024)
        self.git('add', 'large')
        with large.open('r+b') as stream:
            stream.write(b'x')
        with (self.repo / 'untracked').open('wb') as stream:
            stream.truncate(12 * 1024 * 1024)
        self.evidence(unavailable=True)

    def test_exact_payload_limit_is_available(self):
        with (self.repo / 'large').open('wb') as stream:
            stream.truncate(LIMIT)
        self.evidence()
        self.git('add', 'large')
        self.evidence()

    def test_ignored_special_files_and_nested_checkout(self):
        self.write('.gitignore', b'ignored/\nfifo\n')
        self.write('tracked', b'base')
        self.commit()
        baseline = self.evidence()
        os.mkfifo(self.repo / 'fifo')
        ignored = self.repo / 'ignored'
        ignored.mkdir()
        self.git('init', '-q', str(ignored))
        self.assertEqual(baseline, self.evidence())
        self.git('init', '-q', str(self.repo / 'nested'))
        self.evidence(unavailable=True)

    def test_git_environment_cannot_redirect_checkout(self):
        self.write('tracked', b'base')
        self.commit()
        baseline = self.evidence()
        env = dict(self.env, GIT_DIR=str(self.base / 'missing-git-dir'),
                   GIT_WORK_TREE=str(self.base), GIT_INDEX_FILE=str(self.base / 'wrong-index'))
        self.assertEqual(baseline, self.evidence(env=env))

    def test_large_clean_tracked_file_is_not_changed_payload(self):
        with (self.repo / 'large').open('wb') as stream:
            stream.truncate(LIMIT + 1)
        self.commit()
        self.evidence()

    def test_conflict_sparse_assume_unchanged_submodule_partial_fail_closed(self):
        self.write('tracked', b'base')
        self.commit()
        for flag in ('--skip-worktree', '--assume-unchanged'):
            self.git('update-index', flag, 'tracked')
            self.evidence(unavailable=True)
            self.git('update-index', '--no-' + flag[2:], 'tracked')
        self.git('config', 'remote.origin.promisor', 'true')
        self.evidence(unavailable=True)
        self.git('config', '--unset', 'remote.origin.promisor')
        self.git('config', 'core.sparseCheckout', 'true')
        self.evidence(unavailable=True)
        self.git('config', '--unset', 'core.sparseCheckout')
        commit = self.git('rev-parse', 'HEAD').strip().decode()
        self.git('update-index', '--add', '--cacheinfo', '160000,' + commit + ',module')
        self.evidence(unavailable=True)
        self.git('update-index', '--force-remove', 'module')
        oid = self.git('rev-parse', 'HEAD:tracked').strip()
        self.git('update-index', '--index-info', data=(b'0 ' + b'0' * 40 + b'\ttracked\n'
                 + b'100644 ' + oid + b' 1\ttracked\n'
                 + b'100644 ' + oid + b' 2\ttracked\n'
                 + b'100644 ' + oid + b' 3\ttracked\n'))
        self.evidence(unavailable=True)

    def test_known_digest_fields(self):
        name = 'raw-\u00e9\t\n'
        path = self.write(name, b'raw bytes\x00\xff\n')
        path.chmod(0o640)
        self.commit()
        digest = hashlib.sha256()
        fields = [b'source-first-evidence-v1', os.fsencode(self.repo.resolve()),
                  self.git('rev-parse', 'HEAD').strip(),
                  self.git('ls-files', '--stage', '-v', '-z', '--full-name'),
                  b'tracked', os.fsencode(name), b'100644', b'416',
                  hashlib.sha256(path.read_bytes()).digest()]
        for field in fields:
            digest.update(len(field).to_bytes(8, 'big'))
            digest.update(field)
        self.assertEqual(self.evidence(), digest.hexdigest().encode() + b'\n')

    def test_raw_non_utf8_names(self):
        try:
            self.write(os.fsdecode(b'tracked-\xff'), b'raw bytes')
        except OSError as error:
            if error.errno == errno.EILSEQ:
                self.skipTest('filesystem rejects non-UTF-8 names')
            raise
        self.commit()
        self.write(os.fsdecode(b'untracked-\xfe'), b'more raw bytes')
        self.evidence()

    def test_sha256_checkout(self):
        other = self.base / 'sha256'
        self.git('init', '-q', '-b', 'main', '--object-format=sha256', str(other))
        self.repo = other
        self.git('config', 'user.name', 'Evidence Test')
        self.git('config', 'user.email', 'evidence@example.invalid')
        self.evidence()
        self.write('tracked', b'base')
        self.commit()
        baseline = self.evidence()
        self.write('tracked', b'edit')
        self.assertNotEqual(baseline, self.evidence())
        self.git('add', 'tracked')
        self.evidence()

    def test_non_utf8_checkout_root(self):
        renamed = self.base / os.fsdecode(b'checkout-\xff')
        try:
            self.repo.rename(renamed)
        except OSError as error:
            if error.errno == errno.EILSEQ:
                self.skipTest('filesystem rejects non-UTF-8 names')
            raise
        self.repo = renamed
        self.evidence()
        self.write('tracked', b'base')
        self.commit()
        self.evidence()

    def test_unicode_unborn_branch(self):
        self.git('symbolic-ref', 'HEAD', 'refs/heads/branch-\u00a0')
        self.evidence()
        self.write('tracked', b'base')
        self.commit()
        self.evidence()

    def test_deleted_parent_and_deep_symlink_ancestors(self):
        self.write('one/two/three/file', b'base')
        self.commit()
        (self.repo / 'one/two/three/file').unlink()
        (self.repo / 'one/two/three').rmdir()
        self.evidence()
        outside = self.base / 'outside'
        outside.mkdir()
        (outside / 'file').write_bytes(b'never read this')
        (self.repo / 'one/two/three').symlink_to(outside, target_is_directory=True)
        self.evidence(unavailable=True)

    def test_tracked_fifo_and_directory_replacements_fail_without_blocking(self):
        path = self.write('tracked', b'base')
        self.commit()
        path.unlink()
        os.mkfifo(path)
        self.evidence(unavailable=True)
        path.unlink()
        path.mkdir()
        self.evidence(unavailable=True)

    def test_filtered_clean_bytes_and_permissions_remain_raw_evidence(self):
        self.write('.gitattributes', b'tracked text eol=crlf\n')
        path = self.write('tracked', b'line\r\n')
        self.commit()
        baseline = self.evidence()
        self.assertEqual(self.git('status', '--porcelain=v1'), b'')
        path.write_bytes(b'line\n')
        self.assertNotEqual(baseline, self.evidence())

    def test_final_object_swap_fails_without_reading_or_blocking(self):
        module = SCRIPT.parent / 'core/evidence-posix.ts'
        bun = Path(MISE_DATA) / 'installs/bun/1.4.2/bin/bun'
        outside = self.base / 'outside'
        outside.write_bytes(b'never read this')
        for replacement in ('symlink', 'fifo'):
            with self.subTest(replacement=replacement):
                self.write('tracked', b'base')
                path = self.repo / 'replacement'
                if replacement == 'symlink':
                    path.symlink_to(outside)
                else:
                    os.mkfifo(path)
                # Swap after no-follow stat but before open. In particular,
                # opening a FIFO must not wait for a writer before fstat.
                code = '''
                    import { closeSync, realpathSync, renameSync } from 'node:fs';
                    const { openRoot, statAt, readAt } = await import(process.argv[1]);
                    const root = openRoot(Buffer.from(realpathSync('.')));
                    const name = Buffer.from('tracked');
                    const before = statAt(root, name);
                    if (!before) throw new Error('missing fixture');
                    renameSync('replacement', 'tracked');
                    let read = 0;
                    try {
                        readAt(root, name, before, chunk => { read += chunk.length; });
                        process.exitCode = 2;
                    } catch {
                        if (read) throw new Error('read replacement bytes');
                        console.log('blocked');
                    } finally { closeSync(root); }
                '''
                result = subprocess.run([str(bun), '--no-install', '--no-env-file',
                                         '-e', code, str(module)], cwd=self.repo,
                                        env=self.env, stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, timeout=5)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, b'blocked\n')
                self.assertEqual(result.stderr, b'')
                (self.repo / 'tracked').unlink()

    def test_cli_rejects_arguments(self):
        result = subprocess.run([str(SCRIPT), 'evidence', 'unexpected'], cwd=self.repo,
                                env=self.env, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=15)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b'')
        self.assertEqual(result.stderr, b'checkout evidence unavailable\n')

    def test_not_a_checkout_and_missing_staged_object_fail_closed(self):
        self.evidence(cwd=self.base, unavailable=True)
        self.write('tracked', b'base')
        self.commit()
        self.git('update-index', '--cacheinfo', '100644,' + '1' * 40 + ',tracked')
        self.evidence(unavailable=True)


if __name__ == '__main__':
    unittest.main()
