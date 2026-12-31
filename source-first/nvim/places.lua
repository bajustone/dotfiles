-- Open code that the paired conversation mentions: pushed by F9 in Pi, or pulled
-- with Space po. Either way the reader chose it, and it opens in a source window.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local api, fn, uv = vim.api, vim.fn, vim.uv
local root = uv.fs_realpath(uv.cwd())
local ns = api.nvim_create_namespace('SourceFirstPlace')

local function source_window()
  local function usable(win)
    return api.nvim_win_get_config(win).relative == ''
      and not ({ NvimTree = true, qf = true, sfReview = true })[vim.bo[api.nvim_win_get_buf(win)].filetype]
  end
  local current = api.nvim_get_current_win()
  if usable(current) then return current end
  for _, win in ipairs(api.nvim_tabpage_list_wins(0)) do
    if usable(win) then return win end
  end
  vim.cmd('rightbelow vsplit')
  return api.nvim_get_current_win()
end

local function open(place)
  local path = type(place.path) == 'string' and uv.fs_realpath(root .. '/' .. place.path)
  local stat = path and uv.fs_stat(path)
  if not stat or stat.type ~= 'file' or not vim.startswith(path, root .. '/') then return 'not a file in this checkout' end
  if fn.getcmdtype() ~= '' then return 'finish the command line in Neovim first' end
  vim.cmd.stopinsert()
  api.nvim_set_current_win(source_window())
  vim.cmd("normal! m'")
  if uv.fs_realpath(api.nvim_buf_get_name(0)) ~= path then
    local ok, err = pcall(vim.cmd.edit, fn.fnameescape(fn.fnamemodify(path, ':.')))
    if not ok then return (tostring(err):gsub('\n.*', '')) end
  end
  if type(place.line) == 'number' then
    local line = math.max(1, math.min(place.line, api.nvim_buf_line_count(0)))
    api.nvim_win_set_cursor(0, { line, 0 })
    vim.cmd('normal! ^zvzz')
    vim.hl.range(0, ns, 'Visual', { line - 1, 0 }, { line - 1, -1 }, { regtype = 'V', timeout = 900 })
  end
end

-- Called by the paired Pi through this editor's own socket. Base64 keeps every
-- path out of the expression syntax; the pair stops a swapped pane.
function _G.SourceFirstOpen(pair, encoded)
  if pair ~= vim.env.SOURCE_FIRST_PAIR then return 'not the paired editor' end
  local ok, place = pcall(function() return vim.json.decode(vim.base64.decode(encoded)) end)
  if not ok or type(place) ~= 'table' then return 'invalid request' end
  local good, problem = pcall(open, place)
  return good and (problem or 'ok') or 'could not open the file'
end

local function choose(places)
  local function label(p) return p.path .. (p.line and ':' .. p.line or '') end
  local has, pickers = pcall(require, 'telescope.pickers')
  if not has then
    return vim.ui.select(places, { prompt = 'Mentioned by Pi', format_item = label },
      function(p) if p then open(p) end end)
  end
  local conf, actions = require('telescope.config').values, require('telescope.actions')
  local width = 0
  for _, p in ipairs(places) do width = math.max(width, vim.fn.strdisplaywidth(label(p))) end
  local display = require('telescope.pickers.entry_display').create({
    separator = '  ', items = { { width = math.min(width, 48) }, { remaining = true } },
  })
  pickers.new({}, {
    prompt_title = 'Mentioned by Pi',
    finder = require('telescope.finders').new_table({ results = places, entry_maker = function(p)
      return {
        value = p, ordinal = label(p) .. ' ' .. (p.text or ''), path = root .. '/' .. p.path, lnum = p.line,
        display = function() return display({ { label(p), 'Directory' }, { p.text or '', 'Comment' } }) end,
      }
    end }),
    sorter = conf.generic_sorter({}),
    previewer = conf.grep_previewer({}),
    attach_mappings = function(prompt)
      actions.select_default:replace(function()
        local entry = require('telescope.actions.state').get_selected_entry()
        actions.close(prompt)
        local problem = entry and open(entry.value)
        if problem then vim.notify('Pi: ' .. problem, vim.log.levels.WARN) end
      end)
      return true
    end,
  }):find()
end

vim.keymap.set('n', '<leader>po', function()
  local op, finish = SourceFirstLog.request('places')
  local request = vim.json.encode({ kind = 'places', op = op, pid = fn.getpid(), parent = uv.os_getppid() })
  vim.system({ here .. '/../run', 'context' }, { stdin = request, text = true, timeout = 5500 },
    vim.schedule_wrap(function(result)
      finish(result)
      local ok, places = pcall(vim.json.decode, result.stdout or '', { luanil = { object = true } })
      if result.code ~= 0 or not ok then
        local message = vim.trim(result.stderr or '')
        return vim.notify('Pi: ' .. (message ~= '' and message or 'no answer from the paired lead'), vim.log.levels.WARN)
      end
      if #places == 0 then return vim.notify('Pi: no files mentioned in the latest replies') end
      choose(places)
    end))
end, { desc = 'Pi: open code it mentioned' })
return { source_window = source_window, open = open }
