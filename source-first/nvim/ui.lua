-- Pi and Neovim use one named palette. No dependency on the daily profile.
local root = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h')
local c = vim.json.decode(table.concat(vim.fn.readfile(root .. '/source-first-mocha.json'), '\n')).vars
local api, fn = vim.api, vim.fn
vim.o.background = 'dark'
vim.g.netrw_banner = 0
vim.o.cursorline = true
vim.o.showmode = false
vim.opt.fillchars:append({ eob = ' ' })

local function hl(groups, fg, bg, bold, underline)
  for name in groups:gmatch('%S+') do
    api.nvim_set_hl(0, name, { fg = fg, bg = bg, bold = bold, underline = underline, sp = underline and c.edge or nil })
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

local focused, received_focus = true, false

-- Statusline and winbar evaluation temporarily changes the current window.
function _G.SourceFirstFocused(win)
  local current = api.nvim_get_current_win()
  return focused and (win ~= 0 and win or current) == (tonumber(vim.g.actual_curwin) or current)
end

local function highlight_focus()
  local body = focused and c.base or c.inset
  hl('Normal', c.text, body)
  -- Empty rows and the gutter must inherit *this window's* background.
  -- Painting them with Normal leaves a bright rectangle below inactive text.
  hl('SignColumn', c.text)
  hl('EndOfBuffer', c.edge)
  hl('CursorLine CursorLineSign', nil, focused and c.line or c.base)
  hl('CursorLineNr', focused and c.crust or c.text, focused and c.mauve or c.base, true)
  hl('WinBar', c.muted, body)
  hl('NvimTreeNormal NvimTreeSignColumn NvimTreeEndOfBuffer', c.muted, body)
  hl('NvimTreeNormalNC', c.muted, c.inset)
  hl('NvimTreeCursorLine', nil, focused and c.selection or c.inset)
end

