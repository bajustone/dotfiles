-- Pi and Neovim use one named palette. No dependency on the daily profile.
local root = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h')
local c = vim.json.decode(table.concat(vim.fn.readfile(root .. '/source-first-mocha.json'), '\n')).vars
vim.o.background = 'dark'
vim.g.netrw_banner = 0
vim.o.cursorline = true
vim.o.showmode = false
vim.opt.fillchars:append({ eob = ' ' })

local function hl(groups, fg, bg, bold)
  for name in groups:gmatch('%S+') do
    vim.api.nvim_set_hl(0, name, { fg = fg, bg = bg, bold = bold })
  end
end

-- Enough syntax colour to read by when the pinned runtime, and its theme, is absent.
hl('Statement Keyword PreProc Special', c.mauve)
hl('Function Directory', c.blue)
hl('Identifier @variable', c.text)
hl('Operator DiagnosticHint', c.teal)
hl('String Character', c.green)
hl('Number Boolean Float Constant', c.peach)
hl('Type DiagnosticWarn', c.yellow)
hl('DiagnosticInfo', c.blue)
hl('ErrorMsg DiagnosticError', c.red)

-- Shades of the design that Pi's theme file has no use for.
local shade = { line = '#403554', head = '#29253c' }
local focused = true

-- The keys go to one pane only. Keep the cursor's line visible when that is Pi, but
-- leave the colour to the pane that has them.
local function highlight_focus()
  hl('CursorLine', nil, focused and shade.line or c.panel)
  hl('CursorLineNr', focused and c.crust or c.muted, focused and c.mauve or c.surface, true)
  hl('CursorLineSign', nil, focused and shade.line or c.panel)
  hl('WinBar', c.blue, focused and shade.head or c.mantle)
end

