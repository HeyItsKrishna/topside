'use strict';

function deepClone(value) {
  if (value === undefined) {
    return undefined;
  }
  return structuredClone(value);
}

function assertValidDocId(docId) {
  if (typeof docId !== 'string' || docId.length === 0) {
    throw new Error('Value for argument "documentPath" is not a valid resource path. Path must be a non-empty string.');
  }
  if (docId.includes('/')) {
    throw new Error(`Value for argument "documentPath" is not a valid document ID: "${docId}".`);
  }
  if (docId === '.' || docId === '..' || /^__.*__$/.test(docId)) {
    throw new Error(`Invalid Firestore document ID: "${docId}".`);
  }
  if (Buffer.byteLength(docId, 'utf8') > 1500) {
    throw new Error('Firestore document ID exceeds maximum byte length.');
  }
}

function assertNoUndefined(value, fieldPath = '') {
  if (value === undefined) {
    throw new Error(
      `Cannot use "undefined" as a Firestore value (found in field "${fieldPath || '<root>'}").`
    );
  }
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoUndefined(value[i], `${fieldPath}[${i}]`);
    }
    return;
  }
  for (const [key, entryValue] of Object.entries(value)) {
    const nextPath = fieldPath ? `${fieldPath}.${key}` : key;
    assertNoUndefined(entryValue, nextPath);
  }
}

function mergeObjects(target, source) {
  const result = deepClone(target);
  for (const [key, value] of Object.entries(source)) {
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      result[key] !== null &&
      typeof result[key] === 'object' &&
      !Array.isArray(result[key])
    ) {
      result[key] = mergeObjects(result[key], value);
    } else {
      result[key] = deepClone(value);
    }
  }
  return result;
}

function compareValues(a, b) {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  return String(a).localeCompare(String(b));
}