-- Everything specific to this workspace, applied again on top of Catppuccin.
function _G.SourceFirstHighlights()
  vim.g.colors_name = 'source-first-mocha'
  hl('NormalNC', c.text, c.inset)
  hl('NormalFloat', c.text, c.mantle)
  hl('Pmenu BlinkCmpMenu BlinkCmpDoc', c.text, c.panel)
  hl('FloatBorder', c.edge, c.mantle)
  -- A cell of canvas separates adjacent panes, including the empty space
  -- below the last buffer line. Match the tmux split to the right.
  hl('WinSeparator', c.crust, c.crust)
  hl('MsgArea', c.text, c.crust)
  hl('SfQuiet', c.text, c.inset)
  hl('SfLine', nil, c.base)
  hl('SfLineNr', c.text, c.base, true)
  hl('LineNr NonText', c.subtle)
  hl('Comment', c.comment)
  hl('Visual PmenuSel', c.text, c.selection)
  hl('Search', c.text, c.found)
  hl('IncSearch CurSearch', c.crust, c.mauve)
  hl('Title', c.blue)
  hl('WarningMsg', c.peach)
  hl('WinBarNC', c.muted, c.inset)
  hl('StatusLineNC StatusLine', c.text, c.crust)
  hl('SfTitleOn', c.crust, c.mauve, true)
  hl('SfTitleOff', c.text, c.inset, true)
  hl('SfTitleRule', c.muted, c.base, false, true)
  hl('SfTitleDirty', c.peach, c.base, true, true)
  hl('SfTitleLanded', c.green, c.base, true, true)
  hl('DiffAdd', c.green, c.added)
  hl('DiffDelete', c.red, c.removed)
  hl('DiffChange', c.text, c.pending)
  hl('DiffText', c.yellow, c.selection, true)
  hl('GitSignsAdd', c.green)
  hl('GitSignsStagedAdd GitSignsStagedChange GitSignsStagedDelete GitSignsStagedTopdelete GitSignsStagedChangedelete', c.subtle)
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
  hl('SfTabOn SfRowOn', c.crust, c.mauve, true)
  hl('SfTabOff', c.text, c.mantle, true, true)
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
  hl('TelescopeNormal', c.text, c.panel)
  hl('TelescopePreviewNormal', c.text, c.inset)
  hl('TelescopeBorder TelescopePromptBorder TelescopeResultsBorder TelescopePreviewBorder', c.edge, c.panel)
  hl('TelescopeTitle TelescopePromptTitle TelescopeResultsTitle', c.crust, c.mauve, true)
  hl('TelescopePreviewTitle TelescopePromptPrefix', c.mauve, c.panel, true)
  hl('TelescopeSelection', c.text, c.selection, true)
  hl('TelescopeSelectionCaret', c.crust, c.mauve, true)
  hl('TelescopeMatching', c.blue, nil, true)
  hl('WhichKeyNormal', c.text, c.panel)
  hl('WhichKeyBorder BlinkCmpMenuBorder BlinkCmpDocBorder', c.edge, c.panel)
  hl('WhichKeyTitle', c.crust, c.mauve, true)
  hl('BlinkCmpMenuSelection', c.text, c.selection, true)
  hl('WhichKey WhichKeyDesc', c.text, c.panel)
  hl('WhichKeyGroup WhichKeySeparator', c.muted, c.panel)
  hl('NvimTreeQuiet', c.muted, c.inset)
  hl('SfTreeEnd', c.edge, c.base)
  hl('NvimTreeCursorQuiet', nil, c.inset)
  hl('NvimTreeWinSeparator', c.crust, c.crust)
  hl('NvimTreeIndentMarker', c.divider)
  hl('NvimTreeFileIcon', c.subtle)
  -- Folders stay one colour whatever changed inside them; their badges say what.
  hl('NvimTreeFolderName NvimTreeOpenedFolderName NvimTreeEmptyFolderName NvimTreeSymlinkFolderName'
    .. ' NvimTreeFolderIcon NvimTreeOpenedFolderIcon NvimTreeClosedFolderIcon NvimTreeGitFolderDirtyHL'
    .. ' NvimTreeGitFolderNewHL NvimTreeGitFolderStagedHL NvimTreeGitFolderRenamedHL'
    .. ' NvimTreeGitFolderDeletedHL NvimTreeGitFolderMergeHL', c.sapphire)
  hl('NvimTreeOpenedHL', c.text, nil, true)
  hl('NvimTreeExecFile NvimTreeSpecialFile NvimTreeImageFile NvimTreeSymlink', c.text)
  hl('NvimTreeModifiedIcon', c.peach)
  hl('NvimTreeGitDirtyIcon', c.text)
  hl('NvimTreeGitNewIcon', c.green)
  hl('NvimTreeGitStagedIcon', c.teal)
  hl('NvimTreeGitDeletedIcon NvimTreeGitMergeIcon', c.red)
  hl('NvimTreeGitFileDirtyHL NvimTreeGitFileStagedHL NvimTreeGitFileRenamedHL', c.text)
  hl('NvimTreeGitFileNewHL', c.green)
  hl('NvimTreeGitFileDeletedHL NvimTreeGitFileMergeHL', c.red)
  hl('NvimTreeGitFileIgnoredHL NvimTreeGitFolderIgnoredHL', c.subtle)
  hl('SfTitle SnacksDashboardTitle', c.text, nil, true)
  hl('SnacksDashboardDesc SnacksDashboardFile', c.text)
  hl('SnacksDashboardIcon', c.subtle)
  hl('SnacksDashboardKey SnacksDashboardDir', c.muted)
  hl('SfHintPi', c.mauve)
  hl('SfEdge', c.edge)
  hl('SfLandedSign', c.green)
  hl('SfLandedGoneSign', c.red)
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
  hl('SfInsert', c.crust, c.text, true)
  hl('SfVisual', c.crust, c.mauve, true)
  hl('SfOther', c.crust, c.peach, true)
  hl('SfInactive', c.muted, c.surface, true)
  highlight_focus()
end
SourceFirstHighlights()

