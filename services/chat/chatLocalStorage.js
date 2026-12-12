const { createPersistenceProvider } = require('../persistenceProvider');

// Driver principals contain a colon. SecureStore rejects that character, so older
// installations saved these keys through the provider's AsyncStorage fallback.
const safeKey = key => /^[a-zA-Z0-9_.-]+$/.test(key)
  ? key
  : 'v2_' + key.replace(/[^a-zA-Z0-9_-]/g, ch => '.' + ch.charCodeAt(0).toString(16) + '.');

function createChatStorage(namespace, provider = createPersistenceProvider) {
  const current = provider({ namespace });
  let fallback;
  const previous = () => {
    if (!fallback) fallback = provider({ namespace, preferredStorage: 'async-storage' });
    return fallback;
  };
  const pending = new Map();
  const serial = (key, operation) => {
    const result = Promise.resolve(pending.get(key)).catch(() => {}).then(operation)
      .finally(() => { if (pending.get(key) === result) pending.delete(key); });
    pending.set(key, result);
    return result;
  };
  return {
    getItemAsync: key => serial(key, async () => {
      const encoded = safeKey(key);
      const value = await current.getItemAsync(encoded);
      if (value != null || encoded === key) return value;
      const old = await previous().getItemAsync(key);
      if (old == null) return null;
      try {
        await current.setItemAsync(encoded, old);
        if (current.health?.durable) await previous().deleteItemAsync(key);
      } catch { /* A failed migration must not hide the previous value. */ }
      return old;
    }),
    setItemAsync: (key, value) => serial(key, () => current.setItemAsync(safeKey(key), value)),
    deleteItemAsync: key => serial(key, async () => {
      const encoded = safeKey(key);
      if (encoded !== key) await previous().deleteItemAsync(key);
      return current.deleteItemAsync(encoded);
    }),
  };
}

module.exports = { createChatStorage };
