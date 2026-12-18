// @ts-check

/**
 * Keep only known diagnostics. An agy error can include the account, an absolute
 * path or credentials, even when it uses the ACP code for a missing sign-in.
 * @param {{ message: string; data?: unknown }} error
 */
export function agyStartFailure({ message, data }) {
  const detail = data && typeof data === 'object' && 'message' in data ? data.message : data;
  if (typeof detail === 'string') message += ' ' + detail;
  if (!/\b(?:language server (?:failed to start|crashed|exited unexpectedly)|failed to start (?:the )?language server)\b/i.test(message)) return null;
  const file = /\binstallation_id\b/i.test(message) ? ' (installation_id)' : '';
  const reason = /\b(?:permission denied|access is denied|operation not permitted|EACCES|EPERM)\b/i.test(message)
    ? ': permission denied'
    : /\b(?:crash(?:ed)?|panic)\b/i.test(message) ? ': process crashed' : '';
  return new Error(`agy language server failed to start${file}${reason}. If agy just updated, run \`agy usage\` once in a terminal outside Timon, then retry.`);
}

/**
 * The shared driver retries a refused resume with session/new and translates
 * auth_required into sign-in advice. Keep agy's explicit startup failure across
 * those attempts, only if the handshake ultimately fails.
 * @param {import('@timon-ai/sdk/provider').NativeProviderDefinition} definition
 * @param {import('@timon-ai/sdk/provider').ProviderRuntime} runtime
 * @returns {import('@timon-ai/sdk/provider').NativeProviderDefinition}
 */
export function withAgyStartDiagnosis(definition, runtime) {
  if (!('launch' in definition) || definition.transport.kind !== 'stdio-persistent' || definition.codec.kind !== 'driver') {
    throw new Error('Antigravity requires an ACP process driver');
  }
  const { transport, codec } = definition;
  /** @type {import('@timon-ai/sdk/provider').ProcessDriverCodec} */
  const observed = {
    ...codec,
    openSession(args) {
      const driver = codec.openSession(args);
      const start = driver.start.bind(driver);
      driver.start = async () => {
        /** @type {Error | null} */
        let failure = null;
        const read = runtime.engine.createLineSplitter((line) => {
          if (failure || !line.includes('"error"')) return;
          const reply = runtime.rpc.decodeRpcLine(line);
          if (reply?.kind === 'error') failure = agyStartFailure(reply);
        }, { maxLineChars: 16_384 });
        args.io.stdout.on('data', read);
        try {
          return await start();
        } catch (err) {
          throw failure ?? err;
        } finally {
          args.io.stdout.off('data', read);
        }
      };
      return driver;
    },
  };
  return { ...definition, transport, codec: observed };
}
