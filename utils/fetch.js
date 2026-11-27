module.exports = async (url, opts = {}) => {
  const { searchParams, responseType = 'json', ...init } = opts;
  const requestUrl = new URL(url);

  for (const [key, value] of Object.entries(searchParams || {})) {
    requestUrl.searchParams.set(key, String(value));
  }

  const response = await globalThis.fetch(requestUrl, {
    ...init,
    headers: {
      'user-agent': 'sgraildata (https://github.com/cheeaun/sgraildata)',
      ...init.headers,
    },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${requestUrl}`);
  }

  const body =
    responseType === 'json' ? await response.json() : await response.text();
  return {
    body,
    ok: response.ok,
    statusCode: response.status,
    headers: response.headers,
    url: response.url,
  };
};