-- Only these file types carry a colour; every other file icon stays quiet.
local icon_colors = {}
for color, names in pairs({
  blue = 'TypeScript TypeScriptDeclaration Tsx Cts Mts TestTs SpecTs TypeScriptReactTest TypeScriptReactSpec Dockerfile',
  yellow = 'Js Cjs Mjs Jsx TestJs SpecJs JavaScriptReactTest JavaScriptReactSpec Py'
    .. ' Json Jsonc PackageJson PackageLockJson TSConfig',
  lavender = 'Lua Conf',
  teal = 'Md Mdx Readme',
  green = 'Sh Bash Zsh Bashrc Zshrc Tmux',
  peach = 'GitLogo GitIgnore GitAttributes GitConfig GitModules GitBlameIgnore GitCommit Html Rs',
  mauve = 'Css',
  sapphire = 'Go',
}) do
  for name in names:gmatch('%S+') do icon_colors[name] = c[color] end
end

-- Devicons repaints from its own data after a colorscheme change, so recolour that.
function _G.SourceFirstIcons(devicons)
  for _, icon in pairs(devicons.get_icons()) do icon.color = icon_colors[icon.name] or c.subtle end
  devicons.set_up_highlights(true)
end

-- Keep the invalidation hook used by reviews and by landed edits.
local status_queued = false
function _G.SourceFirstHints()
  if status_queued or #api.nvim_list_uis() == 0 then return end
  status_queued = true
  vim.schedule(function()
    status_queued = false
    if #api.nvim_list_uis() > 0 then vim.cmd.redrawstatus() end
  end)
end

-- The editor and Start share the same focus pole. The tree and drawers
-- have their own status columns; do not replace a plugin's window style.
local function source_rail(active)
  if vim.bo.filetype ~= 'snacks_dashboard' and vim.bo.buftype ~= '' then return end
  if api.nvim_win_get_config(0).relative ~= '' then return end
  vim.opt_local.fillchars:append({ eob = active and '▍' or ' ' })
end

local focus_group = api.nvim_create_augroup('SourceFirstFocus', { clear = true })
local function paint_focus(active)
  focused = active
  highlight_focus()
  source_rail(active)
  SourceFirstHints()
end
api.nvim_create_autocmd({ 'FocusGained', 'FocusLost' }, {
  group = focus_group,
  callback = function(event)
    received_focus = true
    paint_focus(event.event == 'FocusGained')
  end,
})

-- The first event may never come: a pane restored behind Pi has no focus to lose.
-- Check tmux after startup and once more after the layout settles. Real terminal
-- events take precedence, including a loss of focus outside tmux.
if vim.env.SOURCE_FIRST_PAIR and vim.env.TMUX and vim.env.TMUX_PANE then
  local function check_pane_focus()
    if received_focus then return end
    local query = '#{@sf-pair}:#{@sf-role}:#{&&:#{window_active},#{pane_active}}'
    vim.system({ 'tmux', 'display-message', '-pt', vim.env.TMUX_PANE, query }, { text = true, timeout = 1000 },
      vim.schedule_wrap(function(result)
        if received_focus or result.code ~= 0 then return end
        local pair, active = (result.stdout or ''):match('^(%x+):SOURCE:([01])%s*$')
        if pair ~= vim.env.SOURCE_FIRST_PAIR or focused == (active == '1') then return end
        paint_focus(active == '1')
        api.nvim_exec_autocmds('User', { pattern = 'SourceFirstPaneFocus' })
      end))
  end
  api.nvim_create_autocmd('VimEnter', { group = focus_group, once = true, callback = function()
    check_pane_focus()
    vim.defer_fn(check_pane_focus, 400)
  end })
end

