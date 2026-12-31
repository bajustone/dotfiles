-- Standalone profile: pinned local plugins, no downloads or automatic context sharing.
vim.g.mapleader = ' '
vim.g.maplocalleader = ' '
vim.opt.termguicolors = true
vim.opt.number = true
vim.opt.signcolumn = 'yes'
vim.opt.splitbelow = true
vim.opt.splitright = true
vim.opt.ignorecase = true
vim.opt.smartcase = true
vim.opt.undofile = true
vim.opt.confirm = true
vim.opt.laststatus = 3
vim.opt.ruler = false -- mode, keys and facts share the global status row
vim.opt.shortmess:append('I')
-- Resolve the link that makes this the default Neovim: siblings are found from here.
local config = vim.uv.fs_realpath(vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h'))
SourceFirstLog = dofile(config .. '/log.lua')
SourceFirstKeeper = dofile(config .. '/keep.lua')
dofile(config .. '/ui.lua')
SourceFirstSymbols = dofile(config .. '/symbol.lua')
dofile(config .. '/keys.lua')
SourceFirstPlaces = dofile(config .. '/places.lua')
SourceFirstWindow = SourceFirstPlaces.source_window
SourceFirstFollow = dofile(config .. '/follow.lua')
SourceFirstPlan = dofile(config .. '/plan.lua')
dofile(config .. '/source.lua')
SourceFirstPi = dofile(config .. '/context.lua')
dofile(config .. '/review.lua')

-- follow.lua reloads clean buffers in place; drafts are never touched.
vim.api.nvim_create_autocmd({ 'FocusGained', 'BufEnter', 'CursorHold' }, {
  group = vim.api.nvim_create_augroup('SourceFirstCheck', { clear = true }),
  nested = true, -- so follow.lua hears about the change
  callback = function(event)
    if vim.bo[event.buf].buftype == '' and not vim.bo[event.buf].modified then
      vim.cmd('checktime ' .. event.buf)
    end
  end,
})
SourceFirstLog.loaded = true
