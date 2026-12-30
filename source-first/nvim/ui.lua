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

-- Everything specific to this workspace, applied again on top of Catppuccin.
function _G.SourceFirstHighlights()
  vim.g.colors_name = 'source-first-mocha'
  hl('Normal NormalNC SignColumn', c.text, c.base)
  hl('NormalFloat Pmenu', c.text, c.mantle)
  hl('FloatBorder', c.divider, c.mantle)
  hl('WinSeparator', c.divider)
  hl('CursorLine', nil, c.panel)
  hl('LineNr NonText', c.subtle)
  hl('Comment', c.subtle)
  hl('Visual PmenuSel', c.text, c.selection)
  hl('Search', c.crust, c.yellow)
  hl('IncSearch CurSearch', c.crust, c.peach)
  hl('Title', c.blue)
  hl('WarningMsg', c.peach)
  hl('WinBar', c.blue, c.panel, true)
  hl('WinBarNC', c.muted, c.mantle)
  hl('StatusLineNC', c.muted, c.mantle)
  hl('StatusLine', c.text, c.surface)
  hl('DiffAdd', c.green, c.added)
  hl('DiffDelete', c.red, c.removed)
  hl('DiffChange', c.text, c.pending)
  hl('DiffText', c.yellow, c.selection, true)
  hl('GitSignsAdd GitSignsUntracked', c.green)
  hl('GitSignsChange', c.yellow)
  hl('GitSignsDelete GitSignsTopdelete', c.red)
  hl('SfDrawer', c.text, c.mantle)
  hl('SfDrawerLine', nil, c.selection)
  hl('SfTab', c.muted, c.mantle)
  hl('SfTabOn', c.mauve, c.mantle, true)
  hl('SfNote', c.muted)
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
  hl('SfSymbol', c.text, c.panel)
  hl('SfDirty', c.peach, c.panel, true)
  hl('SfLanded', nil, c.added)
  hl('SfLandedBar', c.green, c.panel, true)
  hl('SfLandedGone', c.red, c.removed)
  hl('SfNormal', c.crust, c.mauve, true)
  hl('SfInsert', c.crust, c.green, true)
  hl('SfVisual', c.crust, c.blue, true)
  hl('SfOther', c.crust, c.peach, true)
  hl('SfInactive', c.muted, c.panel, true)
  hl('CursorLineNr', c.crust, c.mauve, true)
end
SourceFirstHighlights()

-- Keep the cursor location visible when Pi owns input, without two focus badges.
local focused = true
vim.api.nvim_create_autocmd({ 'FocusGained', 'FocusLost' }, {
  group = vim.api.nvim_create_augroup('SourceFirstFocus', { clear = true }),
  callback = function(event)
    focused = event.event == 'FocusGained'
    hl('CursorLineNr', focused and c.crust or c.muted, focused and c.mauve or c.surface, true)
    vim.cmd.redrawstatus()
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
function _G.SourceFirstKind()
  return panels[vim.bo.filetype] or vim.bo.filetype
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

vim.o.winbar = ' %<%{v:lua.SourceFirstPath()} %{%v:lua.SourceFirstSymbol()%}%#SfDirty#%{&modified ? "[+]" : ""}'
  .. '%{get(b:,"sf_conflict",0) ? " DISK CHANGED " : ""}'
  .. '%#SfLandedBar#%{get(b:,"sf_landed","")}%#SfDirty#'
  .. '%{&readonly && &buftype == "" && &filetype != "netrw" ? "[RO]" : ""}%*%=%{v:lua.SourceFirstKind()} '
vim.o.statusline = '%{%v:lua.SourceFirstMode()%}  %<%{get(g:,"sf_branch","")}  %{get(g:,"sf_changes","")} %{get(b:,"sf_hints","") == "" ? get(g:,"sf_check","") : ""}%=  %{get(b:,"sf_hints",get(b:,"sf_lsp",""))}  %l:%c  '

-- Read the branch off the redraw path. The editor can also browse non-Git folders.
local request, checkout = 0, vim.uv.cwd()
local function refresh_branch()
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
