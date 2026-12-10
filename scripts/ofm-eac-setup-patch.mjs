// Reproducible diagnostics patch; OAuth, signatures and authorization are unchanged.
export function patchEacDiagnostics(source) {
  const pairs = [
    ['openExternal = openSystemBrowser })', 'openExternal = openSystemBrowser, setup })'],
    ["authorized: lane?.mode === 'direct', login: '' }", "authorized: lane?.mode === 'direct', login: '', ...setup ? { setup } : {} }"],
    ['savedAt: user?.savedAt ?? 0 }', 'savedAt: user?.savedAt ?? 0, ...setup ? { setup } : {} }'],
  ];
  for (const [before, after] of pairs) {
    if (source.split(before).length !== 2) throw new Error('Upstream EAC diagnostic integration changed');
    source = source.replace(before, after);
  }
  return source;
}

export function patchEacSetupUi(source) {
  const before = /a\("eac\.noLane"\)\);const [a-zA-Z_$][\w$]*=t\.repo/g;
  if ((source.match(before) ?? []).length !== 1) throw new Error('Upstream EAC UI integration changed');
  return patchEacBindingUi(source.replace(before, match => `t.setup?.message??${match}`));
}

export function patchEacBindingUi(source) {
  return source
    .replace('登录网关不支持或未确认安全绑定。请让管理员先升级网关；若已升级，请检查反向代理是否保留绑定响应头。',
      'EAC 网关未确认 S256 安全绑定，GitHub 登录尚未启动。请让网关管理员检查 S256 支持，以及反向代理是否传递 x-ofm-login-challenge 请求头和 x-ofm-login-binding 响应头。')
    .replace('The login gateway did not confirm secure binding. Ask the administrator to upgrade the gateway first or, if already upgraded, check that the reverse proxy preserves the binding response header.',
      'The EAC gateway did not confirm S256 binding, so GitHub sign-in did not start. Ask the gateway administrator to check S256 support and the x-ofm-login-challenge request and x-ofm-login-binding response headers.');
}
