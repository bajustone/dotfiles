-- A completed local check is recorded once, despite reopening its result.
local fn = vim.fn
vim.cmd('edit sample.txt')
vim.cmd('SourceCheck python3 private_command.py private_argument')
local function read()
  local json = fn.system({ vim.env.SF_HISTORY, '--history', '--kind', 'check', '--json' })
  if vim.v.shell_error == 0 then return vim.json.decode(json) end
end
assert(vim.wait(10000, function()
  local view = read()
  return view and view.total == 1
end, 100), 'no check in activity history: ' .. tostring(vim.g.sf_check))
assert(vim.g.sf_check == 'last check 1 passed', tostring(vim.g.sf_check))
local function press(keys) fn.feedkeys(vim.api.nvim_replace_termcodes(keys, true, false, true), 'xt') end
press(' gt')
assert(vim.wait(5000, function() return vim.g.sf_check == 'last check 1 passed' end, 40))
press('q')
assert(read().total == 1 and #fn.readfile('../runs') == 1)
