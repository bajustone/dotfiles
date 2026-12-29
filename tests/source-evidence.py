"""Read-only checkout evidence tests; every Git mutation is in a temp repo."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / 'source-first/evidence.py'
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
                        HOME=str(self.base), XDG_CONFIG_HOME=str(self.base / 'config'))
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
        result = subprocess.run([sys.executable, '-B', str(SCRIPT)], cwd=cwd or self.repo,
                                env=env or self.env, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=15)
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
        self.commit()
        baseline = self.evidence()
        (self.repo / 'subdirectory').mkdir()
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

    def test_not_a_checkout_and_missing_staged_object_fail_closed(self):
        self.evidence(cwd=self.base, unavailable=True)
        self.write('tracked', b'base')
        self.commit()
        self.git('update-index', '--cacheinfo', '100644,' + '1' * 40 + ',tracked')
        self.evidence(unavailable=True)


if __name__ == '__main__':
    unittest.main()
