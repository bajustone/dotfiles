-- This task's plan: one Markdown buffer, kept outside the checkout. It is saved while you type, and
-- Space pD removes every copy. Loaded before a session is restored, which can bring its window back.
local api, fn, uv = vim.api, vim.fn, vim.uv
local dir = SourceFirstKeeper.dir
local M = {}
if dir then dir = uv.fs_realpath(dir) or dir end
local file = dir and dir .. '/plan.md'
local group = api.nvim_create_augroup('SourceFirstPlan', { clear = true })
local start = { '# ', '', '## 1.1 ', 'Result: ', 'Done when: ', 'Not included: ' }

local function warn(text) vim.notify('Plan: ' .. text, vim.log.levels.WARN) end

local function buffer()
  for _, buf in ipairs(file and api.nvim_list_bufs() or {}) do
    if api.nvim_buf_is_loaded(buf) and api.nvim_buf_get_name(buf) == file then return buf end
  end
end

-- No recovery file, undo file or modeline: the plan itself is the only copy on disk.
api.nvim_create_autocmd({ 'BufReadPre', 'BufNewFile' }, { group = group, callback = function(event)
  if not file or api.nvim_buf_get_name(event.buf) ~= file then return end
  local bo = vim.bo[event.buf]
  bo.swapfile, bo.undofile, bo.modeline = false, false, false
  vim.b[event.buf].sf_plan = true
  if event.event ~= 'BufNewFile' then return end
  -- Something to fill in. It becomes a plan with your first edit.
  local levels = bo.undolevels
  bo.undolevels = -1
  api.nvim_buf_set_lines(event.buf, 0, -1, false, start)
  bo.undolevels, bo.modified = levels, false
end })

--- Write what was typed. keep.lua asks before it notes the session, and before Neovim exits.
function M.save()
  local buf = buffer()
  if not buf or not vim.bo[buf].modified then return true end
  local ignored = vim.o.eventignore
  local ok = pcall(function()
    fn.mkdir(dir, 'p', 448) -- 0700
    local fd = not uv.fs_stat(file) and uv.fs_open(file, 'wx', 384) -- 0600
    if fd then uv.fs_close(fd) end
    vim.o.eventignore = 'BufWritePre' -- a formatter would move the text you are typing
    api.nvim_buf_call(buf, function() vim.cmd('silent lockmarks write!') end)
  end)
  vim.o.eventignore = ignored
  if not ok and not vim.b[buf].sf_plan_failed then warn('not saved. Check the disk; it is tried again when you type.') end
  vim.b[buf].sf_plan_failed = not ok
  return ok
end

-- Take the plan off the screen, and go back to the tab you came from.
local function leave(win)
  local tab = api.nvim_win_get_tabpage(win)
  local others = vim.tbl_filter(function(other)
    return other ~= win and api.nvim_win_get_config(other).relative == '' and vim.bo[api.nvim_win_get_buf(other)].buftype == ''
  end, api.nvim_tabpage_list_wins(tab))
  if #others > 0 then return api.nvim_win_close(win, false) end
  if #api.nvim_list_tabpages() == 1 then
    return api.nvim_win_call(win, function() if not pcall(vim.cmd, 'silent buffer #') then vim.cmd.enew() end end)
  end
  if api.nvim_get_current_tabpage() == tab then
    local last = fn.tabpagenr('#')
    vim.cmd(last > 0 and 'tabnext ' .. last or 'tabprevious')
  end
  vim.cmd('tabclose ' .. api.nvim_tabpage_get_number(tab))
end

local function open()
  if not file then return warn('open this project with source-first to keep one') end
  if api.nvim_buf_get_name(0) == file then
    M.save()
    return leave(api.nvim_get_current_win())
  end
  local buf = buffer()
  local win = buf and fn.win_findbuf(buf)[1]
  if win then return api.nvim_set_current_win(win) end
  local fresh = not buf and not uv.fs_stat(file)
  vim.cmd('tabedit ' .. fn.fnameescape(file))
  if fresh then api.nvim_win_set_cursor(0, { 1, #start[1] - 1 }) end
end

local function discard()
  local buf = buffer()
  if not (buf and vim.bo[buf].modified) and not (file and uv.fs_stat(file)) then return warn('this task has none') end
  if not SourceFirstConfirm({
    title = 'Discard plan',
    said = { 'Delete this task’s plan?', 'It cannot be undone. Your code, and what you already sent to Pi, stay as they are.' },
    yes = 'Discard', does = 'discard',
  }) then return end
  buf = buffer()
  if buf then
    for _, win in ipairs(fn.win_findbuf(buf)) do leave(win) end
    api.nvim_buf_delete(buf, { force = true })
  end
  for _, path in ipairs({ file, file .. '~' }) do uv.fs_unlink(path) end
  SourceFirstKeeper.save() -- the kept session no longer names it
  if uv.fs_stat(file) then return warn('could not delete ' .. file) end
  vim.notify('Plan discarded.')
end

vim.keymap.set('n', '<leader>pn', open, { desc = 'Plan: open or hide' })
vim.keymap.set('n', '<leader>pD', discard, { desc = 'Plan: discard' })
return M
