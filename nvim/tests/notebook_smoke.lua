-- Real notebook conversion, kernel execution, and output persistence.
-- nvim --headless -u NONE -i NONE -n -l nvim/tests/notebook_smoke.lua
-- Uses installed plugins and the registered ai-ml kernel; edits only temp files.
local root = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h') .. '/.config/nvim'
local data = vim.fn.stdpath 'data'
vim.opt.runtimepath:prepend(root)
vim.opt.runtimepath:append(data .. '/lazy/molten-nvim')
vim.opt.runtimepath:append(data .. '/lazy/jupytext.nvim')
vim.opt.runtimepath:append(data .. '/lazy/nvim-treesitter')
vim.g.python3_host_prog = data .. '/python-host/bin/python'
local specs = dofile(root .. '/lua/custom/plugins/notebook.lua')
specs[1].init()
vim.cmd 'runtime plugin/rplugin.vim'
vim.cmd 'filetype plugin on'
require('jupytext').setup(specs[2].opts)

local project = vim.fn.tempname() .. '-notebook-smoke'
vim.fn.mkdir(project, 'p')
local path = project .. '/smoke.ipynb'
vim.fn.writefile({
  vim.json.encode {
    nbformat = 4,
    nbformat_minor = 5,
    metadata = {
      kernelspec = { name = 'ai-ml', display_name = 'Python (ai-ml)', language = 'python' },
      language_info = { name = 'python', file_extension = '.py' },
    },
    cells = {
      { id = 'notes', cell_type = 'markdown', metadata = vim.empty_dict(), source = { 'Smoke test' } },
      {
        id = 'code',
        cell_type = 'code',
        metadata = vim.empty_dict(),
        source = { 'print(6 * 7)' },
        execution_count = vim.NIL,
        outputs = {},
      },
    },
  },
}, path)
local passed = 0
local function pass(message)
  passed = passed + 1
  print('ok - ' .. message)
end
local ok, err = pcall(function()
  vim.cmd.edit(vim.fn.fnameescape(path))
  assert(vim.bo.filetype == 'python', 'Notebook must open as Python, not JSON')
  local lines = vim.api.nvim_buf_get_lines(0, 0, -1, false)
  local code_row
  for i, line in ipairs(lines) do
    if line == 'print(6 * 7)' then
      code_row = i
    end
  end
  assert(code_row and table.concat(lines, '\n'):find '# %%%%', 'Missing percent cells')
  pass 'ipynb opens as Python percent cells'

  vim.api.nvim_buf_set_lines(0, code_row - 1, code_row, false, { 'print(21 * 2)' })
  vim.cmd 'write'
  local saved = vim.json.decode(table.concat(vim.fn.readfile(path), '\n'))
  assert(table.concat(saved.cells[2].source):find '21 %* 2')
  pass 'saving Python writes valid notebook JSON'

  assert(vim.tbl_contains(vim.fn.MoltenAvailableKernels(), 'ai-ml'))
  local ready = false
  vim.api.nvim_create_autocmd('User', {
    pattern = 'MoltenKernelReady',
    once = true,
    callback = function()
      ready = true
    end,
  })
  vim.cmd 'MoltenInit ai-ml'
  assert(
    vim.wait(30000, function()
      return ready
    end, 100),
    'Kernel did not become ready'
  )
  assert(vim.tbl_contains(vim.fn.MoltenRunningKernels(true), 'ai-ml'))
  pass 'course kernel initializes through the isolated editor host'
  vim.api.nvim_win_set_cursor(0, { code_row, 0 })
  require('custom.notebook').run_cell()
  local buffer = vim.api.nvim_get_current_buf()
  assert(
    vim.wait(30000, function()
      for _, namespace in pairs(vim.api.nvim_get_namespaces()) do
        for _, mark in ipairs(vim.api.nvim_buf_get_extmarks(buffer, namespace, 0, -1, { details = true })) do
          for _, line in ipairs(mark[4].virt_lines or {}) do
            for _, chunk in ipairs(line) do
              if chunk[1]:match '^42%s*$' then
                return true
              end
            end
          end
        end
      end
      return false
    end, 100),
    'Expected inline kernel output 42'
  )
  pass 'current cell executes and displays inline output 42'

  vim.cmd 'MoltenExportOutput!'
  local exported = vim.json.decode(table.concat(vim.fn.readfile(path), '\n'))
  local output = exported.cells[2].outputs[1]
  local text = output.text or (output.data and output.data['text/plain'])
  if type(text) == 'table' then
    text = table.concat(text)
  end
  assert(type(text) == 'string' and text:match '^42%s*$', vim.inspect(output))
  pass 'new execution output exports to the notebook'
end)
pcall(vim.cmd, 'MoltenDeinit')
vim.cmd 'enew!'
vim.fn.delete(project, 'rf')
if not ok then
  print('not ok - ' .. tostring(err))
end
print(string.format('%d passed, %d failed', passed, ok and 0 or 1))
vim.cmd(ok and 'qa!' or 'cquit 1')
