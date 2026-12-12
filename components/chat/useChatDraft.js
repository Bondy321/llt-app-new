import { useEffect, useMemo } from 'react';
import { AppState } from 'react-native';

// Serialize only writes for the same conversation, including across quick back/reopen.
const writes = new Map();
const owners = new Map();
function createDraft(storage, key) {
  const owner = {};
  let timer;
  let revision = 0;
  let latest = '';
  let dirty = false;
  const flush = () => {
    clearTimeout(timer);
    if (!key || !dirty || (owners.has(key) && owners.get(key) !== owner)) return;
    const text = latest;
    const changedAt = revision;
    dirty = false;
    const write = Promise.resolve(writes.get(key))
      .then(() => text.trim() ? storage.setItemAsync(key, text) : storage.deleteItemAsync(key))
      .catch(() => { if (revision === changedAt) dirty = true; })
      .finally(() => { if (writes.get(key) === write) writes.delete(key); });
    writes.set(key, write);
  };
  const edit = text => {
    revision += 1;
    latest = text;
    dirty = true;
    clearTimeout(timer);
    if (!text.trim()) flush();
    else timer = setTimeout(flush, 200);
  };
  return {
    edit, flush,
    attach: () => {
      if (key) owners.set(key, owner);
      return () => { if (owners.get(key) === owner) owners.delete(key); };
    },
    snapshot: () => revision,
    clearIfCurrent: expected => {
      if (revision !== expected || (owners.has(key) && owners.get(key) !== owner)) return false;
      edit('');
      return true;
    },
    restore: async () => {
      if (!key || revision) return null;
      try {
        await writes.get(key);
        const saved = await storage.getItemAsync(key);
        if (!revision && typeof saved === 'string' && saved.trim()) return saved;
      } catch { /* Reading a draft must not clear the input or overwrite stored data. */ }
      return null;
    },
  };
}

export default function useChatDraft({ draftStorage, draftStorageKey, setDraftRestored, setInputText }) {
  const draft = useMemo(() => createDraft(draftStorage, draftStorageKey), [draftStorage, draftStorageKey]);
  useEffect(() => {
    let active = true;
    const detach = draft.attach();
    setDraftRestored(false);
    setInputText('');
    draft.restore().then(text => {
      if (!active || !text || draft.snapshot() !== 0) return;
      setInputText(text);
      setDraftRestored(true);
    });
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') draft.flush();
    });
    return () => { active = false; subscription.remove(); draft.flush(); detach(); };
  }, [draft, setDraftRestored, setInputText]);
  return draft;
}
