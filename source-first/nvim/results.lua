-- Read individual test results from what a runner printed. Only recognised lines
-- become rows; the runner's own totals are quoted, never recalculated.
local M = {}

local marks = { ['✓'] = 'passed', ['✔'] = 'passed', ['√'] = 'passed', ['✕'] = 'failed', ['✖'] = 'failed',
  ['×'] = 'failed', ['✗'] = 'failed', ['○'] = 'skipped', ['↓'] = 'skipped', ['﹣'] = 'skipped' }
local words = { ok = 'passed', PASS = 'passed', PASSED = 'passed', XPASS = 'passed', FAIL = 'failed', FAILED = 'failed',
  ERROR = 'failed', SKIP = 'skipped', SKIPPED = 'skipped', XFAIL = 'skipped', ignored = 'skipped', skipped = 'skipped' }

-- Colour codes and progress redraws are for terminals.
function M.plain(line)
  line = line:gsub('\27%[[%d;:?]*[%a]', ''):gsub('\27%][^\7\27]*[\7]?', ''):gsub('\r+$', '')
  return (line:gsub('^.*\r', ''))
end

local function trim(name)
  name = vim.trim(name):gsub('%s+#%s*[Ss][Kk][Ii][Pp].*$', '')
  return (name:gsub('%s+%(?%d+%.?%d*%s*m?s%)?$', ''))
end

local function total(line)
  local text = vim.trim((line:gsub('^=+ ', ''):gsub(' =+$', '')))
  if text:match('^test result:') or text:match('^Ran %d+ tests? in') or text:match('^Tests:?%s+%d') or text:match('^Tests%s+.*%d+ passed')
    or text:match('^%d+ %a+.* in [%d.]+%s*s') or text:match('^FAILED %(') or text:match('All tests passed!$') or text:match('Some tests failed%.$') then
    return text
  end
end

