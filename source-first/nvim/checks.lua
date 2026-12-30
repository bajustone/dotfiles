-- Run only user-entered argv, never a command inferred from project files or Pi.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local helper, results = here .. '/../run', dofile(here .. '/results.lua')
return function(changes, columns, paint)
  local last, viewer
  local function fingerprint(done)
    changes.run({ helper, 'evidence' }, { timeout = 12000, limit = 256 }, function(code, out, clipped, signal)
      local value = vim.trim(out)
      if code == 0 and signal == 0 and not clipped and #value == 64 and value:match('^%x+$') then
        done(value)
      else done(nil) end
    end)
  end

  -- Only the recorded outcome belongs to the run. Its relevance can change
  -- even when the drawer is closed, so publish both summaries together.
  local function draw(phase, detail)
    if phase then last.phase, last.detail = phase, detail end
    local matched = last.phase == 'matched'
    local label = matched and last.summary or last.phase
    vim.g.sf_check = label == 'checking…' and label or 'last check ' .. label
    vim.g.sf_check_group = matched and last.group or 'SfChanged'
    vim.cmd.redrawstatus()
    if not viewer or not viewer.alive() then viewer = nil; return end
    local counts, words = last.counts or {}, {}
    for _, word in ipairs({ 'failed', 'passed', 'skipped' }) do
      if (counts[word] or 0) > 0 then table.insert(words, counts[word] .. ' ' .. word) end
    end
    local keys = last.busy and '' or last.before and last.before == last.after and 'r compare · R rerun · ' or 'R rerun for new evidence · '
    local lines = {
      ' $ ' .. last.command .. '   ·   ' .. last.state .. (#words > 0 and '   ·   ' .. table.concat(words, ', ') or ''),
      ' ' .. (matched and '' or label .. ' · ') .. last.detail,
      ' ' .. keys .. 'disk only, unsaved buffers excluded',
    }
    local hl, spans, places, states = { 'SfReviewHead' }, {}, {}, {}
    if last.phase == 'STALE' or last.phase == 'unverified' then hl[2] = 'SfReviewWarn' end
    spans[1] = { 3, 0, #lines[3], 'SfNote' }
    local function put(text, target) table.insert(lines, text); places[#lines] = target end
    local first
    if last.output then
      put('')
      local text, names, marks = columns(vim.tbl_map(function(row)
        local about = row.count and row.count .. ' tests' or row.path ~= row.name and row.path or ''
        return { vim.fn.strtrans(row.name):sub(1, 400), vim.fn.strtrans(about), row.status,
          ({ failed = 'SfFailed', passed = matched and 'SfPassed' or 'SfNote', skipped = 'SfNote' })[row.status] }
      end, last.rows))
      if #text > 0 then first = #lines + 1 end
      for _, s in ipairs(names) do s[1] = s[1] + #lines; table.insert(spans, s) end
      for i, line in ipairs(text) do
        put(line, last.rows[i])
        states[#lines] = marks[i]
      end
      if #last.rows == 0 then put(' No individual tests recognised in this output. The exit status is the result.') end
      if last.total then put(' Runner: ' .. vim.fn.strtrans(last.total):sub(1, 400)) end
      if last.clipped then put(' The output was cut short, so this list may be incomplete.'); hl[#lines] = 'SfReviewWarn' end
      put('')
      put(' Output · ' .. last.time .. ' · ' .. vim.fn.strtrans(changes.root))
      hl[#lines] = 'SfReviewHead'
      for line in last.output:gmatch('[^\n]+') do
        if #lines > 3000 then put('[Output truncated]'); break end
        line = results.plain(line)
        put(' ' .. vim.fn.strtrans(line:sub(1, 4096)) .. (#line > 4096 and ' …' or ''), results.location(line, changes.root))
        if places[#lines] then
          table.insert(spans, { #lines, 0, #lines[#lines], 'SfPath' })
          states[#lines] = {}
        end
      end
    end
    -- Later status updates repaint the same run; keep the reader's line.
    local same = viewer.run == last and viewer.first == first
    viewer.places, viewer.run, viewer.first = places, last, first
    paint(viewer, label, lines, hl, spans, same and 'keep' or first, states)
  end

  -- Search for the test by name. The runner printed no location for it.
  local function find(row, done)
    local needles = results.needles(row)
    local function try(i)
      if not needles[i] then
        return done(row.path and { path = (row.path:gsub('^' .. vim.pesc(changes.root) .. '/', '')) } or nil)
      end
      local argv = { 'rg', '--no-config', '--fixed-strings', '--line-number', '--null', '--color=never', '--max-count=3', '-e', needles[i], '--' }
      table.insert(argv, row.path and vim.uv.fs_stat(changes.root .. '/' .. row.path) and row.path or '.')
      changes.run(argv, { timeout = 5000, limit = 65536 }, function(_, text)
        local best, count = nil, 0
        for path, line in text:gmatch('([^%z\n]+)%z(%d+):[^\n]*') do
          count = count + 1
          path = path:gsub('^%./', '')
          local test = path:lower():find('test') or path:lower():find('spec')
          if not best or (test and not best.test) then best = { path = path, line = tonumber(line), test = test } end
        end
        if best then best.count = count; done(best) else try(i + 1) end
      end)
    end
    try(1)
  end

  local function open(d)
    local target = d.places and d.places[vim.api.nvim_win_get_cursor(d.win)[1]]
    if not target then return end
    local function go(place)
      if not place then
        return vim.notify('Cannot find this test by name. Space sg searches the project.', vim.log.levels.WARN)
      end
      if not d.alive() then return end
      d.leave()
      local problem = SourceFirstPlaces.open(place)
      if problem then vim.notify(problem, vim.log.levels.WARN)
      elseif (place.count or 1) > 1 then vim.notify('Opened the likeliest of ' .. place.count .. ' matches.') end
    end
    if target.status then find(target, go) else go(target) end
  end

  -- Git status already polls visible workspaces. Bound the extra work and
  -- notice writes even when an untracked or modified path keeps the same XY.
  -- These stamps can withdraw a match, never establish one.
  local function observe(run)
    if not changes.ready or #changes.rows > 256 or not run.paths then return end
    local stamps = {}
    local function add(path)
      local s, _, err = vim.uv.fs_lstat(path)
      if s then
        stamps[path] = table.concat({ s.dev, s.ino, s.mode, s.size, s.mtime.sec, s.mtime.nsec, s.ctime.sec, s.ctime.nsec }, ':')
      elseif err == 'ENOENT' then stamps[path] = 'missing'
      else return false end
      return true
    end
    for _, path in ipairs(run.paths) do if not add(path) then return end end
    for i, row in ipairs(changes.rows) do
      if not add(changes.root .. '/' .. row.path) then return end
      stamps[i] = row.xy .. row.path
    end
    return stamps
  end

  -- Resolve metadata in the actual worktree, including linked checkouts.
  local function prepare(run, done)
    run.paths = nil
    changes.run({ 'git', 'rev-parse', '--path-format=absolute', '--git-path', 'index', '--git-path', 'HEAD',
      '--git-path', 'logs/HEAD', '--git-path', 'packed-refs' }, { limit = 16384 }, function(code, out, clipped, signal)
      if last ~= run then return end
      local paths = vim.split(out, '\n', { plain = true, trimempty = true })
      if code ~= 0 or signal ~= 0 or clipped or #paths ~= 4 then return done() end
      -- Git may hide a chmod (e.g. core.fileMode=false), but permissions
      -- are part of the evidence. Refresh the tracked set on each comparison.
      changes.run({ 'git', 'ls-files', '--cached', '-z' }, { limit = 1024 * 1024 }, function(rc, raw, cut, sig)
        if last ~= run then return end
        if rc ~= 0 or sig ~= 0 or cut then return done() end
        for path in raw:gmatch('[^%z]+') do
          if #paths >= 4 + 2048 then return done() end
          paths[#paths + 1] = changes.root .. '/' .. path
        end
        run.paths = paths
        changes.refresh(done)
      end)
    end)
  end

  -- Only the outcome at completion is historical. Never send a command,
  -- filename, test name or line of output to the activity store.
  local runners = { 'bun', 'npm', 'pnpm', 'yarn', 'deno', 'node',
    'cargo', 'go', 'make', 'pytest', 'python', 'python3', 'mvn', 'gradle', 'dotnet' }
  local function record(run)
    if not vim.env.SOURCE_FIRST_PAIR then return end
    local name = vim.fs.basename(run.args[1])
    local sec, us = vim.uv.gettimeofday()
    local event = {
      at = sec * 1000 + math.floor(us / 1000), kind = 'check', state = run.outcome,
      runner = vim.list_contains(runners, name) and name or 'other', count = run.counts.passed, failed = run.counts.failed,
      freshness = run.phase:lower(), digest = run.before == run.after and run.after or nil,
    }
    changes.run({ helper, 'history', 'record' },
      { timeout = 1500, limit = 0, stdin = vim.json.encode({ event }) }, function() end)
  end

  local function compare(completing)
    local run = last
    run.comparing, run.pending, run.disturbed, run.seen = true, nil, false, nil
    draw('checking…', completing and 'Recording final snapshot…' or 'Comparing current checkout…')
    prepare(run, function()
      if last ~= run then return end
      run.seen = observe(run)
      fingerprint(function(current)
        if last ~= run then return end
        run.comparing = false
        if completing then run.after, run.busy = current, false end
        if not run.before or not current then
          draw('unverified', 'Snapshot unavailable · historical result only')
        elseif run.before ~= run.after then
          draw('STALE', 'checkout changed during this run')
        elseif current ~= run.after then
          draw('STALE', 'checkout differs from tested snapshot')
        elseif run.disturbed or (run.seen and not vim.deep_equal(run.seen, observe(run))) then
          draw('unverified', 'Checkout may have changed during comparison')
        elseif not run.seen then
          draw('unverified', 'Matched at ' .. os.date('%H:%M:%S') .. ' · checkout monitoring unavailable')
        else
          local when = completing and 'At completion' or 'Matched at ' .. os.date('%H:%M:%S')
          draw('matched', when .. ' · ' .. current:sub(1, 12))
        end
        if completing then
          record(run)
          vim.notify('Check: ' .. run.state .. (run.summary ~= run.state and ', ' .. run.summary or '')
            .. (run.phase == 'matched' and '' or ' · ' .. run.phase) .. ' · Space gt for evidence')
        end
      end)
    end)
  end

  -- At most one delayed comparison per invalidation. More edits during that
  -- scan leave the result unverified until an explicit comparison or rerun.
  local function invalidate()
    local run = last
    if not run then return end
    if run.comparing then run.disturbed = true; return end
    if run.phase ~= 'matched' then return end
    draw('unverified', 'Checkout may have changed')
    -- Repeated touches with identical content must not cause a scan loop.
    if run.automatic and vim.uv.hrtime() - run.automatic < 10e9 then return end
    local token = {}
    run.pending = token
    vim.defer_fn(function()
      if last ~= run or run.pending ~= token then return end
      run.automatic = vim.uv.hrtime()
      compare(false)
    end, 750)
  end
  changes.on_status = function()
    if last and (last.phase == 'matched' or last.comparing) and last.seen
        and not vim.deep_equal(last.seen, observe(last)) then invalidate() end
  end
  vim.api.nvim_create_autocmd({ 'BufWritePost', 'FileChangedShellPost' }, {
    group = vim.api.nvim_create_augroup('SourceFirstEvidence', { clear = true }),
    callback = function(e) if changes.relative(e.buf) then invalidate() end end,
  })

  local function show(d)
    viewer = d
    if not last then
      paint(d, nil, { ' No local check recorded.', ' Press c and type a command, for example: npm test -- send.test.ts',
        ' It runs here as you, exactly as typed, without a shell.' })
      return
    end
    if last.busy or last.comparing or not last.before or last.before ~= last.after then return draw() end
    compare(false)
  end

  local function start(args)
    if last and last.busy then vim.notify('A local check is already running.', vim.log.levels.WARN); return end
    last = {
      time = os.date('%Y-%m-%d %H:%M:%S'), state = 'starting', busy = true,
      args = args,
    }
    -- Quote anything whose spaces or symbols would otherwise mislead.
    last.command = table.concat(vim.tbl_map(function(arg)
      return arg:match('^[%w%-_./:=@,+]+$') and arg or vim.fn.strtrans(vim.json.encode(arg))
    end, args), ' ')
    draw('checking…', 'Recording checkout snapshot…')
    fingerprint(function(before)
      last.before, last.state = before, 'running'
      draw('checking…', 'Running · closing this view will not interrupt the check')
      changes.run(args, { timeout = 120000, merge = true }, function(code, output, clipped, signal)
        last.output, last.clipped = output, clipped
        last.state = code == -1 and 'failed to start' or code == 124 and 'timeout / exit 124'
          or signal ~= 0 and ('signal ' .. signal) or ('exit ' .. code)
        last.rows, last.total, last.counts = results.read(output)
        -- Never let a tidy list outrank the exit status, or the other way round.
        local failed, passed = last.counts.failed, last.counts.passed
        last.summary = failed > 0 and failed .. ' failed' or code == 0 and signal == 0 and passed > 0 and passed .. ' passed' or last.state
        last.group = (failed > 0 or code ~= 0 or signal ~= 0) and 'SfGone' or 'SfNew'
        last.outcome = code == -1 and 'unavailable' or code == 124 and 'timeout'
          or signal ~= 0 and 'interrupted' or last.group == 'SfGone' and 'failed' or 'passed'
        compare(true)
      end)
    end)
  end
  vim.api.nvim_create_user_command('SourceCheck', function(opts) start(opts.fargs) end,
    { nargs = '+', desc = 'Run a local check with explicit argv (no shell expansion)' })
  return {
    show = show, open = open,
    again = function() if last then start(last.args) else vim.notify('No check to run again. Press c for a command.') end end,
    -- The last command, ready to edit. Enter runs it.
    compose = function()
      local args = vim.tbl_map(function(arg) return (arg:gsub('([\\ ])', '\\%1')) end, last and last.args or {})
      vim.api.nvim_feedkeys(':SourceCheck ' .. table.concat(args, ' '), 'n', false)
    end,
  }
end
