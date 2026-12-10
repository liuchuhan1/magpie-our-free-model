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

export function patchEacLegacyLogin(source) {
  const pairs = [
    [
      `export function createEacLoginLink() {\n  return 's256_' + crypto.randomBytes(24).toString('base64url')\n}`,
      `export function createEacLoginLink() {\n  return crypto.randomBytes(24).toString('base64url')\n}`,
    ],
    [
      `export function eacLoginStartUrl(credential, link, { browser = false } = {}) {\n  const root = eacGatewayRoot(credential)\n  // The system browser lacks the gateway's private CA. Only its first hop uses HTTP.\n  return \`\${browser ? root.replace(/^https:/, 'http:') : root}/auth/github/start?link=\${encodeURIComponent(gatewayLink(link))}\`\n}`,
      `export function eacLoginStartUrl(credential, link, { browser = false } = {}) {\n  const root = eacGatewayRoot(credential)\n  // Only IP-literal gateways use a private CA requiring an HTTP first hop; public HTTPS domains stay HTTPS.\n  const browserRoot = browser && /^https:\\/\\/\\d+(?:\\.\\d+){3}(?::\\d+)?(?:\\/|$)/.test(root) ? root.replace(/^https:/, 'http:') : root\n  return \`\${browserRoot}/auth/github/start?link=\${encodeURIComponent(gatewayLink(link))}\`\n}`,
    ],
    [
      `    async prepare(link) {
      if (typeof link !== 'string' || !BOUND_LINK.test(link)) return { error: 'bad-link' }
      if (sessionFor(link).cancelled) return { error: 'cancelled' }
      const credential = credentialOf()
      if (credential === null || credential.mode !== 'worker') return { error: 'no-lane' }
      const startedGeneration = generation
      const controller = new AbortController()
      controllers.set(link, controller)
      // The gateway keeps the first challenge it sees, so reuse ours.
      const verifier = verifierOf(link) ?? crypto.randomBytes(32).toString('base64url')
      verifiers.set(link, { value: verifier, exp: now() + RECEIPT_TTL })
      let registered = false
      try {
        // The existing start endpoint registers a waiting link and answers 302
        // to GitHub's OAuth page; the system browser opens it later. Node's
        // fetch follows redirects by default, so without redirect: 'manual'
        // the 302 becomes a 200 from GitHub and the 302 check below never
        // fires - the host would report gateway-http-200 instead of success.
        // Pinned HTTPS, unlike the browser's hop: it carries the challenge.
        const response = await fetch(eacLoginStartUrl(credential, link), {
          redirect: 'manual', headers: { 'x-ofm-login-challenge': challengeOf(verifier) },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        })
        await response.text().catch(() => {})
        if (startedGeneration !== generation || sessionFor(link).cancelled) return { error: 'cancelled' }
        if (response.status !== 302 && response.status !== 400) return { error: \`gateway-http-\${response.status}\` }
        registered = response.status === 302 && response.headers.get(BINDING_HEADER) === BINDING_SCHEME
        return registered ? { ok: true } : { error: 'binding-unavailable' }
      } catch (error) { return { error: controller.signal.aborted ? 'cancelled' : 'unreachable', detail: describeError(error) } }
      finally {
        if (controllers.get(link) === controller) controllers.delete(link)
        // A failed start abandons the link; its secret must not linger.
        if (!registered) verifiers.delete(link)
      }
    },`,
      `    async prepare(link) {
      if (typeof link !== 'string' || !LINK.test(link)) return { error: 'bad-link' }
      if (sessionFor(link).cancelled) return { error: 'cancelled' }
      const credential = credentialOf()
      if (credential === null || credential.mode !== 'worker') return { error: 'no-lane' }
      const startedGeneration = generation
      const controller = new AbortController()
      controllers.set(link, controller)
      try {
        // Restore 0.9.9 plain-link registration without requiring S256 login binding.
        const response = await fetch(eacLoginStartUrl(credential, link), {
          redirect: 'manual',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        })
        await response.text().catch(() => {})
        if (startedGeneration !== generation || sessionFor(link).cancelled) return { error: 'cancelled' }
        return response.status === 302 ? { ok: true } : { error: \`gateway-http-\${response.status}\` }
      } catch (error) { return { error: controller.signal.aborted ? 'cancelled' : 'unreachable', detail: describeError(error) } }
      finally {
        if (controllers.get(link) === controller) controllers.delete(link)
      }
    },`,
    ],
  ];
  for (const [before, after] of pairs) {
    if (source.split(before).length !== 2) throw new Error('Upstream EAC login handshake changed');
    source = source.replace(before, after);
  }
  return source;
}
