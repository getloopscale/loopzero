/**
 * The knowledge explorer page and its script, served by `knowledgeRoutes`. The page is read-only
 * except for the scribe switch: it searches entities by name, searches every record's words through
 * the full-text index (when the store has one), shows an entity's claims with their evidence, its
 * commitments, its timeline and the sources it came from, lists the vault pages whose hand edit
 * conflicts with the store (with the copy kept under `vault/.conflicts/`) and the Git checkpoints.
 * The kind filter offers the entity types of the ontology the store loaded. Every value from the
 * store is set with `textContent`, so a record cannot inject markup.
 */

/** The page, its routes mounted at `path` (a path the routes already checked). */
export function knowledgeExplorerPage(path: string): string {
  const base = path.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Knowledge</title>
<style>
  :root { color-scheme: light dark; --line: #8884; --muted: #888; }
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; padding: 16px; max-width: 1100px; }
  header { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
  main { display: grid; grid-template-columns: minmax(200px, 300px) 1fr; gap: 16px; }
  @media (max-width: 700px) { main { grid-template-columns: 1fr; } }
  ul { list-style: none; padding: 0; margin: 0; }
  #entities li button, #fts-hits li button { width: 100%; text-align: left; padding: 6px 8px; border: 0; border-bottom: 1px solid var(--line); background: none; color: inherit; cursor: pointer; font: inherit; }
  #entities li button:hover { background: #8882; }
  .muted { color: var(--muted); font-size: 13px; }
  blockquote { margin: 4px 0 4px 8px; padding-left: 8px; border-left: 3px solid var(--line); }
  table { border-collapse: collapse; width: 100%; font-size: 14px; }
  td, th { border-bottom: 1px solid var(--line); padding: 4px 6px; text-align: left; vertical-align: top; }
  section { margin-bottom: 18px; }
</style>
</head>
<body data-base="${base}">
<header>
  <strong>Knowledge</strong>
  <input id="query" type="search" placeholder="Search names and aliases" aria-label="Search">
  <select id="kind" aria-label="Kind"><option value="">All kinds</option></select>
  <button id="search" type="button">Search</button>
  <span id="scribe" class="muted"></span>
  <button id="scribe-toggle" type="button" hidden></button>
</header>
<main>
  <nav><ul id="entities"></ul><p id="status" class="muted"></p></nav>
  <article id="detail"><p class="muted">Choose an entity.</p></article>
</main>
<section><h2>Search every record</h2>
  <input id="fts-query" type="search" placeholder="Words in claims, commitments and connections" aria-label="Search every record">
  <button id="fts-search" type="button">Search records</button>
  <p id="fts-status" class="muted"></p><ul id="fts-hits"></ul>
</section>
<section><h2>Conflicts</h2><p class="muted">Vault pages whose hand edit conflicts with the store. Nothing of such a page was applied; align it with the copy named below.</p><ul id="conflicts"></ul></section>
<section><h2>Checkpoints</h2><ul id="checkpoints"></ul></section>
<script src="${base}/explorer.js"></script>
</body>
</html>
`
}

/** The page's script: plain DOM calls, no markup built from data. */
export const KNOWLEDGE_EXPLORER_SCRIPT = `'use strict';
(function () {
  var base = document.body.getAttribute('data-base');
  function el(tag, text, cls) { var node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (cls) node.className = cls; return node; }
  function get(path) {
    return fetch(base + path, { credentials: 'same-origin', headers: { accept: 'application/json' } }).then(function (response) {
      return response.json().then(function (body) { if (!response.ok) throw new Error(body.message || body.error || String(response.status)); return body; });
    });
  }
  function sourceText(source) {
    switch (source.kind) {
      case 'conversation': return 'conversation ' + source.conversationId;
      case 'vault-edit': return 'hand edit of vault/' + source.path;
      case 'mail': return 'mail from ' + source.from + (source.subject ? ' "' + source.subject + '"' : '');
      case 'chat': return source.platform + ' message by ' + source.author + ' in ' + source.channelId;
      case 'meeting-notes': return 'meeting notes ' + (source.title ? source.title + ' ' : '') + source.path;
      default: return (source.title ? source.title + ' ' : '') + source.url;
    }
  }
  function claimItem(claim) {
    var item = el('li');
    item.appendChild(el('div', claim.statement));
    if (claim.source.excerpt) item.appendChild(el('blockquote', claim.source.excerpt));
    item.appendChild(el('div', claim.claimKind + ' · ' + claim.id + ' · ' + claim.recordedAt + ' · ' + sourceText(claim.source) + (claim.supersededBy ? ' · replaced by ' + claim.supersededBy : ''), 'muted'));
    return item;
  }
  function showEntity(id) {
    var detail = document.getElementById('detail');
    detail.replaceChildren(el('p', 'Loading…', 'muted'));
    Promise.all([get('/api/entities/' + encodeURIComponent(id)), get('/api/entities/' + encodeURIComponent(id) + '/timeline')]).then(function (both) {
      var entity = both[0], timeline = both[1];
      detail.replaceChildren();
      detail.appendChild(el('h1', entity.entity.name));
      detail.appendChild(el('p', entity.entity.kind + (entity.entity.aliases.length ? ' · also ' + entity.entity.aliases.join(', ') : '') + ' · vault/' + entity.entity.vaultPath, 'muted'));
      ['decision', 'fact', 'preference', 'event'].forEach(function (kind) {
        var claims = entity.claims.filter(function (claim) { return claim.claimKind === kind; });
        if (claims.length === 0) return;
        var section = el('section'); section.appendChild(el('h2', kind.charAt(0).toUpperCase() + kind.slice(1) + 's'));
        var list = el('ul'); claims.forEach(function (claim) { list.appendChild(claimItem(claim)); }); section.appendChild(list); detail.appendChild(section);
      });
      if (entity.commitments.length) {
        var commitments = el('section'); commitments.appendChild(el('h2', 'Commitments'));
        var list = el('ul');
        entity.commitments.forEach(function (c) {
          var item = el('li'); item.appendChild(el('div', c.description));
          if (c.source.excerpt) item.appendChild(el('blockquote', c.source.excerpt));
          item.appendChild(el('div', c.status + ' · ' + c.direction + (c.dueDate ? ' · due ' + c.dueDate : '') + ' · ' + sourceText(c.source), 'muted'));
          list.appendChild(item);
        });
        commitments.appendChild(list); detail.appendChild(commitments);
      }
      if (entity.replacedClaims.length) {
        var replaced = el('section'); replaced.appendChild(el('h2', 'Replaced claims'));
        var rlist = el('ul'); entity.replacedClaims.forEach(function (claim) { rlist.appendChild(claimItem(claim)); }); replaced.appendChild(rlist); detail.appendChild(replaced);
      }
      var sources = el('section'); sources.appendChild(el('h2', 'Timeline by source'));
      var stable = el('table'); var shead = el('tr'); ['First', 'Last', 'Source', 'Claims', 'Commitments'].forEach(function (h) { shead.appendChild(el('th', h)); }); stable.appendChild(shead);
      timeline.sources.forEach(function (row) { var tr = el('tr'); [row.firstAt, row.lastAt, sourceText(row.source), String(row.claims), String(row.commitments)].forEach(function (v) { tr.appendChild(el('td', v)); }); stable.appendChild(tr); });
      sources.appendChild(stable); detail.appendChild(sources);
      var events = el('section'); events.appendChild(el('h2', 'Timeline'));
      var etable = el('table');
      timeline.entries.forEach(function (entry) {
        var tr = el('tr'); tr.appendChild(el('td', entry.at)); tr.appendChild(el('td', entry.type.replace(/_/g, ' ')));
        tr.appendChild(el('td', entry.statement || entry.description || ''));
        etable.appendChild(tr);
      });
      events.appendChild(etable); detail.appendChild(events);
    }).catch(function (error) { detail.replaceChildren(el('p', 'Could not load: ' + error.message)); });
  }
  function search() {
    var params = new URLSearchParams();
    var q = document.getElementById('query').value.trim(); var kind = document.getElementById('kind').value;
    if (q) params.set('q', q); if (kind) params.set('kind', kind);
    var list = document.getElementById('entities'); var status = document.getElementById('status');
    get('/api/entities?' + params.toString()).then(function (body) {
      list.replaceChildren();
      body.entities.forEach(function (entity) {
        var item = el('li'); var button = el('button');
        button.type = 'button'; button.appendChild(el('div', entity.name));
        button.appendChild(el('div', entity.kind + ' · ' + entity.claims + ' claims · ' + entity.openCommitments + ' open', 'muted'));
        button.addEventListener('click', function () { showEntity(entity.id); });
        item.appendChild(button); list.appendChild(item);
      });
      status.textContent = body.total + ' found';
    }).catch(function (error) { status.textContent = 'Could not search: ' + error.message; });
  }
  function scribe() {
    var label = document.getElementById('scribe'); var toggle = document.getElementById('scribe-toggle');
    get('/api/scribe').then(function (s) {
      label.textContent = 'Scribe ' + (s.enabled ? 'on' : 'off') + ' · ' + s.runsToday + '/' + s.maxRunsPerDay + ' runs today · ' + s.pending + ' waiting';
      toggle.hidden = false; toggle.textContent = s.enabled ? 'Turn scribe off' : 'Turn scribe on';
      toggle.onclick = function () {
        fetch(base + '/api/scribe', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: !s.enabled }) })
          .then(function (response) { if (!response.ok) label.textContent = 'This session cannot change the scribe (' + response.status + ').'; else scribe(); });
      };
    }).catch(function () { label.textContent = 'No scribe.'; toggle.hidden = true; });
  }
  function checkpoints() {
    var list = document.getElementById('checkpoints');
    get('/api/checkpoints').then(function (body) {
      list.replaceChildren();
      body.checkpoints.forEach(function (c) { list.appendChild(el('li', c.at + '  ' + c.commit.slice(0, 10) + '  ' + c.message)); });
    }).catch(function (error) { list.replaceChildren(el('li', 'No checkpoints: ' + error.message, 'muted')); });
  }
  function kinds() {
    var select = document.getElementById('kind');
    get('/api/ontology').then(function (body) {
      body.entityTypes.forEach(function (type) { var option = el('option', type.name); option.value = type.name; select.appendChild(option); });
    }).catch(function () { /* the filter keeps "All kinds" only */ });
  }
  function fullText() {
    var q = document.getElementById('fts-query').value.trim();
    var list = document.getElementById('fts-hits'); var status = document.getElementById('fts-status');
    if (!q) { status.textContent = 'Type words to search.'; return; }
    get('/api/search?q=' + encodeURIComponent(q)).then(function (body) {
      list.replaceChildren();
      body.hits.forEach(function (hit) {
        var item = el('li'); var button = el('button');
        button.type = 'button'; button.className = 'hit'; button.appendChild(el('div', hit.title));
        button.appendChild(el('div', hit.body));
        button.appendChild(el('div', hit.recordKind + ' · ' + hit.state + ' · ' + hit.id, 'muted'));
        button.addEventListener('click', function () { showEntity(hit.entityId); });
        item.appendChild(button); list.appendChild(item);
      });
      status.textContent = body.hits.length + (body.queryMode === 'any' ? ' records matching any word' : ' records');
    }).catch(function (error) { list.replaceChildren(); status.textContent = 'Search is not available: ' + error.message; });
  }
  function conflicts() {
    var list = document.getElementById('conflicts');
    get('/api/conflicts').then(function (body) {
      list.replaceChildren();
      body.conflicts.forEach(function (c) { list.appendChild(el('li', 'vault/' + c.path + ' · copy at vault/' + c.copy + ' · since ' + c.detectedAt)); });
      body.diagnostics.forEach(function (line) { list.appendChild(el('li', line, 'muted')); });
      if (list.children.length === 0) list.appendChild(el('li', 'No conflicts.', 'muted'));
    }).catch(function (error) { list.replaceChildren(el('li', 'Could not read conflicts: ' + error.message, 'muted')); });
  }
  document.getElementById('search').addEventListener('click', search);
  document.getElementById('query').addEventListener('keydown', function (event) { if (event.key === 'Enter') search(); });
  document.getElementById('fts-search').addEventListener('click', fullText);
  document.getElementById('fts-query').addEventListener('keydown', function (event) { if (event.key === 'Enter') fullText(); });
  kinds(); search(); scribe(); conflicts(); checkpoints();
})();
`
