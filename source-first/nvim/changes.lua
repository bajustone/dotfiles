-- Review is pinned to the checkout the pair was launched in, not :lcd.
local api, uv = vim.api, vim.uv
local M = { root = vim.fs.root(uv.cwd(), '.git') or uv.cwd(), rows = {}, drafts = {}, ready = false }
local group = api.nvim_create_augroup('SourceFirstChanges', { clear = true })
local baseline, busy, again, waiting = {}, false, false, {}
local git = { 'git', '--no-optional-locks', '--literal-pathspecs', '-c', 'color.ui=false' }

-- Limit captured output, not merely the number of lines finally drawn.
function M.run(argv, opts, done)
  local chunks, bytes, clipped = {}, 0, false
  local function collect(err, data)
    if err then clipped = true end
    if not data then return end
    local room = (opts.limit or 524288) - bytes
    if room > 0 then table.insert(chunks, data:sub(1, room)) end
    if #data > room then clipped = true end
    bytes = bytes + #data
  end
  local ok, job = pcall(vim.system, argv, {
    cwd = M.root, stdin = opts.stdin, timeout = opts.timeout or 8000,
    env = { GIT_NO_LAZY_FETCH = '1', GIT_TERMINAL_PROMPT = '0' },
    stdout = collect, stderr = opts.merge and collect or false,
  }, vim.schedule_wrap(function(result)
    done(result.code, table.concat(chunks), clipped, result.signal)
  end))
  if not ok then
    vim.schedule(function() done(-1, 'Could not start ' .. argv[1], false, 0) end)
    return
  end
  return job
end

local function run(args, opts, done)
  return M.run(vim.list_extend(vim.list_slice(git, 1), args), opts, done)
end

