# Jupyter in Neovim

## Start here

Restart Neovim, then open a Python script or an existing notebook:

```sh
cd ~/dev/mse/ai-ml
nvim lesson.ipynb
```

Existing `.ipynb` files open as Python with `# %%` cell markers.
Save with `:w` to convert back to notebook JSON. A plain `.py` file with
the same markers also works. Use Python scripts to create new notebooks:

```sh
jupytext --to ipynb lesson.py
```

Press **Space j i**, then choose **ai-ml** (or run `:MoltenInit ai-ml`).
This kernel uses the course project's Python environment. Wait for the
kernel-ready message before running code. Initializing a kernel starts
Python, but opening a notebook does not execute its code.

Example script:

```python
# %%
import numpy as np
x = np.arange(5)

# %%
print(x ** 2)

# %% [markdown]
# Notes go here.
```

## Keys (Python buffers only)

| Keys | Action |
| --- | --- |
| Space j i | Initialize / choose a kernel |
| Space j c | Execute the current `# %%` cell |
| Space j l | Execute the current line |
| Visual selection, Space j r | Execute the selection |
| Space j r | Re-execute an existing Molten cell |
| ]j / [j | Next / previous notebook cell |
| Space j o | Open / enter the output window |
| Space j h | Hide the output window |
| Space j p | Open the current plot in an external image viewer |
| Space j x | Interrupt execution |
| Space j q | Detach this buffer / stop its unshared kernel |
| Space j I | Kernel information |

Text results appear below the code. Markdown cells are not executed.
Without cell markers, Space j c executes the whole script.
Use `%matplotlib inline` in the kernel for plots, then Space j p on the
plot cell. Inline terminal images are deliberately disabled for tmux
compatibility.

## Saving outputs

Jupytext saves notebook code and preserves matching existing outputs; new
Molten results are not automatically written to the notebook. To persist
new results, first save with `:w`, then run `:MoltenExportOutput!`.
Run `:MoltenImportOutput` after initializing a kernel to load existing
notebook outputs. These commands apply to notebook buffers, not plain scripts.

## Python environments

Neovim's remote-plugin host is separate from your project environment:
`~/.local/share/nvim/python-host`. It contains pynvim, jupyter-client,
nbformat, Pillow, and a fallback ipykernel. Jupytext is already installed
on your PATH through Homebrew.

To recreate the editor host:

```sh
uv venv --python 3.12 ~/.local/share/nvim/python-host
uv pip install --python ~/.local/share/nvim/python-host/bin/python \
  pynvim jupyter-client nbformat pillow ipykernel
```

Then run `:Lazy install`, `:UpdateRemotePlugins`, and restart Neovim.

For another project, install ipykernel in that project's virtual environment,
then register it:

```sh
.venv/bin/python -m ipykernel install --user --name my-project \
  --display-name "Python (my-project)"
```

Select that kernel with Space j i. Do not install ML libraries in the
editor host. Use `:checkhealth molten` and `:checkhealth provider` to
diagnose missing dependencies.

## Checks

From the dotfiles checkout:

```sh
nvim --headless -u NONE -i NONE -n -l nvim/tests/notebook_spec.lua
nvim --headless -u NONE -i NONE -n -l nvim/tests/notebook_smoke.lua
```
