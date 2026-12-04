/**
 * Escape text placed into html
 * @param value
 */
export function escapeHtml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * @since 9.0.0
 * @interface
 * @name PlaygroundOptions
 *
 * @description
 * Built in playground options
 */
export interface PlaygroundOptions {
  endpoint: string;
  title?: string;
}

/**
 * Render the built in playground page.
 *
 * Self contained on purpose: no CDN, no bundled UI package, so the page works in
 * air gapped environments and cannot break because an upstream asset moved.
 *
 * @param options
 */
export function renderPlayground(options: PlaygroundOptions): string {
  const title = escapeHtml(options.title ?? "GraphQL");
  const endpoint = JSON.stringify(options.endpoint);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${title}</title>
<style>
  :root{color-scheme:light dark}
  *{box-sizing:border-box}
  body{margin:0;font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;background:#fafafa;color:#1f2328}
  header{padding:12px 16px;border-bottom:1px solid #d0d7de;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
  header strong{font-size:15px}
  main{display:grid;grid-template-columns:1fr 1fr;gap:0;height:calc(100vh - 52px)}
  section{display:flex;flex-direction:column;min-width:0;border-right:1px solid #d0d7de}
  section:last-child{border-right:0}
  label{padding:8px 12px 0;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#57606a}
  textarea{flex:1;margin:8px 12px 12px;padding:8px;border:1px solid #d0d7de;border-radius:6px;font:inherit;resize:none;background:#fff}
  textarea.small{flex:0 0 96px}
  button{margin:0 12px 12px;padding:6px 14px;border:1px solid #1f6feb;border-radius:6px;
    background:#1f6feb;color:#fff;font:inherit;cursor:pointer}
  button:disabled{opacity:.5;cursor:progress}
  pre{margin:8px 12px 12px;padding:8px;border:1px solid #d0d7de;border-radius:6px;background:#fff;overflow:auto;flex:1;white-space:pre-wrap}
  .endpoint{color:#57606a;font-size:12px}
  @media (max-width:760px){main{grid-template-columns:1fr;height:auto}section{border-right:0;border-bottom:1px solid #d0d7de}}
</style>
</head>
<body>
<header>
  <strong>${title}</strong>
  <span class="endpoint">POST <span id="endpoint"></span></span>
  <button id="run" type="button">Run</button>
  <button id="docs" type="button">Docs</button>
</header>
<main>
  <section>
    <label for="query">Query</label>
    <textarea id="query" spellcheck="false">{
  __typename
}</textarea>
    <label for="variables">Variables (JSON)</label>
    <textarea id="variables" class="small" spellcheck="false">{}</textarea>
  </section>
  <section>
    <label for="result">Result</label>
    <pre id="result">Press Run.</pre>
  </section>
</main>
<script>
(function () {
  var endpoint = ${endpoint};
  document.getElementById("endpoint").textContent = endpoint;
  var run = document.getElementById("run");
  var result = document.getElementById("result");
  function send(query) {
    run.disabled = true;
    result.textContent = "Loading...";
    var variables = {};
    try {
      variables = JSON.parse(document.getElementById("variables").value || "{}");
    } catch (e) {
      result.textContent = "Variables are not valid JSON: " + e.message;
      run.disabled = false;
      return Promise.resolve();
    }
    return fetch(endpoint, {
      method: "POST",
      headers: {"Content-Type": "application/json", "Accept": "application/json"},
      body: JSON.stringify({query: query, variables: variables})
    })
      .then(function (response) { return response.text(); })
      .then(function (text) {
        try { result.textContent = JSON.stringify(JSON.parse(text), null, 2); }
        catch (e) { result.textContent = text; }
      })
      .catch(function (error) { result.textContent = "Request failed: " + error.message; })
      .then(function () { run.disabled = false; });
  }
  run.addEventListener("click", function () {
    send(document.getElementById("query").value);
  });
  document.getElementById("docs").addEventListener("click", function () {
    send("{ __schema { types { name } } }");
  });
}());
</script>
</body>
</html>`;
}