-- Everything specific to this workspace, applied again on top of Catppuccin.
function _G.SourceFirstHighlights()
  vim.g.colors_name = 'source-first-mocha'
  hl('Normal NormalNC SignColumn', c.text, c.base)
  hl('NormalFloat Pmenu', c.text, c.mantle)
  hl('FloatBorder', c.divider, c.mantle)
  hl('WinSeparator', c.divider)
  hl('SfLine', nil, c.panel)
  hl('SfLineNr', c.muted, c.surface, true)
  hl('LineNr NonText', c.subtle)
  hl('Comment', c.subtle)
  hl('Visual PmenuSel', c.text, c.selection)
  hl('Search', c.crust, c.yellow)
  hl('IncSearch CurSearch', c.crust, c.peach)
  hl('Title', c.blue)
  hl('WarningMsg', c.peach)
  hl('WinBarNC', c.muted, c.mantle)
  hl('StatusLineNC', c.muted, c.mantle)
  hl('StatusLine', c.text, c.surface)
  hl('DiffAdd', c.green, c.added)
  hl('DiffDelete', c.red, c.removed)
  hl('DiffChange', c.text, c.pending)
  hl('DiffText', c.yellow, c.selection, true)
  hl('GitSignsAdd', c.green)
  hl('GitSignsUntracked', c.divider) -- marks every line, so it stays in the background
  hl('GitSignsChange', c.yellow)
  hl('GitSignsDelete GitSignsTopdelete', c.red)
  -- Messages beside the code, without the theme's own background and italics.
  hl('DiagnosticVirtualTextError', c.red)
  hl('DiagnosticVirtualTextWarn', c.yellow)
  hl('DiagnosticVirtualTextInfo DiagnosticVirtualTextHint DiagnosticVirtualTextOk', c.muted)
  hl('SfDrawer', c.text, c.mantle)
  hl('SfDrawerLine', nil, c.selection)
  hl('SfTab', c.muted, c.mantle)
  hl('SfTabOn', c.mauve, c.mantle, true)
  hl('SfRowOn', c.mauve, c.selection, true)
  hl('SfNote', c.muted)
  hl('SfText', c.text)
  hl('SfAsk', c.peach)
  hl('SfNew', c.green)
  hl('SfChanged', c.yellow)
  hl('SfGone', c.red)
  hl('SfAgent', c.teal)
  hl('SfPath', c.blue)
  hl('SfPassed', c.green)
  hl('SfFailed', c.red, nil, true)
  hl('SfReviewHead', c.blue, c.mantle, true)
  hl('SfReviewAdd', c.green, c.added)
  hl('SfReviewDel', c.red, c.removed)
  hl('SfReviewWarn', c.peach, c.mantle, true)
  hl('TelescopeNormal', c.text, c.mantle)
  hl('TelescopeBorder TelescopePromptBorder TelescopeResultsBorder TelescopePreviewBorder', c.mauve, c.mantle)
  hl('TelescopeTitle TelescopePromptTitle TelescopeResultsTitle TelescopePreviewTitle TelescopePromptPrefix',
    c.mauve, c.mantle, true)
  hl('TelescopeSelection', c.text, c.selection, true)
  hl('TelescopeSelectionCaret', c.mauve, c.selection, true)
  hl('TelescopeMatching', c.blue, nil, true)
  hl('WhichKeyBorder BlinkCmpMenuBorder BlinkCmpDocBorder', c.mauve, c.mantle)
  hl('WhichKeyTitle', c.mauve, c.mantle, true)
  -- The sidebar sits a shade deeper than the source, so the split needs no border.
  hl('NvimTreeNormal NvimTreeNormalNC NvimTreeEndOfBuffer', c.text, c.mantle)
  hl('NvimTreeWinSeparator', c.mantle, c.mantle)
  hl('NvimTreeCursorLine', nil, c.selection)
  hl('NvimTreeIndentMarker', c.divider)
  hl('NvimTreeFolderName NvimTreeOpenedFolderName NvimTreeEmptyFolderName NvimTreeFolderIcon', c.blue)
  hl('NvimTreeExecFile NvimTreeSpecialFile NvimTreeImageFile NvimTreeSymlink', c.text)
  hl('NvimTreeModifiedIcon', c.peach)
  hl('NvimTreeGitDirtyIcon NvimTreeGitFileDirtyHL NvimTreeGitFolderDirtyHL', c.yellow)
  hl('NvimTreeGitNewIcon NvimTreeGitFileNewHL NvimTreeGitFolderNewHL', c.green)
  hl('NvimTreeGitStagedIcon NvimTreeGitFileStagedHL NvimTreeGitFolderStagedHL', c.teal)
  hl('NvimTreeGitDeletedIcon NvimTreeGitFileDeletedHL NvimTreeGitFolderDeletedHL', c.red)
  hl('NvimTreeGitMergeIcon NvimTreeGitFileMergeHL NvimTreeGitFolderMergeHL', c.peach)
  hl('NvimTreeGitFileIgnoredHL NvimTreeGitFolderIgnoredHL', c.subtle)
  hl('SfTitle', c.mauve, nil, true)
  hl('SnacksDashboardDesc SnacksDashboardFile', c.text)
  hl('SnacksDashboardIcon', c.blue)
  hl('SnacksDashboardKey SnacksDashboardDir', c.subtle)
  hl('SnacksDashboardTitle', c.mauve, nil, true)
  hl('SfHints', c.muted, c.mantle)
  hl('SfHintPi', c.mauve)
  hl('SfEdge', c.mauve)
  hl('SfSymbol', c.text)
  hl('SfDirty', c.peach, nil, true)
  hl('SfLanded', nil, c.added)
  hl('SfLandedBar', c.green, nil, true)
  hl('SfLandedGone', c.red, c.removed)
  hl('SfPreviewPath', c.blue)
  hl('SfPreviewAt', c.text, nil, true)
  hl('SfPreviewNew', c.green, c.added)
  hl('SfPreviewNr', c.text, c.added)
  hl('SfNormal', c.crust, c.mauve, true)
  hl('SfInsert', c.crust, c.green, true)
  hl('SfVisual', c.crust, c.blue, true)
  hl('SfOther', c.crust, c.peach, true)
  hl('SfInactive', c.muted, c.panel, true)
  highlight_focus()
end
SourceFirstHighlights()

vim.api.nvim_create_autocmd({ 'FocusGained', 'FocusLost' }, {
  group = vim.api.nvim_create_augroup('SourceFirstFocus', { clear = true }),
  callback = function(event)
    focused = event.event == 'FocusGained'
    highlight_focus()
    vim.cmd.redrawstatus()
  end,
})
-- The same between splits. Trees and drawers bring their own colours.
local quiet = 'CursorLine:SfLine,CursorLineNr:SfLineNr,CursorLineSign:SfLine'
vim.api.nvim_create_autocmd({ 'WinEnter', 'BufWinEnter', 'WinLeave' }, {
  group = 'SourceFirstFocus',
  callback = function(event)
    local now = vim.wo.winhl
    if event.event ~= 'WinLeave' then
      if now == quiet then vim.wo.winhl = '' end
    elseif now == '' and vim.bo.buftype == '' then vim.wo.winhl = quiet end
  end,
})

