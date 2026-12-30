-- Editing defaults and keys carried over from the daily profile. No plugins needed.
local o = vim.o
o.relativenumber = true
-- Keep the current line's absolute number in the same column as its neighbours.
o.statuscolumn = [[%s%{%&number ? "%=%{v:virtnum ? '' : v:relnum ? v:relnum : v:lnum} " : ""%}]]
o.breakindent = true
o.inccommand = 'split'
o.scrolloff = 10
o.updatetime = 250
o.timeoutlen = 300
o.mouse = 'a'
-- Deferred: finding a clipboard provider slows startup.
vim.schedule(function() o.clipboard = 'unnamedplus' end)

local function map(key, action, desc)
  vim.keymap.set('n', key, action, { desc = desc })
end
map('<leader>d', vim.diagnostic.open_float, 'Read diagnostic')
map('<leader>q', vim.diagnostic.setloclist, 'Buffer diagnostics')
map('<leader>?', function()
  if vim.env.TMUX then vim.system({ 'tmux', 'sf-keys' })
  else vim.notify('The key guide opens in tmux. Press Space and wait for the keys of this editor.') end
end, 'Key guide')
map('<leader>ph', function()
  if vim.env.TMUX then vim.system({ 'tmux', 'sf-history' })
  else vim.notify('The activity timeline opens in a Source First tmux workspace.') end
end, 'Activity timeline')
vim.keymap.set('t', '<Esc><Esc>', '<C-\\><C-n>', { desc = 'Leave terminal mode' })

map('<leader>tn', '<cmd>tabnext<cr>', 'Next tab')
map('<leader>tp', '<cmd>tabprevious<cr>', 'Previous tab')
map('<leader>to', '<cmd>tabnew<cr>', 'Open tab')
map('<leader>tx', '<cmd>tabclose<cr>', 'Close tab')
for i = 1, 9 do map('<leader>t' .. i, i .. 'gt', 'Tab ' .. i) end

map('<leader>wv', '<cmd>vsplit<cr>', 'Split right')
map('<leader>ws', '<cmd>split<cr>', 'Split below')
map('<leader>wx', '<cmd>close<cr>', 'Close split')
map('<leader>wo', '<cmd>only<cr>', 'Close other splits')
map('<leader>w=', '<C-w>=', 'Equalize splits')
for key, name in pairs({ h = 'left', j = 'down', k = 'up', l = 'right' }) do
  map('<leader>w' .. key, '<C-w>' .. key:upper(), 'Move split ' .. name)
end

-- tmux sends Ctrl-H/J/K/L here as Ctrl-Alt, so splits come first and panes next.
-- The plain keys keep their Vim meaning and stay reachable through the prefix.
for key, side in pairs({ h = 'left', j = 'down', k = 'up', l = 'right' }) do
  vim.keymap.set({ '', 'i', 'c', 't' }, '<M-C-' .. key .. '>', function()
    local float = vim.api.nvim_win_get_config(0).relative ~= ''
    if not float and vim.fn.getcmdtype() == '' and vim.fn.winnr() ~= vim.fn.winnr(key) then
      vim.cmd.stopinsert()
      vim.cmd.wincmd(key)
    elseif vim.env.TMUX then
      vim.system({ 'tmux', 'sf-' .. side })
    end
  end, { desc = 'Go ' .. side .. ' (split, then pane)' })
end

-- Outside Source First nothing translates the keys, so take them directly: splits
-- first, then the panes of whatever tmux this is.
local function outside()
  for key, flag in pairs({ h = 'L', j = 'D', k = 'U', l = 'R' }) do
    vim.keymap.set('n', '<C-' .. key .. '>', function()
      if vim.fn.winnr() ~= vim.fn.winnr(key) then vim.cmd.wincmd(key)
      elseif vim.env.TMUX then vim.system({ 'tmux', 'select-pane', '-' .. flag }) end
    end, { desc = 'Go to the split or pane' })
  end
end
if not vim.env.TMUX then outside()
else -- ask this server; a tmux started inside a workspace inherits its variables
  vim.system({ 'tmux', 'show-options', '-gqv', '@source-first-profile' }, { text = true }, vim.schedule_wrap(function(result)
    if vim.trim(result.stdout or '') ~= '1' then outside() end
  end))
end

if vim.env.TMUX_PANE and vim.env.NVIM_APPNAME == 'nvim-source-first' then
  vim.system({ 'tmux', 'set-option', '-p', '-t', vim.env.TMUX_PANE, '@sf-nav', '1',
    ';', 'set-option', '-p', '-t', vim.env.TMUX_PANE, '@sf-server', vim.v.servername,
    ';', 'set-option', '-p', '-t', vim.env.TMUX_PANE, '@sf-titled', '1' })
end

vim.api.nvim_create_autocmd('TextYankPost', {
  group = vim.api.nvim_create_augroup('SourceFirstYank', { clear = true }),
  callback = function() vim.hl.on_yank() end,
})
