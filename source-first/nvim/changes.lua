-- Review is pinned to the checkout the pair was launched in, not :lcd.
local api, uv = vim.api, vim.uv
local M = { root = vim.fs.root(uv.cwd(), '.git') or uv.cwd(), rows = {}, drafts = {}, ready = false }
local group = api.nvim_create_augroup('SourceFirstChanges', { clear = true })
local baseline, busy, again, waiting = {}, false, false, {}
local turns = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h') .. '/../run'
local pair = vim.env.SOURCE_FIRST_PAIR
local state = (vim.env.XDG_STATE_HOME or vim.env.HOME .. '/.local/state') .. '/source-first/'
local review = state .. 'reviews/' .. vim.fn.sha256(M.root) .. '/mark'
local turn = pair and pair:match('^%x+$') and state .. 'turns/' .. pair .. '/'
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
    cwd = opts.cwd or M.root, stdin = opts.stdin, timeout = opts.timeout or 8000,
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
  local began = uv.hrtime()
  return M.run(vim.list_extend(vim.list_slice(git, 1), args), opts, function(code, ...)
    local ms = (uv.hrtime() - began) / 1e6
    -- Some Git commands answer with an error code, so only what is never an answer counts here.
    if code == 124 then SourceFirstLog.write('git.timeout', { ms = ms })
    elseif code == -1 then SourceFirstLog.write('git.failed')
    elseif ms > 2000 then SourceFirstLog.write('git.slow', { ms = ms }) end
    done(code, ...)
  end)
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

-- Edits kept while Neovim was closed belong to an older version of this file.
function _G.SourceFirstOutdated(buf)
  baseline[buf] = 'older'
  conflict(buf)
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
    SourceFirstLog.write('save.refused')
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

-- Pi's side counts what differs from the last message when a run ends. That can be all of it committed.
local function since()
  if not turn then return false end
  local file = io.open(turn .. 'changed')
  if not file then return false end
  local count = tonumber(file:read('*a'))
  file:close()
  return (count or 0) > 0
end

local function publish()
  local drafts, count, conflicts = {}, 0, 0
  for _, info in ipairs(vim.fn.getbufinfo({ buflisted = 1, bufloaded = 1 })) do
    local path = M.relative(info.bufnr)
    if path and info.changed == 1 then
      drafts[path] = info.bufnr
      count = count + 1
      if conflict(info.bufnr) then conflicts = conflicts + 1 end
    elseif path then
      vim.b[info.bufnr].sf_conflict = 0
    end
  end
  M.drafts = drafts
  vim.g.sf_changes = M.error and 'Git ?' or not M.ready and '' or #M.rows == 0 and (M.elsewhere and 'clean here' or 'clean') or #M.rows .. (#M.rows == 1 and ' file' or ' files') .. ' uncommitted'
  vim.g.sf_elsewhere = not M.error and M.ready and M.elsewhere or ''
  vim.g.sf_review = #M.rows > 0 or since() or M.elsewhere ~= nil or uv.fs_stat(review) ~= nil
  vim.g.sf_unsaved = (count > 0 and count .. (count == 1 and ' file' or ' files') .. ' unsaved' or '') .. (conflicts > 0 and ' · DISK CHANGED' or '')
  vim.cmd.redrawstatus()
  SourceFirstHints()
  if M.on_update then M.on_update() end
end

M.publish = publish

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
      local failed = M.error ~= nil
      M.error = nil
      if clipped then M.error = 'Status exceeds 2 MiB; inspect with git status'
      elseif not M.ready and (had_git or uv.fs_stat(M.root .. '/.git')) then
        M.error = 'Git status unavailable; press r to retry'
        if not failed and code > 0 and code ~= 124 then SourceFirstLog.write('git.failed', { kind = 'status' }) end
      end
      M.rows = M.ready and parse(raw) or {}
      publish()
      if M.on_status then M.on_status() end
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

-- Also called on Enter in Changes: when the destination is the current buffer,
-- there is no BufEnter to pick up writes made during review.
function M.check_disk(buf)
  if vim.bo[buf].modified or not on_disk_changed(buf) then return end
  vim.cmd('checktime ' .. buf)
  if on_disk_changed(buf) and not vim.bo[buf].modified then SourceFirstFollow.reload(buf) end
end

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
          else M.check_disk(buf) end
        end
      end
    end
  end
  if settling then vim.defer_fn(function() visible_refresh() end, 300) end
  M.refresh()
  if M.on_visible then M.on_visible() end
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

local function split(text)
  if text == '' then return {} end
  local lines = vim.split(text:gsub('\n$', ''), '\n', { plain = true })
  for i, line in ipairs(lines) do lines[i] = line:gsub('\r$', '') end
  return lines
end

-- The function around a change. One that starts above it, on a comment, is named by its first line inside.
local function around(name, lines, first, count)
  for i = first, math.min(first + math.max(count, 1) - 1, first + 40) do
    local column = name and (lines[i] or ''):find('%S')
    local found = column and name(i - 1, column - 1) or ''
    if found ~= '' then return found end
  end
