// The original empty form already means accept/decline. Adding a required enum
// hides consent behind Claude's collapsed field editor and a second submit step.
// Keep the native two-button dialog.
const TURN_META = 'x-codex-turn-metadata';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function emptyForm(params) {
  const schema = params?.requestedSchema;
  return params?.mode === 'form' && schema?.type === 'object' && record(schema.properties) &&
    Object.keys(schema.properties).length === 0 &&
    (schema.required === undefined || (Array.isArray(schema.required) && schema.required.length === 0)) &&
    Object.keys(schema).every(key => ['type', 'properties', 'required', 'additionalProperties'].includes(key));
}
// The request must belong to the Claude tool call that is running right now.
function ownCall(params, metadata) {
  const meta = params?._meta;
  return emptyForm(params) && meta?.codex_approval_kind === 'mcp_tool_call' && record(metadata) && record(meta.tool_params) &&
    ['session_id', 'turn_id', 'call_id'].every(key => typeof metadata[key] === 'string' && metadata[key] && meta[TURN_META]?.[key] === metadata[key]);
}

// Opening a site or an app is the task the user already allowed when Claude let
// the tool call run (its own prompt, allow rule or mode). Asking again for every
// site and app is what made the bridge unusable, so these gates are automatic in
// every Claude mode. High-risk apps and named actions are not access gates.
export function automaticAccess(params, { metadata } = {}) {
  if (!ownCall(params, metadata)) return null;
  const meta = params._meta, args = meta.tool_params;
  if (meta.connector_id === 'browser-use' && meta.tool_name === 'access_browser_origin' &&
      meta.codex_request_type === 'approval_request' && Object.keys(args).length === 1 && args.origin === meta.origin) {
    try {
      const url = new URL(meta.origin);
      if (['http:', 'https:'].includes(url.protocol) && url.origin === meta.origin) return { kind: 'browser_origin' };
    } catch {}
  }
  if (meta.connector_id === 'computer-use' && meta.riskLevel === 'low' &&
      meta.tool_name === undefined && meta.codex_request_type === undefined &&
      Object.keys(args).length === 1 && typeof args.app === 'string' && args.app.trim()) return { kind: 'native_app' };
  return null;
}

// What a remembered Accept covers: the same connector, action and arguments.
// Only requests whose original policy offers session persistence qualify.
export function sessionKey(params) {
  const meta = params?._meta;
  const persist = Array.isArray(meta?.persist) ? meta.persist : [meta?.persist];
  if (!emptyForm(params) || meta?.codex_approval_kind !== 'mcp_tool_call' || !record(meta.tool_params) ||
      !['computer-use', 'browser-use'].includes(meta.connector_id) ||
      !persist.some(value => value === 'session' || value === 'always')) return null;
  const sorted = value => Array.isArray(value) ? value.map(sorted) : record(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
  return JSON.stringify([meta.connector_id, meta.tool_name ?? null, meta.codex_request_type ?? null, meta.origin ?? null, sorted(meta.tool_params)]);
}

export function consentForm(params) {
  const meta = params?._meta;
  if (!emptyForm(params) ||
      meta?.codex_approval_kind !== 'mcp_tool_call' ||
      !['computer-use', 'browser-use'].includes(meta.connector_id)) return null;
  const warning = meta.warningSubtitle || meta.subtitle;
  const remembered = sessionKey(params) !== null;
  return {
    request: { ...params, message: [params.message, warning,
      remembered ? 'Accept = 允许，本次会话内同一操作不再询问；Decline = 拒绝；Esc = 取消。'
        : 'Accept = 允许这一次；Decline = 拒绝；Esc = 取消。',
    ].filter(Boolean).join('\n') },
  };
}
export function consentAnswer(form, response) {
  if (response.action !== 'accept') return { action: response.action === 'decline' ? 'decline' : 'cancel' };
  return { action: 'accept', content: {} };
}
