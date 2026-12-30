-- Pi AI coding agent integration. Mirrors the claudecode.nvim setup but
-- under <leader>p, since pi has no dedicated nvim plugin.
--
-- Requires: folke/snacks.nvim (already pulled in by claudecode.nvim).

return {
  {
    'folke/snacks.nvim',
    optional = true,
    -- Auto-reload buffers when pi edits files on disk.
    init = function()
      vim.opt.autoread = true
      local grp = vim.api.nvim_create_augroup('PiAutoReload', { clear = true })
      vim.api.nvim_create_autocmd({ 'FocusGained', 'BufEnter', 'CursorHold', 'CursorHoldI' }, {
        group = grp,
        pattern = '*',
        callback = function()
          if vim.fn.mode() ~= 'c' and vim.bo.buftype == '' then
            pcall(vim.cmd, 'checktime')
          end
        end,
      })
      vim.api.nvim_create_autocmd('FileChangedShellPost', {
        group = grp,
        pattern = '*',
        callback = function()
          vim.notify('File changed on disk. Buffer reloaded.', vim.log.levels.INFO)
        end,
      })
    end,
    keys = {
      { '<leader>p',  nil, desc = '[P]i AI' },
      { '<leader>pp', function() require('custom.pi').toggle() end,         desc = '[P]i Toggle' },
      { '<leader>pc', function() require('custom.pi').continue() end,       desc = '[P]i [C]ontinue last session' },
      { '<leader>pr', function() require('custom.pi').resume() end,         desc = '[P]i [R]esume (pick session)' },
      { '<leader>pP', function() require('custom.pi').plan() end,           desc = '[P]i [P]lan mode' },
      { '<leader>pb', function() require('custom.pi').add_file() end,           desc = '[P]i add [B]uffer (@file)' },
      { '<leader>pi', function() require('custom.pi').prompt() end,             desc = '[P]i prompt ed[I]tor (modal)' },
      { '<leader>pi', function() require('custom.pi').prompt_with_selection() end, mode = 'v', desc = '[P]i prompt ed[I]tor with selection' },
      { '<leader>ps', function() require('custom.pi').send_selection() end,     mode = 'v', desc = '[P]i [S]end selection (no editor)' },
    },
  },
}
