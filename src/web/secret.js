// Token encryption for the browser mode.
// On Windows the token is encrypted for the signed-in Windows user with DPAPI,
// reached through PowerShell's own SecureString cmdlets, so nothing has to be
// installed. The token travels to PowerShell on standard input, never on the
// command line. If PowerShell is unavailable or restricted, encrypt() throws
// and the caller keeps the token in memory for the current run instead.
const { execFile } = require('node:child_process');

const PROTECT = "$p = (@($input) -join ''); ConvertTo-SecureString -String $p -AsPlainText -Force | ConvertFrom-SecureString";
const UNPROTECT = "$e = (@($input) -join '').Trim(); $s = ConvertTo-SecureString -String $e; (New-Object System.Management.Automation.PSCredential('sprintpilot', $s)).GetNetworkCredential().Password";

function powershell(script, input) {
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout).replace(/\r?\n/g, '').trim());
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** run(script, input) -> Promise<string>; injectable so the logic can be tested off Windows. */
function dpapiSecret(run = powershell) {
  return {
    async encrypt(text) {
      const enc = await run(PROTECT, text);
      if (!/^[0-9a-f]{32,}$/i.test(enc)) throw new Error('Unexpected answer from PowerShell.');
      // Prove it can be read back before trusting it with the only copy.
      if ((await run(UNPROTECT, enc)) !== text) throw new Error('The encrypted token did not read back correctly.');
      return `dpapi:${enc}`;
    },
    async decrypt(stored) {
      const text = await run(UNPROTECT, String(stored).replace(/^dpapi:/, ''));
      if (!text) throw new Error('The saved token could not be read.');
      return { text, stale: false };
    },
  };
}

/** The encryption available on this platform, or null (the token then lives in memory only). */
function platformSecret() {
  return process.platform === 'win32' ? dpapiSecret() : null;
}

module.exports = { dpapiSecret, platformSecret, PROTECT, UNPROTECT };