-- The terminal focus updates the palette, splits remap only their own stock colours.
local quiet = 'CursorLine:SfLine,CursorLineNr:SfLineNr,CursorLineSign:SfLine,SignColumn:SfQuiet,EndOfBuffer:SfQuiet'
api.nvim_create_autocmd({ 'WinEnter', 'BufWinEnter', 'WinLeave' }, {
  group = focus_group,
  callback = function(event)
    local now = vim.wo.winhl
    source_rail(focused and event.event ~= 'WinLeave')
    if event.event ~= 'WinLeave' then
      if now == quiet then vim.wo.winhl = '' end
    elseif now == '' and vim.bo.buftype == '' then vim.wo.winhl = quiet end
    SourceFirstHints()
  end,
})
api.nvim_create_autocmd({ 'ModeChanged', 'BufModifiedSet', 'LspAttach', 'LspDetach' }, {
  group = focus_group, callback = SourceFirstHints,
})

local modes = {
  n = { 'Normal', 'NORMAL' }, i = { 'Insert', 'INSERT' },
  v = { 'Visual', 'VISUAL' }, V = { 'Visual', 'V-LINE' }, ['\22'] = { 'Visual', 'V-BLOCK' },
  c = { 'Other', 'COMMAND' }, R = { 'Other', 'REPLACE' }, t = { 'Other', 'TERM' },
}
local panels = {
  netrw = 'Files', NvimTree = 'Files', snacks_dashboard = 'Start', DiffviewFiles = 'Diff',
  NeogitStatus = 'Git', dbui = 'Databases',
}
local function mode_badge(mode)
  local panel = vim.b.sf_status_mode or panels[vim.bo.filetype]
  if panel and not ('vV\22'):find(mode, 1, true) then return ' ' .. panel:upper() .. ' ', SourceFirstFocused() and 'SfNormal' or 'SfInactive' end
  local badge = modes[mode] or { 'Other', mode:upper() }
  return ' ' .. badge[2] .. ' ', SourceFirstFocused() and 'Sf' .. badge[1] or 'SfInactive'
end

local function literal(text) return fn.strtrans(text):gsub('%%', '%%%%') end
local function segment(group, text) return '%#' .. group .. '#' .. literal(text) end
function _G.SourceFirstMode()
  local label, group = mode_badge(fn.mode():sub(1, 1))
  return segment(group, label) .. '%*'
end
function _G.SourceFirstEdge(here) return focused and (here or SourceFirstFocused()) and '%#SfEdge#▍%*' or ' ' end
function _G.SourceFirstKind() return panels[vim.bo.filetype] or vim.bo.buftype ~= '' and vim.bo.filetype or '' end

local function source_buffer()
  return vim.bo.buftype == '' and not panels[vim.bo.filetype]
end

function _G.SourceFirstPath()
  if panels[vim.bo.filetype] then return panels[vim.bo.filetype] end
  if vim.b.sf_plan then return 'Plan' end
  return api.nvim_buf_get_name(0) == '' and '[New buffer]' or fn.expand('%:~:.')
end

-- tmux puts this in the window title. Trees, pickers and drawers keep the last file.
local titled = ''
function _G.SourceFirstTitle()
  local name = api.nvim_buf_get_name(0)
  if source_buffer() and name ~= '' and fn.isdirectory(name) == 0 then
    titled = fn.strtrans(vim.fs.basename(name)) .. (vim.bo.modified and ' ●' or '')
  end
  return titled == '' and 'Neovim' or titled
end
vim.o.titlestring = '%{v:lua.SourceFirstTitle()}'
vim.o.title = true

-- Paths and commands are cut at cell boundaries, preserving the informative tail.
function _G.SourceFirstClip(text, room, tail)
  if room < 1 then return '' end
  if fn.strdisplaywidth(text) <= room then return text end
  local start, count = 0, fn.strchars(text, 1)
  while count > 0 and fn.strdisplaywidth(fn.strcharpart(text, start, count, 1)) >= room do
    count = count - 1
    if tail then start = start + 1 end
  end
  local piece = fn.strcharpart(text, start, count, 1)
  return tail and '…' .. piece or piece .. '…'
end

local function short_path(path, room)
  if fn.strdisplaywidth(path) <= room then return path end
  for start in path:gmatch('()/') do
    local suffix = '…' .. path:sub(start)
    if fn.strdisplaywidth(suffix) <= room then return suffix end
  end
  return SourceFirstClip(path, room, true)
