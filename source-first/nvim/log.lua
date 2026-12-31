-- What happened and why, never what you were working on. The same entries as pi/log.ts;
-- core/log-codes.ts explains each code. Logging never fails, waits or retries.
local uv = vim.uv
local M = { loaded = false }
local pair = vim.env.SOURCE_FIRST_PAIR or ''
local on = #pair == 32 and pair:match('^%x+$') ~= nil
local dir = (vim.env.XDG_STATE_HOME or vim.env.HOME .. '/.local/state') .. '/source-first/logs'
local pid = uv.os_getpid()
local limit = 512 * 1024
local short = function(text) return vim.fn.sha256(text):sub(1, 8) end
local id = short(pid .. ':' .. uv.hrtime()):sub(1, 6)
local scope = ('"ws":"%s","pair":"%s"'):format(short(uv.fs_realpath(uv.cwd() or '.') or ''), short(pair))
local ready, lost, torn = false, 0, false

local function private()
  local info = uv.fs_lstat(dir)
  return info and info.type == 'directory' and info.uid == uv.getuid() and info.mode % 64 == 0
end

local function append(text)
  if not ready then
    vim.fn.mkdir(dir, 'p', 448) -- 0700
    if not private() then return false end
    ready = true
  end
  local base = ('%s/nvim-%s-%d-%s'):format(dir, os.date('!%Y%m%d'), pid, id)
  local info = uv.fs_lstat(base .. '.jsonl')
  if info and info.type ~= 'file' then return false end
  if info and info.size > limit then uv.fs_rename(base .. '.jsonl', base .. '.old.jsonl') end
  local fd = uv.fs_open(base .. '.jsonl', 'a', 384) -- 0600
  if not fd then return false end
  local written = uv.fs_write(fd, text)
  uv.fs_close(fd)
  if written ~= #text then torn = torn or (written or 0) > 0 end
  return written == #text
end

local function line(code, fields)
  local sec, usec = uv.gettimeofday()
  local parts = { ('{"at":%d%03d,"from":"nvim","pid":%d,"code":"%s"'):format(sec, math.floor(usec / 1000), pid, code) }
  for _, name in ipairs({ 'op', 'kind' }) do
    if fields[name] and fields[name]:match('^[a-z0-9_]+$') then table.insert(parts, ('"%s":"%s"'):format(name, fields[name])) end
  end
  for _, name in ipairs({ 'ms', 'cpu', 'n' }) do
    if fields[name] then table.insert(parts, ('"%s":%d'):format(name, math.max(0, math.floor(fields[name])))) end
  end
  return table.concat(parts, ',') .. ',' .. scope .. '}\n'
end

function M.write(code, fields)
  if not on or uv.fs_stat(dir .. '/off') then return end
  local text = (torn and '\n' or '') .. (lost > 0 and line('log.lost', { n = lost }) or '') .. line(code, fields or {})
  -- The directory may have been cleared since the last entry, so try once more from the start.
  for _ = 1, 2 do
    local ok, done = pcall(append, text)
    if ok and done then lost, torn = 0, false; return end
    ready = false
  end
  lost = lost + 1
end

-- The helper's exit codes, from core/log-codes.ts.
local exits = {
  [0] = 'ok', [10] = 'refused', [11] = 'timeout', [12] = 'unreachable', [13] = 'bad_reply', [14] = 'stale',
  [15] = 'unpaired', [16] = 'bad_request', [17] = 'tmux_failed', [124] = 'helper_timeout',
}
local polled = 'ok'
--- Follow one request to Pi. Returns its ID and what to call with the result. The Agents
--- drawer asks every two seconds, so there only a change of the outcome is written.
function M.request(kind)
  local op, began = short(id .. uv.hrtime()), uv.hrtime()
  local poll = kind == 'inspect'
  if not poll then M.write('bridge.sent', { op = op, kind = kind }) end
  return op, function(result)
    local outcome = exits[result.code] or 'helper_failed'
    if poll then
      if outcome == polled then return end
      polled = outcome
    end
    M.write('bridge.' .. outcome, { op = op, kind = kind, ms = (uv.hrtime() - began) / 1e6 })
  end
end

if on then
  local group = vim.api.nvim_create_augroup('SourceFirstLog', { clear = true })
  vim.api.nvim_create_autocmd('VimEnter', { group = group, callback = function()
    M.write(M.loaded and 'editor.started' or 'editor.config_failed')
  end })
  vim.api.nvim_create_autocmd('VimLeavePre', { group = group, callback = function() M.write('editor.exited') end })
  -- A stuck editor cannot say so. It can say afterwards how long it did nothing, and whether it was busy.
  local function used()
    local usage = uv.getrusage()
    return (usage.utime.sec + usage.stime.sec) * 1000 + (usage.utime.usec + usage.stime.usec) / 1000
  end
  local last, cpu = uv.hrtime(), used()
  uv.new_timer():start(1000, 1000, function()
    local now = uv.hrtime()
    local gap = (now - last) / 1e6 - 1000
    if gap > 2000 then pcall(M.write, 'editor.paused', { ms = gap, cpu = used() - cpu }) end
    last, cpu = now, used()
  end)
end
return M
