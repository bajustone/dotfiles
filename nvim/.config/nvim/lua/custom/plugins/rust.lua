-- Reuse the native LSP/Blink setup; nvim-dap supplies Rust debugging.
return {
  {
    'mfussenegger/nvim-dap',
    ft = 'rust',
    config = function()
      require('custom.rust').setup_dap()
    end,
    keys = {
      {
        '<leader>Rr',
        function()
          require('custom.rust').cargo { 'run' }
        end,
        desc = '[R]ust [R]un',
        ft = 'rust',
      },
      {
        '<leader>Rt',
        function()
          require('custom.rust').cargo { 'test' }
        end,
        desc = '[R]ust [T]est',
        ft = 'rust',
      },
      {
        '<leader>Rc',
        function()
          require('custom.rust').cargo { 'clippy', '--all-targets' }
        end,
        desc = '[R]ust [C]lippy',
        ft = 'rust',
      },
      {
        '<leader>Rb',
        function()
          require('custom.rust').cargo { 'build' }
        end,
        desc = '[R]ust [B]uild',
        ft = 'rust',
      },
      {
        '<leader>Rd',
        function()
          require('custom.rust').debug(false)
        end,
        desc = '[R]ust build and [D]ebug',
        ft = 'rust',
      },
      {
        '<leader>RT',
        function()
          require('custom.rust').debug(true)
        end,
        desc = '[R]ust debug [T]ests',
        ft = 'rust',
      },
      {
        '<leader>Re',
        function()
          require('dap').repl.toggle()
        end,
        desc = '[R]ust debug R[E]PL',
        ft = 'rust',
      },
      {
        '<leader>Rs',
        function()
          require('dap.ui.widgets').sidebar(require('dap.ui.widgets').scopes).open()
        end,
        desc = '[R]ust debug [S]copes',
        ft = 'rust',
      },
      {
        '<leader>Rx',
        function()
          require('dap').terminate()
        end,
        desc = '[R]ust stop debugger',
        ft = 'rust',
      },
      {
        '<F5>',
        function()
          require('dap').continue()
        end,
        desc = 'Debug: start/continue',
        ft = 'rust',
      },
      {
        '<F9>',
        function()
          require('dap').toggle_breakpoint()
        end,
        desc = 'Debug: toggle breakpoint',
        ft = 'rust',
      },
      {
        '<F10>',
        function()
          require('dap').step_over()
        end,
        desc = 'Debug: step over',
        ft = 'rust',
      },
      {
        '<F11>',
        function()
          require('dap').step_into()
        end,
        desc = 'Debug: step into',
        ft = 'rust',
      },
      {
        '<S-F11>',
        function()
          require('dap').step_out()
        end,
        desc = 'Debug: step out',
        ft = 'rust',
      },
    },
  },
}
