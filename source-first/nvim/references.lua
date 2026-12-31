-- Who uses the symbol under the cursor, and from which function.
local api, fn = vim.api, vim.fn
local ns = api.nvim_create_namespace('SourceFirstReferences')
local shown = api.nvim_create_namespace('SourceFirstReferenceShown')

return function(drawer, root)
  local last
  local hints = 'j k move · Enter open · o show here · r ask again · Tab next tab'

  local function lines_of(path)
    local buf = fn.bufnr(path)
    if buf > 0 and api.nvim_buf_is_loaded(buf) then return api.nvim_buf_get_lines(buf, 0, -1, false) end
    local stat = vim.uv.fs_stat(path)
    if not stat or stat.size > 512 * 1024 then return {} end
    local ok, lines = pcall(fn.readfile, path)
    return ok and lines or {}
  end

  -- Parsing is quick but unbounded in number, so later rows may go without a name.
  local function describe(items)
    local start, files = vim.uv.hrtime(), {}
    for _, item in ipairs(items) do
      local file = files[item.filename]
      if not file then
        file = { lines = lines_of(item.filename) }
        if vim.uv.hrtime() - start < 400e6 then
          file.name = SourceFirstSymbols.reader(table.concat(file.lines, '\n'), vim.filetype.match({ filename = item.filename }))
        end
        files[item.filename] = file
      end
      item.text = fn.strtrans(vim.trim(file.lines[item.lnum] or item.text or '')):sub(1, 400)
      item.symbol = file.name and file.name(item.lnum - 1, item.col - 1) or ''
      item.import = item.symbol == '' and (item.text:match('^import%s') or item.text:match('^from%s.+%simport%s')
        or item.text:match('^use%s') or item.text:match('^#%s*include')) ~= nil
    end
    -- Callers first. An import only says that the file has some.
    local order = {}
    for i, item in ipairs(items) do order[item] = i + (item.import and #items or 0) end
    table.sort(items, function(a, b) return order[a] < order[b] end)
  end

  local function draw(d)
    if not last then
      drawer.paint(d, { 'No references yet. Put the cursor on a name in the source and press grr.' }, nil,
        { head = { {} }, quiet = true, wrap = true, hints = 'Tab next tab' })
      return
    end
    local target = { ' to ' .. last.word, 'SfNote' }
    if last.message then
      local count = last.items and not last.problem and 'No references' or '? references'
      drawer.paint(d, { last.message }, nil, { head = { {} }, quiet = true, wrap = true, hints = 'r ask again · Tab next tab',
        about = { { { count, 'SfPreviewAt' }, target }, { { count, 'SfPreviewAt' } } } })
      return
    end
    local middle, rows = 0, {}
    for _, item in ipairs(last.items) do middle = math.max(middle, fn.strdisplaywidth(item.symbol)) end
    for i, item in ipairs(last.items) do
      local path = vim.startswith(item.filename, root .. '/') and item.filename:sub(#root + 2) or fn.fnamemodify(item.filename, ':~')
      local symbol = item.symbol .. (' '):rep(middle - fn.strdisplaywidth(item.symbol) + (middle > 0 and 4 or 0))
      rows[i] = { fn.strtrans(path) .. ':' .. item.lnum, { { symbol, 'SfText' }, { item.text } },
        item.import and 'import' or '', 'SfNote', path = true }
    end
    local lines, spans, states, strong = drawer.columns(rows)
    local count = { #rows .. (#rows == 1 and ' reference' or ' references'), 'SfPreviewAt' }
    drawer.paint(d, lines, nil, { head = { {} }, list = true, hints = hints, spans = spans, states = states, strong = strong,
      line = last.row, about = { { count, target }, { count } } })
  end

  local function go(d, keep)
    local item = last and last.items and last.items[drawer.row(d)]
    if not item then return end
    last.row = drawer.row(d)
    local win = drawer.target(d)
    if not keep then drawer.close(d) end
    local ok, err = pcall(api.nvim_win_call, win, function()
      vim.cmd("normal! m'")
      if api.nvim_buf_get_name(0) ~= item.filename then
        vim.cmd.edit(fn.fnameescape(fn.fnamemodify(item.filename, ':.')))
      end
      local line = math.min(item.lnum, api.nvim_buf_line_count(0))
      api.nvim_win_set_cursor(0, { line, math.max(0, item.col - 1) })
      vim.cmd('normal! zvzz')
      vim.hl.range(0, shown, 'Visual', { line - 1, 0 }, { line - 1, -1 }, { regtype = 'V', timeout = 900 })
    end)
    if not ok then vim.notify((tostring(err):gsub('\n.*', '')), vim.log.levels.WARN); return end
    api.nvim_set_current_win(keep and d.win or win)
  end

  local function show()
    local d = drawer.open('references', 'references')
    drawer.bind(d, '<CR>', function() go(d) end, 'Open')
    drawer.bind(d, 'o', function() go(d, true) end, 'Show, keeping the list')
    drawer.bind(d, 'r', function() if last then last.find() end end, 'Refresh')
    d.repaint = function()
      if last and last.items then last.row = drawer.row(d) end
      draw(d)
    end
    draw(d)
    return d
  end

  local function find(buf, mark, word)
    local run = { word = word, row = 1, message = 'Finding uses of ' .. word .. '…' }
    run.find = function() if api.nvim_buf_is_valid(buf) then find(buf, mark, word) end end
    last = run
    local d = show()
    local at = api.nvim_buf_get_extmark_by_id(buf, ns, mark, {})
    vim.lsp.buf_request_all(buf, 'textDocument/references', function(client)
      local line = api.nvim_buf_get_lines(buf, at[1], at[1] + 1, false)[1] or ''
      return {
        textDocument = vim.lsp.util.make_text_document_params(buf), context = { includeDeclaration = false },
        position = { line = at[1], character = vim.str_utfindex(line, client.offset_encoding, math.min(at[2], #line)) },
      }
    end, function(results)
      if last ~= run then return end
      local items, seen, problem = {}, {}, nil
      for id, answer in pairs(results) do
        local client = vim.lsp.get_client_by_id(id)
        if answer.err or answer.error then problem = (answer.err or answer.error).message end
        for _, item in ipairs(client and vim.lsp.util.locations_to_items(answer.result or {}, client.offset_encoding) or {}) do
          local key = item.filename .. ':' .. item.lnum
          if not seen[key] then seen[key] = true; table.insert(items, item) end
        end
      end
      table.sort(items, function(a, b)
        if a.filename ~= b.filename then return a.filename < b.filename end
        return a.lnum < b.lnum
      end)
      run.message = #items == 0 and (problem and 'Language server: ' .. fn.strtrans(problem) or 'No other uses of ' .. word .. ' found.') or nil
      run.items, run.problem = items, problem
      describe(items)
      -- You may have moved to another tab, or closed it. Never take you back.
      if drawer.alive(d) then draw(d) end
    end)
  end

  drawer.views.references = show
  vim.keymap.set('n', 'grr', function()
    local buf, word = api.nvim_get_current_buf(), fn.expand('<cword>')
    if vim.bo[buf].buftype ~= '' then return end
    if #vim.lsp.get_clients({ bufnr = buf, method = 'textDocument/references' }) == 0 then
      vim.notify('No language server can find references here yet. Space sw searches for the word.', vim.log.levels.WARN)
      return
    end
    local pos = api.nvim_win_get_cursor(0)
    api.nvim_buf_clear_namespace(buf, ns, 0, -1)
    -- The mark lets r repeat the question after edits have moved the name.
    find(buf, api.nvim_buf_set_extmark(buf, ns, pos[1] - 1, pos[2], {}), fn.strtrans(word))
  end, { desc = 'Find references' })
end
