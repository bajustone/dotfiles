-- Pi (pi-coding-agent) integration for Neovim
-- Uses snacks.nvim's terminal to toggle a side-split running `pi`,
-- mirroring the claudecode.nvim setup.

local M = {}

-- The last Pi terminal selected in each working directory (including resume/continue).
local terminals = {}

-- Default terminal window options (right split, 40% width, like Claude).
-- Mirrors the snacks_win_opts from the claudecode.nvim setup so that
-- vim-tmux-navigator (Ctrl-h/j/k/l) and <Esc> work in terminal mode.
local function term_opts(extra)
  return vim.tbl_deep_extend('force', {
    cwd = vim.fn.getcwd(),
    count = 1, -- Numeric key prefixes must not create an untracked terminal.
    interactive = true,
    auto_insert = false,
    env = { PI_NO_TIPS = '1' },
    win = {
      position = 'right',
      width = 0.40,
      wo = { winbar = '' },
      keys = {
        term_normal = false,
        nav_h = {
          '<C-h>',
          function()
            vim.cmd 'TmuxNavigateLeft'
          end,
          mode = 't',
          desc = 'Navigate left',
        },
        nav_j = {
          '<C-j>',
          function()
            vim.cmd 'TmuxNavigateDown'
          end,
          mode = 't',
          desc = 'Navigate down',
        },
        nav_k = {
          '<C-k>',
          function()
            vim.cmd 'TmuxNavigateUp'
          end,
          mode = 't',
          desc = 'Navigate up',
        },
        nav_l = {
          '<C-l>',
          function()
            vim.cmd 'TmuxNavigateRight'
          end,
          mode = 't',
          desc = 'Navigate right',
        },
        esc = { '<Esc>', '<C-\\><C-n>', mode = 't', desc = 'Exit terminal mode' },
      },
    },
    -- Snacks identifies terminals by argv, cwd, env, and count.
  }, extra or {})
end

-- Toggle (or open) the pi terminal with a given argv tail.
local function open(args)
  local cmd = { 'pi' }
  for _, a in ipairs(args or {}) do
    table.insert(cmd, a)
  end
  local opts = term_opts()
  local terminal = Snacks.terminal.toggle(cmd, opts)
  terminals[opts.cwd] = terminal
  return terminal
end

function M.toggle()
  return open {}
end

function M.continue()
  return open { '--continue' }
end

function M.resume()
  return open { '--resume' }
end

function M.plan()
  return open { '--plan' }
end

-- Send only to a Pi terminal owned by this module in the current directory.
function M.send(text)
  if not text or text == '' then
    return
  end
  local opts = term_opts()
  local terminal = terminals[opts.cwd]
  if not terminal or not terminal:buf_valid() then
    -- get() opens a missing terminal without hiding an existing one.
    -- Snacks starts the job synchronously, so no delayed buffer search is needed.
    terminal = Snacks.terminal.get({ 'pi' }, opts)
    terminals[opts.cwd] = terminal
  end
  local job = terminal and terminal:buf_valid() and vim.b[terminal.buf].terminal_job_id
  if not job or vim.fn.jobwait({ job }, 0)[1] ~= -1 then
    vim.notify('pi: terminal is not running; reopen it with <leader>pp.', vim.log.levels.WARN)
    return
  end
  vim.api.nvim_chan_send(job, text)
end

-- Send the current buffer's path as a `@file` reference (pi's file mention syntax).
function M.add_file()
  local path = vim.fn.expand '%:p'
  if path == '' then
    vim.notify('pi: no file in current buffer', vim.log.levels.WARN)
    return
  end
  M.send('@' .. path .. ' ')
end

-- Send the current visual selection wrapped in a fenced block,
-- prefixed with the file path and line range.
-- Open a floating scratch buffer for composing a prompt with full vim
-- motions, then ship it to the pi terminal. Useful for long/multi-line
-- prompts where pi's own input field is awkward.
--
--   <C-s> or <leader><CR>  send and close
--   q or <Esc> (normal)    cancel
function M.prompt(initial)
  local buf = vim.api.nvim_create_buf(false, true)
  vim.bo[buf].bufhidden = 'wipe'
  vim.bo[buf].filetype = 'markdown'
  pcall(vim.api.nvim_buf_set_name, buf, 'pi://prompt-' .. buf)

  if initial and initial ~= '' then
    vim.api.nvim_buf_set_lines(buf, 0, -1, false, vim.split(initial, '\n', { plain = true }))
  end

  local width = math.min(100, math.floor(vim.o.columns * 0.7))
  local height = math.min(20, math.floor(vim.o.lines * 0.4))
  local row = math.floor((vim.o.lines - height) / 2 - 1)
  local col = math.floor((vim.o.columns - width) / 2)

  local win = vim.api.nvim_open_win(buf, true, {
    relative = 'editor',
    width = width,
    height = height,
    row = row,
    col = col,
    style = 'minimal',
    border = 'rounded',
    title = ' pi prompt  —  <C-s> send · q cancel ',
    title_pos = 'center',
  })
  vim.wo[win].wrap = true
  vim.wo[win].linebreak = true
  vim.wo[win].number = false
  vim.wo[win].relativenumber = false

  local closed = false
  local function close()
    if closed then
      return
    end
    closed = true
    if vim.api.nvim_win_is_valid(win) then
      vim.api.nvim_win_close(win, true)
    end
  end

  local function submit()
    local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
    local text = table.concat(lines, '\n')
    close()
    if not text:match '%S' then
      return
    end
    -- Ensure pi is open, then send. Trailing CR submits in pi's TUI.
    M.send(text .. '\r')
  end

  local kopts = { buffer = buf, silent = true, nowait = true }
  vim.keymap.set({ 'n', 'i' }, '<C-s>', submit, kopts)
  vim.keymap.set('n', '<leader><CR>', submit, kopts)
  vim.keymap.set('n', 'q', close, kopts)
  vim.keymap.set('n', '<Esc>', close, kopts)

  vim.cmd 'startinsert'
end

-- Capture endpoints while Visual mode is active: marks are stale until it exits.
local function visual_selection()
  local mode = vim.fn.mode()
  if mode ~= 'v' and mode ~= 'V' and mode ~= '\22' then
    return nil
  end
  local anchor, cursor = vim.fn.getpos 'v', vim.fn.getpos '.'
  if anchor[2] == 0 or cursor[2] == 0 then
    return nil
  end
  local lines = vim.fn.getregion(anchor, cursor, { type = mode })
  vim.cmd 'normal! \27'
  return lines, math.min(anchor[2], cursor[2]), math.max(anchor[2], cursor[2])
end

local function selection_payload(lines, first, last)
  local path = vim.fn.expand '%:p'
  local ft = vim.bo.filetype or ''
  local header = string.format('%s:%d-%d', path ~= '' and path or '<scratch>', first, last)
  return header .. '\n```' .. ft .. '\n' .. table.concat(lines, '\n') .. '\n```\n'
end

-- Open the prompt window pre-filled with the current visual selection,
-- wrapped in a fenced block with a `path:start-end` header.
function M.prompt_with_selection()
  local lines, first, last = visual_selection()
  if not lines or #lines == 0 then
    M.prompt ''
    return
  end
  M.prompt(selection_payload(lines, first, last) .. '\n')
end

function M.send_selection()
  local lines, first, last = visual_selection()
  if not lines or #lines == 0 then
    vim.notify('pi: no selection', vim.log.levels.WARN)
    return
  end
  M.send(selection_payload(lines, first, last))
end

return M