-- Returns rows of { status, name, path }, the runner's own totals, and counts.
function M.read(output)
  local rows, files, totals, known, suites = {}, {}, {}, {}, {}
  local node, summary = {}, false
  local function add(status, name, path, again)
    name = trim(name)
    if name == '' or #rows >= 2000 then return end
    -- Closing summaries name each failure again. Two real tests may share a title.
    if again and known[status .. name] then return end
    known[status .. name] = true
    table.insert(rows, { status = status, name = name, path = path })
  end
  for raw in output:gmatch('[^\n]+') do
    local line = M.plain(raw)
    local indent, mark, rest = line:match('^(%s*)([^%s%w%p]+)%s+(.+)$')
    local quoted = total(line)
    if quoted then table.insert(totals, quoted) end
    if mark == 'ℹ' then
      local word, n = rest:match('^(%a+) (%d+)$')
      if word == 'pass' or word == 'fail' or word == 'skipped' then table.insert(node, n .. ' ' .. word) end
    elseif mark == '▶' then
      table.insert(suites, { #indent, trim(rest) })
    elseif rest and rest:match('^failing tests:') then
      summary = true
    elseif mark == '❯' and rest:match('^%S+ %(%d+ tests?.*%)') then
      -- Vitest lists only the failures of such a file; say how many others ran.
      local path, count, note = rest:match('^(%S+) %((%d+) tests?(.-)%)')
      local others = tonumber(count) - tonumber(note:match('(%d+) failed') or 0) - tonumber(note:match('(%d+) skipped') or 0)
      if others > 0 then table.insert(rows, { status = 'passed', name = path .. ' · other tests', path = path, count = others }) end
    elseif marks[mark] and not summary then
      local suite = suites[#suites]
      local path, count = rest:match('^(%S+%.%w+) %((%d+) tests?%)')
      if suite and suite[1] == #indent and suite[2] == trim(rest) then
        table.remove(suites) -- the closing line of a group, not a test
      elseif path then
        table.insert(rows, { status = marks[mark], name = path, path = path, count = tonumber(count) })
      else
        add(marks[mark], rest, rest:match('^(%S+%.%w+) > '))
      end
    else
      local text = vim.trim(line)
      local no, tap = text:match('^(n?o?t? ?)ok %d+%s*%-?%s*(.*)$')
      local cargo, result = text:match('^test (.+) %.%.%. (%a+)')
      local go, func = text:match('^%-%-%- (%u+): (%S+)')
      local node_id, state = text:match('^(%S+::.-) (%u+)%f[^%u]')
      local short, id = text:match('^(%u+) (%S+::%S+)')
      local unit, how = text:match('^(%S+) %(.-%)%s+%.%.%. (%a+)')
      local label, said = text:match('^(%a+): (.+)$')
      local dart = text:match('^%d+:%d+ %+%d+.-: (.+) %[E%]$')
      local whole, file = text:match('^(%u+)%s+(%S+)')
      if tap and (no == '' or no == 'not ') then
        add(tap:match('#%s*[Ss][Kk][Ii][Pp]') and 'skipped' or no == '' and 'passed' or 'failed', tap)
      elseif cargo and words[result] then add(words[result], (cargo:gsub(' %- should panic$', '')))
      elseif go and words[go] then add(words[go], func)
      elseif node_id and words[state] then add(words[state], node_id, node_id:match('^(.-)::'))
      elseif (short == 'FAILED' or short == 'ERROR') and id then add('failed', id, id:match('^(.-)::'), true)
      elseif unit and words[how] then add(words[how], unit)
      -- A log line such as "ERROR: no connection" is not a test.
      elseif label == 'ok' or label == 'PASS' or label == 'FAIL' or label == 'SKIP'
          or label == 'ERROR' and said:match('^%S+ %([%w_.]+%)$') then
        add(words[label], said:match('^(%S+) %([%w_.]+%)$') or said, nil, words[label] == 'failed')
      elseif dart then add('failed', dart)
      elseif (whole == 'PASS' or whole == 'FAIL') and file then
        table.insert(files, { status = words[whole], name = file, path = file, file = true })
      elseif text:match('^ok%s+%S+%s+[%d(]') then
        table.insert(files, { status = 'passed', name = text:match('^ok%s+(%S+)'), file = true })
      end
    end
  end
  if #rows == 0 then rows = files end
  if #node > 0 then table.insert(totals, table.concat(node, ' · ')) end
  local counts = { passed = 0, failed = 0, skipped = 0 }
  for _, row in ipairs(rows) do counts[row.status] = counts[row.status] + (row.count or 1) end
  local order, place = { failed = 1, passed = 2, skipped = 3 }, {}
  for i, row in ipairs(rows) do place[row] = i end
  table.sort(rows, function(a, b)
    if a.status ~= b.status then return order[a.status] < order[b.status] end
    return place[a] < place[b]
  end)
  return rows, totals[#totals], counts
end

-- What to search for to find a test's source, most specific first.
function M.needles(row)
  local name = row.name:gsub(' · other tests$', '')
  local last = name:match('.*::(.+)$') or name:match('.* > (.+)$') or name:match('.* › (.+)$') or name
  local bare = last:gsub('%[.*%]$', '')
  if row.file or row.name:find(' · other tests', 1, true) or name == row.path then return {} end
  if bare:match('^[%w_]+$') or bare:match('^[%w_]+/') then
    bare = bare:match('^[%w_]+')
    return { 'def ' .. bare .. '(', 'fn ' .. bare .. '(', 'func ' .. bare .. '(', bare }
  end
  return { last }
end

-- The first place in this checkout that a line of output points at.
function M.location(line, root)
  local file, at = line:match('File "([^"]+)", line (%d+)')
  if file then file = file:gsub('^' .. vim.pesc(root) .. '/', '')
    if vim.uv.fs_stat(root .. '/' .. file) then return { path = file, line = tonumber(at) } end
  end
  for path, number in line:gmatch('([%w_@%-./%[%]()+]+%.%w+):(%d+)') do
    path = path:gsub('^%(+', ''):gsub('^//+', '/'):gsub('^' .. vim.pesc(root) .. '/', ''):gsub('^%./', '')
    local stat = not path:match('^/') and vim.uv.fs_stat(root .. '/' .. path)
    if stat and stat.type == 'file' then return { path = path, line = tonumber(number) } end
  end
end
return M
