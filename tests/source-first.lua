-- Run only from tests/source-first.sh, in its disposable directory.
assert(vim.fn.stdpath('state') == vim.env.XDG_STATE_HOME .. '/nvim-source-first')
assert(vim.fn.stdpath('data') == vim.env.XDG_DATA_HOME .. '/nvim-source-first')
assert(not package.loaded.lazy, 'the bare profile loaded a plugin manager')
assert(vim.g.colors_name == 'source-first-mocha')
assert(vim.api.nvim_get_hl(0, { name = 'Normal' }).bg == 0x1e1e2e)
assert(vim.api.nvim_get_hl(0, { name = 'NormalNC' }).bg == 0x151520)
assert(vim.api.nvim_get_hl(0, { name = 'WinSeparator' }).bg == 0x11111b)
assert(not vim.api.nvim_get_hl(0, { name = 'EndOfBuffer' }).bg)
assert(vim.api.nvim_get_hl(0, { name = 'Function' }).fg == 0x89b4fa)
local function group(name) return vim.api.nvim_get_hl(0, { name = name, link = false }) end
local function colored(color, names)
  for name in names:gmatch('%S+') do assert(group(name).fg == color, name .. ': ' .. vim.inspect(group(name))) end
end
-- Soft edges for rails, rules and popup strokes; chips and badges keep the full mauve.
colored(0x8c7ab5, 'EndOfBuffer SfEdge SfTreeEnd FloatBorder TelescopeBorder TelescopePromptBorder'
  .. ' TelescopeResultsBorder TelescopePreviewBorder WhichKeyBorder BlinkCmpMenuBorder BlinkCmpDocBorder')
for _, name in ipairs({ 'SfTitleRule', 'SfTitleDirty', 'SfTitleLanded', 'SfTabOff' }) do
  assert(group(name).sp == 0x8c7ab5 and group(name).underline, name)
end
for _, name in ipairs({ 'SfTitleOn', 'SfTabOn', 'SfNormal', 'SfVisual', 'CursorLineNr' }) do
  assert(group(name).bg == 0xcba6f7, name)
end
colored(0x74c7ec, 'NvimTreeFolderName NvimTreeOpenedFolderName NvimTreeFolderIcon NvimTreeOpenedFolderIcon'
  .. ' NvimTreeClosedFolderIcon NvimTreeGitFolderDirtyHL NvimTreeGitFolderNewHL NvimTreeGitFolderDeletedHL')
colored(0xa6e3a1, 'NvimTreeGitFileNewHL NvimTreeGitNewIcon')
colored(0xf38ba8, 'NvimTreeGitFileDeletedHL NvimTreeGitFileMergeHL NvimTreeGitDeletedIcon NvimTreeGitMergeIcon')
colored(0xcdd6f4, 'NvimTreeGitFileDirtyHL NvimTreeGitFileStagedHL NvimTreeGitFileRenamedHL NvimTreeOpenedHL')
assert(group('NvimTreeOpenedHL').bold and not group('NvimTreeGitFileDirtyHL').bold)
local function check_focus(event, badge, line, edge)
  vim.api.nvim_exec_autocmds(event, { group = 'SourceFirstFocus' })
  vim.g.actual_curwin = tostring(vim.api.nvim_get_current_win())
  assert(SourceFirstMode():find(badge, 1, true))
  assert(vim.api.nvim_get_hl(0, { name = 'CursorLine' }).bg == line)
  assert(SourceFirstEdge():find('▍', 1, true) ~= nil == edge)
  assert((vim.opt_local.fillchars:get().eob == '▍') == edge)
end
check_focus('FocusLost', 'SfInactive', 0x1e1e2e, false)
assert(vim.api.nvim_get_hl(0, { name = 'Normal' }).bg == 0x151520)
check_focus('FocusGained', 'SfNormal', 0x403554, true)
local file = vim.fn.tempname()
vim.fn.writefile({ 'before' }, file)
vim.cmd.edit(vim.fn.fnameescape(file))
vim.fn.writefile({ 'changed on disk' }, file)
vim.api.nvim_exec_autocmds('CursorHold', { group = 'SourceFirstCheck' })
assert(vim.api.nvim_get_current_line() == 'changed on disk', 'clean buffer did not refresh')

local kind = SourceFirstKind()
assert(kind == '', 'the title of a source window offers keys: ' .. kind)
vim.b.sf_landed = ''
vim.g.actual_curwin = tostring(vim.api.nvim_get_current_win())
vim.api.nvim_set_current_line('unsaved local edit')
local bar = vim.api.nvim_eval_statusline(vim.o.winbar, { use_winbar = true, maxwidth = 120 })
assert(bar.str:find('unsaved', 1, true), 'missing unsaved indicator')
assert(vim.api.nvim_get_hl(0, { name = 'Visual' }).bg == 0x43385f)
assert(vim.api.nvim_get_hl(0, { name = 'Search' }).bg == 0x5d4f8a)
-- Where you are on the left, what is unfinished on the right. Names stay literal.
vim.g.sf_branch, vim.g.sf_changes, vim.g.sf_unsaved, vim.g.sf_check = 'feat/%{1+1}', '2 changed', '1 unsaved', 'last check 1 failed'
vim.g.sf_check_group = 'SfGone'
vim.o.columns = 120
local status = vim.api.nvim_eval_statusline(vim.o.statusline, { maxwidth = 120, highlights = true })
assert(status.str:find('^ NORMAL .*feat/%%{1%+1} .*Space ww save.*Ln 1 Col 1.*2 changed.*1 unsaved.*1 failed'), status.str)
vim.api.nvim_exec_autocmds('FocusLost', { group = 'SourceFirstFocus' })
local quiet = vim.api.nvim_eval_statusline(vim.o.statusline, { maxwidth = 120 }).str
assert(not quiet:find('Space ww') and quiet:find('1 unsaved') and quiet:find('1 failed'), quiet)
vim.api.nvim_exec_autocmds('FocusGained', { group = 'SourceFirstFocus' })
local groups = vim.tbl_map(function(h) return h.group end, status.highlights)
assert(vim.tbl_contains(groups, 'SfAsk') and vim.tbl_contains(groups, 'SfGone'))
vim.fn.writefile({ 'second external change' }, file)
vim.api.nvim_exec_autocmds('FocusGained', { group = 'SourceFirstCheck' })
assert(vim.bo.modified and vim.api.nvim_get_current_line() == 'unsaved local edit')
assert(vim.fn.readfile(file)[1] == 'second external change')
vim.fn.delete(file)
print('ok: isolated Neovim, clean reload and dirty buffer preservation')
