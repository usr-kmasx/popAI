#!/usr/bin/env bash
set -euo pipefail
if (( $# != 0 )); then
  printf 'Usage: ./uninstall.sh\n' >&2
  exit 2
fi
exec python3 - "${BASH_SOURCE[0]}" <<'PY'
import json
import os
import sys
from pathlib import Path

script = Path(sys.argv[1]).absolute()
root = script.parent.resolve()
if script.is_symlink() or not root.joinpath('install.sh').is_file() or not root.joinpath('backend-bundle.json').is_file():
    sys.exit('Run uninstall.sh from the popAI installation folder.')

server = root / 'server.py'
for process in Path('/proc').iterdir():
    if not process.name.isdecimal() or process.name == str(os.getpid()):
        continue
    try:
        args = (process / 'cmdline').read_bytes().split(b'\0')
        cwd = (process / 'cwd').resolve(strict=True)
        running = any(
            Path(os.fsdecode(arg)).name == server.name and
            (cwd / os.fsdecode(arg)).resolve() == server
            for arg in args[1:] if arg
        )
    except (OSError, ValueError):
        continue
    if running:
        sys.exit('Stop the popAI server before uninstalling.')

protected = set()
managed = {}
for name, roots_key in [('model-library.json', 'roots'), ('model-settings.json', 'model_roots')]:
    path = root / name
    if not path.exists():
        continue
    try:
        data = json.loads(path.read_text())
        if name == 'model-library.json':
            managed = data.get('managed', {})
            if not isinstance(managed, dict):
                raise ValueError('Invalid download registry.')
        locations = [*data.get(roots_key, []), data.get('destination')]
        locations += [data.get(key) for key in ('diffusion', 'encoder', 'vae', 'vision')]
        protected.update((root / location).resolve() for location in locations if location)
    except (OSError, ValueError, TypeError, AttributeError):
        sys.exit(f'Could not read {name}. Uninstall stopped to protect your models.')

prompt = json.loads((root / 'prompt-enhancer.json').read_text())['model']
prompt_dir = (root / 'models/prompt-enhancer')
prompt_files = {prompt['filename'], prompt['filename'] + '.part', prompt['license_filename']}
for name in prompt_files:
    if Path(name).name != name:
        sys.exit('Invalid prompt model manifest. Uninstall stopped.')

def remove(path):
    if path.is_symlink():
        if path.resolve() in protected or path.name.endswith(('.gguf', '.safetensors', '.part')):
            return
        path.unlink()
    elif path.is_dir():
        if path in protected:
            return
        for child in path.iterdir():
            remove(child)
        try:
            path.rmdir()
        except OSError:
            if not any(path.iterdir()):
                raise
    elif path.exists() and path not in protected and not path.name.endswith(('.gguf', '.safetensors', '.gguf.part', '.safetensors.part')):
        path.unlink()

# Downloads may live outside the project. Only remove exact, unchanged records.
eligible = []
for filename, record in managed.items():
    path = Path(filename)
    if (not path.is_absolute() or path.suffix not in {'.gguf', '.safetensors'}
            or not isinstance(record, dict) or str(path.parent) != record.get('directory')
            or path.resolve() != path or path.is_symlink() or not path.is_file()):
        continue
    info = path.stat()
    if (info.st_size, info.st_mtime_ns) != (record.get('size'), record.get('mtime_ns')):
        protected.add(path)
        print(f'Kept modified download: {path}')
        continue
    eligible.append(path)

for path in eligible:
    path.unlink()

for name in (
    'backends', 'tools', 'web', 'native', 'patches', 'prototypes', 'tests',
    'docs', '.github', '__pycache__', 'jobs', 'logs', 'references',
    'install.sh', 'start.sh', 'build.sh', 'README.md', 'LICENSE', '.gitignore',
    'app_config.py', 'catalog.py', 'errors.py', 'hardware.py', 'image_pipeline.py',
    'jobs.py', 'model_catalog.py', 'model_library.py', 'processes.py',
    'prompt_enhancer.py', 'resident.py', 'server.py', 'backend-bundle.json',
    'model-downloads.json', 'model-library.json', 'model-settings.json',
    'prompt-enhancer.json', 'prompt-corrector.txt', 'prompt-enhancer-cinematic.txt',
    'prompt-enhancer-creative.txt', 'prompt-enhancer-detailed.txt',
    'prompt-enhancer-system.txt', 'sources.json',
):
    remove(root / name)

if not (root / 'models').is_symlink() and not prompt_dir.is_symlink() and prompt_dir.is_dir():
    for name in prompt_files:
        path = prompt_dir / name
        if not any(path == location or path.is_relative_to(location) for location in protected if location not in {root, root / 'models'}):
            if not path.is_dir() or path.is_symlink():
                path.unlink(missing_ok=True)
    for directory in (prompt_dir, root / 'models'):
        if not any(directory.iterdir()):
            directory.rmdir()

(root / script.name).unlink()
if not any(root.iterdir()):
    root.rmdir()
print('popAI uninstalled. Imported models and system packages were preserved.')
PY
