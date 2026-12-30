"""Source First checkout identity, discovery and managed Git worktrees."""

import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

import picker


def identity(path):
    label = re.sub('[^a-zA-Z0-9_-]+', '-', path.name).strip('-')[:28] or 'project'
    return label + '-' + hashlib.sha256(os.fsencode(path)).hexdigest()[:12]


def git_at(path, env, *args):
    return subprocess.run(['git', '-C', path, *args], env=env, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def registrations(root, env):
    result = git_at(root, env, 'worktree', 'list', '--porcelain', '-z')
    result.check_returncode()
    return {Path(field[9:]).resolve() for field in result.stdout.split('\0')
            if field.startswith('worktree ')}


def resolve(directory, task, store, env):
    path = directory.expanduser().resolve(strict=True)
    if not path.is_dir():
        sys.exit(f'source-first: not a directory: {path}')
    result = git_at(path, env, 'rev-parse', '--show-toplevel')
    if result.returncode == 0:
        path = Path(result.stdout.rstrip('\n')).resolve(strict=True)
    # Managed task checkouts belong to their originating session. Unrelated
    # linked worktrees remain independently addressable projects.
    if path.is_relative_to(store):
        if path.parent.parent != store or result.returncode:
            sys.exit('source-first: not a registered task checkout')
        owner = path.parent.name
        if task is None:
            task = path.name
        matches = [p for p in registrations(path, env) if identity(p) == owner]
        if len(matches) != 1 or not matches[0].is_dir():
            sys.exit('source-first: cannot identify the original checkout')
        path = matches[0]
    if any(c in str(path) for c in '\n\r\t') or str(path).endswith(';'):
        sys.exit('source-first: unsupported characters in checkout path')
    if task is not None and not re.fullmatch('[a-z][a-z0-9_-]{0,31}', task):
        sys.exit('source-first: use 1–32 lowercase letters, digits, - or _, starting with a letter')
    return path, task


def checkout(root, task, store, env, *, create):
    if task == 'main':
        return root
    name = identity(root)
    branch = f'sf/{name[-12:]}/{task}'
    path = store / name / task
    if path.resolve() != path or path.is_relative_to(root):
        sys.exit('source-first: refusing a redirected or nested task directory')
    if path.exists():
        if (not path.is_dir() or not (path / '.git').is_file()
                or path not in registrations(root, env) or root not in registrations(path, env)):
            sys.exit(f'source-first: not a registered worktree: {path}')
        head = git_at(path, env, 'symbolic-ref', '--quiet', 'HEAD')
        if head.stdout.strip() != 'refs/heads/' + branch:
            sys.exit(f'source-first: expected {branch} at {path}; inspect before resuming')
        return path
    if not create:
        sys.exit(f'source-first: missing worktree for live task {task}')
    base = git_at(root, env, 'rev-parse', '--verify', 'HEAD^{commit}')
    if base.returncode:
        sys.exit('source-first: a new task needs a Git checkout with a commit')
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # No -B, --force, reset or implicit cleanup. A collision must fail closed.
    subprocess.run(['git', '-C', root, 'worktree', 'add', '-b', branch, path,
                    base.stdout.strip()], stdout=sys.stderr, check=True, env=env)
    # A checkout hook can change the branch. Verify it before launching either pane.
    return checkout(root, task, store, env, create=False)


def pick_project(active, store, env, agents=(), *, sessions=False, at=0):
    roots = dict.fromkeys(active, 'open')
    if not sessions and shutil.which('zoxide'):
        result = subprocess.run(['zoxide', 'query', '-l'], env=env, text=True,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        for line in result.stdout.splitlines():
            if not line.startswith('/'):
                continue
            path = Path(line).resolve()
            if not path.is_dir() or path.is_relative_to(store):
                continue
            # Deduplicate nested visits without running Git for every entry.
            for parent in (path, *path.parents):
                if (parent / '.git').exists():
                    roots.setdefault(parent, 'git')
                    break
    if not roots:
        sys.exit('source-first: no open sessions; open a project first' if sessions else
                 'source-first: no open or recent projects; supply a directory instead')
    selected, close = picker.choose(roots, agents, env, sessions=sessions, at=at)
    if not selected.is_dir() or (roots[selected] == 'git' and not (selected / '.git').exists()):
        sys.exit('source-first: stale project selection')
    return selected, close
