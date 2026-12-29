-- Run only user-entered argv, never a command inferred from project files or Pi.
local helper = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h') .. '/evidence.py'
return function(changes, paint)
  local last, viewer, generation
  local function fingerprint(done)
    changes.run({ 'python3', '-B', helper }, { timeout = 12000, limit = 256 }, function(code, out, clipped, signal)
      local value = vim.trim(out)
      if code == 0 and signal == 0 and not clipped and #value == 64 and value:match('^%x+$') then
        done(value)
      else done(nil) end
    end)
  end

  local function draw(status)
    if not viewer or not last then return end
    local lines = { last.command, last.time .. ' · ' .. changes.root, 'Disk only · unsaved buffers excluded', status }
    local hl = { 'SfReviewHead', nil, nil, 'SfReviewWarn' }
    if last.output then
      table.insert(lines, '')
      for line in last.output:gmatch('[^\n]+') do
        if #lines > 3000 then table.insert(lines, '[Output truncated]'); break end
        table.insert(lines, vim.fn.strtrans(line:sub(1, 4096)) .. (#line > 4096 and ' …' or ''))
      end
      if last.clipped then table.insert(lines, '[Output truncated]') end
    end
    paint(viewer, 'Checks · ' .. last.state, lines, hl)
  end

  local function show(d)
    viewer = d
    if not last then
      paint(d, 'Checks', { 'No local check recorded.', 'Run :SourceCheck program args in this trusted checkout.' })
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

  vim.api.nvim_create_user_command('SourceCheck', function(opts)
    if last and last.busy then vim.notify('A local check is already running.', vim.log.levels.WARN); return end
    generation = {}
    last = {
      time = os.date('%Y-%m-%d %H:%M:%S'), state = 'starting', busy = true,
      command = vim.fn.strtrans(vim.json.encode(opts.fargs)),
    }
    vim.g.sf_check = ' · checking…'
    vim.cmd.redrawstatus()
    draw('Recording checkout snapshot…')
    fingerprint(function(before)
      last.before, last.state = before, 'running'
      draw('Running · closing this view will not interrupt the check')
      changes.run(opts.fargs, { timeout = 120000, merge = true }, function(code, output, clipped, signal)
        last.output, last.clipped = output, clipped
        last.state = code == -1 and 'failed to start' or code == 124 and 'timeout / exit 124'
          or signal ~= 0 and ('signal ' .. signal) or ('exit ' .. code)
        fingerprint(function(after)
          last.after, last.busy = after, false
          vim.g.sf_check = ' · last ' .. last.state
          changes.refresh()
          local state = not before or not after
          draw(state and 'Snapshot unavailable · historical result only'
            or before ~= after and 'STALE · checkout changed during this run'
            or 'At completion · ' .. after:sub(1, 12) .. ' · r to compare again')
          vim.notify('Check: ' .. last.state .. ' · Space gt for evidence')
        end)
      end)
    end)
  end, { nargs = '+', desc = 'Run a local check with explicit argv (no shell expansion)' })
  return { show = show }
end
