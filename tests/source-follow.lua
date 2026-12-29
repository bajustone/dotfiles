-- Run only from source-review.sh, in its disposable checkout.
local api, fn = vim.api, vim.fn
local follow = SourceFirstFollow
local function where(old, new, line) return follow.locate(follow.hunks(old, new), line) end
local abc = { 'a', 'b', 'c', 'd' }
assert(where(abc, { 'x', 'y', 'a', 'b', 'c', 'd' }, 1) == 3, 'insertion at the top')
assert(where(abc, { 'a', 'b', 'x', 'c', 'd' }, 2) == 2 and where(abc, { 'a', 'b', 'x', 'c', 'd' }, 3) == 4, 'insertion between')
assert(where(abc, { 'c', 'd' }, 4) == 2 and where(abc, { 'c', 'd' }, 1) == 1, 'deletion above and at the line')
local rewritten = { 'a', 'B1', 'B2', 'c', 'd' }
assert(where(abc, rewritten, 4) == 5 and vim.tbl_contains({ 2, 3 }, where(abc, rewritten, 2)), 'rewrite')
assert(where(abc, abc, 3) == 3)
-- The design's example: a helper lands above, and the call gains a retry loop.
local old = { 'const backoffMs = 200;', '', 'export async function send(req: Req) {', '  return transport(req);', '}' }
local new = {
  old[1], '', 'function sleep(ms: number) {', '  return new Promise<void>(resolve => setTimeout(resolve, ms));', '}', '',
  old[3], '  for (let attempt = 1; ; attempt++) {', '    const res = await transport(req);',
  '    if (res.status < 500 || attempt === 3) return res;', '    await sleep(attempt * backoffMs);', '  }', '}',
}
assert(where(old, new, 4) == 9 and where(old, new, 3) == 7 and where(old, new, 5) == 13, 'did not follow the call')

local lines = {}
for i = 1, 200 do lines[i] = 'line ' .. i end
fn.writefile(lines, 'follow.txt')
vim.cmd.edit('follow.txt')
local buf, win = api.nvim_get_current_buf(), api.nvim_get_current_win()
api.nvim_win_set_cursor(win, { 100, 3 })
vim.cmd('normal! zz')
api.nvim_buf_set_mark(buf, 'm', 100, 0, {})
vim.cmd.split()
local other = api.nvim_get_current_win()
api.nvim_win_set_cursor(other, { 150, 0 })
api.nvim_set_current_win(win)
local function state(w)
  return api.nvim_win_call(w, function() return api.nvim_get_current_line() .. '@' .. fn.winline() .. ':' .. fn.col('.') end)
end
local tinted = function()
  local count = 0
  for _, m in ipairs(api.nvim_buf_get_extmarks(buf, -1, 0, -1, { details = true })) do
    if m[4].line_hl_group == 'SfLanded' then count = count + 1 end
  end
  return count
end
local before, beside = state(win), state(other)
local tick = 0
local function disk(change)
  change(lines)
  fn.writefile(lines, 'follow.txt')
  -- A distinct timestamp even on a coarse clock.
  tick = tick + 5
  vim.uv.fs_utime('follow.txt', os.time() + tick, os.time() + tick)
  vim.cmd.checktime()
end
assert(tinted() == 0 and (vim.b.sf_landed or '') == '')
disk(function(l) for _ = 1, 7 do table.insert(l, 20, 'added above') end end)
assert(state(win) == before and state(other) == beside, state(win) .. ' ' .. state(other))
assert(api.nvim_buf_get_mark(buf, 'm')[1] == 107, 'mark did not follow')
assert(tinted() == 7 and vim.b.sf_landed:find('1 new change ', 1, true), vim.b.sf_landed)
-- A second edit adds to the first, and a deletion above still holds the row.
disk(function(l) for _ = 1, 4 do table.remove(l, 60) end; l[180] = 'rewritten' end)
assert(state(win) == before and state(other) == beside, state(win))
assert(tinted() == 8 and vim.b.sf_landed:find('3 new changes', 1, true), vim.b.sf_landed)
fn.feedkeys(']e', 'xt')
assert(fn.line('.') == 180, fn.line('.'))
fn.feedkeys(']e', 'xt')
assert(fn.line('.') == 20, 'did not wrap to the first change')
fn.feedkeys(api.nvim_replace_termcodes('<Esc>', true, false, true), 'xt')
assert(tinted() == 0 and vim.b.sf_landed == '', 'Esc did not acknowledge')
disk(function(l) table.insert(l, 'end') end)
assert(tinted() == 1, 'acknowledged changes were tinted again: ' .. tinted())
-- The same holds when another plugin's check swallowed the notice.
local kept = state(win)
table.insert(lines, 5, 'swallowed')
fn.writefile(lines, 'follow.txt')
api.nvim_create_autocmd('User', { pattern = 'Swallow', once = true, command = 'silent! checktime' })
vim.cmd('silent! doautocmd User Swallow')
follow.reload(buf)
assert(fn.getline(5) == 'swallowed' and state(win) == kept, state(win))
-- Near the top of the file the scroll margin must not push the line down.
api.nvim_win_close(other, true)
vim.cmd('normal! gg5j')
local near = state(win)
disk(function(l) for _ = 1, 5 do table.insert(l, 2, 'helper') end end)
vim.cmd.redraw()
assert(state(win) == near, near .. ' became ' .. state(win))
vim.cmd('normal! 3j')
api.nvim_exec_autocmds('CursorMoved', {})
assert(vim.wo.scrolloff == vim.go.scrolloff and vim.go.scrolloff == 10, 'scroll margin was not restored')
vim.cmd('normal! 100G')
vim.cmd(api.nvim_replace_termcodes('normal <Esc>', true, false, true))
-- Your own save acknowledges; a draft is never reloaded or asked about.
api.nvim_buf_set_lines(buf, 0, 1, false, { 'mine' })
vim.cmd('silent write')
assert(tinted() == 0)
api.nvim_buf_set_lines(buf, 0, 1, false, { 'draft' })
disk(function(l) l[2] = 'theirs' end)
assert(vim.bo.modified and fn.getline(1) == 'draft' and fn.getline(2) ~= 'theirs')
vim.cmd('silent edit!')
assert(fn.getline(2) == 'theirs' and tinted() == 0)
-- Shrinking to nothing must not fail.
disk(function(l) for _ = 1, #l do table.remove(l) end; l[1] = 'only' end)
assert(fn.line('$') == 1 and fn.line('.') == 1)
print('ok: place kept in every window across reloads, new lines tinted until acknowledged, drafts untouched')