function M.relative(buf)
  local name = api.nvim_buf_get_name(buf)
  if vim.bo[buf].buftype ~= '' or not vim.startswith(name, M.root .. '/') then return end
  local path = name:sub(#M.root + 2)
  if not ('/' .. path .. '/'):find('/.git/', 1, true) then return path end
end

local function stamp(file)
  local s = uv.fs_stat(file)
  if not s then return 'missing' end
  -- ctime also changes on a same-size replacement that restores the mtime.
  return table.concat({ s.dev, s.ino, s.size, s.mtime.sec, s.mtime.nsec, s.ctime.sec, s.ctime.nsec }, ':')
end

local function on_disk_changed(buf)
  return baseline[buf] ~= nil and baseline[buf] ~= stamp(api.nvim_buf_get_name(buf))
end

local function conflict(buf)
  local changed = vim.bo[buf].modified and on_disk_changed(buf)
  vim.b[buf].sf_conflict = changed and 1 or 0
  return changed
end

api.nvim_create_autocmd({ 'BufReadPost', 'BufNewFile', 'BufWritePost' }, {
  group = group,
  callback = function(e)
    if vim.bo[e.buf].buftype == '' then
      baseline[e.buf] = stamp(api.nvim_buf_get_name(e.buf))
      vim.b[e.buf].sf_conflict = 0
    end
  end,
})
api.nvim_create_autocmd('BufWipeout', {
  group = group, callback = function(e) baseline[e.buf] = nil end,
})
vim.keymap.set('n', '<leader>ww', function()
  if on_disk_changed(api.nvim_get_current_buf()) then
    vim.notify('Disk changed. Compare with Space gu before resolving manually.', vim.log.levels.WARN)
    return
  end
  vim.cmd.write()
end, { desc = 'Write unless disk changed under this draft' })

-- Porcelain v1 -z has literal paths, destination first for a rename.
local function parse(raw)
  local fields, rows = vim.split(raw, '\0', { plain = true }), {}
  local i = 1
  while i < #fields do
    local field = fields[i]
    local row = { xy = field:sub(1, 2), path = field:sub(4) }
    i = i + 1
    if row.xy:find('[RC]') then row.old = fields[i]; i = i + 1 end
    table.insert(rows, row)
  end
  return rows
end

local function publish()
  local drafts, count, conflicts, edited = {}, 0, 0, {}
  for _, row in ipairs(M.rows) do edited[row.path] = true end
  for _, info in ipairs(vim.fn.getbufinfo({ buflisted = 1, bufloaded = 1 })) do
    local path = M.relative(info.bufnr)
    vim.b[info.bufnr].sf_changed = path and edited[path] or nil
    if path and info.changed == 1 then
      drafts[path] = info.bufnr
      count = count + 1
      if conflict(info.bufnr) then conflicts = conflicts + 1 end
    elseif path then
      vim.b[info.bufnr].sf_conflict = 0
    end
  end
  M.drafts = drafts
  vim.g.sf_changes = M.error and 'Git ?' or not M.ready and '' or #M.rows == 0 and 'clean' or #M.rows .. ' changed'
  vim.g.sf_unsaved = (count > 0 and count .. ' unsaved' or '') .. (conflicts > 0 and ' · DISK CHANGED' or '')
  vim.cmd.redrawstatus()
  SourceFirstHints()
  if M.on_update then M.on_update() end
end

function M.refresh(done)
  if done then table.insert(waiting, done) end
  if busy then again = true; return end
  local callbacks = waiting
  waiting, busy = {}, true
  run({ 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--renames' },
    { limit = 2 * 1024 * 1024 }, function(code, raw, clipped, signal)
      busy = false
      local had_git = M.ready or M.error
      M.ready = code == 0 and signal == 0 and not clipped
      M.error = nil
      if clipped then M.error = 'Status exceeds 2 MiB; inspect with git status'
      elseif not M.ready and (had_git or uv.fs_stat(M.root .. '/.git')) then
        M.error = 'Git status unavailable; press r to retry'
      end
      M.rows = M.ready and parse(raw) or {}
      publish()
      for _, callback in ipairs(callbacks) do callback() end
      if again then again = false; M.refresh() end
    end)
end

api.nvim_create_autocmd({ 'VimEnter', 'FocusGained', 'BufWritePost', 'ShellCmdPost' }, {
  group = group, callback = function() M.refresh() end,
})
api.nvim_create_autocmd({ 'BufModifiedSet', 'BufEnter', 'CursorHold' }, {
  group = group, callback = function(e)
    if vim.bo[e.buf].buftype == '' then vim.schedule(publish) end
  end,
})

-- Keep the visible source current while the user works in Pi. Never enter
-- a hidden buffer, prompt for a deletion or reload during an edit/selection.
local visible_refresh
function visible_refresh()
  local settling = false
  if api.nvim_get_mode().mode == 'n' and vim.fn.getcmdtype() == '' then
    for _, win in ipairs(api.nvim_tabpage_list_wins(0)) do
      if api.nvim_win_is_valid(win) then
        local buf = api.nvim_win_get_buf(win)
        if M.relative(buf) and not vim.bo[buf].modified and on_disk_changed(buf)
            and vim.fn.getftype(api.nvim_buf_get_name(buf)) == 'file' then
          -- A writer may truncate first. Let the file settle, so a half-written
          -- version cannot lose the reader's place.
          local stat, now = uv.fs_stat(api.nvim_buf_get_name(buf)), uv.clock_gettime('realtime')
          local age = stat and now and (now.sec - stat.mtime.sec) + (now.nsec - stat.mtime.nsec) / 1e9
          if age and age >= 0 and age < 0.25 then settling = true
          else
            vim.cmd('checktime ' .. buf)
            if on_disk_changed(buf) and not vim.bo[buf].modified then SourceFirstFollow.reload(buf) end
          end
        end
      end
    end
  end
  if settling then vim.defer_fn(function() visible_refresh() end, 300) end
  M.refresh()
end

-- Poll while the workspace is visible, including when Pi has pane focus.
-- Pure event refresh still works without a UI (e.g. headless scripts).
local timer = assert(uv.new_timer())
timer:start(3500, 3500, vim.schedule_wrap(function()
  if #api.nvim_list_uis() == 0 or busy or not M.ready then return end
  if vim.env.TMUX_PANE and vim.env.SOURCE_FIRST_PAIR then
    M.run({ 'tmux', 'display-message', '-pt', vim.env.TMUX_PANE, '#{window_active}:#{session_attached}' },
      { timeout = 1000 }, function(code, output)
        if code == 0 and output:match('^1:[1-9]') then visible_refresh() end
      end)
  else
    visible_refresh()
  end
end))
api.nvim_create_autocmd('VimLeavePre', {
  group = group, callback = function() timer:stop(); timer:close() end,
})

function M.entries()
  local rows, seen = {}, {}
  for _, row in ipairs(M.rows) do
    table.insert(rows, row)
    seen[row.path] = true
  end
  for path in vim.spairs(M.drafts) do
    if not seen[path] then table.insert(rows, { path = path, xy = '  ' }) end
  end
  return rows
end

function M.patch(row, mode, done)
  local function diff(args, stdin, no_index)
    local flags = { 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3' }
    run(vim.list_extend(flags, args), { stdin = stdin }, function(code, text, clipped, signal)
      if signal ~= 0 or (code ~= 0 and not (no_index and code == 1)) then
        done('Cannot read patch. Refresh the list and check the file.'); return
      end
      if text == '' then text = 'No differences for this comparison.' end
      done(text, clipped)
    end)
  end
  if mode == 'draft' then
    local buf = M.drafts[row.path]
    if not buf or not api.nvim_buf_is_loaded(buf) or not vim.bo[buf].modified then
      done('No unsaved draft for this file.'); return
    end
    local stat = uv.fs_lstat(M.root .. '/' .. row.path)
    if stat and stat.type ~= 'file' then done('Draft comparison needs a regular file.'); return end
    if api.nvim_buf_get_offset(buf, api.nvim_buf_line_count(buf)) > 2 * 1024 * 1024 then
      done('Draft exceeds 2 MiB.'); return
    end
    local bo = vim.bo[buf]
    if bo.binary or bo.fileformat == 'mac' or (bo.fileencoding ~= '' and bo.fileencoding ~= 'utf-8') then
      done('Draft comparison supports UTF-8 text with Unix or DOS line endings.'); return
    end
    local lines = api.nvim_buf_get_lines(buf, 0, -1, false)
    for _, line in ipairs(lines) do
      if line:find('\n', 1, true) then done('Cannot compare a binary draft.'); return end
    end
    local nl = bo.fileformat == 'dos' and '\r\n' or '\n'
    local data = table.concat(lines, nl)
    if bo.endofline and (data ~= '' or #lines > 1) then data = data .. nl end
    if bo.bomb then data = '\239\187\191' .. data end
    diff({ '--no-index', '--', stat and ('./' .. row.path) or '/dev/null', '-' }, data, true)
    return
  end
  if row.xy == '??' and mode ~= 'staged' then
    local stat = uv.fs_lstat(M.root .. '/' .. row.path)
    if not stat or (stat.type ~= 'file' and stat.type ~= 'link') then
      done('Not a regular file or symbolic link.'); return
    end
    diff({ '--no-index', '--', '/dev/null', './' .. row.path }, nil, true)
    return
  end
  local paths = { '--', row.path }
  if row.old then table.insert(paths, row.old) end
  if mode == 'work' then diff(paths); return end
  if mode == 'staged' then table.insert(paths, 1, '--cached'); diff(paths); return end
  -- For an unborn branch Git has no HEAD. The empty tree is computed, not written.
  run({ 'rev-parse', '--verify', '--quiet', 'HEAD' }, {}, function(code, head)
    local function compare(base)
      table.insert(paths, 1, vim.trim(base))
      diff(paths)
    end
    if code == 0 then compare(head)
    elseif code == 1 then
      run({ 'hash-object', '-t', 'tree', '--stdin' }, { stdin = '' }, function(rc, tree)
        if rc == 0 then compare(tree) else done('Cannot resolve the base tree.') end
      end)
    else done('Cannot resolve HEAD.') end
  end)
end

return M
