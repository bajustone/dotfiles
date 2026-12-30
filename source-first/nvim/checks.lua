-- Run only user-entered argv, never a command inferred from project files or Pi.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local helper, results = here .. '/../evidence.py', dofile(here .. '/results.lua')
return function(changes, columns, paint)
  local last, viewer, generation
  local function fingerprint(done)
    changes.run({ 'python3', '-B', helper }, { timeout = 12000, limit = 256 }, function(code, out, clipped, signal)
      local value = vim.trim(out)
      if code == 0 and signal == 0 and not clipped and #value == 64 and value:match('^%x+$') then
        done(value)
      else done(nil) end
    end)
  end

  -- Failures first, then the rest, then the output they were read from.
  local function draw(status)
    if last then last.status = status end
    if not viewer or not last then return end
    local counts, words = last.counts or {}, {}
    for _, word in ipairs({ 'failed', 'passed', 'skipped' }) do
      if (counts[word] or 0) > 0 then table.insert(words, counts[word] .. ' ' .. word) end
    end
    local lines = {
      ' $ ' .. last.command .. '   ·   ' .. last.state .. (#words > 0 and '   ·   ' .. table.concat(words, ', ') or ''),
      ' ' .. status .. ' · disk only, unsaved buffers excluded',
    }
    local hl, spans, places, states = { 'SfReviewHead' }, {}, {}, {}
    -- Orange only when the result no longer describes these files.
    if status:find('STALE', 1, true) or status:find('unavailable', 1, true) then hl[2] = 'SfReviewWarn'
    else spans[1] = { 2, 0, #lines[2], 'SfNote' } end
    local function put(text, target) table.insert(lines, text); places[#lines] = target end
    local first
    if last.output then
      put('')
      local text, names, marks = columns(vim.tbl_map(function(row)
        local about = row.count and row.count .. ' tests' or row.path ~= row.name and row.path or ''
        return { vim.fn.strtrans(row.name):sub(1, 400), vim.fn.strtrans(about), row.status,
          ({ failed = 'SfFailed', passed = 'SfPassed', skipped = 'SfNote' })[row.status] }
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
    paint(viewer, last.summary or last.state, lines, hl, spans, same and 'keep' or first, states)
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

  local function show(d)
    viewer = d
    if not last then
      paint(d, nil, { ' No local check recorded.', ' Press c and type a command, for example: npm test -- send.test.ts',
        ' It runs here as you, exactly as typed, without a shell.' })
      return
    end
    generation = {}
    if last.busy then draw('Running · closing this view will not interrupt the check'); return end
    if not last.after or not last.before then draw('Snapshot unavailable · historical result only'); return end
    if last.before ~= last.after then draw('STALE · checkout changed during this run'); return end
    local token = generation
    draw('Comparing current checkout…')
    fingerprint(function(current)
      if generation ~= token then return end
      if not current then draw('Snapshot unavailable · historical result only')
      elseif current ~= last.after then draw('STALE · checkout differs from tested snapshot')
      else draw('Matched at ' .. os.date('%H:%M:%S') .. ' · ' .. current:sub(1, 12) .. ' · r to compare again') end
    end)
  end

  local function start(args)
    if last and last.busy then vim.notify('A local check is already running.', vim.log.levels.WARN); return end
    generation = {}
    last = {
      time = os.date('%Y-%m-%d %H:%M:%S'), state = 'starting', busy = true,
      args = args,
    }
    -- Quote anything whose spaces or symbols would otherwise mislead.
    last.command = table.concat(vim.tbl_map(function(arg)
      return arg:match('^[%w%-_./:=@,+]+$') and arg or vim.fn.strtrans(vim.json.encode(arg))
    end, args), ' ')
    vim.g.sf_check, vim.g.sf_check_group = 'checking…', 'SfChanged'
    vim.cmd.redrawstatus()
    draw('Recording checkout snapshot…')
    fingerprint(function(before)
      last.before, last.state = before, 'running'
      draw('Running · closing this view will not interrupt the check')
      changes.run(args, { timeout = 120000, merge = true }, function(code, output, clipped, signal)
        last.output, last.clipped = output, clipped
        last.state = code == -1 and 'failed to start' or code == 124 and 'timeout / exit 124'
          or signal ~= 0 and ('signal ' .. signal) or ('exit ' .. code)
        last.rows, last.total, last.counts = results.read(output)
        -- Never let a tidy list outrank the exit status, or the other way round.
        local failed, passed = last.counts.failed, last.counts.passed
        last.summary = failed > 0 and failed .. ' failed' or code == 0 and signal == 0 and passed > 0 and passed .. ' passed' or last.state
        fingerprint(function(after)
          last.after, last.busy = after, false
          vim.g.sf_check = 'last check ' .. last.summary
          vim.g.sf_check_group = (failed > 0 or code ~= 0 or signal ~= 0) and 'SfGone' or 'SfNew'
          changes.refresh()
          local state = not before or not after
          draw(state and 'Snapshot unavailable · historical result only'
            or before ~= after and 'STALE · checkout changed during this run'
            or 'At completion · ' .. after:sub(1, 12) .. ' · r to compare again')
          vim.notify('Check: ' .. last.state .. (last.summary ~= last.state and ', ' .. last.summary or '') .. ' · Space gt for evidence')
        end)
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