end

function _G.SourceFirstWinbar()
  local info = SourceFirstPath()
  local active = SourceFirstFocused()
  local bg = active and 'SfTitleRule' or 'WinBarNC'
  local warn = active and 'SfTitleDirty' or 'SfDirty'
  local fresh = active and 'SfTitleLanded' or 'SfLandedBar'
  local room = api.nvim_win_get_width(0) - 4
  local marks = {}
  local function mark(group, text, compact)
    local size = fn.strdisplaywidth(text) + 2
    if compact and room - size < 9 then text, size = compact, fn.strdisplaywidth(compact) + 2 end
    if size > room then return end
    room = room - size
    table.insert(marks, segment(bg, '  ') .. segment(group, text))
  end
  local dirty = vim.bo.modified and source_buffer() and (not vim.b.sf_plan or vim.b.sf_plan_failed)
  if dirty then mark(warn, 'unsaved') end
  if vim.b.sf_plan_proposal then mark(warn, vim.b.sf_plan_proposal) end
  if (vim.b.sf_plan_progress or '') ~= '' then mark(bg, vim.b.sf_plan_progress, vim.b.sf_plan_done) end
  if vim.b.sf_conflict == 1 then mark(warn, 'changed on disk', 'disk changed') end
  if vim.bo.readonly and source_buffer() then mark(warn, '[RO]') end
  if (vim.b.sf_landed or '') ~= '' then
    local changes = vim.trim(vim.b.sf_landed)
    if room >= fn.strdisplaywidth(changes) + 24 + 16 then
      mark(fresh, changes)
      mark(bg, 'since you looked')
    else
      mark(fresh, changes)
    end
  end
  local path, symbol = fn.strtrans(info), fn.strtrans(vim.w.sf_symbol or '')
  local slash = path:match('^.*()/')
  local basename = slash and path:sub(slash + 1) or path
  local symbol_room = room - fn.strdisplaywidth(basename) - 7
  if symbol_room < 6 or symbol == '' then symbol = ''
  else symbol = ' › ' .. SourceFirstClip(symbol, math.min(symbol_room, math.floor(room / 3))) end
  path = short_path(path, room - fn.strdisplaywidth(symbol))
  local off = path:match('^.*()/')
  local panel = panels[vim.bo.filetype] ~= nil
  local pad = panel and '  ' or ' '
  local title = active and segment('SfTitleOn', pad .. path .. pad)
    or (panel and segment(bg, pad .. path)
      or segment(bg, ' ' .. (off and path:sub(1, off) or '')) .. segment('SfTitleOff', off and path:sub(off + 1) or path))
  return title .. segment(bg, active and symbol:sub(2) or symbol)
    .. '%=' .. table.concat(marks) .. segment(bg, ' ')
end
vim.o.winbar = '%{%v:lua.SourceFirstWinbar()%}'

-- Neovim's own tab labels, except that the plan has a name instead of a private path.
function _G.SourceFirstTabs()
  local out, current = {}, fn.tabpagenr()
  for tab = 1, fn.tabpagenr('$') do
    local bufs, count, changed = fn.tabpagebuflist(tab), fn.tabpagewinnr(tab, '$'), false
    for _, buf in ipairs(bufs) do
      local saves_itself = vim.b[buf].sf_plan and not vim.b[buf].sf_plan_failed
      changed = changed or vim.bo[buf].modified and vim.bo[buf].buftype == '' and not saves_itself
    end
    local buf = bufs[fn.tabpagewinnr(tab)]
    local name = fn.bufname(buf)
    name = vim.b[buf].sf_plan and 'Plan' or name == '' and '[No Name]' or fn.pathshorten(fn.fnamemodify(name, ':~:.'))
    local marks = (count > 1 and count or '') .. (changed and '+' or '')
    table.insert(out, '%' .. tab .. 'T' .. segment(tab == current and 'TabLineSel' or 'TabLine',
      ' ' .. (marks ~= '' and marks .. ' ' or '') .. name .. ' '))
  end
  return table.concat(out) .. '%#TabLineFill#%T%=%#TabLine#%999XX'