-- Only these fixed strings are re-evaluated as statusline formats. Keep paths,
-- branch names and other checkout data in literal fields.
local modes = {
  n = { 'Normal', 'NORMAL' }, i = { 'Insert', 'INSERT' },
  v = { 'Visual', 'VISUAL' }, V = { 'Visual', 'V-LINE' }, ['\22'] = { 'Visual', 'V-BLOCK' },
  c = { 'Other', 'COMMAND' }, R = { 'Other', 'REPLACE' }, t = { 'Other', 'TERM' },
}
function _G.SourceFirstMode()
  local mode = vim.fn.mode()
  local badge = modes[mode] or { 'Other', mode:upper() }
  return '%#Sf' .. (focused and badge[1] or 'Inactive') .. '# ' .. badge[2] .. ' %*'
end

local panels = {
  netrw = 'FILES', NvimTree = 'FILES', snacks_dashboard = 'START', DiffviewFiles = 'DIFF',
  NeogitStatus = 'GIT', dbui = 'DATABASES',
}
local function current() return tostring(vim.api.nvim_get_current_win()) == vim.g.actual_curwin end
function _G.SourceFirstEdge(here) return focused and (here or current()) and '%#SfEdge#▎%*' or ' ' end
function _G.SourceFirstKind()
  return panels[vim.bo.filetype] or vim.bo.buftype ~= '' and vim.bo.filetype or ''
end

function _G.SourceFirstPath()
  if panels[vim.bo.filetype] and vim.bo.filetype ~= 'netrw' then return vim.fs.basename(vim.fn.getcwd()) .. '/' end
  if vim.bo.filetype == 'netrw' then
    local dir = vim.b.netrw_curdir or vim.fn.getcwd()
    if dir == vim.fn.getcwd() then return vim.fs.basename(dir) .. '/' end
    return vim.fn.fnamemodify(dir, ':~:.')
  end
  return vim.api.nvim_buf_get_name(0) == '' and '[New buffer]' or vim.fn.expand('%:~:.')
end

-- tmux puts this in the window title. Trees, pickers and drawers keep the last file.
local titled = ''
function _G.SourceFirstTitle()
  local name = vim.api.nvim_buf_get_name(0)
  if vim.bo.buftype == '' and name ~= '' and vim.fn.isdirectory(name) == 0 then
    titled = vim.fn.strtrans(vim.fs.basename(name)) .. (vim.bo.modified and ' ●' or '')
  end
  return titled == '' and 'Neovim' or titled
end
vim.o.titlestring = '%{v:lua.SourceFirstTitle()}'
vim.o.title = true

vim.o.winbar = '%{%v:lua.SourceFirstEdge()%}%<%{v:lua.SourceFirstPath()} %{%v:lua.SourceFirstSymbol()%}%#SfDirty#%{&modified ? "[+]" : ""}'
  .. '%{get(b:,"sf_conflict",0) ? " DISK CHANGED " : ""}'
  .. '%#SfLandedBar#%{get(b:,"sf_landed","")}%#SfDirty#'
  .. '%{&readonly && &buftype == "" && &filetype != "netrw" ? "[RO]" : ""}%*%=%#SfNote#%{v:lua.SourceFirstKind()} '

