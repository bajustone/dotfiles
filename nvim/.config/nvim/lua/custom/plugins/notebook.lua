return {
  {
    'benlubas/molten-nvim',
    version = '^1.0.0',
    lazy = false, -- Remote-plugin commands must be registered at startup.
    build = ':UpdateRemotePlugins',
    init = function()
      vim.g.molten_image_provider = 'none' -- Works through tmux in any terminal.
      vim.g.molten_virt_text_output = true
      vim.g.molten_auto_open_output = false
      vim.g.molten_output_win_max_height = 16
      vim.g.molten_wrap_output = true
    end,
    keys = {
      { '<leader>ji', '<cmd>MoltenInit<cr>', desc = '[J]upyter [I]nitialize/select kernel', ft = 'python' },
      {
        '<leader>jc',
        function()
          require('custom.notebook').run_cell()
        end,
        desc = '[J]upyter run [C]ell (# %%)',
        ft = 'python',
      },
      { '<leader>jl', '<cmd>MoltenEvaluateLine<cr>', desc = '[J]upyter run [L]ine', ft = 'python' },
      { '<leader>jr', ':<C-u>MoltenEvaluateVisual<cr>gv', mode = 'x', desc = '[J]upyter [R]un selection', ft = 'python' },
      { '<leader>jr', '<cmd>MoltenReevaluateCell<cr>', desc = '[J]upyter [R]erun cell', ft = 'python' },
      { '<leader>jo', '<cmd>noautocmd MoltenEnterOutput<cr>', desc = '[J]upyter enter [O]utput', ft = 'python' },
      { '<leader>jh', '<cmd>MoltenHideOutput<cr>', desc = '[J]upyter [H]ide output', ft = 'python' },
      { '<leader>jp', '<cmd>MoltenImagePopup<cr>', desc = '[J]upyter [P]lot in external viewer', ft = 'python' },
      { '<leader>jx', '<cmd>MoltenInterrupt<cr>', desc = '[J]upyter interrupt e[X]ecution', ft = 'python' },
      { '<leader>jq', '<cmd>MoltenDeinit<cr>', desc = '[J]upyter [Q]uit kernel', ft = 'python' },
      { '<leader>jI', '<cmd>MoltenInfo<cr>', desc = '[J]upyter [I]nfo', ft = 'python' },
      {
        ']j',
        function()
          require('custom.notebook').move_cell(1)
        end,
        desc = 'Next notebook cell',
        ft = 'python',
      },
      {
        '[j',
        function()
          require('custom.notebook').move_cell(-1)
        end,
        desc = 'Previous notebook cell',
        ft = 'python',
      },
    },
  },
  {
    'GCBallesteros/jupytext.nvim',
    lazy = false, -- Install BufReadCmd before the first .ipynb is opened.
    opts = { style = 'percent' },
  },
}
