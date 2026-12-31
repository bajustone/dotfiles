-- What this task's Neovim shows, for the next time it opens: tabs, splits, files, places and unsaved
-- edits. Kept while you work: when its window is killed, Neovim drops unsaved text before any exit event.
local api, fn, uv = vim.api, vim.fn, vim.uv
local dir = vim.env.SOURCE_FIRST_KEEP
vim.env.SOURCE_FIRST_KEEP = nil -- a Neovim started from this one is not the task's editor
local M = { restore = function() return false end }
if not dir or dir == '' then return M end
M.dir = dir
local file, script = dir .. '/editor.json', dir .. '/editor.vim'
local group = api.nvim_create_augroup('SourceFirstKeep', { clear = true })
local limit = 4 * 1024 * 1024 -- of unsaved text in one file; Neovim's own swap file still has the rest
local ready, waiting, written = false, false, nil
local cache = {}

local function normal(buf) return api.nvim_buf_is_loaded(buf) and vim.bo[buf].buftype == '' end

local function read(path)
  local fd = uv.fs_open(path, 'r', 0)
  if not fd then return end
  local stat = uv.fs_fstat(fd)
  local text = stat and stat.type == 'file' and uv.fs_read(fd, stat.size, 0) or nil
  uv.fs_close(fd)
  return text
end

local function write(path, text)
  fn.mkdir(dir, 'p', 448) -- 0700
  local fd = uv.fs_open(path .. '.new', 'w', 384) -- 0600
  if not fd then return false end
  local done = uv.fs_write(fd, text) == #text
  uv.fs_close(fd)
  return done and uv.fs_rename(path .. '.new', path) ~= nil
end

local function disk(path)
  local text = path ~= '' and read(path)
  return text and fn.sha256(text) or 'none'
end

local function draft(buf)
  local tick, known = api.nvim_buf_get_changedtick(buf), cache[buf]
  if known and known.tick == tick then return known.draft end
  if api.nvim_buf_get_offset(buf, api.nvim_buf_line_count(buf)) > limit then return end
  local path, win = api.nvim_buf_get_name(buf), fn.bufwinid(buf)
  local lines = api.nvim_buf_get_lines(buf, 0, -1, false)
  for _, line in ipairs(lines) do if line:find('\n', 1, true) then return end end -- binary
  local made = { path = path, lines = lines, cursor = win ~= -1 and api.nvim_win_get_cursor(win) or nil,
    base = vim.b[buf].sf_conflict == 1 and 'changed' or disk(path) }
  cache[buf] = { tick = tick, draft = made }
  return made
end

-- The tree is drawn again, not saved, because a session would bring it back as an empty file.
-- Drawing it moves the splits beside it, so their sizes are set once more.
local function tree()
  for i, tab in ipairs(api.nvim_list_tabpages()) do
    for _, win in ipairs(api.nvim_tabpage_list_wins(tab)) do
      if vim.bo[api.nvim_win_get_buf(win)].filetype == 'NvimTree' then
        return { tab = i, sizes = api.nvim_win_call(win, fn.winrestcmd), columns = vim.o.columns, lines = vim.o.lines }
      end
    end
  end
end

function M.save(drafts)
  if not ready then return false end
  if SourceFirstPlan then SourceFirstPlan.save() end -- its file is the only copy, so it is not a draft here
  local state, named = { version = 1, tree = tree(), drafts = {} }, false
  for _, buf in ipairs(api.nvim_list_bufs()) do
    if normal(buf) then
      if drafts ~= false and vim.bo[buf].modified then table.insert(state.drafts, draft(buf)) end
      named = named or vim.bo[buf].buflisted and api.nvim_buf_get_name(buf) ~= ''
    end
  end
  if named then
    local options, last = vim.o.sessionoptions, vim.v.this_session
    vim.o.sessionoptions = 'buffers,curdir,folds,tabpages,winsize'
    local ok = pcall(vim.cmd, 'silent mksession! ' .. fn.fnameescape(script))
    vim.o.sessionoptions, vim.v.this_session = options, last
    if not ok then return false end
    uv.fs_chmod(script, 384)
    state.session = read(script)
  end
  local text = vim.json.encode(state)
  if text ~= written then
    if not write(file, text) then return false end
    written = text
  end
  return true
end

local function later()
  if waiting or not ready then return end
  waiting = true
  vim.defer_fn(function() waiting = false; pcall(M.save) end, 2000)
end

local function put(kept)
  local buf = kept.path ~= '' and fn.bufadd(kept.path) or api.nvim_create_buf(true, false)
  fn.bufload(buf)
  vim.bo[buf].buflisted = true
  -- A swap file that outlived a killed window is at least as new as this copy.
  if not vim.bo[buf].modified then
    if not vim.bo[buf].modifiable then return end
    if not vim.deep_equal(api.nvim_buf_get_lines(buf, 0, -1, false), kept.lines) then
      api.nvim_buf_set_lines(buf, 0, -1, false, kept.lines)
    end
  end
  if kept.path == '' then vim.cmd('tab sbuffer ' .. buf)
  elseif vim.bo[buf].modified and disk(kept.path) ~= kept.base then SourceFirstOutdated(buf) end
  for _, win in ipairs(fn.win_findbuf(buf)) do
    if kept.cursor then pcall(api.nvim_win_set_cursor, win, kept.cursor) end
  end
