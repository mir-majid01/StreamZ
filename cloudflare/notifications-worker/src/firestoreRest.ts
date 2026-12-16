export type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

export const encodeValue = (v: unknown): FirestoreValue => {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (val !== undefined) fields[k] = encodeValue(val);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
};

export const decodeValue = (fv: FirestoreValue | undefined): unknown => {
  if (!fv) return undefined;
  if ('stringValue' in fv) return fv.stringValue;
  if ('integerValue' in fv) return Number(fv.integerValue);
  if ('doubleValue' in fv) return fv.doubleValue;
  if ('booleanValue' in fv) return fv.booleanValue;
  if ('nullValue' in fv) return null;
  if ('arrayValue' in fv) return (fv.arrayValue.values ?? []).map(decodeValue);
  if ('mapValue' in fv) return decodeFields(fv.mapValue.fields ?? {});
  return undefined;
};

export const decodeFields = (
  fields: Record<string, FirestoreValue> | undefined,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeValue(v);
  }
  return out;
};

const baseUrl = (projectId: string) =>
  `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

export async function getFirestoreDocWithMeta(
  projectId: string,
  accessToken: string,
  docPath: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ data: Record<string, unknown>; updateTime: string | null } | null> {
  const res = await fetchFn(`${baseUrl(projectId)}/${docPath}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Firestore GET ${docPath} failed (${res.status}): ${(await res.text()).slice(0, 250)}`);
  }
  const doc = (await res.json()) as {
    fields?: Record<string, FirestoreValue>;
    updateTime?: string;
  };
  return {
    data: decodeFields(doc.fields),
    updateTime: typeof doc.updateTime === 'string' ? doc.updateTime : null,
  };
}

export async function getFirestoreDoc(
  projectId: string,
  accessToken: string,
  docPath: string,
  fetchFn: typeof fetch = fetch,
): Promise<Record<string, unknown> | null> {
  const meta = await getFirestoreDocWithMeta(projectId, accessToken, docPath, fetchFn);
  return meta ? meta.data : null;
}

export async function patchFirestoreDoc(
  projectId: string,
  accessToken: string,
  docPath: string,
  data: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const entries = Object.entries(data).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return;

  const mask = entries.map(([k]) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of entries) fields[k] = encodeValue(v);

  const res = await fetchFn(`${baseUrl(projectId)}/${docPath}?${mask}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) {
    throw new Error(`Firestore PATCH ${docPath} failed (${res.status}): ${(await res.text()).slice(0, 250)}`);
  }
}

export async function patchFirestoreDocPrecondition(
  projectId: string,
  accessToken: string,
  docPath: string,
  data: Record<string, unknown>,
  precondition: { exists?: boolean; updateTime?: string | null },
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const entries = Object.entries(data).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return true;

  const params = entries.map(([k]) => `updateMask.fieldPaths=${encodeURIComponent(k)}`);
  if (typeof precondition.exists === 'boolean') {
    params.push(`currentDocument.exists=${precondition.exists ? 'true' : 'false'}`);
  } else if (precondition.updateTime) {
    params.push(`currentDocument.updateTime=${encodeURIComponent(precondition.updateTime)}`);
  }
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of entries) fields[k] = encodeValue(v);

  const res = await fetchFn(`${baseUrl(projectId)}/${docPath}?${params.join('&')}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (res.status === 409 || res.status === 412) {
    return false;
  }
  if (!res.ok) {
    const errText = await res.text();
    if (res.status === 400 && /FAILED_PRECONDITION|ALREADY_EXISTS/i.test(errText)) {
      return false;
    }
    throw new Error(`Firestore PATCH ${docPath} failed (${res.status}): ${errText.slice(0, 250)}`);
  }
  return true;
}

export async function createFirestoreDoc(
  projectId: string,
  accessToken: string,
  collectionPath: string,
  data: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
): Promise<{ id: string }> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = encodeValue(v);
  }
  const res = await fetchFn(`${baseUrl(projectId)}/${collectionPath}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) {
    throw new Error(`Firestore CREATE ${collectionPath} failed (${res.status}): ${(await res.text()).slice(0, 250)}`);
  }
  const created = (await res.json()) as { name?: string };
  const id = typeof created.name === 'string' ? (created.name.split('/').pop() ?? '') : '';
  return { id };
}

export async function deleteFirestoreDoc(
  projectId: string,
  accessToken: string,
  docPath: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const res = await fetchFn(`${baseUrl(projectId)}/${docPath}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 404) return;
  if (!res.ok) {
    throw new Error(`Firestore DELETE ${docPath} failed (${res.status}): ${(await res.text()).slice(0, 250)}`);
  }
}

export async function runFirestoreCountQuery(
  projectId: string,
  accessToken: string,
  structuredQuery: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
): Promise<number> {
  const res = await fetchFn(`${baseUrl(projectId)}:runAggregationQuery`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredAggregationQuery: {
        structuredQuery,
        aggregations: [{ alias: 'total', count: {} }],
      },
    }),
  });
  if (!res.ok) {
    throw new Error(`Firestore COUNT failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const rows = (await res.json()) as Array<{
    result?: { aggregateFields?: { total?: FirestoreValue } };
  }>;
  const totalVal = rows?.[0]?.result?.aggregateFields?.total;
  const decoded = decodeValue(totalVal);
  return typeof decoded === 'number' && Number.isFinite(decoded) ? decoded : 0;
}

export async function runFirestoreQuery(
  projectId: string,
  accessToken: string,
  structuredQuery: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  const res = await fetchFn(`${baseUrl(projectId)}:runQuery`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!res.ok) {
    throw new Error(`Firestore QUERY failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const rows = (await res.json()) as Array<{
    document?: { name?: string; fields?: Record<string, FirestoreValue> };
  }>;
  const results: Array<{ id: string; data: Record<string, unknown> }> = [];
  for (const row of rows) {
    if (!row.document?.name) continue;
    const id = row.document.name.split('/').pop() ?? '';
    results.push({ id, data: decodeFields(row.document.fields) });
  }
  return results;
}
