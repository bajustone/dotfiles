-- Python percent cells (# %%) work in scripts and Jupytext notebook buffers.
local M = {}

function M.cell_range(lines, row)
  local first, last, marker = 1, #lines, ''
  for i, line in ipairs(lines) do
    if line:match '^%s*#%s*%%%%' then
      if i <= row then
        first, marker = i + 1, line
      else
        last = i - 1
        break
      end
    end
  end
  if marker:lower():find '%[markdown%]' or first > last then
    return nil
  end
  return first, last
end

function M.run_cell()
  local lines = vim.api.nvim_buf_get_lines(0, 0, -1, false)
  local first, last = M.cell_range(lines, vim.api.nvim_win_get_cursor(0)[1])
  if not first then
    vim.notify('Jupyter: no code in this cell', vim.log.levels.INFO)
    return
  end
  vim.fn.MoltenEvaluateRange(first, last)
end

function M.move_cell(direction)
  local lines = vim.api.nvim_buf_get_lines(0, 0, -1, false)
  local row = vim.api.nvim_win_get_cursor(0)[1]
  -- Search from the current cell's marker, not its body.
  local current = 0
  for i = 1, row do
    if lines[i]:match '^%s*#%s*%%%%' then
      current = i
    end
  end
  local start = direction > 0 and row + 1 or current - 1
  local stop = direction > 0 and #lines or 1
  for i = start, stop, direction do
    if lines[i]:match '^%s*#%s*%%%%' then
      vim.api.nvim_win_set_cursor(0, { i, 0 })
      return
    end
  end
  if direction < 0 then
    vim.api.nvim_win_set_cursor(0, { 1, 0 })
  end
end

return M
