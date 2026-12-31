-- One change in its file, over the source window while the drawer has the keys. It is a float of the same size, so
-- the window below keeps its buffer, cursor, folds, marks and options without anything to put back.
local api, fn = vim.api, vim.fn
local ns = api.nvim_create_namespace('SourceFirstPreview')
local M = {}
local shown -- { win, buf, host, file, row, all }

local function literal(text) return (fn.strtrans(text):gsub('%%', '%%%%')) end

function _G.SourceFirstPreviewTitle()
  local p = shown
  if not p then return '' end
  local row = p.row
  local path = fn.strtrans((row.file.old and row.file.old .. ' → ' or '') .. row.path)
  local at, file = 'change ' .. p.at .. ' of ' .. #p.all.rows, '  ·  file ' .. row.file.index .. ' of ' .. #p.all.files
  local room = api.nvim_win_get_width(p.host) - 5 - fn.strdisplaywidth(at)
  -- Another worktree's file looks like yours, so its name and that you cannot edit it stay the longest.
  local owner, only = '', ''
  if p.all.owner then
    only = '%#SfAsk#read only%#SfNote#  ·  '
    owner = SourceFirstClip(fn.strtrans(p.all.owner), math.max(8, math.floor(room / 3)), true)
    room = room - fn.strdisplaywidth(owner) - 16
    owner = '%#SfPath#' .. literal(owner) .. '%#SfNote#  '
    if room < 12 then at, room = '', room + fn.strdisplaywidth(at) + 5; only = '%#SfAsk#read only' end
  end
  if room - fn.strdisplaywidth(file) < 24 then file = '' end
  room = room - fn.strdisplaywidth(file)
  path = SourceFirstClip(path, room, true)
  local slash = path:match('^.*()/') or 0
  local name = row.symbol and fn.strdisplaywidth(path .. ' › ' .. row.symbol) <= room and ' › ' .. literal(row.symbol) or ''
  -- Not drawn as the pane with the keys while they are in the list.
  local on = SourceFirstFocused(p.win) and '%#SfEdge#▍%#SfNote# ' or '%#SfNote#  '
  return on .. owner .. literal(path:sub(1, slash)) .. '%#SfPreviewAt#' .. literal(path:sub(slash + 1)) .. '%#SfNote#' .. name
    .. '%=  ' .. only .. '%#SfPreviewAt#' .. at .. '%#SfNote#' .. file .. '  '
end

-- A bar for the file's other changes, the number, and + or − for this one.
function _G.SourceFirstPreviewColumn()
  local p, line = shown, vim.v.lnum
  if not p or p.plain then return '' end
  if vim.v.virtnum < 0 then return '%#SfLandedGone# ' .. (' '):rep(p.wide) .. ' − ' end
  local mine = p.mine and line >= p.mine[1] and line <= p.mine[2]
  local bar = p.bars[line]
  local number = ('%' .. p.wide .. 'd'):format(line)
  if mine then
    local tint = p.gone and '%#SfLandedGone#' or '%#SfPreviewNew#'
    return tint .. ' ' .. (p.gone and tint or '%#SfPreviewNr#') .. number .. tint .. (p.gone and ' − ' or ' + ')
  end
  return (bar and '%#' .. bar .. '#▎' or ' ') .. '%#LineNr#' .. number .. '   '
end

local function place(p)
  local bar = vim.wo[p.host].winbar ~= '' and 1 or 0
  local config = { relative = 'win', win = p.host, row = -bar, col = 0, width = api.nvim_win_get_width(p.host), height = fn.winheight(p.host) + bar,
    focusable = p.all.owner ~= nil } -- your own file is in the window below; another worktree's is only here
  if p.win and api.nvim_win_is_valid(p.win) then return api.nvim_win_set_config(p.win, config) end
  p.win = api.nvim_open_win(p.buf, false, vim.tbl_extend('error', config, {
    style = 'minimal', border = 'none', zindex = 20, noautocmd = true,
  }))
  for option, value in pairs({
    winbar = '%{%v:lua.SourceFirstPreviewTitle()%}', statuscolumn = '%{%v:lua.SourceFirstPreviewColumn()%}', number = true, wrap = false,
    scrolloff = 0, sidescrolloff = 0, foldenable = false, cursorline = false, list = false, spell = false,
    winhl = 'NormalFloat:SfQuiet,EndOfBuffer:SfQuiet,WinBar:WinBarNC',
  }) do vim.wo[p.win][option] = value end