function createFakeFirestore(options = {}) {
  const maxTransactionAttempts = options.maxTransactionAttempts || 5;
  const docs = new Map(); // path -> { data, version }
  let activeTransactionCount = 0;
  let transactionHooks = {
    onBeforeCommit: null,
  };

  function getDocEntry(path) {
    return docs.get(path) || null;
  }

  function makeDocSnapshot(docRef, entry) {
    if (!entry) {
      return {
        id: docRef.id,
        ref: docRef,
        exists: false,
        data: () => undefined,
      };
    }
    const cloned = deepClone(entry.data);
    return {
      id: docRef.id,
      ref: docRef,
      exists: true,
      data: () => deepClone(cloned),
    };
  }

  function makeDocRef(collectionPath, docId) {
    assertValidDocId(docId);
    const path = `${collectionPath}/${docId}`;
    const ref = {
      id: docId,
      path,
      collection(subName) {
        return makeCollectionRef(`${path}/${subName}`);
      },
      async get() {
        return makeDocSnapshot(ref, getDocEntry(path));
      },
      async set(data, setOptions = {}) {
        assertNoUndefined(data);
        const existing = getDocEntry(path);
        const nextVersion = existing ? existing.version + 1 : 1;
        const nextData =
          setOptions && setOptions.merge && existing
            ? mergeObjects(existing.data, data)
            : deepClone(data);
        docs.set(path, { data: nextData, version: nextVersion });
      },
      async create(data) {
        assertNoUndefined(data);
        if (docs.has(path)) {
          const err = new Error(`Document already exists: ${path}`);
          err.code = 6; // ALREADY_EXISTS
          throw err;
        }
        docs.set(path, { data: deepClone(data), version: 1 });
      },
      async update(data) {
        assertNoUndefined(data);
        const existing = getDocEntry(path);
        if (!existing) {
          const err = new Error(`No document to update: ${path}`);
          err.code = 5; // NOT_FOUND
          throw err;
        }
        docs.set(path, {
          data: mergeObjects(existing.data, data),
          version: existing.version + 1,
        });
      },
      async delete() {
        docs.delete(path);
      },
    };
    return ref;
  }

  function listCollectionEntries(collectionPath) {
    const prefix = `${collectionPath}/`;
    const matches = [];
    for (const [docPath, entry] of docs.entries()) {
      if (!docPath.startsWith(prefix)) continue;
      const remainder = docPath.slice(prefix.length);
      if (remainder.includes('/')) continue; // direct children only
      matches.push({ docId: remainder, docPath, entry });
    }
    return matches;
  }

  function makeQueryRef(collectionPath, orderBys = []) {
    return {
      orderBy(field, direction = 'asc') {
        return makeQueryRef(collectionPath, [...orderBys, { field, direction }]);
      },
      async get() {
        const entries = listCollectionEntries(collectionPath);
        if (orderBys.length > 0) {
          entries.sort((a, b) => {
            for (const { field, direction } of orderBys) {
              const cmp = compareValues(a.entry.data[field], b.entry.data[field]);
              if (cmp !== 0) {
                return direction === 'desc' ? -cmp : cmp;
              }
            }
            return a.docId.localeCompare(b.docId);
          });
        } else {
          entries.sort((a, b) => a.docId.localeCompare(b.docId));
        }

        const snapshots = entries.map(({ docId, entry }) =>
          makeDocSnapshot(makeDocRef(collectionPath, docId), entry)
        );
        return {
          docs: snapshots,
          empty: snapshots.length === 0,
          size: snapshots.length,
        };
      },
    };
  }

  function makeCollectionRef(collectionPath) {
    const query = makeQueryRef(collectionPath);
    return {
      path: collectionPath,
      doc(docId) {
        return makeDocRef(collectionPath, docId);
      },
      orderBy: query.orderBy,
      get: query.get,
    };
  }

  async function runTransaction(updateFn) {
    for (let attempt = 1; attempt <= maxTransactionAttempts; attempt += 1) {
      const readVersions = new Map(); // path -> version | null
      const pendingWrites = [];
      let hasWritten = false;

      const tx = {
        async get(ref) {
          if (hasWritten) {
            throw new Error(
              'Firestore transactions require all reads to be executed before all writes.'
            );
          }
          const entry = getDocEntry(ref.path);
          if (!readVersions.has(ref.path)) {
            readVersions.set(ref.path, entry ? entry.version : null);
          }
          return makeDocSnapshot(ref, entry);
        },
        set(ref, data, setOptions = {}) {
          assertNoUndefined(data);
          hasWritten = true;
          pendingWrites.push({
            op: 'set',
            path: ref.path,
            data: deepClone(data),
            merge: Boolean(setOptions && setOptions.merge),
          });
          return tx;
        },
        create(ref, data) {
          assertNoUndefined(data);
          hasWritten = true;
          pendingWrites.push({
            op: 'create',
            path: ref.path,
            data: deepClone(data),
          });
          return tx;
        },
        update(ref, data) {
          assertNoUndefined(data);
          hasWritten = true;
          pendingWrites.push({
            op: 'update',
            path: ref.path,
            data: deepClone(data),
          });
          return tx;
        },
        delete(ref) {
          hasWritten = true;
          pendingWrites.push({
            op: 'delete',
            path: ref.path,
          });
          return tx;
        },
      };

      activeTransactionCount += 1;
      let result;
      try {
        result = await updateFn(tx);
      } finally {
        activeTransactionCount -= 1;
      }

      if (typeof transactionHooks.onBeforeCommit === 'function') {
        await transactionHooks.onBeforeCommit({
          attempt,
          readPaths: Array.from(readVersions.keys()),
          writePaths: pendingWrites.map((w) => w.path),
        });
      }

      // Optimistic concurrency check: verify all read versions still match
      let conflict = false;
      for (const [path, expectedVersion] of readVersions.entries()) {
        const current = getDocEntry(path);
        const currentVersion = current ? current.version : null;
        if (currentVersion !== expectedVersion) {
          conflict = true;
          break;
        }
      }

      if (conflict) {
        if (attempt < maxTransactionAttempts) {
          continue;
        }
        const err = new Error('Transaction aborted due to concurrent modification.');
        err.code = 10; // ABORTED
        throw err;
      }

      // Validate preconditions on pending writes before mutating store atomically
      const staged = new Map();
      const getStagedOrCurrent = (path) =>
        staged.has(path) ? staged.get(path) : getDocEntry(path);

      for (const write of pendingWrites) {
        const existing = getStagedOrCurrent(write.path);
        if (write.op === 'create') {
          if (existing) {
            const err = new Error(`Document already exists: ${write.path}`);
            err.code = 6;
            throw err;
          }
          staged.set(write.path, { data: deepClone(write.data), version: 1 });
        } else if (write.op === 'update') {
          if (!existing) {
            const err = new Error(`No document to update: ${write.path}`);
            err.code = 5;
            throw err;
          }
          staged.set(write.path, {
            data: mergeObjects(existing.data, write.data),
            version: existing.version + 1,
          });
        } else if (write.op === 'set') {
          const nextVersion = existing ? existing.version + 1 : 1;
          const nextData =
            write.merge && existing
              ? mergeObjects(existing.data, write.data)
              : deepClone(write.data);
          staged.set(write.path, { data: nextData, version: nextVersion });
        } else if (write.op === 'delete') {
          staged.set(write.path, null);
        }
      }

      // Atomic commit
      for (const [path, entry] of staged.entries()) {
        if (entry === null) {
          docs.delete(path);
        } else {
          docs.set(path, entry);
        }
      }

      return result;
    }

    const err = new Error('Transaction aborted after maximum retries.');
    err.code = 10;
    throw err;
  }

  return {
    collection(name) {
      return makeCollectionRef(name);
    },
    runTransaction,
    _getActiveTransactionCount() {
      return activeTransactionCount;
    },
    _setHooks(hooks) {
      transactionHooks = { ...transactionHooks, ...hooks };
    },
    _dumpAll() {
      const out = {};
      for (const [path, entry] of docs.entries()) {
        out[path] = deepClone(entry.data);
      }
      return out;
    },
    _getRaw(path) {
      const entry = docs.get(path);
      return entry ? deepClone(entry.data) : null;
    },
  };
}

module.exports = { createFakeFirestore };
