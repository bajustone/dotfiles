-- nvim --headless -u NONE -i NONE -n -l nvim/tests/notebook_spec.lua
local root = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h') .. '/.config/nvim'
vim.opt.runtimepath:prepend(root)
local notebook = require 'custom.notebook'
local passed, failed = 0, 0
local function test(name, fn)
  local ok, err = pcall(fn)
  if ok then
    passed = passed + 1
    print('ok - ' .. name)
  else
    failed = failed + 1
    print('not ok - ' .. name .. '\n' .. tostring(err))
  end
end
local lines = { '# %%', 'x = 20', 'print(x + 22)', '# %% [markdown]', '# Notes', '# %%', 'print(x)' }

test('cell range excludes markers and adjacent cells', function()
  local first, last = notebook.cell_range(lines, 2)
  assert(first == 2 and last == 3)
  first, last = notebook.cell_range(lines, 1)
  assert(first == 2 and last == 3)
  first, last = notebook.cell_range(lines, 7)
  assert(first == 7 and last == 7)
end)
test('markdown and empty cells are not executable', function()
  assert(notebook.cell_range(lines, 5) == nil)
  assert(notebook.cell_range({ '# %%', '# %%' }, 1) == nil)
end)
test('scripts without markers execute as a single cell', function()
  local first, last = notebook.cell_range({ 'x = 1', 'print(x)' }, 2)
  assert(first == 1 and last == 2)
end)
test('cell navigation uses markers, including from inside a cell', function()
  vim.api.nvim_buf_set_lines(0, 0, -1, false, lines)
  vim.api.nvim_win_set_cursor(0, { 7, 0 })
  notebook.move_cell(-1)
  assert(vim.api.nvim_win_get_cursor(0)[1] == 4)
  notebook.move_cell(1)
  assert(vim.api.nvim_win_get_cursor(0)[1] == 6)
  notebook.move_cell(-1)
  notebook.move_cell(-1)
  assert(vim.api.nvim_win_get_cursor(0)[1] == 1)
end)
test('execution sends only the current code cell to Molten', function()
  local saved = vim.fn.MoltenEvaluateRange
  local captured
  vim.fn.MoltenEvaluateRange = function(first, last)
    captured = { first, last }
  end
  vim.api.nvim_win_set_cursor(0, { 2, 0 })
  local ok, err = pcall(notebook.run_cell)
  vim.fn.MoltenEvaluateRange = saved
  assert(ok, err)
  assert(vim.deep_equal(captured, { 2, 3 }))
end)
test('plugin spec configures inline text and percent notebooks', function()
  local specs = dofile(root .. '/lua/custom/plugins/notebook.lua')
  specs[1].init()
  assert(vim.g.molten_image_provider == 'none' and vim.g.molten_virt_text_output)
  assert(specs[2].opts.style == 'percent' and specs[2].lazy == false)
  for _, key in ipairs(specs[1].keys) do
    assert(key.ft == 'python', 'Notebook mappings must not override other languages')
  end
end)
print(string.format('%d passed, %d failed', passed, failed))
vim.cmd(failed > 0 and 'cquit 1' or 'qa!')