end

local sentences = {
  binary = 'A binary file. There is no text to compare.',
  large = 'Too large to show here. Space gv compares the saved file with HEAD.',
  missing = 'The old text is no longer in this repository.',
}
local function sentence(f)
  if f.kind == 'same' then return 'Only the file mode changed: ' .. f.modes[1] .. ' → ' .. f.modes[2] .. '.' end
  if f.kind == 'submodule' then
    local from, to = unpack(f.oids)
    return f.status == 'A' and 'A new submodule at ' .. to .. '.' or f.status == 'D' and 'A submodule was removed. It was at ' .. from .. '.'
      or 'The submodule moved from ' .. from .. ' to ' .. to .. '.'
  end
  return sentences[f.kind] or #f.after == 0 and #f.before == 0 and 'An empty file.' or nil
end

local function load(p, f)
  p.file, p.gone, p.bars = f, f.status == 'D', {}
  local said = sentence(f)
  p.plain = said ~= nil
  local lines = said and { '', '  ' .. said } or p.gone and f.before or f.after
  vim.treesitter.stop(p.buf)
  vim.bo[p.buf].syntax = ''
  vim.bo[p.buf].modifiable = true
  -- Text never holds a line break or a NUL here, except where a file is not quite text.
  api.nvim_buf_set_lines(p.buf, 0, -1, false, #lines > 0 and lines or { '' })
  vim.bo[p.buf].modifiable = false
  p.wide = math.max(4, #tostring(#lines))
  vim.bo[p.buf].tabstop = vim.go.tabstop
  for _, buf in ipairs(api.nvim_list_bufs()) do
    if api.nvim_buf_is_loaded(buf) and api.nvim_buf_get_name(buf) == p.root .. '/' .. f.path then vim.bo[p.buf].tabstop = vim.bo[buf].tabstop end
  end
  if said then return end
  for _, h in ipairs(f.hunks) do
    if h[4] == 0 then p.bars[math.max(1, math.min(h[3] + 1, #lines))] = 'SfGone' end
    for line = h[3], h[3] + h[4] - 1 do p.bars[line] = h[2] == 0 and 'SfNew' or 'SfChanged' end
  end
  -- The filetype itself stays unset: it would start language servers and plugins.
  local filetype = vim.filetype.match({ filename = f.path })
  if p.gone or not filetype or api.nvim_buf_get_offset(p.buf, #lines) > 512 * 1024 then return end
  local lang = vim.treesitter.language.get_lang(filetype)
  if lang then pcall(vim.treesitter.start, p.buf, lang) end
end

-- Start in the upper third and fit whole, or stay put if all of it is in view already.
local function scroll(p, line, removed, added, same)
  local rows, size = fn.winheight(p.win), removed + added
  local view = api.nvim_win_call(p.win, fn.winsaveview)
  local top = view.topline
  if not same or view.topfill > 0 or line - top < (removed > 0 and 1 or 0) or line - top + size > rows then
    local above = size > rows and 2 or math.min(math.floor(rows / 4), rows - size)
    top = math.max(1, line - above)
  end
  local last = api.nvim_buf_line_count(p.buf)
  top = math.min(top, last)
  -- Neovim hides lines above the first one unless it is told how many to show.
  local fill = top == line and removed or 0
  local cursor = math.min(line, last)
  if cursor - top + removed >= rows then cursor = top end
  api.nvim_win_call(p.win, function() fn.winrestview({ topline = top, topfill = fill, lnum = cursor, col = 0, leftcol = 0 }) end)
end

local function expand(text, tabstop, width)
  local out, wide = '', 0
  for part, tab in text:gmatch('([^\t]*)(\t?)') do
    if wide >= width then break end
    part = fn.strtrans(fn.strcharpart(part, 0, width))
    out, wide = out .. part, wide + fn.strdisplaywidth(part)
    if tab ~= '' then
      local gap = tabstop - wide % tabstop
      out, wide = out .. (' '):rep(gap), wide + gap
    end
  end
  return out, wide
end

-- host is the window to cover, all what changes.compare() found, at the number of the row in it.
local function show(host, root, all, at)
  local row = all.rows[at]
  if not row or not host then return M.hide() end
  if shown and shown.host ~= host then M.hide() end
  local p = shown
  if not p then
    p = { host = host, root = root, buf = api.nvim_create_buf(false, true) }
    vim.bo[p.buf].undolevels = -1
    shown = p
  end
  local same = p.file == row.file
  p.all, p.at, p.row = all, at, row
  if not same then load(p, row.file) end
  place(p)
  vim.wo[p.win].cursorline = false
  api.nvim_buf_clear_namespace(p.buf, ns, 0, -1)
  local h = row.hunk
  p.mine = nil
  if not h or p.plain then scroll(p, 1, 0, 1, same)
  else
    local first, removed, added = h[4] == 0 and h[3] + 1 or h[3], h[2], h[4]
    if p.gone then first, removed, added = 1, 0, h[2] end
    if added > 0 then
      p.mine = { first, first + added - 1 }
      -- line_hl_group includes the end row, even at column zero.
      api.nvim_buf_set_extmark(p.buf, ns, first - 1, 0, {
        end_row = first + added - 2, line_hl_group = p.gone and 'SfLandedGone' or 'SfLanded', priority = 5,
      })
    end
    if removed > 0 then
      local old, width = {}, api.nvim_win_get_width(p.win)
      for i = h[1], h[1] + removed - 1 do
        local text, wide = expand(row.file.before[i], vim.bo[p.buf].tabstop, width)
        table.insert(old, { { text .. (' '):rep(width - wide), 'SfLandedGone' } })
      end
      local last = api.nvim_buf_line_count(p.buf)
      -- After the last line there is no line to stand above.
      api.nvim_buf_set_extmark(p.buf, ns, math.min(first, last) - 1, 0, { virt_lines = old, virt_lines_above = first <= last })
    end
    scroll(p, first, removed, added, same)
  end
  vim.cmd.redrawstatus()
end

function M.show(host, root, all, at)
  -- Suppress BufNew and Syntax too, not just the events of opening a window.
  vim._with({ noautocmd = true, keepalt = true, keepjumps = true }, function() show(host, root, all, at) end)
end

-- The code of another worktree can be entered, with a key or the mouse, to search, select and yank.
-- down goes back to the list, up to your own file.
function M.open(down, up)
  local p = shown
  if not p or not p.all.owner or p.open then return end
  p.open = true
  vim.b[p.buf].sf_hints = 'v select · y yank · / search · Esc back to list · Ctrl-K your file'
  for keys, go in pairs({ [{ '<Esc>', 'q', '<M-C-j>', '<C-j>' }] = down, [{ '<M-C-k>', '<C-k>' }] = up }) do
    for _, key in ipairs(keys) do vim.keymap.set('n', key, go, { buffer = p.buf, nowait = true, silent = true, desc = go == down and 'Back to the list' or 'Your file' }) end
  end
  api.nvim_create_autocmd('WinEnter', { buffer = p.buf, callback = function() vim.wo[p.win].cursorline = true end })
end
function M.enter()
  if not shown or not shown.open or not api.nvim_win_is_valid(shown.win) then return false end
  api.nvim_set_current_win(shown.win)
  return true
end

function M.scroll(key)
  if not shown then return end
  api.nvim_win_call(shown.win, function() vim.cmd('noautocmd keepjumps normal! ' .. api.nvim_replace_termcodes(key, true, false, true)) end)
end

function M.hide()
  local p = shown
  shown = nil
  if not p then return end
  vim._with({ noautocmd = true }, function()
    if p.win and api.nvim_win_is_valid(p.win) then api.nvim_win_close(p.win, true) end
    if api.nvim_buf_is_valid(p.buf) then api.nvim_buf_delete(p.buf, { force = true }) end
  end)
end

return M