-- Left: where you are. Right: what is unfinished, most urgent in colour.
vim.g.sf_check_group = 'SfNote'
function _G.SourceFirstState()
  local parts = {}
  local function add(group, scope, name)
    if (vim[scope][name] or '') ~= '' then table.insert(parts, '%#' .. group .. '#%{' .. scope .. ':' .. name .. '}') end
  end
  add('SfText', 'g', 'sf_changes')
  add('SfAsk', 'g', 'sf_unsaved')
  local help = vim.b.sf_hints or ''
  if help ~= '' then
    -- Only whole items: a key cut in half helps nobody. 22 cells hold the mode and the gaps.
    local room, shown = vim.o.columns - 22, {}
    for _, name in ipairs({ 'sf_branch', 'sf_changes', 'sf_unsaved' }) do room = room - vim.fn.strdisplaywidth(vim.g[name] or '') end
    for _, item in ipairs(vim.split(help, ' · ', { plain = true })) do
      room = room - vim.fn.strdisplaywidth(item) - 3
      if room < 0 then break end
      table.insert(shown, item)
    end
    table.insert(parts, '%#SfNote#' .. table.concat(shown, ' · '):gsub('%%', '%%%%'))
  else
    add(vim.g.sf_check_group, 'g', 'sf_check')
    add('SfNote', 'b', 'sf_lsp')
  end
  -- A narrow window cuts the end, which is the quietest part.
  return table.concat(parts, '   ') .. '%<'
end
vim.o.statusline = '%{%v:lua.SourceFirstMode()%}  %{get(g:,"sf_branch","")}  %#SfNote#%{&buftype == "" ? line(".") . ":" . charcol(".") : ""}%*  %=%{%v:lua.SourceFirstState()%}  '

-- Read the branch off the redraw path. The editor can also browse non-Git folders.
local request, checkout = 0, vim.uv.cwd()
local function refresh_branch()
  if vim.fn.executable('git') == 0 then return end
  request = request + 1
  local id = request
  vim.system({ 'git', 'symbolic-ref', '--quiet', '--short', 'HEAD' }, {
    cwd = checkout, text = true,
  }, vim.schedule_wrap(function(result)
    if id ~= request then return end
    vim.g.sf_branch = result.code == 0 and vim.trim(result.stdout)
      or (result.code == 1 and 'detached HEAD' or '')
    vim.cmd.redrawstatus()
  end))
end
vim.api.nvim_create_autocmd({ 'VimEnter', 'DirChanged', 'FocusGained', 'ShellCmdPost' }, {
  group = vim.api.nvim_create_augroup('SourceFirstBranch', { clear = true }),
  callback = refresh_branch,
})

-- A row of hints on the last line of the source window. It is a float, because
-- Neovim has no second status row: it takes no space, so nothing scrolls or resizes,
-- and it steps aside whenever it would cover the cursor or the end of the file.
local api = vim.api
local ns = api.nvim_create_namespace('SourceFirstHints')
local row = { shown = '' }

local function is_source(win)
  local buf = api.nvim_win_get_buf(win)
  return api.nvim_win_get_config(win).relative == '' and vim.bo[buf].buftype == ''
    and not panels[vim.bo[buf].filetype] and api.nvim_buf_get_name(buf) ~= ''
end

-- Two lists of { text, group }. Offer only what would work right now.
local function hints(buf, mode, active)
  local left, right, b = {}, nil, vim.b[buf]
  local paired, mine = vim.env.SOURCE_FIRST_PAIR ~= nil, active and 'SfHintPi' or 'SfNote'
  if ('vV\22'):find(mode, 1, true) then
    local from, to = vim.fn.line('v'), vim.fn.line('.')
    if from > to then from, to = to, from end
    if paired then left[1] = { 'Space pa +line' .. (from == to and ' ' .. from or 's ' .. from .. '–' .. to), mine } end
    table.insert(left, { 'Esc cancel', 'SfNote' })
  elseif mode == 'i' or mode == 'R' then
    left[1] = { 'Esc normal', 'SfNote' }
  else
    if (b.sf_landed or '') ~= '' then left = { { ']e new change', 'SfNew' }, { 'Esc seen', 'SfNote' } }
    elseif vim.g.sf_review then left[1] = { 'Space gd changes', active and 'SfPath' or 'SfNote' } end
    if paired then
      table.insert(left, { 'Space pa +line ' .. api.nvim_win_get_cursor(row.host)[1], mine })
      table.insert(left, { 'Space pb +path', 'SfNote' })
    end
    local known = #vim.lsp.get_clients({ bufnr = buf, method = 'textDocument/references' }) > 0
    if known then table.insert(left, { 'grr references', 'SfNote' })
    elseif vim.fn.maparg('<leader>sw', 'n') ~= '' then table.insert(left, { 'Space sw find word', 'SfNote' }) end
  end
  if mode ~= 'n' then return left end
  if b.sf_conflict == 1 then right = { 'Compare with disk Space gu', 'SfAsk' }
  elseif vim.bo[buf].modified then right = { 'Save Space ww', 'SfAsk' }
  elseif vim.env.TMUX then right = { 'Space ? keys', 'SfNote' } end
  return left, right
