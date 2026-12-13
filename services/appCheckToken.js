// Hermes does not promise the browser atob/TextDecoder globals. Decode the
// bounded base64 payload to UTF-8 using ECMAScript primitives instead.
const decodeBase64Utf8 = encoded => {
  if (typeof encoded !== 'string' || encoded.length > 16384
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new Error('APP_CHECK_TOKEN_INVALID');
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let accumulator = 0;
  let bits = 0;
  const escapedBytes = [];
  for (const character of encoded.replace(/=+$/, '')) {
    accumulator = (accumulator << 6) | alphabet.indexOf(character);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      escapedBytes.push(`%${((accumulator >>> bits) & 255).toString(16).padStart(2, '0')}`);
    }
  }
  if (bits && (accumulator & ((1 << bits) - 1)) !== 0) throw new Error('APP_CHECK_TOKEN_INVALID');
  return decodeURIComponent(escapedBytes.join(''));
};

// The payload supplies timing only. Firebase verifies the signature and app
// identity on the server; decoding here never establishes authorisation.
const tokenClaims = (token, now, decode) => {
  if (typeof token !== 'string' || token.length > 16384 || typeof decode !== 'function') {
    throw new Error('APP_CHECK_TOKEN_INVALID');
  }
  const parts = token.split('.');
  if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(parts[1])) throw new Error('APP_CHECK_TOKEN_INVALID');
  let claims;
  try {
    const encoded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    claims = JSON.parse(decode(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
  } catch {
    throw new Error('APP_CHECK_TOKEN_INVALID');
  }
  const expiry = claims?.exp;
  if (!Number.isSafeInteger(expiry) || !Number.isSafeInteger(expiry * 1000) || expiry * 1000 <= now) throw new Error('APP_CHECK_TOKEN_EXPIRED');
  return claims;
};

export const tokenWithExpiry = (token, now = Date.now(), decode = decodeBase64Utf8) => {
  const { exp } = tokenClaims(token, now, decode);
  return { token, expireTimeMillis: exp * 1000 };
};

// Firebase JS calls CustomProvider at the refresh deadline without forwarding
// forceRefresh. Returning the same old native token can schedule a zero-delay
// refresh loop. Prefer the native cache, then force once if it is past halfway.
export const createAppleTokenReader = (
  read, { now = Date.now, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {},
) => {
  let pending;
  const fetchToken = async (force) => {
    let result;
    for (let attempt = 0; ; attempt += 1) {
      try {
        result = await read(force);
        break;
      } catch (error) {
        // RNFirebase starts provider configuration asynchronously on cold launch.
        if (attempt >= 2 || !/(^|\/)provider-not-ready$/.test(error?.code || '')) throw error;
        await wait(attempt === 0 ? 100 : 300);
      }
    }
    const time = now();
    const { iat, exp } = tokenClaims(result?.token, time, decodeBase64Utf8);
    if (!Number.isSafeInteger(iat) || iat <= 0 || iat >= exp) throw new Error('APP_CHECK_TOKEN_INVALID');
    if (time >= (iat + exp) * 500 || time >= exp * 1000 - 300000) {
      if (!force) return fetchToken(true);
      // Fail the refresh so the SDK backs off and keeps its still-valid token.
      throw new Error('APP_CHECK_TOKEN_NOT_RENEWED');
    }
    return { token: result.token, expireTimeMillis: exp * 1000 };
  };
  return () => {
    if (!pending) pending = fetchToken(false).finally(() => { pending = undefined; });
    return pending;
  };
};