end
vim.o.tabline = '%!v:lua.SourceFirstTabs()'

function _G.SourceFirstStatusColumn()
  local mark = vim.v.virtnum == 0 and SourceFirstFollow and SourceFirstFollow.mark_at(api.nvim_get_current_buf(), vim.v.lnum)
  local edge = mark and segment(mark == 'gone' and 'SfLandedGoneSign' or 'SfLandedSign', '▏') .. '%*' or SourceFirstEdge()
  return edge .. [[%s%{%&number ? "%=%{v:virtnum ? '' : v:relnum ? v:relnum : v:lnum} " : ""%}]]
end

-- Only advertise a normal-mode action in a context that can actually use it.
local function keys(mode)
  local offer = {}
  local function key(text, hi) table.insert(offer, { text, hi or 'SfNote' }) end
  if not SourceFirstFocused() or vim.g.sf_key_deck then return offer end
  local ft = vim.bo.filetype
  if vim.b.sf_hints then
    if mode == 'n' then
      for _, item in ipairs(vim.split(vim.b.sf_hints, ' · ', { plain = true, trimempty = true })) do key(item) end
    elseif ('vV\22'):find(mode, 1, true) then key('y yank'); key('Esc cancel') end
  elseif ft == 'NvimTree' and mode == 'n' then
    key('Enter open'); key('v in a split'); key('a new file'); key('f filter'); key('Space e hide files')
  elseif source_buffer() and api.nvim_buf_get_name(0) ~= '' then
    local plan = vim.b.sf_plan ~= nil -- it saves itself, and is not source to share
    local paired = vim.env.SOURCE_FIRST_PAIR ~= nil and not plan
    if ('vV\22'):find(mode, 1, true) then
      if paired then key('Space pa stage selection', 'SfHintPi') end
      key('Esc cancel')
    elseif mode == 'i' then
      local blink = package.loaded['blink.cmp']
      if blink and blink.is_menu_visible() then key('Ctrl-Y accept'); key('Ctrl-N Ctrl-P choose') end
      key('Esc normal')
    elseif mode == 'n' then
      if vim.b.sf_conflict == 1 then key('Space gu compare draft', 'SfAsk')
      elseif vim.bo.modified and not plan then key('Space ww save', 'SfAsk') end
      if vim.b.sf_plan_proposal then key('Space pn read proposal', 'SfAsk') end
      if plan and vim.env.SOURCE_FIRST_PAIR then key('Space pr step to Pi', 'SfHintPi') end
      if plan and (vim.b.sf_plan_progress or '') ~= '' then key('K report') end
      if plan then key('Space pn hide plan') end
      if (vim.b.sf_landed or '') ~= '' then key(']e next change', 'SfNew'); key('Esc seen')
      elseif vim.g.sf_review then key('Space gd changes') end
      if paired then key('Space pa line to Pi', 'SfHintPi') end
      if #vim.lsp.get_clients({ bufnr = 0, method = 'textDocument/references' }) > 0 then key('grr references')
      elseif vim.g.sf_word_search then key('Space sw find word') end
    end
  end
  if mode == 'n' then key('Space ? keys') end
  return offer
end