end

function M.checkpoint(source, previous, done)
  M.run({ turns, 'turns', 'checkpoint', source, previous or '-' }, { timeout = 22000 }, function(code, _, _, signal)
    done(code == 0 and signal == 0)
  end)
end

-- One row per change since the message, HEAD or checkpoint. Both sides come as
-- text from one moment, so nothing here is read again later.
-- With a root, another worktree: scope is then the commit to start from, or 'all' for what is not committed.
function M.compare(scope, done, root)
  local args = root and scope ~= 'all' and { 'commit', scope } or { scope }
  M.run(vim.list_extend({ turns, 'turns', 'changes' }, args), { limit = 64 * 1024 * 1024, timeout = 22000, cwd = root }, function(code, raw, clipped)
    local stop = raw:find('\n', 1, true)
    if code ~= 0 or clipped or not stop then return done() end
    local all, start = vim.json.decode(raw:sub(1, stop), { luanil = { object = true, array = true } }), uv.hrtime()
    local function cut(at) return at and raw:sub(stop + at[1] + 1, stop + at[1] + at[2]) end
    all.rows, all.added, all.removed = {}, 0, 0
    for i, f in ipairs(all.files) do
      f.path, f.old, f.index = cut(f.path), cut(f.old), i
      local hunks, names = {}, nil
      if f.kind == 'text' then
        local before, after = cut(f.texts[1]), cut(f.texts[2])
        f.before, f.after, f.texts = split(before), split(after), nil
        hunks = (vim.text and vim.text.diff or vim.diff)(before, after, { result_type = 'indices', algorithm = 'patience', indent_heuristic = true })
        -- Parsing is quick but unbounded in number, so later files may go without names.
        if uv.hrtime() - start < 400e6 and #before + #after < 1024 * 1024 and f.status ~= 'A' and f.status ~= 'D' then
          local filetype = vim.filetype.match({ filename = f.path })
          names = { SourceFirstSymbols.reader(before, filetype), SourceFirstSymbols.reader(after, filetype) }
        end
      end
      f.hunks = hunks
      for _, h in ipairs(#hunks > 0 and hunks or { false }) do
        local row = { file = f, path = f.path, status = f.conflict and '!' or f.status == 'T' and 'M' or f.status }
        if h then
          local gone = h[4] == 0
          row.hunk, row.removed, row.added = h, h[2], h[4]
          row.line = math.max(1, gone and math.min(h[3] + 1, #f.after) or h[3])
          all.added, all.removed = all.added + row.added, all.removed + row.removed
          local lines, first, count = gone and f.before or f.after, gone and h[1] or h[3], gone and h[2] or h[4]
          row.symbol = names and around(names[gone and 1 or 2], lines, first, count)
          for n = first, first + count - 1 do
            row.text = vim.trim(lines[n])
            if row.text ~= '' then break end
          end
        end
        if f.status == 'A' then row.text = 'new file' elseif f.status == 'D' then row.text = 'deleted file'
        elseif not h then
          row.text = f.kind == 'text' and (f.old and 'renamed' or 'no text changed')
            or ({ binary = 'binary file', large = 'too large to show', same = 'file mode', submodule = 'submodule', missing = 'old text unavailable' })[f.kind]
        end
        table.insert(all.rows, row)
      end
    end
    done(all)
  end)
end

-- What a list was made from, to notice when it no longer describes the files.
function M.seen(all)
  local known = {}
  for _, rows in ipairs({ all.files, M.rows }) do
    for _, row in ipairs(rows) do
      if row.path:sub(-1) ~= '/' then known[row.path] = stamp(M.root .. '/' .. row.path) end
    end
  end
  local mark = all.scope == 'review' and review or all.scope == 'asked' and turn and turn .. 'mark'
  local seen = { files = known, count = #M.rows, scope = all.scope, mark = mark, baseline = mark and stamp(mark) }
  if mark then
    -- The helper can finish just before another editor replaces this mark.
    -- Pair its ID with the stamp, not a newer baseline with the old diff.
    local file = io.open(mark, 'r')
    local ok, data = pcall(vim.json.decode, file and file:read(1024 * 1024) or '')
    if file then file:close() end
    if not ok or type(data) ~= 'table' or data.id ~= all[all.scope] then seen.baseline = nil end
  end
  return seen
end

function M.moved(seen)
  if seen.mark and stamp(seen.mark) ~= seen.baseline then return 'Baseline changed' end
  -- A commit alone changes neither disk comparison, but what it holds is no longer uncommitted.
  if seen.scope == 'all' and #M.rows ~= seen.count then return 'Files changed' end
  for path, was in pairs(seen.files) do
    if stamp(M.root .. '/' .. path) ~= was then return 'Files changed' end
  end
  for _, row in ipairs(M.rows) do
    if row.path:sub(-1) ~= '/' and not seen.files[row.path] then return 'Files changed' end
  end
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
