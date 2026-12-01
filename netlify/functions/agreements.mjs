// Netlify entry point for online agreements. The rules are in ../agreements/core.mjs.
import { getStore } from '@netlify/blobs';

import { handle } from '../agreements/core.mjs';
import { PUBLISHERS } from '../agreements/publishers.mjs';

function blobStore() {
  const store = getStore({ name: 'agreements', consistency: 'strong' });
  return {
    async get(key) {
      const found = await store.getWithMetadata(key, { type: 'json' });
      return found ? { value: found.data, etag: found.etag } : null;
    },
    async put(key, value, condition = {}) {
      const options = {};
      if (condition.ifNew) options.onlyIfNew = true;
      if (condition.ifMatch) options.onlyIfMatch = condition.ifMatch;
      const result = await store.setJSON(key, value, options);
      return !result || result.modified !== false;
    },
    async remove(key) {
      await store.delete(key);
    },
  };
}

export default async (request, context) => handle(request, {
  store: blobStore(),
  publishers: PUBLISHERS,
  client: { ip: context && context.ip },
});

// Netlify reads this address from the file's text when it builds, so it must be written out in full,
// not computed. It has to match BASE in ../agreements/core.mjs; a test checks that.
export const config = { path: '/api/agreements/*' };