vim.g.sf_check_group = 'SfNote'
function _G.SourceFirstState(width)
  local mode = fn.mode():sub(1, 1)
  local badge, badge_hl = mode_badge(mode)
  local room = (width or vim.o.columns) - fn.strdisplaywidth(badge) - 1
  local left, right = {}, {}
  local function add(side, group, text)
    text = fn.strtrans(text or '')
    local size = fn.strdisplaywidth(text) + 2
    if text == '' or size > room then return false end
    room = room - size
    local key, description
    if side == left and group == 'SfNote' then
      key, description = text:match('^(Space %S+)( .+)$')
      if not key then key, description = text:match('^(%S+)( .+)$') end
    end
    local value = key and segment('SfText', key) .. segment(group, description) or segment(group, text)
    table.insert(side, '%*  ' .. value)
    return true
  end
  local check_group = vim.g.sf_check_group or 'SfNote'
  local check = (vim.g.sf_check or ''):gsub('^last check ', '')
  local icon = ({ STALE = '↶ ', unverified = '? ', ['checking…'] = '⋮ ' })[check]
    or ({ SfPassed = '✓ ', SfFailed = '× ', SfGone = '× ' })[check_group] or ''
  local urgent = check ~= '' and (check_group ~= 'SfNote' and check_group ~= 'SfPassed' or check == 'STALE' or check == 'unverified')
  local unsaved = vim.g.sf_unsaved or ''
  if vim.b.sf_conflict == 1 and not unsaved:find('DISK CHANGED', 1, true) then
    unsaved = unsaved == '' and 'DISK CHANGED' or unsaved .. ' · DISK CHANGED'
  end
  local draft, result = {}, {}
  local check_room = urgent and fn.strdisplaywidth(check) + 2 or 0
  if unsaved ~= '' then
    local compact = unsaved:gsub('^%d+ files? ', ''):gsub('^%d+ ', '')
    if fn.strdisplaywidth(unsaved) + 2 + check_room > room then unsaved = compact end
    if fn.strdisplaywidth(unsaved) + 2 + check_room > room then
      unsaved = compact:find('DISK CHANGED', 1, true) and 'DISK CHANGED' or 'unsaved'
    end
    add(draft, 'SfAsk', unsaved)
  end
  if urgent then
    if not add(result, check_group, icon .. check) then add(result, check_group, check) end
  end
  local offered = keys(mode)
  if offered[1] then add(left, offered[1][2], offered[1][1]) end
  local changes = {}
  add(changes, 'SfText', vim.g.sf_changes)
  local elsewhere = vim.g.sf_elsewhere or ''
  local later = not urgent and fn.strdisplaywidth(check ~= '' and icon .. check or 'no check yet') + 2 or 0
  if #changes > 0 and elsewhere ~= '' and fn.strdisplaywidth(elsewhere) + 3 + later <= room then
    room = room - fn.strdisplaywidth(elsewhere) - 3
    table.insert(changes, segment('SfNote', ' · ' .. elsewhere))
  end
  if not urgent then add(result, check_group, check ~= '' and icon .. check or 'no check yet') end
  local branch = {}
  local name = vim.g.sf_branch or ''
  if name ~= '' and room >= 18 then
    name = fn.strtrans(name)
    local limit = math.min(24, room - 4)
    if fn.strdisplaywidth(name) > limit then
      local first, last = name:match('^([^/]+)/.*/([^/]+)$')
      local brief = first and first .. '/…/' .. last or name
      name = SourceFirstClip(brief, limit, true)
    end
    add(branch, 'SfNote', '⎇ ' .. name)
  end
  local pos = {}
  if source_buffer() then add(pos, 'SfNote', 'Ln ' .. fn.line('.') .. ' Col ' .. fn.charcol('.')) end
  for i = 2, #offered do
    if not add(left, offered[i][2], offered[i][1]) then break end
  end
  local command = vim.g.sf_check_command or ''
  if command ~= '' and #result > 0 and room >= 8 then
    add(result, 'SfNote', SourceFirstClip(fn.strtrans(command), room - 2, true))
  end
  add(right, 'SfNote', vim.b.sf_lsp)
  return segment(badge_hl, badge) .. table.concat(branch) .. table.concat(left) .. '%*%='
    .. table.concat(pos) .. table.concat(changes) .. table.concat(draft) .. table.concat(result) .. table.concat(right) .. '%* '
end
vim.o.statusline = '%{%v:lua.SourceFirstState()%}'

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
    SourceFirstHints()
  end))
end
vim.api.nvim_create_autocmd({ 'VimEnter', 'DirChanged', 'FocusGained', 'ShellCmdPost' }, {
  group = vim.api.nvim_create_augroup('SourceFirstBranch', { clear = true }),
  callback = refresh_branch,
})