end

local function covers(height)
  if vim.fn.winline() >= height then return true end
  local last = vim.fn.line('$')
  return vim.fn.line('w$') == last
    and api.nvim_win_text_height(0, { start_row = vim.fn.line('w0') - 1, end_row = last - 1 }).all >= height
end

local function hide()
  if row.win and api.nvim_win_is_valid(row.win) then api.nvim_win_close(row.win, true) end
  row.win, row.shown = nil, ''
end

local function draw()
  local now = api.nvim_get_current_win()
  local mode = api.nvim_get_mode().mode:sub(1, 1)
  if is_source(now) then row.host = now
  -- The drawer belongs to the source above it, so that keeps its row.
  elseif vim.bo.filetype ~= 'sfReview' or not row.host or not api.nvim_win_is_valid(row.host)
      or api.nvim_win_get_tabpage(row.host) ~= api.nvim_get_current_tabpage() or not is_source(row.host) then
    return hide()
  end
  local host = row.host
  local width, height = api.nvim_win_get_width(host), vim.fn.winheight(host)
  if width < 50 or height < 8 or api.nvim_win_call(host, function() return covers(height) end) then return hide() end
  local left, right = hints(api.nvim_win_get_buf(host), mode, now == host and focused)
  local room = width - 3 - (right and #right[1] or 0)
  local text, spans = ' ', {}
  local function put(item)
    table.insert(spans, { #text, #text + #item[1], item[2] })
    text = text .. item[1]
  end
  for i, item in ipairs(left) do
    if vim.fn.strdisplaywidth(text .. item[1]) + 3 > room then break end
    if i > 1 then text = text .. '   ' end
    put(item)
  end
  if right then
    text = text .. (' '):rep(width - 1 - vim.fn.strdisplaywidth(text) - #right[1])
    put(right)
  end
  local key = table.concat({ host, width, height, text, tostring(focused), now }, '|')
  if key == row.shown and row.win and api.nvim_win_is_valid(row.win) then return end
  if not row.buf or not api.nvim_buf_is_valid(row.buf) then
    row.buf = api.nvim_create_buf(false, true)
    vim.bo[row.buf].undolevels = -1
  end
  api.nvim_buf_set_lines(row.buf, 0, -1, false, { text })
  api.nvim_buf_clear_namespace(row.buf, ns, 0, -1)
  for _, s in ipairs(spans) do api.nvim_buf_set_extmark(row.buf, ns, 0, s[1], { end_col = s[2], hl_group = s[3] }) end
  local place = { relative = 'win', win = host, row = height - 1, col = 0, width = width, height = 1 }
  if row.win and api.nvim_win_is_valid(row.win) and api.nvim_win_get_tabpage(row.win) == api.nvim_get_current_tabpage() then
    api.nvim_win_set_config(row.win, place)
  else
    hide()
    row.win = api.nvim_open_win(row.buf, false, vim.tbl_extend('error', place, {
      style = 'minimal', border = 'none', focusable = false, zindex = 10, noautocmd = true,
    }))
    vim.wo[row.win].winhl = 'Normal:SfHints,NormalNC:SfHints'
    vim.wo[row.win].winbar = ''
  end
  row.shown = key
end

-- A hint must never interrupt typing, so a window Neovim refuses just stays closed.
local function refresh()
  if vim.fn.getcmdwintype() ~= '' or not pcall(draw) then pcall(hide) end
end
local waiting = false
function _G.SourceFirstHints()
  if waiting then return end
  waiting = true
  vim.schedule(function() waiting = false; refresh() end)
end
local group = api.nvim_create_augroup('SourceFirstHints', { clear = true })
-- These run just before a redraw, so the row never lags behind the cursor.
api.nvim_create_autocmd({ 'CursorMoved', 'CursorMovedI', 'WinScrolled' }, { group = group, callback = refresh })
api.nvim_create_autocmd({ 'WinEnter', 'BufWinEnter', 'WinClosed', 'WinResized', 'TabEnter', 'ModeChanged', 'BufModifiedSet',
  'FocusGained', 'FocusLost', 'LspAttach', 'LspDetach', 'FileType' }, { group = group, callback = SourceFirstHints })
