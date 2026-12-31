-- Run only user-entered argv, never a command inferred from project files or Pi.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local helper, results = here .. '/../run', dofile(here .. '/results.lua')
return function(changes, drawer, paint)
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
    local matched, checking = last.phase == 'matched', last.phase == 'checking…'
    local label = matched and last.summary or last.phase
    vim.g.sf_check = checking and label or 'last check ' .. label
    vim.g.sf_check_group = matched and last.group or checking and 'SfChanged' or 'SfAsk'
    vim.g.sf_check_command = last.command
    vim.cmd.redrawstatus()
    if not viewer or not viewer.alive() then viewer = nil; return end
    local room, lines, spans, places, states, strong = drawer.room(viewer), {}, {}, {}, {}, {}
    local function put(chunks, target)
      local text = ''
      for _, chunk in ipairs(chunks) do
        table.insert(spans, { #lines + 1, #text, #text + #chunk[1], chunk[2] or 'SfNote' })
        text = text .. chunk[1]
      end
      table.insert(lines, text)
      places[#lines] = target
    end
    local function say(...) for _, chunks in ipairs(drawer.wrap({ ... }, room, 3)) do put(chunks) end end
    -- What the run said, worst first. Colour is for a result that still describes these files.
    local counts, said = last.counts or {}, {}
    for _, word in ipairs({ 'failed', 'passed', 'skipped' }) do
      if (counts[word] or 0) > 0 then table.insert(said, counts[word] .. ' ' .. word) end
    end
    table.insert(said, last.state)
    put({})
    local bad = last.group == 'SfGone'
    if matched then
      local result = { { bad and '×  ' or '✓  ', last.group }, { said[1], bad and 'SfFailed' or 'SfPassed' } }
      if #said > 1 then table.insert(result, { '   ' .. table.concat(said, '   ', 2), 'SfText' }) end
      if drawer.wide(result) + vim.fn.strdisplaywidth(last.detail) + 4 <= room then
        put(result)
        states[#lines] = { last.detail, 'SfNote' }
      else
        say(unpack(result))
        say({ '   ' .. last.detail })
      end
    else
      local mark = checking and '⋮  ' or last.phase == 'STALE' and '↶  ' or '?  '
      say({ mark, vim.g.sf_check_group }, { label, checking and 'SfChanged' or 'SfDirty' }, { '   ' .. last.detail, 'SfText' })
      if last.output then say({ '   It said: ' }, { table.concat(said, '   '), 'SfText' }) end
    end
    -- The tabs name the command, unless there is no room for it or it is all there is to see.
    if last.busy or room < 90 then say({ '   $ ' }, { last.command, 'SfText' }, { '   ' .. last.state }) end
    if last.total then say({ '   Runner: ' .. vim.fn.strtrans(last.total):sub(1, 400) }) end
    local first, below
    if last.output then
      put({})
      below = #lines
      local text, names, marks, names_strong = drawer.columns(vim.tbl_map(function(row)
        local about = row.count and row.count .. (row.count == 1 and ' test' or ' tests') or row.path ~= row.name and row.path or ''
        local failed = row.status == 'failed'
        local tint = matched and failed and 'SfGone' or 'SfNote'
        return { vim.fn.strtrans(row.name):sub(1, 400), vim.fn.strtrans(about), row.status, failed and tint or 'SfNote',
          mark = { ({ failed = '×', passed = '✓', skipped = '○' })[row.status], tint }, group_name = failed and 'SfText' or 'SfNote' }
      end, last.rows), room)
      if #text > 0 then first = #lines + 1 end
      for _, s in ipairs(names) do s[1] = s[1] + #lines; table.insert(spans, s) end
      for i, line in ipairs(text) do
        table.insert(lines, line)
        places[#lines], states[#lines], strong[#lines] = last.rows[i], marks[i], names_strong[i]
      end
      if #last.rows == 0 then say({ 'No individual tests recognised in this output. The exit status is the result.', 'SfText' }) end
      if last.clipped then say({ 'The output was cut short, so this list may be incomplete.', 'SfAsk' }) end
      put({})
      say({ 'Output', 'SfPreviewAt' }, { '  disk only, unsaved edits are not in it' })
      put({})
      for line in last.output:gmatch('[^\n]+') do
        if #lines > 3000 then put({ { '[Output truncated]', 'SfAsk' } }); break end
        line = results.plain(line)
        local place = results.location(line, changes.root)
        local shown = vim.fn.strtrans(line:sub(1, 4096)) .. (#line > 4096 and ' …' or '')
        put({ { ' ' .. shown, matched and bad and line:match('^%s*%a*Error:') and 'SfGone' or 'SfNote' } }, place)
        local from, to = lines[#lines]:find(place and place.path or '\0', 1, true)
        if from then
          to = lines[#lines]:match('^:%d+()', to + 1) or to + 1
          table.insert(spans, { #lines, from - 1, to - 1, 'SfPath' })
        end
      end
    end
    local ran = { '  run at ' .. last.time:match('%S+$'), 'SfNote' }
    local tint = matched and last.group or vim.g.sf_check_group
    local about = { { { last.command, 'SfPreviewAt' }, ran }, { { last.command, 'SfPreviewAt' } }, { { label, tint } } }
    -- Outside the tab nothing may read as current that is not.
    if not matched then
      about = { { about[1][1], ran, right = { { label, tint } } }, { about[1][1], right = { { label, tint } } }, { { label, tint } } }
    end
    -- Later status updates repaint the same run under a summary of another height; keep the reader's line.
    local same = below and viewer.run == last and viewer.below
    local moved = same and below - viewer.below
    viewer.places, viewer.run, viewer.below = places, last, below
    viewer.repaint = function() draw() end
    paint(viewer, lines, {
      spans = spans, states = states, strong = strong, about = about, line = first, moved = moved, quiet = not last.output,
      hints = last.busy and 'Tab next tab · Esc close' or 'Enter open · R run again · c command · '
        .. (last.before and last.before == last.after and 'r compare · ' or '') .. 'Tab next tab',
    })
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
          draw('unverified', 'Snapshot unavailable · historical result only.')
        elseif run.before ~= run.after then
          draw('STALE', 'The checkout changed during this run.')
        elseif current ~= run.after then
          draw('STALE', 'The checkout differs from the tested snapshot.')
        elseif run.disturbed or (run.seen and not vim.deep_equal(run.seen, observe(run))) then
          draw('unverified', 'The checkout may have changed during the comparison.')
        elseif not run.seen then
          draw('unverified', 'Matched at ' .. os.date('%H:%M:%S') .. ' · checkout monitoring unavailable')
        else
          local when = completing and 'matched at completion' or 'matched at ' .. os.date('%H:%M:%S')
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
    draw('unverified', 'The checkout may have changed.')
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
      d.repaint = function()
        local lines = {}
        for _, line in ipairs({ { { 'No local check recorded.', 'SfText' } },
          { { 'c', 'SfText' }, { ' then a command, for example: npm test -- send.test.ts' } },
          { { 'It runs here as you, exactly as typed, without a shell.' } } }) do
          vim.list_extend(lines, drawer.wrap(line, drawer.room(d)))
        end
        paint(d, {}, { head = vim.list_extend({ {} }, lines), quiet = true, about = { { { 'No check yet', 'SfPreviewAt' } } },
          hints = 'c command · Tab next tab · Esc close' })
      end
      return d.repaint()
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
        last.group = (failed > 0 or code ~= 0 or signal ~= 0) and 'SfGone' or 'SfPassed'
        last.outcome = code == -1 and 'unavailable' or code == 124 and 'timeout'
          or signal ~= 0 and 'interrupted' or last.group == 'SfGone' and 'failed' or 'passed'
        compare(true)
      end)
    end)
  end
  function _G.SourceFirstChecking() return last ~= nil and last.busy == true end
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
