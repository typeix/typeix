export type UiKind = "swagger" | "scalar" | "redoc" | "none";

export interface HtmlOptions {
  title: string;
  /** absolute path of the json document, used by the ui */
  specUrl: string;
  /** absolute mount path, used to build local asset urls */
  base: string;
  cdn: boolean;
}

const SWAGGER_CDN = {
  css: "https://unpkg.com/swagger-ui-dist@5/swagger-ui.css",
  js: "https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"
};

const SCALAR_CDN = "https://cdn.jsdelivr.net/npm/@scalar/api-reference";
const REDOC_CDN = "https://cdn.redoc.ly/redoc/latest/bundles/redoc.standalone.js";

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

function swaggerHtml(options: HtmlOptions): string {
  const css = options.cdn ? SWAGGER_CDN.css : `${options.base}/swagger-ui.css`;
  const js = options.cdn ? SWAGGER_CDN.js : `${options.base}/swagger-ui-bundle.js`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(options.title)}</title>
<link rel="stylesheet" href="${escapeHtml(css)}"/>
<style>html{box-sizing:border-box;overflow-y:scroll}*,*:before,*:after{box-sizing:inherit}body{margin:0;background:#fafafa}</style>
</head>
<body>
<div id="swagger-ui"></div>
<script src="${escapeHtml(js)}"></script>
<script>window.ui = SwaggerUIBundle({url: "${escapeHtml(options.specUrl)}", dom_id: "#swagger-ui", deepLinking: true});</script>
</body>
</html>`;
}

function scalarHtml(options: HtmlOptions): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(options.title)}</title>
</head>
<body>
<script id="api-reference" data-url="${escapeHtml(options.specUrl)}"></script>
<script src="${SCALAR_CDN}"></script>
</body>
</html>`;
}

function redocHtml(options: HtmlOptions): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(options.title)}</title>
</head>
<body>
<redoc spec-url="${escapeHtml(options.specUrl)}"></redoc>
<script src="${REDOC_CDN}"></script>
</body>
</html>`;
}

/**
 * Render the documentation page
 * @param kind
 * @param options
 */
export function renderHtml(kind: UiKind, options: HtmlOptions): string {
  switch (kind) {
    case "scalar":
      return scalarHtml(options);
    case "redoc":
      return redocHtml(options);
    default:
      return swaggerHtml(options);
  }
}