end

local function shown()
  for _, win in ipairs(api.nvim_list_wins()) do
    if api.nvim_buf_get_name(api.nvim_win_get_buf(win)) ~= '' then return true end
  end
  return false
end

-- The launcher gives the panes their old sizes just after Neovim starts. Only then do the splits fit.
local function settle(tree)
  if type(tree.sizes) ~= 'string' or tree.sizes:find('[^%a%s%d:|]') then return end
  local tab, resized = api.nvim_get_current_tabpage(), nil
  local function fit()
    if tree.columns ~= vim.o.columns or tree.lines ~= vim.o.lines or not api.nvim_tabpage_is_valid(tab) then return false end
    pcall(api.nvim_win_call, api.nvim_tabpage_get_win(tab), function() vim.cmd(tree.sizes) end)
    return true
  end
  if fit() then return end
  resized = api.nvim_create_autocmd('VimResized', { group = group, callback = function() vim.schedule(fit) end })
  vim.defer_fn(function() pcall(api.nvim_del_autocmd, resized) end, 3000)
end

--- Bring back what was open. False when there is nothing, so that the start page opens.
function M.restore(open_tree)
  ready = true
  local ok, state = pcall(vim.json.decode, read(file) or '', { luanil = { object = true } })
  if not ok or type(state) ~= 'table' or state.version ~= 1 then return false end
  local swaps, drafts = {}, type(state.drafts) == 'table' and state.drafts or {}
  local swap = api.nvim_create_autocmd('SwapExists', { callback = function()
    local pid = fn.swapinfo(vim.v.swapname).pid or 0
    if pid > 0 and uv.kill(pid, 0) == 0 then return end -- open in another Neovim: its usual rules apply
    vim.v.swapchoice = 'r'
    table.insert(swaps, vim.v.swapname)
  end })
  if type(state.session) == 'string' and write(script, state.session) then
    pcall(vim.cmd, 'silent! source ' .. fn.fnameescape(script))
    vim.v.this_session = ''
  end
  local back = {}
  for _, kept in ipairs(drafts) do pcall(put, kept) end
  for _, buf in ipairs(api.nvim_list_bufs()) do
    local name = api.nvim_buf_get_name(buf)
    if normal(buf) and vim.bo[buf].modified then table.insert(back, name == '' and 'a new file' or fn.fnamemodify(name, ':t'))
    elseif normal(buf) and name ~= '' and not uv.fs_stat(name) then pcall(api.nvim_buf_delete, buf, {}) end
  end
  api.nvim_del_autocmd(swap)
  if not shown() and #back == 0 then return false end
  if type(state.tree) == 'table' and open_tree then
    local win = api.nvim_get_current_win()
    if pcall(api.nvim_set_current_tabpage, api.nvim_list_tabpages()[state.tree.tab]) then
      pcall(open_tree)
      settle(state.tree)
    end
    pcall(api.nvim_set_current_win, win)
  end
  -- The text is in a buffer again, and kept here before the old recovery file goes.
  if #swaps > 0 and M.save() then
    for _, name in ipairs(swaps) do uv.fs_unlink(name) end
    -- Beside the old one, the new recovery file got a second name, which nothing would look for.
    for _, buf in ipairs(api.nvim_list_bufs()) do
      if normal(buf) and vim.bo[buf].swapfile then vim.bo[buf].swapfile = false; vim.bo[buf].swapfile = true end
    end
  end
  if #back > 0 then vim.schedule(function() vim.notify('Unsaved edits are back: ' .. table.concat(back, ', ')) end) end
  return true
end

api.nvim_create_autocmd({ 'BufWinEnter', 'BufWritePost', 'BufDelete', 'WinNew', 'WinClosed', 'WinResized', 'TabEnter', 'TextChanged',
  'TextChangedI', 'InsertLeave', 'CursorHold', 'FocusLost' }, { group = group, callback = later })
api.nvim_create_autocmd('BufWipeout', { group = group, callback = function(event) cache[event.buf] = nil end })
-- Quitting on purpose settles unsaved text: it was saved or thrown away. If you cancel, it is kept again.
api.nvim_create_autocmd('ExitPre', { group = group, callback = function() pcall(M.save, false); later() end })

-- Asked by the launcher before it closes the session.
function _G.SourceFirstKeep()
  local ok, saved = pcall(M.save)
  return ok and saved and 'kept' or 'failed'
end

-- Asked before a reload. What runs inside this Neovim would end with it.
function _G.SourceFirstReload()
  if SourceFirstChecking and SourceFirstChecking() then return 'busy' end
  for _, buf in ipairs(api.nvim_list_bufs()) do
    local bo = vim.bo[buf]
    local job = bo.buftype == 'terminal' and vim.b[buf].terminal_job_id
    if job and fn.jobwait({ job }, 0)[1] == -1 then return 'busy' end
    if bo.modified and (bo.buftype == 'acwrite' or bo.buftype == '' and not draft(buf)) then
      return 'unsaved'
    end
  end
  return SourceFirstKeep() .. ' ' .. fn.getpid()
end
if vim.env.TMUX_PANE then vim.system({ 'tmux', 'set-option', '-p', '-t', vim.env.TMUX_PANE, '@sf-keeps', '1' }) end
return M
