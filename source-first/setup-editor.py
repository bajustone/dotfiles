#!/usr/bin/env python3
"""Build a private Neovim runtime from pinned local Git objects, without fetching."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


LOCK = Path(__file__).resolve().parent / 'nvim/editor-lock.json'
DATA = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
# Development files. Everything else is kept, since plugins read odd root files.
SKIP = {'.github', '.vim', 'Examples', 'assets', 'contrib', 'docker', 'docs', 'media', 'parser', 'parser-info',
        'scripts', 'spec', 'src', 'test', 'tests'}
# Compiled or downloaded next to the checkout, so not in Git. Optional: each
# plugin works, or reports what is missing, without its file.
BUILT = {
    'telescope-fzf-native.nvim': ['build/libfzf.so'],
    'LuaSnip': ['deps/luasnip-jsregexp.so', 'lua/luasnip-jsregexp.lua'],
    'markdown-preview.nvim': ['app/node_modules'],
}


def finish(stage, dest):
    """Generate help tags and the Python plugin manifest inside the staged runtime."""
    manifest = stage / 'rplugin.vim'
    python = DATA / 'nvim/python-host/bin/python'
    lines = ['set nomore', f'let g:python3_host_prog = {str(python)!r}']
    lines += [f'helptags {doc}' for doc in sorted(stage.glob('*/doc'))]
    if python.is_file() and (stage / 'molten-nvim').is_dir():
        lines += [f'set runtimepath+={stage / "molten-nvim"}', 'runtime plugin/rplugin.vim',
                  # --clean leaves a placeholder here instead of a path.
                  f'let g:loaded_remote_plugins = {str(manifest)!r}', 'UpdateRemotePlugins']
    script = stage / 'finish.vim'
    script.write_text('\n'.join(lines) + '\n')
    result = subprocess.run(['nvim', '--clean', '--headless', '-S', script, '+qa!'],
                            text=True, capture_output=True, timeout=60)
    script.unlink()
    if result.returncode:
        raise SystemExit('Could not prepare the runtime:\n' + result.stderr)
    if manifest.is_file():
        manifest.write_text(manifest.read_text().replace(str(stage), str(dest)))
    else:
        print('Skipping notebooks:', result.stderr.strip() or f'no Python host at {python}')


def install(cache):
    pins = json.loads(LOCK.read_text())
    parent = DATA / 'nvim-source-first'
    dest = parent / ('runtime-' + hashlib.sha256(LOCK.read_bytes()).hexdigest()[:12])
    if dest.exists():
        if not (dest / 'manifest.json').is_file():
            raise SystemExit(f'Incomplete runtime: {dest}. Inspect it before reinstalling.')
        print(f'Already installed: {dest}')
        return
    parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    env['GIT_NO_LAZY_FETCH'] = '1'
    with tempfile.TemporaryDirectory(dir=parent) as tmp:
        stage = Path(tmp) / 'runtime'
        for name, commit in pins.items():
            repo = cache / name
            if not (repo / '.git').exists():
                raise SystemExit(f'Missing local plugin checkout: {repo}')
            target = stage / name
            target.mkdir(parents=True)
            top = subprocess.check_output(['git', '-C', repo, 'ls-tree', '--name-only', '-z', commit],
                                          env=env, text=True).rstrip('\0').split('\0')
            paths = [p for p in top if p not in SKIP]
            archive = subprocess.check_output(
                ['git', '-C', repo, 'archive', '--format=tar', commit, '--', *paths], env=env)
            subprocess.run(['tar', '-xf', '-', '-C', target], input=archive, check=True)
            for path in BUILT.get(name, []):
                if (repo / path).is_dir():
                    shutil.copytree(repo / path, target / path, symlinks=True)
                elif (repo / path).is_file():
                    (target / path).parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy(repo / path, target / path)
                else:
                    print(f'Skipping unbuilt {name}: {path}')

        src = cache / 'nvim-treesitter'
        dest_ts = stage / 'nvim-treesitter'
        (dest_ts / 'parser').mkdir()
        lock = json.loads((dest_ts / 'lockfile.json').read_text())
        parsers = {}
        for lib in sorted((src / 'parser').glob('*.so')):
            rev = src / 'parser-info' / (lib.stem + '.revision')
            if not rev.is_file() or rev.read_text().strip() != lock.get(lib.stem, {}).get('revision'):
                print(f'Skipping unpinned parser: {lib.stem}')
                continue
            artifact = dest_ts / 'parser' / lib.name
            shutil.copy(lib, artifact)
            parsers[lib.stem] = hashlib.sha256(artifact.read_bytes()).hexdigest()
        if not parsers:
            raise SystemExit(f'No matching compiled parsers under {src}/parser')
        finish(stage, dest)
        manifest = {'plugins': pins, 'parser_sha256': parsers}
        (stage / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
        stage.rename(dest)
        print(f'Installed {len(pins)} pinned packages and {len(parsers)} parsers: {dest}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, default=DATA / 'nvim/lazy', help='Trusted local Lazy checkout directory')
    install(parser.parse_args().cache)
